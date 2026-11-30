"""PostgreSQL integration tests for get_daily_price_bars.

Uses the existing `db_session` fixture (see test_database_constraints.py
for that fixture's own isolation guarantees) -- no new session or
transaction infrastructure is introduced here.
"""

from datetime import date
from decimal import Decimal

from app.models import DailyPriceBar, Security
from app.repositories.daily_price_bar_repository import get_daily_price_bars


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
