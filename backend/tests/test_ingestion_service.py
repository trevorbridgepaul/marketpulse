"""PostgreSQL integration tests for ingest_daily_bars.

Uses the existing `db_session` fixture (see test_database_constraints.py
for that fixture's own isolation guarantees) -- no new session or
transaction infrastructure is introduced here. The provider is always a
plain in-process fake implementing `DailyBarSource`; no httpx, no
MockTransport, and no real Alpaca request happens anywhere in this file.
"""

import dataclasses
from datetime import UTC, date, datetime
from decimal import Decimal

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from app.market_data.daily_bar import DailyBarValidationError
from app.models import Security
from app.providers.alpaca_client import AlpacaDailyBar, AlpacaRequestError
from app.repositories.daily_price_bar_repository import get_daily_price_bars
from app.services.ingestion_service import IngestionResult, ingest_daily_bars

_HISTORICAL_TIMESTAMP = datetime(2000, 1, 1, tzinfo=UTC)


def _make_security(symbol: str) -> Security:
    return Security(symbol=symbol, name=f"{symbol} Inc.", exchange="TEST")


def _alpaca_bar(session_date: date, **overrides: object) -> AlpacaDailyBar:
    """A valid daily bar for `session_date`. January dates keep every bar
    unambiguously in EST (UTC-5), which is why `timestamp` is always
    5:00 UTC here -- New York midnight for that date, with no DST concern.
    """
    defaults: dict = {
        "timestamp": datetime(
            session_date.year, session_date.month, session_date.day, 5, 0, 0, tzinfo=UTC
        ),
        "open": Decimal("100.0000"),
        "high": Decimal("105.0000"),
        "low": Decimal("99.0000"),
        "close": Decimal("102.0000"),
        "volume": 1_000_000,
    }
    defaults.update(overrides)
    return AlpacaDailyBar(**defaults)


def _backdate_updated_at(session, bar_id: int) -> None:
    """Duplicated from test_daily_price_bar_repository.py's helper of the
    same name -- see that file's note on why this isn't yet shared.
    """
    session.execute(
        text("UPDATE daily_price_bars SET updated_at = :ts WHERE id = :bar_id"),
        {"ts": _HISTORICAL_TIMESTAMP, "bar_id": bar_id},
    )


class _FakeDailyBarSource:
    """A plain in-process stand-in for AlpacaBarsClient -- satisfies
    DailyBarSource structurally, with no HTTP involved at all."""

    def __init__(
        self, *, bars: list[AlpacaDailyBar] | None = None, error: Exception | None = None
    ) -> None:
        self._bars = bars if bars is not None else []
        self._error = error
        self.calls: list[tuple[str, date, date]] = []

    def get_daily_bars(self, symbol: str, start: date, end: date) -> list[AlpacaDailyBar]:
        self.calls.append((symbol, start, end))
        if self._error is not None:
            raise self._error
        return self._bars


# --- successful ingestion ---


def test_ingest_daily_bars_persists_multiple_bars(db_session) -> None:
    security = _make_security("AAPL")
    db_session.add(security)
    db_session.flush()

    bars = [
        _alpaca_bar(date(2026, 1, 5)),
        _alpaca_bar(date(2026, 1, 6)),
        _alpaca_bar(date(2026, 1, 7)),
    ]
    fake = _FakeDailyBarSource(bars=bars)

    result = ingest_daily_bars(
        db_session,
        fake,
        security_id=security.id,
        symbol="AAPL",
        start=date(2026, 1, 1),
        end=date(2026, 1, 31),
    )

    assert result == IngestionResult(
        symbol="AAPL",
        security_id=security.id,
        start=date(2026, 1, 1),
        end=date(2026, 1, 31),
        bars_fetched=3,
        bars_written=3,
        bars_unchanged=0,
    )
    persisted = get_daily_price_bars(db_session, security.id, date(2026, 1, 1), date(2026, 1, 31))
    assert [bar.session_date for bar in persisted] == [
        date(2026, 1, 5),
        date(2026, 1, 6),
        date(2026, 1, 7),
    ]


def test_ingest_daily_bars_associates_correct_security(db_session) -> None:
    security_a = _make_security("AAA")
    security_b = _make_security("BBB")
    db_session.add_all([security_a, security_b])
    db_session.flush()

    fake = _FakeDailyBarSource(bars=[_alpaca_bar(date(2026, 1, 5))])

    ingest_daily_bars(
        db_session,
        fake,
        security_id=security_a.id,
        symbol="AAA",
        start=date(2026, 1, 1),
        end=date(2026, 1, 31),
    )

    bars_for_a = get_daily_price_bars(
        db_session, security_a.id, date(2026, 1, 1), date(2026, 1, 31)
    )
    bars_for_b = get_daily_price_bars(
        db_session, security_b.id, date(2026, 1, 1), date(2026, 1, 31)
    )

    assert len(bars_for_a) == 1
    assert bars_for_a[0].security_id == security_a.id
    assert bars_for_b == []


def test_ingest_daily_bars_empty_history_is_not_an_error(db_session) -> None:
    security = _make_security("AAPL")
    db_session.add(security)
    db_session.flush()

    fake = _FakeDailyBarSource(bars=[])

    result = ingest_daily_bars(
        db_session,
        fake,
        security_id=security.id,
        symbol="AAPL",
        start=date(2026, 1, 1),
        end=date(2026, 1, 31),
    )

    assert result.bars_fetched == 0
    assert result.bars_written == 0
    assert result.bars_unchanged == 0
    assert get_daily_price_bars(db_session, security.id, date(2026, 1, 1), date(2026, 1, 31)) == []


def test_ingest_daily_bars_repeated_ingestion_is_idempotent(db_session) -> None:
    security = _make_security("AAPL")
    db_session.add(security)
    db_session.flush()

    bars = [_alpaca_bar(date(2026, 1, 5)), _alpaca_bar(date(2026, 1, 6))]
    fake = _FakeDailyBarSource(bars=bars)
    kwargs = {
        "security_id": security.id,
        "symbol": "AAPL",
        "start": date(2026, 1, 1),
        "end": date(2026, 1, 31),
    }

    first = ingest_daily_bars(db_session, fake, **kwargs)
    assert first.bars_written == 2
    assert first.bars_unchanged == 0

    second = ingest_daily_bars(db_session, fake, **kwargs)
    assert second.bars_written == 0
    assert second.bars_unchanged == 2

    persisted = get_daily_price_bars(db_session, security.id, date(2026, 1, 1), date(2026, 1, 31))
    assert len(persisted) == 2


def test_ingest_daily_bars_correction_updates_existing_bar(db_session) -> None:
    security = _make_security("AAPL")
    db_session.add(security)
    db_session.flush()
    kwargs = {
        "security_id": security.id,
        "symbol": "AAPL",
        "start": date(2026, 1, 1),
        "end": date(2026, 1, 31),
    }

    original = _FakeDailyBarSource(bars=[_alpaca_bar(date(2026, 1, 5), close=Decimal("100.0000"))])
    first = ingest_daily_bars(db_session, original, **kwargs)
    assert first.bars_written == 1

    [persisted_bar] = get_daily_price_bars(
        db_session, security.id, date(2026, 1, 1), date(2026, 1, 31)
    )
    _backdate_updated_at(db_session, persisted_bar.id)
    db_session.expire(persisted_bar)

    corrected = _FakeDailyBarSource(bars=[_alpaca_bar(date(2026, 1, 5), close=Decimal("103.0000"))])
    second = ingest_daily_bars(db_session, corrected, **kwargs)

    assert second.bars_written == 1
    assert second.bars_unchanged == 0

    db_session.refresh(persisted_bar)
    assert persisted_bar.close == Decimal("103.0000")
    assert persisted_bar.updated_at != _HISTORICAL_TIMESTAMP


# --- failures before any database work ---


def test_ingest_daily_bars_provider_failure_propagates_before_database_work(db_session) -> None:
    security = _make_security("AAPL")
    db_session.add(security)
    db_session.flush()

    fake = _FakeDailyBarSource(error=AlpacaRequestError("simulated provider failure"))

    with pytest.raises(AlpacaRequestError):
        ingest_daily_bars(
            db_session,
            fake,
            security_id=security.id,
            symbol="AAPL",
            start=date(2026, 1, 1),
            end=date(2026, 1, 31),
        )

    assert get_daily_price_bars(db_session, security.id, date(2026, 1, 1), date(2026, 1, 31)) == []


def test_ingest_daily_bars_invalid_data_mid_batch_writes_nothing(db_session) -> None:
    security = _make_security("AAPL")
    db_session.add(security)
    db_session.flush()

    bars = [
        _alpaca_bar(date(2026, 1, 5)),
        _alpaca_bar(date(2026, 1, 6), open=Decimal("-1.0000")),
        _alpaca_bar(date(2026, 1, 7)),
    ]
    fake = _FakeDailyBarSource(bars=bars)

    with pytest.raises(DailyBarValidationError):
        ingest_daily_bars(
            db_session,
            fake,
            security_id=security.id,
            symbol="AAPL",
            start=date(2026, 1, 1),
            end=date(2026, 1, 31),
        )

    assert get_daily_price_bars(db_session, security.id, date(2026, 1, 1), date(2026, 1, 31)) == []


# --- security identity verification ---


def test_ingest_daily_bars_missing_security_id_is_rejected(db_session) -> None:
    fake = _FakeDailyBarSource(bars=[_alpaca_bar(date(2026, 1, 5))])

    with pytest.raises(ValueError, match="No Security"):
        ingest_daily_bars(
            db_session,
            fake,
            security_id=999_999_999,
            symbol="AAPL",
            start=date(2026, 1, 1),
            end=date(2026, 1, 31),
        )


def test_ingest_daily_bars_mismatched_symbol_is_rejected(db_session) -> None:
    security = _make_security("AAPL")
    db_session.add(security)
    db_session.flush()

    fake = _FakeDailyBarSource(bars=[_alpaca_bar(date(2026, 1, 5))])

    with pytest.raises(ValueError, match="symbol"):
        ingest_daily_bars(
            db_session,
            fake,
            security_id=security.id,
            symbol="MSFT",
            start=date(2026, 1, 1),
            end=date(2026, 1, 31),
        )

    assert get_daily_price_bars(db_session, security.id, date(2026, 1, 1), date(2026, 1, 31)) == []


# --- database-level failure and rollback ---
#
# Decision 1's identity verification plus transform_daily_bar's own
# validation (see market_data/daily_bar.py) together close off every
# input that reaches this service's write loop and could still violate a
# real PostgreSQL constraint -- there is no longer a realistic way to
# trigger a genuine IntegrityError through the full, valid pipeline alone.
# These two tests instead verify the actual contract that matters: if the
# repository call *does* raise (for whatever reason), the service neither
# catches nor swallows it, via `monkeypatch` -- a standard pytest fixture,
# not new test infrastructure.


def test_ingest_daily_bars_database_constraint_failure(db_session, monkeypatch) -> None:
    security = _make_security("AAPL")
    db_session.add(security)
    db_session.flush()

    fake = _FakeDailyBarSource(bars=[_alpaca_bar(date(2026, 1, 5))])

    def _raise_integrity_error(*args, **kwargs):
        raise IntegrityError("simulated constraint violation", {}, Exception("simulated"))

    monkeypatch.setattr(
        "app.services.ingestion_service.upsert_daily_price_bar", _raise_integrity_error
    )

    with pytest.raises(IntegrityError), db_session.begin_nested():
        ingest_daily_bars(
            db_session,
            fake,
            security_id=security.id,
            symbol="AAPL",
            start=date(2026, 1, 1),
            end=date(2026, 1, 31),
        )


def test_ingest_daily_bars_caller_controlled_rollback(db_session) -> None:
    security = _make_security("AAPL")
    db_session.add(security)
    db_session.flush()
    security_id = security.id

    fake = _FakeDailyBarSource(bars=[_alpaca_bar(date(2026, 1, 5))])

    result = ingest_daily_bars(
        db_session,
        fake,
        security_id=security_id,
        symbol="AAPL",
        start=date(2026, 1, 1),
        end=date(2026, 1, 31),
    )
    assert result.bars_written == 1

    db_session.rollback()

    assert get_daily_price_bars(db_session, security_id, date(2026, 1, 1), date(2026, 1, 31)) == []


def test_ingest_daily_bars_rollback_after_partial_success_undoes_earlier_write(
    db_session, monkeypatch
) -> None:
    from app.repositories.daily_price_bar_repository import upsert_daily_price_bar as real_upsert

    security = _make_security("AAPL")
    db_session.add(security)
    db_session.flush()
    security_id = security.id

    call_count = {"n": 0}

    def _flaky_upsert(*args, **kwargs):
        call_count["n"] += 1
        if call_count["n"] == 1:
            return real_upsert(*args, **kwargs)
        raise IntegrityError("simulated constraint violation", {}, Exception("simulated"))

    monkeypatch.setattr("app.services.ingestion_service.upsert_daily_price_bar", _flaky_upsert)

    bars = [_alpaca_bar(date(2026, 1, 5)), _alpaca_bar(date(2026, 1, 6))]
    fake = _FakeDailyBarSource(bars=bars)

    with pytest.raises(IntegrityError), db_session.begin_nested():
        ingest_daily_bars(
            db_session,
            fake,
            security_id=security_id,
            symbol="AAPL",
            start=date(2026, 1, 1),
            end=date(2026, 1, 31),
        )

    # The first bar's upsert genuinely executed against the database before
    # the second call raised -- this proves the SAVEPOINT rollback above
    # undid that earlier write too, not just the failing call's own effect.
    assert get_daily_price_bars(db_session, security_id, date(2026, 1, 1), date(2026, 1, 31)) == []


# --- result contract ---


def test_ingestion_result_does_not_distinguish_inserted_from_updated() -> None:
    result_fields = {field.name for field in dataclasses.fields(IngestionResult)}

    assert result_fields == {
        "symbol",
        "security_id",
        "start",
        "end",
        "bars_fetched",
        "bars_written",
        "bars_unchanged",
    }
