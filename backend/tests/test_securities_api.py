"""FastAPI integration tests for the read-only /api/v1/securities routes.

Uses the existing `db_session` fixture (real PostgreSQL, one outer
transaction + savepoints, always rolled back -- see conftest.py) and
overrides `get_db_session` so every request made through the `client`
fixture runs inside that exact same isolated transaction. This is what
makes it structurally impossible for any test here to reach the real
development database: the override replaces FastAPI's real dependency
entirely, it doesn't just point it at a different connection string.

The override itself is a bare `yield db_session` with no `session_scope`
wrapping and no `.close()` call -- `db_session` owns its own lifecycle
(opened and rolled back by the fixture, once, at test teardown). Wrapping
it in another context manager here would risk closing it after the first
request in a test that makes several.
"""

from datetime import date
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient

from app.dependencies import get_db_session
from app.main import app
from app.models import DailyPriceBar, Security
from app.repositories.daily_price_bar_repository import get_daily_price_bars
from app.repositories.security_repository import list_securities


def _make_bar(security_id: int, session_date: date, **overrides: object) -> DailyPriceBar:
    defaults = {
        "security_id": security_id,
        "session_date": session_date,
        "open": Decimal("100.0000"),
        "high": Decimal("105.0000"),
        "low": Decimal("99.0000"),
        "close": Decimal("102.0000"),
        "volume": 1_000_000,
        "data_provider": "alpaca",
        "feed": "iex",
    }
    defaults.update(overrides)
    return DailyPriceBar(**defaults)


@pytest.fixture
def client(db_session):
    def _override_get_db_session():
        yield db_session

    app.dependency_overrides[get_db_session] = _override_get_db_session
    try:
        with TestClient(app) as test_client:
            yield test_client
    finally:
        app.dependency_overrides.clear()


@pytest.fixture
def client_allowing_server_errors(db_session):
    def _override_get_db_session():
        yield db_session

    app.dependency_overrides[get_db_session] = _override_get_db_session
    try:
        with TestClient(app, raise_server_exceptions=False) as test_client:
            yield test_client
    finally:
        app.dependency_overrides.clear()


# --- /health unaffected ---


def test_health_still_works(client) -> None:
    response = client.get("/health")

    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


# --- GET /api/v1/securities ---


def test_list_securities_empty(client) -> None:
    response = client.get("/api/v1/securities")

    assert response.status_code == 200
    assert response.json() == {"securities": []}


def test_list_securities_multiple_in_alphabetical_order(client, db_session) -> None:
    db_session.add_all(
        [
            Security(symbol="MSFT", name="Microsoft Corp.", exchange="NASDAQ"),
            Security(symbol="AAPL", name="Apple Inc.", exchange="NASDAQ"),
        ]
    )
    db_session.flush()

    response = client.get("/api/v1/securities")

    assert response.status_code == 200
    symbols = [security["symbol"] for security in response.json()["securities"]]
    assert symbols == ["AAPL", "MSFT"]


# --- GET /api/v1/securities/{symbol} ---


def test_get_security_existing(client, db_session) -> None:
    security = Security(symbol="AAPL", name="Apple Inc.", exchange="NASDAQ")
    db_session.add(security)
    db_session.flush()

    response = client.get("/api/v1/securities/AAPL")

    assert response.status_code == 200
    body = response.json()
    assert body == {
        "id": security.id,
        "symbol": "AAPL",
        "name": "Apple Inc.",
        "exchange": "NASDAQ",
        "is_active": True,
    }


def test_get_security_unknown_returns_404(client) -> None:
    response = client.get("/api/v1/securities/ZZZZ")

    assert response.status_code == 404


def test_get_security_exact_match_is_case_sensitive(client, db_session) -> None:
    db_session.add(Security(symbol="AAPL", name="Apple Inc.", exchange="NASDAQ"))
    db_session.flush()

    assert client.get("/api/v1/securities/AAPL").status_code == 200
    assert client.get("/api/v1/securities/aapl").status_code == 404


# --- GET /api/v1/securities/{symbol}/daily-bars ---


def test_daily_bars_valid_history(client, db_session) -> None:
    security = Security(symbol="AAPL", name="Apple Inc.", exchange="NASDAQ")
    db_session.add(security)
    db_session.flush()
    db_session.add(_make_bar(security.id, date(2026, 1, 5)))
    db_session.flush()

    response = client.get(
        "/api/v1/securities/AAPL/daily-bars", params={"start": "2026-01-01", "end": "2026-01-31"}
    )

    assert response.status_code == 200
    body = response.json()
    assert body["symbol"] == "AAPL"
    assert body["security_id"] == security.id
    assert body["start"] == "2026-01-01"
    assert body["end"] == "2026-01-31"
    assert len(body["bars"]) == 1


def test_daily_bars_unknown_security_returns_404(client) -> None:
    response = client.get(
        "/api/v1/securities/ZZZZ/daily-bars", params={"start": "2026-01-01", "end": "2026-01-31"}
    )

    assert response.status_code == 404


def test_daily_bars_inclusive_date_boundaries(client, db_session) -> None:
    security = Security(symbol="AAPL", name="Apple Inc.", exchange="NASDAQ")
    db_session.add(security)
    db_session.flush()
    for session_date in (
        date(2026, 1, 4),
        date(2026, 1, 5),
        date(2026, 1, 6),
        date(2026, 1, 7),
        date(2026, 1, 8),
    ):
        db_session.add(_make_bar(security.id, session_date))
    db_session.flush()

    response = client.get(
        "/api/v1/securities/AAPL/daily-bars", params={"start": "2026-01-05", "end": "2026-01-07"}
    )

    dates = [bar["session_date"] for bar in response.json()["bars"]]
    assert dates == ["2026-01-05", "2026-01-06", "2026-01-07"]


def test_daily_bars_ascending_chronological_order(client, db_session) -> None:
    security = Security(symbol="AAPL", name="Apple Inc.", exchange="NASDAQ")
    db_session.add(security)
    db_session.flush()
    # Deliberately inserted out of order.
    db_session.add(_make_bar(security.id, date(2026, 1, 7)))
    db_session.add(_make_bar(security.id, date(2026, 1, 5)))
    db_session.add(_make_bar(security.id, date(2026, 1, 6)))
    db_session.flush()

    response = client.get(
        "/api/v1/securities/AAPL/daily-bars", params={"start": "2026-01-01", "end": "2026-01-31"}
    )

    dates = [bar["session_date"] for bar in response.json()["bars"]]
    assert dates == ["2026-01-05", "2026-01-06", "2026-01-07"]


def test_daily_bars_empty_range_returns_empty_list(client, db_session) -> None:
    security = Security(symbol="AAPL", name="Apple Inc.", exchange="NASDAQ")
    db_session.add(security)
    db_session.flush()

    response = client.get(
        "/api/v1/securities/AAPL/daily-bars", params={"start": "2026-01-01", "end": "2026-01-31"}
    )

    assert response.status_code == 200
    assert response.json()["bars"] == []


def test_daily_bars_invalid_date_format_returns_422(client, db_session) -> None:
    db_session.add(Security(symbol="AAPL", name="Apple Inc.", exchange="NASDAQ"))
    db_session.flush()

    response = client.get(
        "/api/v1/securities/AAPL/daily-bars", params={"start": "not-a-date", "end": "2026-01-31"}
    )

    assert response.status_code == 422


def test_daily_bars_missing_date_param_returns_422(client, db_session) -> None:
    db_session.add(Security(symbol="AAPL", name="Apple Inc.", exchange="NASDAQ"))
    db_session.flush()

    response = client.get("/api/v1/securities/AAPL/daily-bars", params={"start": "2026-01-01"})

    assert response.status_code == 422


def test_daily_bars_reversed_range_returns_422(client, db_session) -> None:
    db_session.add(Security(symbol="AAPL", name="Apple Inc.", exchange="NASDAQ"))
    db_session.flush()

    response = client.get(
        "/api/v1/securities/AAPL/daily-bars", params={"start": "2026-01-31", "end": "2026-01-01"}
    )

    assert response.status_code == 422


def test_daily_bars_decimal_prices_serialize_as_exact_json_strings(client, db_session) -> None:
    """Inspects the raw response text, never casting a price to float --
    that would hide exactly the precision bug this assertion exists to
    catch (e.g. a value that happens to survive a float round-trip by
    coincidence while a less forgiving one wouldn't).

    Input values are given at NUMERIC(12,4)'s full scale deliberately: a
    value inserted with fewer decimal places (e.g. Decimal("19.99")) is
    legitimately returned by PostgreSQL padded to the column's declared
    scale once round-tripped through a real INSERT (verified directly --
    it comes back as "19.9900", not "19.99"). That's correct, expected
    behavior for NUMERIC(12,4), not a bug -- the point of this test is
    exactness at whatever the true stored scale is, not reproducing
    exactly what was typed into Python before the round trip.
    """
    security = Security(symbol="AAPL", name="Apple Inc.", exchange="NASDAQ")
    db_session.add(security)
    db_session.flush()
    db_session.add(
        _make_bar(
            security.id,
            date(2026, 1, 5),
            open=Decimal("19.9900"),
            high=Decimal("178.0800"),
            low=Decimal("0.0001"),
            close=Decimal("100.5000"),
        )
    )
    db_session.flush()

    response = client.get(
        "/api/v1/securities/AAPL/daily-bars", params={"start": "2026-01-01", "end": "2026-01-31"}
    )

    assert response.status_code == 200
    body_text = response.text
    assert '"open":"19.9900"' in body_text
    assert '"high":"178.0800"' in body_text
    assert '"low":"0.0001"' in body_text
    assert '"close":"100.5000"' in body_text

    bar = response.json()["bars"][0]
    assert isinstance(bar["open"], str)
    assert bar["open"] == "19.9900"


def test_daily_bars_includes_provider_and_feed_provenance(client, db_session) -> None:
    security = Security(symbol="AAPL", name="Apple Inc.", exchange="NASDAQ")
    db_session.add(security)
    db_session.flush()
    db_session.add(_make_bar(security.id, date(2026, 1, 5)))
    db_session.flush()

    response = client.get(
        "/api/v1/securities/AAPL/daily-bars", params={"start": "2026-01-01", "end": "2026-01-31"}
    )

    bar = response.json()["bars"][0]
    assert bar["data_provider"] == "alpaca"
    assert bar["feed"] == "iex"


# --- write safety and error propagation ---


def test_get_requests_make_no_database_writes(client, db_session) -> None:
    security = Security(symbol="AAPL", name="Apple Inc.", exchange="NASDAQ")
    db_session.add(security)
    db_session.flush()
    db_session.add(_make_bar(security.id, date(2026, 1, 5)))
    db_session.flush()

    before_securities = len(list_securities(db_session))
    before_bars = len(
        get_daily_price_bars(db_session, security.id, date(2026, 1, 1), date(2026, 1, 31))
    )

    client.get("/api/v1/securities")
    client.get("/api/v1/securities/AAPL")
    client.get(
        "/api/v1/securities/AAPL/daily-bars", params={"start": "2026-01-01", "end": "2026-01-31"}
    )

    after_securities = len(list_securities(db_session))
    after_bars = len(
        get_daily_price_bars(db_session, security.id, date(2026, 1, 1), date(2026, 1, 31))
    )

    assert after_securities == before_securities
    assert after_bars == before_bars


def test_unexpected_repository_error_produces_500_not_200(
    monkeypatch, client_allowing_server_errors
) -> None:
    def _simulated_failure(_session):
        raise RuntimeError("simulated database failure")

    monkeypatch.setattr("app.routes.securities.list_securities", _simulated_failure)

    response = client_allowing_server_errors.get("/api/v1/securities")

    assert response.status_code == 500
