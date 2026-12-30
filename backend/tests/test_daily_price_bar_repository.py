"""PostgreSQL integration tests for get_daily_price_bars and
upsert_daily_price_bar.

Uses the existing `db_session` fixture (see test_database_constraints.py
for that fixture's own isolation guarantees) -- no new session or
transaction infrastructure is introduced here.
"""

from datetime import UTC, date, datetime
from decimal import Decimal

import pytest
from sqlalchemy import event, text
from sqlalchemy.exc import IntegrityError

from app.models import DailyPriceBar, Security
from app.repositories.daily_price_bar_repository import (
    get_daily_price_bars,
    get_latest_session_date,
    upsert_daily_price_bar,
)

_HISTORICAL_TIMESTAMP = datetime(2000, 1, 1, tzinfo=UTC)


def _make_security(symbol: str) -> Security:
    return Security(symbol=symbol, name=f"{symbol} Inc.", exchange="TEST")


def _make_bar(security_id: int, session_date: date, **overrides) -> DailyPriceBar:
    defaults = {
        "security_id": security_id,
        "session_date": session_date,
        "open": Decimal(100),
        "high": Decimal(105),
        "low": Decimal(99),
        "close": Decimal(102),
        "volume": 1_000_000,
        "data_provider": "alpaca",
        "feed": "iex",
    }
    defaults.update(overrides)
    return DailyPriceBar(**defaults)


def _valid_upsert_kwargs(security_id: int, session_date: date, **overrides) -> dict:
    defaults = {
        "security_id": security_id,
        "session_date": session_date,
        "open": Decimal(100),
        "high": Decimal(105),
        "low": Decimal(99),
        "close": Decimal(102),
        "volume": 1_000_000,
    }
    defaults.update(overrides)
    return defaults


def _constraint_name(error: IntegrityError) -> str | None:
    """The actual PostgreSQL constraint name that caused this IntegrityError,
    read from psycopg's diagnostics -- not inferred from the row we sent.
    Duplicated from test_database_constraints.py's own helper of the same
    name; see that file's note on why this isn't yet shared.
    """
    return getattr(getattr(error.orig, "diag", None), "constraint_name", None)


def _backdate_updated_at(session, bar_id: int) -> None:
    """Set updated_at to a fixed, obviously-not-now timestamp via raw SQL,
    entirely within the current (isolated, rolled-back-at-teardown) test
    transaction -- no second real transaction or commit involved. This is
    what lets later assertions distinguish "untouched" from "refreshed to
    this transaction's now()" without needing two different real now()
    values, which db_session's single-transaction model can't produce.
    """
    session.execute(
        text("UPDATE daily_price_bars SET updated_at = :ts WHERE id = :bar_id"),
        {"ts": _HISTORICAL_TIMESTAMP, "bar_id": bar_id},
    )


def test_get_daily_price_bars_filters_by_security(db_session) -> None:
    security_a = _make_security("AAA")
    security_b = _make_security("BBB")
    db_session.add_all([security_a, security_b])
    db_session.flush()

    shared_date = date(2026, 1, 5)
    db_session.add(_make_bar(security_a.id, shared_date))
    db_session.add(_make_bar(security_b.id, shared_date))
    db_session.flush()

    results = get_daily_price_bars(db_session, security_a.id, date(2026, 1, 1), date(2026, 1, 31))

    assert len(results) == 1
    assert results[0].security_id == security_a.id


def test_get_daily_price_bars_includes_inclusive_boundaries(db_session) -> None:
    security = _make_security("AAA")
    db_session.add(security)
    db_session.flush()

    before = date(2026, 1, 4)
    start = date(2026, 1, 5)
    middle = date(2026, 1, 6)
    end = date(2026, 1, 7)
    after = date(2026, 1, 8)
    for session_date in (before, start, middle, end, after):
        db_session.add(_make_bar(security.id, session_date))
    db_session.flush()

    results = get_daily_price_bars(db_session, security.id, start, end)

    assert [bar.session_date for bar in results] == [start, middle, end]


def test_get_daily_price_bars_returns_chronological_order(db_session) -> None:
    security = _make_security("AAA")
    db_session.add(security)
    db_session.flush()

    day1, day2, day3 = date(2026, 1, 1), date(2026, 1, 2), date(2026, 1, 3)
    # Deliberately inserted out of order.
    db_session.add(_make_bar(security.id, day3))
    db_session.add(_make_bar(security.id, day1))
    db_session.add(_make_bar(security.id, day2))
    db_session.flush()

    results = get_daily_price_bars(db_session, security.id, day1, day3)

    assert [bar.session_date for bar in results] == [day1, day2, day3]


def test_get_daily_price_bars_returns_empty_sequence_for_no_matches(db_session) -> None:
    security = _make_security("AAA")
    db_session.add(security)
    db_session.flush()

    results = get_daily_price_bars(db_session, security.id, date(2026, 1, 1), date(2026, 1, 31))

    assert list(results) == []


def test_get_daily_price_bars_supports_single_day_range(db_session) -> None:
    security = _make_security("AAA")
    db_session.add(security)
    db_session.flush()

    target_date = date(2026, 1, 5)
    db_session.add(_make_bar(security.id, date(2026, 1, 4)))
    db_session.add(_make_bar(security.id, target_date))
    db_session.add(_make_bar(security.id, date(2026, 1, 6)))
    db_session.flush()

    results = get_daily_price_bars(db_session, security.id, target_date, target_date)

    assert len(results) == 1
    assert results[0].session_date == target_date


# --- get_latest_session_date ---


def test_get_latest_session_date_returns_none_for_a_security_with_no_bars(db_session) -> None:
    security = _make_security("AAA")
    db_session.add(security)
    db_session.flush()

    assert get_latest_session_date(db_session, security.id) is None


def test_get_latest_session_date_returns_the_single_bars_date(db_session) -> None:
    security = _make_security("AAA")
    db_session.add(security)
    db_session.flush()

    only_date = date(2026, 1, 5)
    db_session.add(_make_bar(security.id, only_date))
    db_session.flush()

    assert get_latest_session_date(db_session, security.id) == only_date


def test_get_latest_session_date_returns_the_maximum_of_several_bars(db_session) -> None:
    security = _make_security("AAA")
    db_session.add(security)
    db_session.flush()

    for session_date in (date(2026, 1, 5), date(2026, 1, 20), date(2026, 1, 12)):
        db_session.add(_make_bar(security.id, session_date))
    db_session.flush()

    assert get_latest_session_date(db_session, security.id) == date(2026, 1, 20)


def test_get_latest_session_date_is_independent_of_insertion_order(db_session) -> None:
    security = _make_security("AAA")
    db_session.add(security)
    db_session.flush()

    latest = date(2026, 1, 20)
    # The latest date is inserted first, not last -- the result must come
    # from MAX(session_date), never "whichever row was written last" or
    # "whichever row has the highest id".
    db_session.add(_make_bar(security.id, latest))
    db_session.add(_make_bar(security.id, date(2026, 1, 3)))
    db_session.add(_make_bar(security.id, date(2026, 1, 11)))
    db_session.flush()

    assert get_latest_session_date(db_session, security.id) == latest


def test_get_latest_session_date_does_not_cross_contaminate_between_securities(db_session) -> None:
    security_a = _make_security("AAA")
    security_b = _make_security("BBB")
    db_session.add_all([security_a, security_b])
    db_session.flush()

    db_session.add(_make_bar(security_a.id, date(2026, 1, 5)))
    db_session.add(_make_bar(security_b.id, date(2026, 2, 28)))
    db_session.flush()

    assert get_latest_session_date(db_session, security_a.id) == date(2026, 1, 5)
    assert get_latest_session_date(db_session, security_b.id) == date(2026, 2, 28)


def test_get_latest_session_date_for_an_unregistered_security_id_returns_none(db_session) -> None:
    # No Security row at all for this id -- the query still just matches
    # zero daily_price_bars rows, the same outcome as a registered
    # security with no bars yet. No foreign-key lookup is performed by
    # this function itself.
    assert get_latest_session_date(db_session, 999_999) is None


def test_get_latest_session_date_performs_no_write(db_session) -> None:
    security = _make_security("AAA")
    db_session.add(security)
    db_session.flush()

    db_session.add(_make_bar(security.id, date(2026, 1, 5)))
    db_session.flush()

    get_latest_session_date(db_session, security.id)

    # Nothing about the call itself should mark the session dirty or
    # require flushing -- confirmed by checking SQLAlchemy's own pending
    # state rather than re-reading the row back (which would pass even
    # if the call had incorrectly queued a write).
    assert not db_session.dirty
    assert not db_session.new


# --- upsert_daily_price_bar ---


def test_upsert_inserts_new_bar(db_session) -> None:
    security = _make_security("AAA")
    db_session.add(security)
    db_session.flush()

    bar = upsert_daily_price_bar(db_session, **_valid_upsert_kwargs(security.id, date(2026, 1, 5)))

    assert bar is not None
    assert bar.security_id == security.id
    assert bar.session_date == date(2026, 1, 5)
    assert bar.close == Decimal(102)


def test_upsert_insert_populates_identity_values(db_session) -> None:
    security = _make_security("AAA")
    db_session.add(security)
    db_session.flush()

    bar = upsert_daily_price_bar(db_session, **_valid_upsert_kwargs(security.id, date(2026, 1, 5)))

    assert bar is not None
    assert bar.id is not None
    assert bar.created_at is not None
    assert bar.updated_at is not None
    assert bar.created_at == bar.updated_at


def test_upsert_identical_retry_creates_no_duplicate(db_session) -> None:
    security = _make_security("AAA")
    db_session.add(security)
    db_session.flush()

    kwargs = _valid_upsert_kwargs(security.id, date(2026, 1, 5))
    upsert_daily_price_bar(db_session, **kwargs)
    upsert_daily_price_bar(db_session, **kwargs)

    results = get_daily_price_bars(db_session, security.id, date(2026, 1, 1), date(2026, 1, 31))
    assert len(results) == 1


def test_upsert_identical_retry_returns_none(db_session) -> None:
    security = _make_security("AAA")
    db_session.add(security)
    db_session.flush()

    kwargs = _valid_upsert_kwargs(security.id, date(2026, 1, 5))
    upsert_daily_price_bar(db_session, **kwargs)

    assert upsert_daily_price_bar(db_session, **kwargs) is None


def test_upsert_identical_retry_preserves_updated_at_exactly(db_session) -> None:
    security = _make_security("AAA")
    db_session.add(security)
    db_session.flush()

    kwargs = _valid_upsert_kwargs(security.id, date(2026, 1, 5))
    bar = upsert_daily_price_bar(db_session, **kwargs)
    assert bar is not None

    _backdate_updated_at(db_session, bar.id)
    db_session.expire(bar)

    assert upsert_daily_price_bar(db_session, **kwargs) is None

    db_session.refresh(bar)
    assert bar.updated_at == _HISTORICAL_TIMESTAMP


def test_upsert_correction_refreshes_updated_at_to_transaction_now(db_session) -> None:
    security = _make_security("AAA")
    db_session.add(security)
    db_session.flush()

    kwargs = _valid_upsert_kwargs(security.id, date(2026, 1, 5))
    bar = upsert_daily_price_bar(db_session, **kwargs)
    assert bar is not None

    _backdate_updated_at(db_session, bar.id)
    db_session.expire(bar)

    result = upsert_daily_price_bar(db_session, **{**kwargs, "close": Decimal(103)})
    transaction_now = db_session.execute(text("SELECT now()")).scalar_one()

    assert result is not None
    assert result.updated_at == transaction_now
    assert result.updated_at != _HISTORICAL_TIMESTAMP


@pytest.mark.parametrize(
    ("field", "new_value"),
    [
        ("open", Decimal(101)),
        ("high", Decimal(110)),
        ("low", Decimal(98)),
        ("close", Decimal(103)),
        ("volume", 2_000_000),
    ],
)
def test_upsert_correction_to_each_mutable_field_triggers_update(
    db_session, field, new_value
) -> None:
    security = _make_security("AAA")
    db_session.add(security)
    db_session.flush()

    kwargs = _valid_upsert_kwargs(security.id, date(2026, 1, 5))
    upsert_daily_price_bar(db_session, **kwargs)

    result = upsert_daily_price_bar(db_session, **{**kwargs, field: new_value})

    assert result is not None
    assert getattr(result, field) == new_value


def test_upsert_correction_preserves_id_and_created_at(db_session) -> None:
    security = _make_security("AAA")
    db_session.add(security)
    db_session.flush()

    kwargs = _valid_upsert_kwargs(security.id, date(2026, 1, 5))
    bar = upsert_daily_price_bar(db_session, **kwargs)
    original_id = bar.id
    original_created_at = bar.created_at

    result = upsert_daily_price_bar(db_session, **{**kwargs, "close": Decimal(103)})

    assert result is not None
    assert result.id == original_id
    assert result.created_at == original_created_at


def test_upsert_correction_refreshes_identity_mapped_object(db_session) -> None:
    """Proves populate_existing=True is actually doing something: without
    it, SQLAlchemy's default load behavior would leave `bar` -- already
    present in the identity map -- with its stale, pre-correction `close`
    value, silently ignoring the fresh row this second call fetched.
    """
    security = _make_security("AAA")
    db_session.add(security)
    db_session.flush()

    kwargs = _valid_upsert_kwargs(security.id, date(2026, 1, 5))
    bar = upsert_daily_price_bar(db_session, **kwargs)

    result = upsert_daily_price_bar(db_session, **{**kwargs, "close": Decimal(103)})

    assert result is bar
    assert bar.close == Decimal(103)


@pytest.mark.parametrize(
    ("overrides", "constraint_name"),
    [
        pytest.param({"close": Decimal(0)}, "ck_daily_price_bars_close_positive", id="close=0"),
        pytest.param({"low": Decimal(0)}, "ck_daily_price_bars_low_positive", id="low=0"),
        pytest.param({"volume": -1}, "ck_daily_price_bars_volume_nonnegative", id="volume=-1"),
        pytest.param(
            {"high": Decimal(95), "low": Decimal(80), "close": Decimal(90)},
            "ck_daily_price_bars_high_is_max",
            id="high<open",
        ),
    ],
)
def test_upsert_invalid_ohlcv_is_rejected(db_session, overrides, constraint_name) -> None:
    security = _make_security("AAA")
    db_session.add(security)
    db_session.flush()

    kwargs = _valid_upsert_kwargs(security.id, date(2026, 1, 5), **overrides)

    with pytest.raises(IntegrityError) as excinfo, db_session.begin_nested():
        upsert_daily_price_bar(db_session, **kwargs)

    assert _constraint_name(excinfo.value) == constraint_name


def test_upsert_caller_can_roll_back(db_session) -> None:
    security = _make_security("AAA")
    db_session.add(security)
    db_session.flush()
    security_id = security.id

    bar = upsert_daily_price_bar(db_session, **_valid_upsert_kwargs(security_id, date(2026, 1, 5)))
    assert bar is not None

    db_session.rollback()

    results = get_daily_price_bars(db_session, security_id, date(2026, 1, 1), date(2026, 1, 31))
    assert list(results) == []


def test_upsert_different_securities_same_date_remain_independent(db_session) -> None:
    security_a = _make_security("AAA")
    security_b = _make_security("BBB")
    db_session.add_all([security_a, security_b])
    db_session.flush()

    shared_date = date(2026, 1, 5)
    bar_a = upsert_daily_price_bar(
        db_session, **_valid_upsert_kwargs(security_a.id, shared_date, close=Decimal(102))
    )
    bar_b = upsert_daily_price_bar(
        db_session,
        **_valid_upsert_kwargs(
            security_b.id,
            shared_date,
            open=Decimal(195),
            high=Decimal(210),
            low=Decimal(190),
            close=Decimal(200),
        ),
    )

    assert bar_a.security_id == security_a.id
    assert bar_b.security_id == security_b.id
    assert bar_a.close == Decimal(102)
    assert bar_b.close == Decimal(200)

    upsert_daily_price_bar(
        db_session, **_valid_upsert_kwargs(security_a.id, shared_date, close=Decimal(103))
    )

    db_session.refresh(bar_b)
    assert bar_b.close == Decimal(200)


def test_upsert_statement_includes_on_conflict_do_update_with_is_distinct_from_where(
    db_session,
) -> None:
    security = _make_security("AAA")
    db_session.add(security)
    db_session.flush()

    captured_statements: list[str] = []

    def _capture(conn, cursor, statement, parameters, context, executemany) -> None:
        captured_statements.append(statement)

    connection = db_session.connection()
    event.listen(connection, "before_cursor_execute", _capture)
    try:
        upsert_daily_price_bar(db_session, **_valid_upsert_kwargs(security.id, date(2026, 1, 5)))
    finally:
        event.remove(connection, "before_cursor_execute", _capture)

    upsert_sql = next(sql for sql in captured_statements if "INSERT INTO daily_price_bars" in sql)
    assert "ON CONFLICT" in upsert_sql
    assert "DO UPDATE SET" in upsert_sql
    assert "IS DISTINCT FROM" in upsert_sql
    assert "RETURNING" in upsert_sql
