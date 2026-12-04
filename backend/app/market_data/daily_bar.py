from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal
from zoneinfo import ZoneInfo

from app.providers.alpaca_client import AlpacaDailyBar

NEW_YORK = ZoneInfo("America/New_York")

# BIGINT range (volume's column type): -2**63 .. 2**63 - 1. Only the upper
# bound is checked here -- `_require_valid_volume` already rejects negative
# values for the same reason the CHECK constraint does, well before this
# would matter.
_MAX_VOLUME = 2**63 - 1

# NUMERIC(12, 4): 12 significant digits total, 4 of them after the decimal
# point, so at most 8 integer digits. Verified directly against the real
# `daily_price_bars` table (not assumed): a value at or above 10**8 raises
# "numeric field overflow" on insert.
_MAX_PRICE_MAGNITUDE = Decimal(10) ** 8

# The smallest unit NUMERIC(12, 4) can store. Verified directly: a value
# with more than 4 decimal places (e.g. 1.23456) is not rejected by
# Postgres -- it is silently rounded to 1.2346 on insert. Comparing a value
# to its own quantized form is how this function catches that before it
# ever reaches the database.
_PRICE_SCALE = Decimal("0.0001")


class DailyBarValidationError(ValueError):
    """A provider-supplied daily bar failed validation and was rejected
    outright -- this module never silently rounds, clamps, or skips a bad
    value."""


@dataclass(frozen=True)
class ValidatedDailyBar:
    """A provider-independent, database-independent daily bar: exactly the
    fields `upsert_daily_price_bar` needs beyond `security_id`, by matching
    keyword names, and nothing else. No `symbol` (the caller already knows
    it, same as `AlpacaDailyBar` itself) and no `security_id` (resolved by
    a future ingestion service, not derived from the bar's own values).
    """

    session_date: date
    open: Decimal
    high: Decimal
    low: Decimal
    close: Decimal
    volume: int


def transform_daily_bar(symbol: str, bar: AlpacaDailyBar) -> ValidatedDailyBar:
    """Validate and convert one provider `AlpacaDailyBar` into a
    `ValidatedDailyBar`. Pure: no I/O, no database, no network, no `now()`.

    Raises `DailyBarValidationError` naming the specific field and reason
    for the first problem found. Never returns a partially-valid result.
    """
    session_date = _require_new_york_session_date(symbol, bar)
    open_ = _require_valid_price(symbol, bar, "open", bar.open)
    high = _require_valid_price(symbol, bar, "high", bar.high)
    low = _require_valid_price(symbol, bar, "low", bar.low)
    close = _require_valid_price(symbol, bar, "close", bar.close)
    volume = _require_valid_volume(symbol, bar, bar.volume)

    _require_high_is_max(symbol, bar, open_, high, low, close)
    _require_low_is_min(symbol, bar, open_, high, low, close)

    return ValidatedDailyBar(
        session_date=session_date, open=open_, high=high, low=low, close=close, volume=volume
    )


def _describe(symbol: str, bar: AlpacaDailyBar, message: str) -> str:
    return f"Invalid daily bar for {symbol!r} at {bar.timestamp.isoformat()!r}: {message}"


def _to_new_york(timestamp: datetime) -> datetime:
    """Pure timezone conversion, kept separate so it is directly testable
    on its own -- independent of the midnight policy check below."""
    return timestamp.astimezone(NEW_YORK)


def _require_new_york_session_date(symbol: str, bar: AlpacaDailyBar) -> date:
    """Alpaca documents daily-bar timestamps as truncated to the trading
    day in New York ("the timestamp of the trade is ... truncated to the
    day (in New York) for daily bars" -- Alpaca Market Data FAQ), i.e. a
    New York midnight instant. Taking the timestamp's own (UTC) calendar
    date directly would be wrong whenever that doesn't line up with the
    New York date -- this always converts explicitly instead, and rejects
    a timestamp that isn't actually New York midnight, since that would
    mean the documented convention doesn't hold for this bar.

    `tzinfo is not None` alone does not guarantee an aware datetime --
    `utcoffset() is None` is the correct, additional check for a `tzinfo`
    that cannot actually resolve an offset for this timestamp.
    """
    timestamp = bar.timestamp
    if timestamp.tzinfo is None or timestamp.utcoffset() is None:
        raise DailyBarValidationError(_describe(symbol, bar, "timestamp must be timezone-aware"))

    ny_time = _to_new_york(timestamp)
    if (ny_time.hour, ny_time.minute, ny_time.second, ny_time.microsecond) != (0, 0, 0, 0):
        raise DailyBarValidationError(
            _describe(
                symbol,
                bar,
                "expected a New York midnight timestamp for a daily bar, got local time "
                f"{ny_time.time().isoformat()!r}",
            )
        )
    return ny_time.date()


def _require_valid_price(symbol: str, bar: AlpacaDailyBar, field: str, value: object) -> Decimal:
    """Order matters: `is_finite()` never raises, even for a signaling NaN,
    so it must run before any ordering comparison -- `Decimal('NaN') > 0`
    raises `decimal.InvalidOperation` rather than returning a boolean. The
    magnitude check must run before `quantize()` for the same reason: a
    value with a huge exponent (e.g. `Decimal('1E+50')`) raises
    `InvalidOperation` on `quantize()` if the context doesn't have enough
    precision to represent the rounded result, but a plain comparison
    against it never does. Checking magnitude first guarantees `quantize()`
    is only ever reached once the value is already known to be small
    enough that rounding it to 4 decimal places can't overflow.
    """
    if not isinstance(value, Decimal):
        raise DailyBarValidationError(
            _describe(symbol, bar, f"{field} must be a Decimal, got {type(value).__name__}")
        )
    if not value.is_finite():
        raise DailyBarValidationError(
            _describe(symbol, bar, f"{field} must be finite, got {value!r}")
        )
    if value <= 0:
        raise DailyBarValidationError(
            _describe(symbol, bar, f"{field} must be positive, got {value!r}")
        )
    if abs(value) >= _MAX_PRICE_MAGNITUDE:
        raise DailyBarValidationError(
            _describe(symbol, bar, f"{field} is too large for NUMERIC(12,4), got {value!r}")
        )
    if value != value.quantize(_PRICE_SCALE):
        raise DailyBarValidationError(
            _describe(
                symbol,
                bar,
                f"{field} has more than 4 decimal places and would be silently rounded by "
                f"NUMERIC(12,4), got {value!r}",
            )
        )
    return value


def _require_valid_volume(symbol: str, bar: AlpacaDailyBar, value: object) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise DailyBarValidationError(
            _describe(symbol, bar, f"volume must be an integer, got {type(value).__name__}")
        )
    if value < 0:
        raise DailyBarValidationError(
            _describe(symbol, bar, f"volume must be nonnegative, got {value}")
        )
    if value > _MAX_VOLUME:
        raise DailyBarValidationError(
            _describe(symbol, bar, f"volume exceeds BIGINT maximum ({_MAX_VOLUME}), got {value}")
        )
    return value


def _require_high_is_max(
    symbol: str, bar: AlpacaDailyBar, open_: Decimal, high: Decimal, low: Decimal, close: Decimal
) -> None:
    if not (high >= open_ and high >= low and high >= close):
        raise DailyBarValidationError(
            _describe(
                symbol,
                bar,
                f"high must be >= open, low, and close; got high={high!r}, open={open_!r}, "
                f"low={low!r}, close={close!r}",
            )
        )


def _require_low_is_min(
    symbol: str, bar: AlpacaDailyBar, open_: Decimal, high: Decimal, low: Decimal, close: Decimal
) -> None:
    if not (low <= open_ and low <= high and low <= close):
        raise DailyBarValidationError(
            _describe(
                symbol,
                bar,
                f"low must be <= open, high, and close; got low={low!r}, open={open_!r}, "
                f"high={high!r}, close={close!r}",
            )
        )
