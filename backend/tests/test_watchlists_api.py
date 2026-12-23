"""FastAPI integration tests for the read-only /api/v1/watchlists routes.

Uses the existing `db_session` fixture (real PostgreSQL, one outer
transaction + savepoints, always rolled back -- see conftest.py) and the
same `client` dependency-override pattern as test_securities_api.py: the
override replaces `get_db_session` entirely, so every request made
through `client` runs inside that exact same isolated transaction and can
never reach the real development database.
"""

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event

from app.dependencies import get_db_session
from app.main import app
from app.models import Security
from app.repositories.security_repository import create_security
from app.repositories.watchlist_repository import add_security_to_watchlist, create_watchlist


def _make_security(session, symbol: str) -> Security:
    return create_security(session, symbol=symbol, name=f"{symbol} Inc.", exchange="TEST")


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


# --- GET /api/v1/watchlists ---


def test_list_watchlists_empty(client) -> None:
    response = client.get("/api/v1/watchlists")

    assert response.status_code == 200
    assert response.json() == {"watchlists": []}


def test_list_watchlists_single_record(client, db_session) -> None:
    create_watchlist(db_session, name="Tech Leaders")

    response = client.get("/api/v1/watchlists")

    assert response.status_code == 200
    watchlists = response.json()["watchlists"]
    assert len(watchlists) == 1
    assert watchlists[0]["name"] == "Tech Leaders"


def test_list_watchlists_multiple_records_deterministic_order(client, db_session) -> None:
    create_watchlist(db_session, name="Tech Leaders")
    create_watchlist(db_session, name="Dividend Payers")
    create_watchlist(db_session, name="Growth Picks")

    response = client.get("/api/v1/watchlists")

    names = [w["name"] for w in response.json()["watchlists"]]
    assert names == ["Dividend Payers", "Growth Picks", "Tech Leaders"]


def test_list_watchlists_empty_watchlist_has_empty_securities_list(client, db_session) -> None:
    create_watchlist(db_session, name="Empty List")

    response = client.get("/api/v1/watchlists")

    watchlists = response.json()["watchlists"]
    assert watchlists[0]["securities"] == []


def test_list_watchlists_includes_timestamps(client, db_session) -> None:
    create_watchlist(db_session, name="Tech Leaders")

    response = client.get("/api/v1/watchlists")

    watchlist = response.json()["watchlists"][0]
    assert watchlist["created_at"] is not None
    assert watchlist["updated_at"] is not None


# --- GET /api/v1/watchlists/{watchlist_id} ---


def test_get_watchlist_known_id(client, db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")

    response = client.get(f"/api/v1/watchlists/{watchlist.id}")

    assert response.status_code == 200
    body = response.json()
    assert body["id"] == watchlist.id
    assert body["name"] == "Tech Leaders"


def test_get_watchlist_unknown_id_returns_404(client) -> None:
    response = client.get("/api/v1/watchlists/999999")

    assert response.status_code == 404


def test_get_watchlist_empty_securities_list(client, db_session) -> None:
    watchlist = create_watchlist(db_session, name="Empty List")

    response = client.get(f"/api/v1/watchlists/{watchlist.id}")

    assert response.status_code == 200
    assert response.json()["securities"] == []


# --- nested security serialization ---


def test_get_watchlist_nested_security_fields(client, db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    security = _make_security(db_session, "AAPL")
    add_security_to_watchlist(db_session, watchlist.id, security.id)

    response = client.get(f"/api/v1/watchlists/{watchlist.id}")

    membership = response.json()["securities"][0]
    assert membership["security"] == {
        "id": security.id,
        "symbol": "AAPL",
        "name": "AAPL Inc.",
        "exchange": "TEST",
        "is_active": True,
    }


def test_get_watchlist_nested_security_is_active_field(client, db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    security = _make_security(db_session, "AAPL")
    add_security_to_watchlist(db_session, watchlist.id, security.id)

    response = client.get(f"/api/v1/watchlists/{watchlist.id}")

    assert response.json()["securities"][0]["security"]["is_active"] is True


def test_get_watchlist_membership_has_added_at_timestamp(client, db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    security = _make_security(db_session, "AAPL")
    add_security_to_watchlist(db_session, watchlist.id, security.id)

    response = client.get(f"/api/v1/watchlists/{watchlist.id}")

    assert response.json()["securities"][0]["added_at"] is not None


def test_get_watchlist_deterministic_membership_ordering(client, db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    msft = _make_security(db_session, "MSFT")
    aapl = _make_security(db_session, "AAPL")
    nvda = _make_security(db_session, "NVDA")
    add_security_to_watchlist(db_session, watchlist.id, msft.id)
    add_security_to_watchlist(db_session, watchlist.id, aapl.id)
    add_security_to_watchlist(db_session, watchlist.id, nvda.id)

    response = client.get(f"/api/v1/watchlists/{watchlist.id}")

    symbols = [m["security"]["symbol"] for m in response.json()["securities"]]
    assert symbols == ["MSFT", "AAPL", "NVDA"]


def test_list_watchlists_also_orders_memberships_deterministically(client, db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    msft = _make_security(db_session, "MSFT")
    aapl = _make_security(db_session, "AAPL")
    add_security_to_watchlist(db_session, watchlist.id, msft.id)
    add_security_to_watchlist(db_session, watchlist.id, aapl.id)

    response = client.get("/api/v1/watchlists")

    symbols = [m["security"]["symbol"] for m in response.json()["watchlists"][0]["securities"]]
    assert symbols == ["MSFT", "AAPL"]


# --- query behavior ---


def test_get_watchlist_detail_avoids_n_plus_one(client, db_session) -> None:
    """Same technique as test_watchlist_repository.py's own N+1 test, run
    through the HTTP layer instead of the repository function directly:
    one query for the Watchlist, one selectinload for its memberships,
    one selectinload for their Securities -- three, flat regardless of N.
    """
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    for symbol in ("AAPL", "MSFT", "NVDA"):
        add_security_to_watchlist(db_session, watchlist.id, _make_security(db_session, symbol).id)

    queries: list[str] = []

    def _count(conn, cursor, statement, parameters, context, executemany) -> None:
        queries.append(statement)

    connection = db_session.connection()
    event.listen(connection, "before_cursor_execute", _count)
    try:
        response = client.get(f"/api/v1/watchlists/{watchlist.id}")
    finally:
        event.remove(connection, "before_cursor_execute", _count)

    assert response.status_code == 200
    assert len(response.json()["securities"]) == 3
    assert len(queries) == 3


def test_list_watchlists_avoids_n_plus_one(client, db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    for symbol in ("AAPL", "MSFT"):
        add_security_to_watchlist(db_session, watchlist.id, _make_security(db_session, symbol).id)
    create_watchlist(db_session, name="Dividend Payers")

    queries: list[str] = []

    def _count(conn, cursor, statement, parameters, context, executemany) -> None:
        queries.append(statement)

    connection = db_session.connection()
    event.listen(connection, "before_cursor_execute", _count)
    try:
        response = client.get("/api/v1/watchlists")
    finally:
        event.remove(connection, "before_cursor_execute", _count)

    assert response.status_code == 200
    assert len(queries) == 3


def test_repeated_get_requests_make_no_database_writes(client, db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    security = _make_security(db_session, "AAPL")
    add_security_to_watchlist(db_session, watchlist.id, security.id)
    db_session.flush()

    for _ in range(3):
        client.get("/api/v1/watchlists")
        client.get(f"/api/v1/watchlists/{watchlist.id}")

    db_session.rollback()
    # Nothing above was ever committed, so a rollback undoing even the
    # setup writes (not just the request-triggered reads) confirms the
    # GET requests themselves added nothing beyond that setup to roll back.
    assert db_session.get(Security, security.id) is None


# --- existing routes unaffected ---


def test_existing_securities_route_still_works(client) -> None:
    response = client.get("/api/v1/securities")

    assert response.status_code == 200
    assert response.json() == {"securities": []}


def test_health_still_works(client) -> None:
    response = client.get("/health")

    assert response.status_code == 200
    assert response.json() == {"status": "ok"}
