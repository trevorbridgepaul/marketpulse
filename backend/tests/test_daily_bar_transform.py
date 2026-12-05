"""Pure unit tests for transform_daily_bar. No network, no PostgreSQL --
every test constructs an AlpacaDailyBar directly and inspects the result.
"""

import dataclasses
import inspect
from datetime import UTC, date, datetime, tzinfo
from decimal import Decimal

import pytest

from app.market_data.daily_bar import (
    DailyBarValidationError,
    ValidatedDailyBar,
    _to_new_york,
    transform_daily_bar,
)
from app.providers.alpaca_client import AlpacaDailyBar
from app.repositories.daily_price_bar_repository import upsert_daily_price_bar


class _BrokenTzinfo(tzinfo):
    """A tzinfo attached to a datetime that still cannot resolve an
    offset -- distinct from a plain naive datetime (no tzinfo at all)."""

    def utcoffset(self, dt: datetime | None) -> None:
        return None

    def dst(self, dt: datetime | None) -> None:
        return None

    def tzname(self, dt: datetime | None) -> None:
        return None


def _valid_alpaca_bar(**overrides: object) -> AlpacaDailyBar:
    defaults: dict = {
        "timestamp": datetime(2026, 1, 5, 5, 0, 0, tzinfo=UTC),  # New York midnight, EST
        "open": Decimal("100.0000"),
        "high": Decimal("105.0000"),
        "low": Decimal("99.0000"),
        "close": Decimal("102.0000"),
        "volume": 1_000_000,
    }
    defaults.update(overrides)
    return AlpacaDailyBar(**defaults)


# --- valid conversion ---


def test_valid_bar_transforms_successfully() -> None:
    result = transform_daily_bar("AAPL", _valid_alpaca_bar())

    assert result.session_date == date(2026, 1, 5)
    assert result.open == Decimal("100.0000")
    assert result.high == Decimal("105.0000")
    assert result.low == Decimal("99.0000")
    assert result.close == Decimal("102.0000")
    assert result.volume == 1_000_000


def test_decimal_values_are_preserved_exactly() -> None:
    bar = _valid_alpaca_bar(
        open=Decimal("178.0800"),
        high=Decimal("179.1234"),
        low=Decimal("177.0001"),
        close=Decimal("178.5000"),
    )
    result = transform_daily_bar("AAPL", bar)

    assert result.open == Decimal("178.0800")
    assert result.high == Decimal("179.1234")
    assert result.low == Decimal("177.0001")
    assert result.close == Decimal("178.5000")


def test_error_message_includes_symbol_and_timestamp_context() -> None:
    bar = _valid_alpaca_bar(open=Decimal("-1.0000"))
    with pytest.raises(DailyBarValidationError) as excinfo:
        transform_daily_bar("AAPL", bar)

    message = str(excinfo.value)
    assert "AAPL" in message
    assert bar.timestamp.isoformat() in message


# --- session-date / timezone correctness ---


def test_est_midnight_session_date() -> None:
    bar = _valid_alpaca_bar(timestamp=datetime(2026, 1, 5, 5, 0, 0, tzinfo=UTC))
    result = transform_daily_bar("AAPL", bar)

    assert result.session_date == date(2026, 1, 5)


def test_edt_midnight_session_date() -> None:
    bar = _valid_alpaca_bar(timestamp=datetime(2026, 7, 6, 4, 0, 0, tzinfo=UTC))
    result = transform_daily_bar("AAPL", bar)

    assert result.session_date == date(2026, 7, 6)


def test_to_new_york_converts_across_the_utc_date_boundary() -> None:
    """Proves the conversion arithmetic itself: UTC calendar date is Jan 5,
    but the New York local date is Jan 4 -- this is exactly why `.date()`
    on the raw timestamp would be wrong. This same raw timestamp is
    separately rejected by `transform_daily_bar` for an independent
    reason: it isn't a New York midnight (see the non-midnight test below).
    """
    utc_timestamp = datetime(2026, 1, 5, 4, 0, 0, tzinfo=UTC)

    ny_time = _to_new_york(utc_timestamp)

    assert utc_timestamp.date() == date(2026, 1, 5)
    assert ny_time.date() == date(2026, 1, 4)


def test_non_midnight_timestamp_is_rejected() -> None:
    bar = _valid_alpaca_bar(timestamp=datetime(2026, 1, 5, 4, 0, 0, tzinfo=UTC))
    with pytest.raises(DailyBarValidationError, match="midnight"):
        transform_daily_bar("AAPL", bar)


def test_naive_timestamp_is_rejected() -> None:
    bar = _valid_alpaca_bar(timestamp=datetime(2026, 1, 5, 5, 0, 0))
    with pytest.raises(DailyBarValidationError, match="timezone-aware"):
        transform_daily_bar("AAPL", bar)


def test_tzinfo_with_none_utcoffset_is_rejected() -> None:
    bar = _valid_alpaca_bar(timestamp=datetime(2026, 1, 5, 5, 0, 0, tzinfo=_BrokenTzinfo()))
    with pytest.raises(DailyBarValidationError, match="timezone-aware"):
        transform_daily_bar("AAPL", bar)


# --- price validation ---


@pytest.mark.parametrize("field", ["open", "high", "low", "close"])
def test_negative_price_is_rejected(field: str) -> None:
    bar = _valid_alpaca_bar(**{field: Decimal("-1.0000")})
    with pytest.raises(DailyBarValidationError, match=field):
        transform_daily_bar("AAPL", bar)


@pytest.mark.parametrize("field", ["open", "high", "low", "close"])
def test_zero_price_is_rejected(field: str) -> None:
    bar = _valid_alpaca_bar(**{field: Decimal(0)})
    with pytest.raises(DailyBarValidationError, match=field):
        transform_daily_bar("AAPL", bar)


@pytest.mark.parametrize("field", ["open", "high", "low", "close"])
@pytest.mark.parametrize(
    "bad_value",
    [Decimal("NaN"), Decimal("sNaN"), Decimal("Infinity"), Decimal("-Infinity")],
    ids=["nan", "snan", "infinity", "neg-infinity"],
)
def test_non_finite_price_is_rejected(field: str, bad_value: Decimal) -> None:
    bar = _valid_alpaca_bar(**{field: bad_value})
    with pytest.raises(DailyBarValidationError, match=field):
        transform_daily_bar("AAPL", bar)


@pytest.mark.parametrize("field", ["open", "high", "low", "close"])
def test_extreme_large_exponent_price_is_rejected_without_crashing(field: str) -> None:
    """A huge-exponent Decimal makes `quantize()` raise InvalidOperation if
    reached -- the magnitude check must catch this first. This test would
    surface an uncaught decimal.InvalidOperation if the ordering were wrong.
    """
    bar = _valid_alpaca_bar(**{field: Decimal("1E+50")})
    with pytest.raises(DailyBarValidationError, match=field):
        transform_daily_bar("AAPL", bar)


@pytest.mark.parametrize("field", ["open", "high", "low", "close"])
def test_extreme_small_exponent_price_is_rejected(field: str) -> None:
    bar = _valid_alpaca_bar(**{field: Decimal("1E-50")})
    with pytest.raises(DailyBarValidationError, match=field):
        transform_daily_bar("AAPL", bar)


@pytest.mark.parametrize("field", ["open", "high", "low", "close"])
def test_non_decimal_price_type_is_rejected(field: str) -> None:
    bar = _valid_alpaca_bar(**{field: 100.5})  # a plain float, not Decimal
    with pytest.raises(DailyBarValidationError, match=field):
        transform_daily_bar("AAPL", bar)


@pytest.mark.parametrize("field", ["open", "high", "low", "close"])
def test_price_requiring_rounding_is_rejected(field: str) -> None:
    bar = _valid_alpaca_bar(**{field: Decimal("100.12345")})
    with pytest.raises(DailyBarValidationError, match=field):
        transform_daily_bar("AAPL", bar)


def test_price_with_fewer_than_four_decimal_places_is_accepted() -> None:
    bar = _valid_alpaca_bar(open=Decimal("100.5"))
    result = transform_daily_bar("AAPL", bar)

    assert result.open == Decimal("100.5")


def test_price_with_trailing_zeros_is_accepted() -> None:
    bar = _valid_alpaca_bar(open=Decimal("100.5000"))
    result = transform_daily_bar("AAPL", bar)

    assert result.open == Decimal("100.5000")


def test_price_at_exact_numeric_boundary_is_accepted() -> None:
    boundary = Decimal("99999999.9999")
    bar = _valid_alpaca_bar(open=boundary, high=boundary, low=boundary, close=boundary)

    result = transform_daily_bar("AAPL", bar)

    assert result.open == boundary


def test_price_at_or_above_magnitude_limit_is_rejected() -> None:
    bar = _valid_alpaca_bar(
        open=Decimal("100000000.0000"),
        high=Decimal("100000000.0000"),
        low=Decimal("100000000.0000"),
        close=Decimal("100000000.0000"),
    )
    with pytest.raises(DailyBarValidationError, match="open"):
        transform_daily_bar("AAPL", bar)


# --- OHLC relational invariants ---


def test_high_less_than_open_is_rejected() -> None:
    bar = _valid_alpaca_bar(
        open=Decimal("100.0000"),
        high=Decimal("99.0000"),
        low=Decimal("90.0000"),
        close=Decimal("95.0000"),
    )
    with pytest.raises(DailyBarValidationError, match="high must be"):
        transform_daily_bar("AAPL", bar)


def test_high_less_than_close_is_rejected() -> None:
    bar = _valid_alpaca_bar(
        open=Decimal("90.0000"),
        high=Decimal("95.0000"),
        low=Decimal("89.0000"),
        close=Decimal("100.0000"),
    )
    with pytest.raises(DailyBarValidationError, match="high must be"):
        transform_daily_bar("AAPL", bar)


def test_low_greater_than_open_is_rejected() -> None:
    bar = _valid_alpaca_bar(
        open=Decimal("100.0000"),
        high=Decimal("110.0000"),
        low=Decimal("105.0000"),
        close=Decimal("108.0000"),
    )
    with pytest.raises(DailyBarValidationError, match="low must be"):
        transform_daily_bar("AAPL", bar)


def test_low_greater_than_close_is_rejected() -> None:
    bar = _valid_alpaca_bar(
        open=Decimal("110.0000"),
        high=Decimal("112.0000"),
        low=Decimal("105.0000"),
        close=Decimal("103.0000"),
    )
    with pytest.raises(DailyBarValidationError, match="low must be"):
        transform_daily_bar("AAPL", bar)


# --- volume validation ---


def test_negative_volume_is_rejected() -> None:
    bar = _valid_alpaca_bar(volume=-1)
    with pytest.raises(DailyBarValidationError, match="volume"):
        transform_daily_bar("AAPL", bar)


def test_non_integer_volume_is_rejected() -> None:
    bar = _valid_alpaca_bar(volume=100.5)
    with pytest.raises(DailyBarValidationError, match="volume"):
        transform_daily_bar("AAPL", bar)


@pytest.mark.parametrize("value", [True, False])
def test_boolean_volume_is_rejected(value: bool) -> None:
    bar = _valid_alpaca_bar(volume=value)
    with pytest.raises(DailyBarValidationError, match="volume"):
        transform_daily_bar("AAPL", bar)


def test_volume_exceeding_bigint_maximum_is_rejected() -> None:
    bar = _valid_alpaca_bar(volume=2**63)
    with pytest.raises(DailyBarValidationError, match="volume"):
        transform_daily_bar("AAPL", bar)


def test_volume_at_bigint_maximum_is_accepted() -> None:
    bar = _valid_alpaca_bar(volume=2**63 - 1)
    result = transform_daily_bar("AAPL", bar)

    assert result.volume == 2**63 - 1


def test_zero_volume_is_accepted() -> None:
    bar = _valid_alpaca_bar(volume=0)
    result = transform_daily_bar("AAPL", bar)

    assert result.volume == 0


# --- result contract ---


def test_validated_daily_bar_is_frozen() -> None:
    result = transform_daily_bar("AAPL", _valid_alpaca_bar())

    with pytest.raises(dataclasses.FrozenInstanceError):
        result.open = Decimal("1.0000")  # type: ignore[misc]


def test_transform_does_not_mutate_input_bar() -> None:
    bar = _valid_alpaca_bar()
    original = (bar.timestamp, bar.open, bar.high, bar.low, bar.close, bar.volume)

    transform_daily_bar("AAPL", bar)

    assert (bar.timestamp, bar.open, bar.high, bar.low, bar.close, bar.volume) == original


def test_validated_daily_bar_fields_match_upsert_repository_kwargs() -> None:
    repo_params = set(inspect.signature(upsert_daily_price_bar).parameters) - {
        "session",
        "security_id",
    }
    bar_fields = {field.name for field in dataclasses.fields(ValidatedDailyBar)}

    assert bar_fields == repo_params
