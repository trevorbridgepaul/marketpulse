from __future__ import annotations

import json
import math
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal
from types import TracebackType
from typing import Self

import httpx

DEFAULT_BASE_URL = "https://data.alpaca.markets"
DEFAULT_TIMEOUT_SECONDS = 10.0
DEFAULT_MAX_ATTEMPTS = 3
DEFAULT_MAX_PAGES = 500
DEFAULT_BASE_DELAY_SECONDS = 1.0
DEFAULT_MAX_DELAY_SECONDS = 30.0

_REQUIRED_BAR_FIELDS = ("t", "o", "h", "l", "c", "v")

# Plausibly transient: worth retrying. Other TransportError subclasses (e.g.
# ProxyError, UnsupportedProtocol, generic ProtocolError) usually indicate a
# configuration problem that will not resolve itself, so they are translated
# to AlpacaRequestError immediately instead of being retried.
_RETRYABLE_TRANSPORT_ERRORS: tuple[type[httpx.TransportError], ...] = (
    httpx.TimeoutException,
    httpx.ConnectError,
    httpx.ReadError,
    httpx.RemoteProtocolError,
)
_RETRYABLE_STATUS_CODES = frozenset({429, 500, 502, 503, 504})


class AlpacaClientError(Exception):
    """Base class for all AlpacaBarsClient errors."""


class AlpacaAuthenticationError(AlpacaClientError):
    """Alpaca rejected the request's credentials (HTTP 401/403). Never retry
    with the same credentials."""


class AlpacaRequestError(AlpacaClientError):
    """Any other request failure: a non-2xx response, a malformed or
    unexpected response body, a network/timeout failure, or a pagination
    contract violation (a repeated token, a cycle, or exceeding max_pages)."""


@dataclass(frozen=True)
class AlpacaDailyBar:
    """One raw daily bar, already decimal- and timezone-safe.

    `timestamp` is preserved exactly as Alpaca returned it -- timezone-aware,
    not yet reduced to a trading-session `date`. Deriving `session_date`
    requires an explicit America/New_York conversion that does not belong in
    this provider-layer client; collapsing to `.date()` here would silently
    assume the bar's UTC calendar date always matches the market session,
    which is not guaranteed.
    """

    timestamp: datetime
    open: Decimal
    high: Decimal
    low: Decimal
    close: Decimal
    volume: int


@dataclass(frozen=True)
class AlpacaBarsPage:
    symbol: str
    bars: list[AlpacaDailyBar]
    next_page_token: str | None


class AlpacaBarsClient:
    """Thin synchronous client for Alpaca's single-symbol historical daily
    stock-bars endpoint (`GET /v2/stocks/{symbol}/bars`).

    `get_daily_bars_page` fetches exactly one page, with bounded retries for
    plausibly transient failures. `get_daily_bars` follows pagination to
    retrieve a symbol's complete history for a date range. No database or
    service-layer knowledge lives here -- that's later-stage work.
    """

    def __init__(
        self,
        *,
        api_key_id: str | None,
        api_secret_key: str | None,
        base_url: str = DEFAULT_BASE_URL,
        timeout: float = DEFAULT_TIMEOUT_SECONDS,
        transport: httpx.BaseTransport | None = None,
        max_attempts: int = DEFAULT_MAX_ATTEMPTS,
        max_pages: int = DEFAULT_MAX_PAGES,
        base_delay: float = DEFAULT_BASE_DELAY_SECONDS,
        max_delay: float = DEFAULT_MAX_DELAY_SECONDS,
        sleep: Callable[[float], None] = time.sleep,
        now: Callable[[], float] = time.time,
    ) -> None:
        if not api_key_id or not api_secret_key:
            raise ValueError("AlpacaBarsClient requires both api_key_id and api_secret_key")
        _require_positive_int("max_attempts", max_attempts)
        _require_positive_int("max_pages", max_pages)
        _require_finite_nonnegative("base_delay", base_delay)
        _require_finite_nonnegative("max_delay", max_delay)

        self._max_attempts = max_attempts
        self._max_pages = max_pages
        self._base_delay = base_delay
        self._max_delay = max_delay
        self._sleep = sleep
        self._now = now
        self._client = httpx.Client(
            base_url=base_url,
            headers={
                "APCA-API-KEY-ID": api_key_id,
                "APCA-API-SECRET-KEY": api_secret_key,
            },
            timeout=timeout,
            transport=transport,
        )

    def __enter__(self) -> Self:
        return self

    def __exit__(
        self,
        exc_type: type[BaseException] | None,
        exc_value: BaseException | None,
        traceback: TracebackType | None,
    ) -> None:
        self.close()

    def close(self) -> None:
        self._client.close()

    def get_daily_bars_page(
        self,
        symbol: str,
        start: date,
        end: date,
        *,
        page_token: str | None = None,
    ) -> AlpacaBarsPage:
        if start > end:
            raise ValueError(f"start ({start}) must not be after end ({end})")

        params: dict[str, str] = {
            "timeframe": "1Day",
            "start": start.isoformat(),
            "end": end.isoformat(),
            "adjustment": "raw",
            "feed": "iex",
            "sort": "asc",
        }
        if page_token is not None:
            params["page_token"] = page_token

        response = self._send_with_retry(symbol, f"/v2/stocks/{symbol}/bars", params)

        if response.status_code in (401, 403):
            raise AlpacaAuthenticationError(
                f"Alpaca rejected credentials (HTTP {response.status_code})"
            )
        if response.status_code != 200:
            raise AlpacaRequestError(f"Alpaca returned HTTP {response.status_code} for {symbol!r}")

        return _parse_bars_page(symbol, response.text)

    def get_daily_bars(self, symbol: str, start: date, end: date) -> list[AlpacaDailyBar]:
        """The complete, chronologically-ordered daily-bar history for one
        symbol and date range, following pagination until `next_page_token`
        is `None`.

        Raises AlpacaRequestError rather than returning a partial result if
        any page ultimately fails, if a pagination token repeats (a cycle),
        if more than `max_pages` pages are fetched, or if bar timestamps are
        not strictly increasing once pages are concatenated -- never silently
        sorts or deduplicates.
        """
        bars: list[AlpacaDailyBar] = []
        seen_tokens: set[str] = set()
        page_token: str | None = None
        previous_timestamp: datetime | None = None
        page_count = 0

        while True:
            page_count += 1
            if page_count > self._max_pages:
                raise AlpacaRequestError(
                    f"Alpaca pagination for {symbol!r} exceeded max_pages ({self._max_pages})"
                )

            page = self.get_daily_bars_page(symbol, start, end, page_token=page_token)

            for bar in page.bars:
                if previous_timestamp is not None and bar.timestamp <= previous_timestamp:
                    raise AlpacaRequestError(
                        f"Alpaca returned a non-increasing bar timestamp for {symbol!r}: "
                        f"{bar.timestamp.isoformat()!r} did not follow "
                        f"{previous_timestamp.isoformat()!r}"
                    )
                previous_timestamp = bar.timestamp
                bars.append(bar)

            next_token = page.next_page_token
            if next_token is None:
                return bars

            if next_token in seen_tokens:
                raise AlpacaRequestError(
                    f"Alpaca returned a repeated pagination token for {symbol!r}"
                )
            seen_tokens.add(next_token)
            page_token = next_token

    def _send_with_retry(self, symbol: str, path: str, params: dict[str, str]) -> httpx.Response:
        attempt = 0
        while True:
            attempt += 1
            try:
                response = self._client.get(path, params=params)
            except _RETRYABLE_TRANSPORT_ERRORS as exc:
                if attempt >= self._max_attempts:
                    raise AlpacaRequestError(
                        f"Network error requesting daily bars for {symbol!r} after "
                        f"{attempt} attempt(s): {type(exc).__name__}"
                    ) from exc
                self._sleep(
                    _compute_delay(attempt, base_delay=self._base_delay, max_delay=self._max_delay)
                )
                continue
            except httpx.TransportError as exc:
                raise AlpacaRequestError(
                    f"Network error requesting daily bars for {symbol!r}: {type(exc).__name__}"
                ) from exc

            if response.status_code not in _RETRYABLE_STATUS_CODES or attempt >= self._max_attempts:
                return response

            delay = _compute_delay(
                attempt,
                base_delay=self._base_delay,
                max_delay=self._max_delay,
                retry_after=response.headers.get("Retry-After"),
                rate_limit_reset=response.headers.get("X-RateLimit-Reset"),
                now=self._now,
            )
            self._sleep(delay)


def _require_positive_int(name: str, value: object) -> None:
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        raise ValueError(f"{name} must be a positive integer")


def _require_finite_nonnegative(name: str, value: object) -> None:
    if (
        isinstance(value, bool)
        or not isinstance(value, (int, float))
        or math.isnan(value)
        or math.isinf(value)
        or value < 0
    ):
        raise ValueError(f"{name} must be a finite, nonnegative number")


def _compute_delay(
    attempt: int,
    *,
    base_delay: float,
    max_delay: float,
    retry_after: str | None = None,
    rate_limit_reset: str | None = None,
    now: Callable[[], float] = time.time,
) -> float:
    """The delay before the next retry attempt, preferring the provider's own
    signal when it gives one: `Retry-After` first, then `X-RateLimit-Reset`,
    then plain exponential backoff (`base_delay * 2 ** (attempt - 1)`).

    Always clamped to `[0, max_delay]`. A malformed or missing header at any
    tier falls through to the next tier rather than raising. The cap is a
    deliberate tradeoff: if the provider's real rate-limit window resets
    later than `max_delay`, the next attempt may still be rejected and the
    retry budget may exhaust before the window actually clears -- bounding
    worst-case wait time is preferred over waiting however long the provider
    asks.
    """
    delay = _parse_retry_after(retry_after)
    if delay is None:
        delay = _parse_rate_limit_reset(rate_limit_reset, now)
    if delay is None:
        delay = base_delay * (2 ** (attempt - 1))
    return max(0.0, min(delay, max_delay))


def _parse_retry_after(value: str | None) -> float | None:
    if value is None:
        return None
    try:
        seconds = float(value)
    except ValueError:
        return None
    if math.isnan(seconds) or math.isinf(seconds) or seconds < 0:
        return None
    return seconds


def _parse_rate_limit_reset(value: str | None, now: Callable[[], float]) -> float | None:
    if value is None:
        return None
    try:
        reset_epoch_seconds = float(value)
    except ValueError:
        return None
    if math.isnan(reset_epoch_seconds) or math.isinf(reset_epoch_seconds):
        return None
    return max(0.0, reset_epoch_seconds - now())


def _parse_bars_page(requested_symbol: str, response_text: str) -> AlpacaBarsPage:
    try:
        payload = json.loads(response_text, parse_float=Decimal)
    except json.JSONDecodeError as exc:
        raise AlpacaRequestError("Alpaca response was not valid JSON") from exc

    if not isinstance(payload, dict):
        raise AlpacaRequestError("Alpaca response body was not a JSON object")

    response_symbol = payload.get("symbol", requested_symbol)
    if response_symbol != requested_symbol:
        raise AlpacaRequestError(
            f"Alpaca response symbol {response_symbol!r} did not match "
            f"requested symbol {requested_symbol!r}"
        )

    raw_bars = payload.get("bars")
    if not isinstance(raw_bars, list):
        raise AlpacaRequestError("Alpaca response 'bars' field was missing or not an array")

    next_page_token = payload.get("next_page_token")
    if next_page_token is not None and not isinstance(next_page_token, str):
        raise AlpacaRequestError("Alpaca response 'next_page_token' was not a string or null")

    bars = [_parse_bar(requested_symbol, raw_bar) for raw_bar in raw_bars]

    return AlpacaBarsPage(symbol=requested_symbol, bars=bars, next_page_token=next_page_token)


def _parse_bar(symbol: str, raw_bar: object) -> AlpacaDailyBar:
    if not isinstance(raw_bar, dict):
        raise AlpacaRequestError(f"Alpaca bar for {symbol!r} was not a JSON object")

    missing = [field for field in _REQUIRED_BAR_FIELDS if field not in raw_bar]
    if missing:
        raise AlpacaRequestError(f"Alpaca bar for {symbol!r} is missing field(s): {missing}")

    return AlpacaDailyBar(
        timestamp=_parse_timestamp(symbol, raw_bar["t"]),
        open=_require_decimal(symbol, raw_bar, "o"),
        high=_require_decimal(symbol, raw_bar, "h"),
        low=_require_decimal(symbol, raw_bar, "l"),
        close=_require_decimal(symbol, raw_bar, "c"),
        volume=_require_int(symbol, raw_bar, "v"),
    )


def _parse_timestamp(symbol: str, raw_value: object) -> datetime:
    if not isinstance(raw_value, str):
        raise AlpacaRequestError(f"Alpaca bar timestamp for {symbol!r} was not a string")
    try:
        timestamp = datetime.fromisoformat(raw_value)
    except ValueError as exc:
        raise AlpacaRequestError(
            f"Alpaca bar timestamp for {symbol!r} was not valid RFC-3339: {raw_value!r}"
        ) from exc
    if timestamp.tzinfo is None:
        raise AlpacaRequestError(
            f"Alpaca bar timestamp for {symbol!r} had no timezone information: {raw_value!r}"
        )
    return timestamp


def _require_decimal(symbol: str, raw_bar: dict, field: str) -> Decimal:
    """`json.loads(..., parse_float=Decimal)` already keeps every fractional
    price as a Decimal parsed straight from its original text -- never
    routed through a Python float. A whole-number price with no decimal
    point in the JSON (e.g. `178`) instead arrives as a plain `int`, which
    converts to `Decimal` exactly with no precision loss either way.
    """
    value = raw_bar[field]
    if isinstance(value, (bool, float)):
        raise AlpacaRequestError(
            f"Alpaca bar field {field!r} for {symbol!r} was not a decimal-safe number"
        )
    if isinstance(value, int):
        return Decimal(value)
    if isinstance(value, Decimal):
        return value
    raise AlpacaRequestError(f"Alpaca bar field {field!r} for {symbol!r} was not a number")


def _require_int(symbol: str, raw_bar: dict, field: str) -> int:
    value = raw_bar[field]
    if isinstance(value, bool) or not isinstance(value, int):
        raise AlpacaRequestError(f"Alpaca bar field {field!r} for {symbol!r} was not an integer")
    return value
