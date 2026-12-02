from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal
from types import TracebackType
from typing import Self

import httpx

DEFAULT_BASE_URL = "https://data.alpaca.markets"
DEFAULT_TIMEOUT_SECONDS = 10.0

_REQUIRED_BAR_FIELDS = ("t", "o", "h", "l", "c", "v")


class AlpacaClientError(Exception):
    """Base class for all AlpacaBarsClient errors."""


class AlpacaAuthenticationError(AlpacaClientError):
    """Alpaca rejected the request's credentials (HTTP 401/403). Never retry
    with the same credentials."""


class AlpacaRequestError(AlpacaClientError):
    """Any other request failure: a non-2xx response, a malformed or
    unexpected response body, or a network/timeout failure."""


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

    Deliberately minimal: one page, one symbol, per call. No pagination
    loop, no retries, no database or service-layer knowledge -- those are
    later-stage work.
    """

    def __init__(
        self,
        *,
        api_key_id: str | None,
        api_secret_key: str | None,
        base_url: str = DEFAULT_BASE_URL,
        timeout: float = DEFAULT_TIMEOUT_SECONDS,
        transport: httpx.BaseTransport | None = None,
    ) -> None:
        if not api_key_id or not api_secret_key:
            raise ValueError("AlpacaBarsClient requires both api_key_id and api_secret_key")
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

        try:
            response = self._client.get(f"/v2/stocks/{symbol}/bars", params=params)
        except httpx.TransportError as exc:
            raise AlpacaRequestError(
                f"Network error requesting daily bars for {symbol!r}: {type(exc).__name__}"
            ) from exc

        if response.status_code in (401, 403):
            raise AlpacaAuthenticationError(
                f"Alpaca rejected credentials (HTTP {response.status_code})"
            )
        if response.status_code != 200:
            raise AlpacaRequestError(f"Alpaca returned HTTP {response.status_code} for {symbol!r}")

        return _parse_bars_page(symbol, response.text)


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
