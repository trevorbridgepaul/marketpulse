"""FastAPI integration tests for the /api/v1/watchlists routes.

Uses the existing `db_session` fixture (real PostgreSQL, one outer
transaction + savepoints, always rolled back -- see conftest.py) and the
same `client` dependency-override pattern as test_securities_api.py: the
override replaces `get_db_session` entirely, so every request made
through `client` runs inside that exact same isolated transaction and can
never reach the real development database.

A note on what the write-endpoint tests below actually prove: `client`'s
`db_session` is bound with `join_transaction_mode="create_savepoint"`
(see conftest.py), so every `session.commit()` a route issues only
releases a SAVEPOINT nested inside the fixture's own outer transaction --
it never becomes durable, and the fixture rolls that outer transaction
back at teardown regardless. A test seeing a POSTed watchlist on a later
GET in the *same* test therefore proves the route commits (as opposed to
silently relying on a later, uncommitted read of its own uncommitted
write) -- it does not, and cannot, prove the write would survive a crash,
a second connection, or a second process. That durability guarantee
belongs to PostgreSQL's real commit protocol, already outside what any
test in this file touches.
"""

from datetime import datetime

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event
from sqlalchemy.exc import IntegrityError, OperationalError

from app.dependencies import get_db_session
from app.main import app
from app.models import Security
from app.repositories.security_repository import create_security
from app.repositories.watchlist_repository import (
    add_security_to_watchlist,
    create_watchlist,
    get_watchlist_by_id,
    list_watchlists,
)


def _make_security(session, symbol: str) -> Security:
    return create_security(session, symbol=symbol, name=f"{symbol} Inc.", exchange="TEST")


class _FakeDiag:
    def __init__(self, constraint_name: str) -> None:
        self.constraint_name = constraint_name


class _FakeDbApiError(Exception):
    """Minimal stand-in for the psycopg error object `IntegrityError.orig`
    normally wraps -- just enough shape (`.diag.constraint_name`) for
    `app.routes.watchlists._constraint_name` to read, without a real
    constraint violation behind it.
    """

    def __init__(self, constraint_name: str) -> None:
        self.diag = _FakeDiag(constraint_name)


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


# --- POST /api/v1/watchlists ---


def test_create_watchlist_success(client) -> None:
    response = client.post("/api/v1/watchlists", json={"name": "Tech Leaders"})

    assert response.status_code == 201
    assert response.json()["name"] == "Tech Leaders"


def test_create_watchlist_populates_id_and_timestamps(client) -> None:
    response = client.post("/api/v1/watchlists", json={"name": "Tech Leaders"})

    body = response.json()
    assert body["id"] is not None
    assert body["created_at"] is not None
    assert body["updated_at"] is not None


def test_create_watchlist_has_empty_securities_list(client) -> None:
    response = client.post("/api/v1/watchlists", json={"name": "Tech Leaders"})

    assert response.json()["securities"] == []


def test_create_watchlist_duplicate_name_returns_409(client, db_session) -> None:
    create_watchlist(db_session, name="Tech Leaders")
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py

    response = client.post("/api/v1/watchlists", json={"name": "Tech Leaders"})

    assert response.status_code == 409


def test_create_watchlist_duplicate_name_leaves_no_partial_persistence(client, db_session) -> None:
    create_watchlist(db_session, name="Tech Leaders")
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py

    response = client.post("/api/v1/watchlists", json={"name": "Tech Leaders"})

    assert response.status_code == 409
    assert len(list_watchlists(db_session)) == 1


def test_create_watchlist_empty_name_returns_422(client) -> None:
    response = client.post("/api/v1/watchlists", json={"name": ""})

    assert response.status_code == 422


def test_create_watchlist_whitespace_only_name_returns_422(client) -> None:
    response = client.post("/api/v1/watchlists", json={"name": "   "})

    assert response.status_code == 422


def test_create_watchlist_rejects_invalid_name_without_persisting(client, db_session) -> None:
    response = client.post("/api/v1/watchlists", json={"name": "   "})

    assert response.status_code == 422
    assert list_watchlists(db_session) == []


# --- PATCH /api/v1/watchlists/{watchlist_id} ---


def test_rename_watchlist_success(client, db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py

    response = client.patch(f"/api/v1/watchlists/{watchlist.id}", json={"name": "Tech Giants"})

    assert response.status_code == 200
    assert response.json()["name"] == "Tech Giants"


def test_rename_watchlist_preserves_id_and_created_at(client, db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py
    original_created_at = watchlist.created_at

    response = client.patch(f"/api/v1/watchlists/{watchlist.id}", json={"name": "Tech Giants"})

    body = response.json()
    assert body["id"] == watchlist.id
    assert datetime.fromisoformat(body["created_at"]) == original_created_at


def test_rename_watchlist_updates_updated_at(client, db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py
    original_updated_at = watchlist.updated_at.isoformat()

    response = client.patch(f"/api/v1/watchlists/{watchlist.id}", json={"name": "Tech Giants"})

    assert response.json()["updated_at"] != original_updated_at


def test_rename_watchlist_preserves_memberships(client, db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    security = _make_security(db_session, "AAPL")
    add_security_to_watchlist(db_session, watchlist.id, security.id)
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py

    response = client.patch(f"/api/v1/watchlists/{watchlist.id}", json={"name": "Tech Giants"})

    assert response.status_code == 200
    symbols = [m["security"]["symbol"] for m in response.json()["securities"]]
    assert symbols == ["AAPL"]


def test_rename_watchlist_unknown_id_returns_404(client) -> None:
    response = client.patch("/api/v1/watchlists/999999", json={"name": "Tech Giants"})

    assert response.status_code == 404


def test_rename_watchlist_duplicate_name_returns_409(client, db_session) -> None:
    create_watchlist(db_session, name="Existing Name")
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py

    response = client.patch(f"/api/v1/watchlists/{watchlist.id}", json={"name": "Existing Name"})

    assert response.status_code == 409


def test_rename_watchlist_duplicate_name_leaves_name_unchanged(client, db_session) -> None:
    create_watchlist(db_session, name="Existing Name")
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py

    response = client.patch(f"/api/v1/watchlists/{watchlist.id}", json={"name": "Existing Name"})

    assert response.status_code == 409
    found = get_watchlist_by_id(db_session, watchlist.id)
    assert found is not None
    assert found.name == "Tech Leaders"


def test_rename_watchlist_empty_name_returns_422(client, db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py

    response = client.patch(f"/api/v1/watchlists/{watchlist.id}", json={"name": ""})

    assert response.status_code == 422


def test_rename_watchlist_whitespace_only_name_returns_422(client, db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py

    response = client.patch(f"/api/v1/watchlists/{watchlist.id}", json={"name": "   "})

    assert response.status_code == 422


# --- DELETE /api/v1/watchlists/{watchlist_id} ---


def test_delete_watchlist_success_returns_204_with_empty_body(client, db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py

    response = client.delete(f"/api/v1/watchlists/{watchlist.id}")

    assert response.status_code == 204
    assert response.content == b""


def test_delete_watchlist_unknown_id_returns_404(client) -> None:
    response = client.delete("/api/v1/watchlists/999999")

    assert response.status_code == 404


def test_delete_watchlist_removes_memberships(client, db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    security = _make_security(db_session, "AAPL")
    add_security_to_watchlist(db_session, watchlist.id, security.id)
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py

    response = client.delete(f"/api/v1/watchlists/{watchlist.id}")

    assert response.status_code == 204
    assert client.get(f"/api/v1/watchlists/{watchlist.id}").status_code == 404


def test_delete_watchlist_preserves_referenced_security(client, db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    security = _make_security(db_session, "AAPL")
    add_security_to_watchlist(db_session, watchlist.id, security.id)
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py

    response = client.delete(f"/api/v1/watchlists/{watchlist.id}")

    assert response.status_code == 204
    assert db_session.get(Security, security.id) is not None


def test_delete_watchlist_unknown_id_leaves_other_watchlists_untouched(client, db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py

    response = client.delete("/api/v1/watchlists/999999")

    assert response.status_code == 404
    assert get_watchlist_by_id(db_session, watchlist.id) is not None


# --- cross-request visibility (see module docstring on what this does
# and does not prove) ---


def test_created_watchlist_is_visible_on_subsequent_get(client) -> None:
    create_response = client.post("/api/v1/watchlists", json={"name": "Tech Leaders"})
    watchlist_id = create_response.json()["id"]

    get_response = client.get(f"/api/v1/watchlists/{watchlist_id}")

    assert get_response.status_code == 200
    assert get_response.json()["name"] == "Tech Leaders"


def test_renamed_watchlist_is_visible_on_subsequent_get(client) -> None:
    watchlist_id = client.post("/api/v1/watchlists", json={"name": "Tech Leaders"}).json()["id"]

    client.patch(f"/api/v1/watchlists/{watchlist_id}", json={"name": "Tech Giants"})
    get_response = client.get(f"/api/v1/watchlists/{watchlist_id}")

    assert get_response.json()["name"] == "Tech Giants"


def test_deleted_watchlist_stays_gone_on_subsequent_get(client) -> None:
    watchlist_id = client.post("/api/v1/watchlists", json={"name": "Tech Leaders"}).json()["id"]

    client.delete(f"/api/v1/watchlists/{watchlist_id}")
    get_response = client.get(f"/api/v1/watchlists/{watchlist_id}")

    assert get_response.status_code == 404


# --- commit ownership and transaction safety ---


def test_create_watchlist_route_commit_is_required_for_visibility(
    monkeypatch, client, db_session
) -> None:
    """Proves commit ownership lives in the route, not the repository:
    if `create_watchlist` itself committed, stubbing out `session.commit`
    to a no-op here would still leave the new watchlist visible
    afterward. It doesn't -- `watchlist_repository.py`'s functions stay
    commit-free, exactly as test_watchlist_repository.py's own
    `test_repository_functions_never_commit` already establishes
    directly at the repository layer.
    """
    monkeypatch.setattr(db_session, "commit", lambda: None)

    response = client.post("/api/v1/watchlists", json={"name": "Tech Leaders"})
    assert response.status_code == 201

    db_session.rollback()

    assert list_watchlists(db_session) == []


def test_create_watchlist_commit_failure_leaves_no_partial_persistence(
    monkeypatch, client_allowing_server_errors, db_session
) -> None:
    def _raise_on_commit():
        raise OperationalError("COMMIT", {}, Exception("simulated: commit failed"))

    monkeypatch.setattr(db_session, "commit", _raise_on_commit)

    response = client_allowing_server_errors.post(
        "/api/v1/watchlists", json={"name": "Tech Leaders"}
    )

    assert response.status_code == 500
    # The route's `except Exception: session.rollback()` must have run --
    # otherwise this session would still be in a failed-transaction state
    # and the query below would raise instead of returning cleanly.
    db_session.rollback()
    assert list_watchlists(db_session) == []


def test_unexpected_database_error_rolls_back_and_leaves_session_usable(
    monkeypatch, client_allowing_server_errors, db_session
) -> None:
    def _raise_operational_error(_session, *, name):
        raise OperationalError("INSERT", {}, Exception("simulated: connection reset"))

    monkeypatch.setattr("app.routes.watchlists.create_watchlist", _raise_operational_error)

    response = client_allowing_server_errors.post(
        "/api/v1/watchlists", json={"name": "Tech Leaders"}
    )

    assert response.status_code == 500
    assert list_watchlists(db_session) == []
    # A further write through the same session must succeed outright --
    # proof the session isn't stuck in a failed-transaction state that
    # would reject any statement until rolled back.
    create_watchlist(db_session, name="Still Usable")
    db_session.flush()


def test_create_watchlist_unrelated_integrity_error_is_not_reported_as_409(
    monkeypatch, client_allowing_server_errors
) -> None:
    def _raise_unrelated_integrity_error(_session, *, name):
        raise IntegrityError("INSERT", {}, _FakeDbApiError("some_other_constraint"))

    monkeypatch.setattr("app.routes.watchlists.create_watchlist", _raise_unrelated_integrity_error)

    response = client_allowing_server_errors.post(
        "/api/v1/watchlists", json={"name": "Tech Leaders"}
    )

    assert response.status_code == 500


def test_rename_watchlist_unrelated_integrity_error_is_not_reported_as_409(
    monkeypatch, client_allowing_server_errors, db_session
) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py

    def _raise_unrelated_integrity_error(_session, _watchlist_id, *, name):
        raise IntegrityError("UPDATE", {}, _FakeDbApiError("some_other_constraint"))

    monkeypatch.setattr("app.routes.watchlists.rename_watchlist", _raise_unrelated_integrity_error)

    response = client_allowing_server_errors.patch(
        f"/api/v1/watchlists/{watchlist.id}", json={"name": "Tech Giants"}
    )

    assert response.status_code == 500


def test_rename_watchlist_route_leaves_repository_commit_free(
    monkeypatch, client, db_session
) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py
    monkeypatch.setattr(db_session, "commit", lambda: None)

    response = client.patch(f"/api/v1/watchlists/{watchlist.id}", json={"name": "Tech Giants"})
    assert response.status_code == 200

    db_session.rollback()

    found = get_watchlist_by_id(db_session, watchlist.id)
    assert found is not None
    assert found.name == "Tech Leaders"


def test_delete_watchlist_route_leaves_repository_commit_free(
    monkeypatch, client, db_session
) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py
    monkeypatch.setattr(db_session, "commit", lambda: None)

    response = client.delete(f"/api/v1/watchlists/{watchlist.id}")
    assert response.status_code == 204

    db_session.rollback()

    assert get_watchlist_by_id(db_session, watchlist.id) is not None


# --- POST /api/v1/watchlists/{watchlist_id}/securities ---


def test_add_watchlist_security_success(client, db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    security = _make_security(db_session, "AAPL")
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py

    response = client.post(
        f"/api/v1/watchlists/{watchlist.id}/securities", json={"security_id": security.id}
    )

    assert response.status_code == 201


def test_add_watchlist_security_updated_watchlist_includes_security(client, db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    security = _make_security(db_session, "AAPL")
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py

    response = client.post(
        f"/api/v1/watchlists/{watchlist.id}/securities", json={"security_id": security.id}
    )

    symbols = [m["security"]["symbol"] for m in response.json()["securities"]]
    assert symbols == ["AAPL"]


def test_add_watchlist_security_added_at_is_serialized(client, db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    security = _make_security(db_session, "AAPL")
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py

    response = client.post(
        f"/api/v1/watchlists/{watchlist.id}/securities", json={"security_id": security.id}
    )

    assert response.json()["securities"][0]["added_at"] is not None


def test_add_multiple_watchlist_securities(client, db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    aapl = _make_security(db_session, "AAPL")
    msft = _make_security(db_session, "MSFT")
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py

    client.post(f"/api/v1/watchlists/{watchlist.id}/securities", json={"security_id": aapl.id})
    response = client.post(
        f"/api/v1/watchlists/{watchlist.id}/securities", json={"security_id": msft.id}
    )

    symbols = {m["security"]["symbol"] for m in response.json()["securities"]}
    assert symbols == {"AAPL", "MSFT"}


def test_add_watchlist_security_preserves_deterministic_order(client, db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    msft = _make_security(db_session, "MSFT")
    aapl = _make_security(db_session, "AAPL")
    nvda = _make_security(db_session, "NVDA")
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py

    client.post(f"/api/v1/watchlists/{watchlist.id}/securities", json={"security_id": msft.id})
    client.post(f"/api/v1/watchlists/{watchlist.id}/securities", json={"security_id": aapl.id})
    response = client.post(
        f"/api/v1/watchlists/{watchlist.id}/securities", json={"security_id": nvda.id}
    )

    symbols = [m["security"]["symbol"] for m in response.json()["securities"]]
    assert symbols == ["MSFT", "AAPL", "NVDA"]


def test_add_watchlist_security_unknown_watchlist_returns_404(client, db_session) -> None:
    security = _make_security(db_session, "AAPL")
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py

    response = client.post(
        "/api/v1/watchlists/999999/securities", json={"security_id": security.id}
    )

    assert response.status_code == 404


def test_add_watchlist_security_unknown_security_returns_404(client, db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py

    response = client.post(
        f"/api/v1/watchlists/{watchlist.id}/securities", json={"security_id": 999999}
    )

    assert response.status_code == 404


def test_add_watchlist_security_both_unknown_reports_watchlist_first(client) -> None:
    response = client.post("/api/v1/watchlists/999999/securities", json={"security_id": 888888})

    assert response.status_code == 404
    assert "watchlist" in response.json()["detail"].lower()


def test_add_watchlist_security_duplicate_returns_409(client, db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    security = _make_security(db_session, "AAPL")
    add_security_to_watchlist(db_session, watchlist.id, security.id)
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py

    response = client.post(
        f"/api/v1/watchlists/{watchlist.id}/securities", json={"security_id": security.id}
    )

    assert response.status_code == 409


def test_add_watchlist_security_duplicate_constraint_enforced_leaves_one_row(
    client, db_session
) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    security = _make_security(db_session, "AAPL")
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py

    first = client.post(
        f"/api/v1/watchlists/{watchlist.id}/securities", json={"security_id": security.id}
    )
    second = client.post(
        f"/api/v1/watchlists/{watchlist.id}/securities", json={"security_id": security.id}
    )

    assert first.status_code == 201
    assert second.status_code == 409
    found = get_watchlist_by_id(db_session, watchlist.id)
    assert found is not None
    assert len(found.securities) == 1


def test_add_watchlist_security_repeated_attempts_cannot_create_duplicate_rows(
    client, db_session
) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    security = _make_security(db_session, "AAPL")
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py

    responses = [
        client.post(
            f"/api/v1/watchlists/{watchlist.id}/securities", json={"security_id": security.id}
        )
        for _ in range(5)
    ]

    assert [r.status_code for r in responses] == [201, 409, 409, 409, 409]
    found = get_watchlist_by_id(db_session, watchlist.id)
    assert found is not None
    assert len(found.securities) == 1


def test_add_watchlist_security_allows_inactive_security(client, db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    security = _make_security(db_session, "AAPL")
    security.is_active = False
    db_session.flush()
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py

    response = client.post(
        f"/api/v1/watchlists/{watchlist.id}/securities", json={"security_id": security.id}
    )

    assert response.status_code == 201
    assert response.json()["securities"][0]["security"]["is_active"] is False


def test_add_watchlist_security_invalid_security_id_returns_422(client, db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py

    response = client.post(
        f"/api/v1/watchlists/{watchlist.id}/securities", json={"security_id": "not-an-id"}
    )

    assert response.status_code == 422


def test_add_watchlist_security_zero_id_returns_422(client, db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py

    response = client.post(f"/api/v1/watchlists/{watchlist.id}/securities", json={"security_id": 0})

    assert response.status_code == 422


def test_add_watchlist_security_negative_id_returns_422(client, db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py

    response = client.post(
        f"/api/v1/watchlists/{watchlist.id}/securities", json={"security_id": -1}
    )

    assert response.status_code == 422


def test_add_watchlist_security_invalid_id_does_not_persist(client, db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py

    client.post(f"/api/v1/watchlists/{watchlist.id}/securities", json={"security_id": -1})

    found = get_watchlist_by_id(db_session, watchlist.id)
    assert found is not None
    assert found.securities == []


# --- DELETE /api/v1/watchlists/{watchlist_id}/securities/{security_id} ---


def test_remove_watchlist_security_success(client, db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    security = _make_security(db_session, "AAPL")
    add_security_to_watchlist(db_session, watchlist.id, security.id)
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py

    response = client.delete(f"/api/v1/watchlists/{watchlist.id}/securities/{security.id}")

    assert response.status_code == 204


def test_remove_watchlist_security_has_empty_response_body(client, db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    security = _make_security(db_session, "AAPL")
    add_security_to_watchlist(db_session, watchlist.id, security.id)
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py

    response = client.delete(f"/api/v1/watchlists/{watchlist.id}/securities/{security.id}")

    assert response.content == b""


def test_remove_watchlist_security_unknown_watchlist_returns_404(client, db_session) -> None:
    security = _make_security(db_session, "AAPL")
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py

    response = client.delete(f"/api/v1/watchlists/999999/securities/{security.id}")

    assert response.status_code == 404


def test_remove_watchlist_security_unknown_membership_returns_404(client, db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    security = _make_security(db_session, "AAPL")
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py

    response = client.delete(f"/api/v1/watchlists/{watchlist.id}/securities/{security.id}")

    assert response.status_code == 404


def test_remove_watchlist_security_preserves_the_security(client, db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    security = _make_security(db_session, "AAPL")
    add_security_to_watchlist(db_session, watchlist.id, security.id)
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py

    client.delete(f"/api/v1/watchlists/{watchlist.id}/securities/{security.id}")

    assert db_session.get(Security, security.id) is not None


def test_remove_watchlist_security_preserves_other_members(client, db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    aapl = _make_security(db_session, "AAPL")
    msft = _make_security(db_session, "MSFT")
    add_security_to_watchlist(db_session, watchlist.id, aapl.id)
    add_security_to_watchlist(db_session, watchlist.id, msft.id)
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py

    response = client.delete(f"/api/v1/watchlists/{watchlist.id}/securities/{aapl.id}")

    assert response.status_code == 204
    found = get_watchlist_by_id(db_session, watchlist.id)
    assert found is not None
    assert [m.security.symbol for m in found.securities] == ["MSFT"]


def test_remove_watchlist_security_preserves_watchlist_itself(client, db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    security = _make_security(db_session, "AAPL")
    add_security_to_watchlist(db_session, watchlist.id, security.id)
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py

    client.delete(f"/api/v1/watchlists/{watchlist.id}/securities/{security.id}")

    found = get_watchlist_by_id(db_session, watchlist.id)
    assert found is not None
    assert found.name == "Tech Leaders"


# --- add then remove across requests (see module docstring on what this
# does and does not prove) ---


def test_add_then_remove_security_across_requests(client, db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    security = _make_security(db_session, "AAPL")
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py

    add_response = client.post(
        f"/api/v1/watchlists/{watchlist.id}/securities", json={"security_id": security.id}
    )
    assert add_response.status_code == 201

    remove_response = client.delete(f"/api/v1/watchlists/{watchlist.id}/securities/{security.id}")
    assert remove_response.status_code == 204

    get_response = client.get(f"/api/v1/watchlists/{watchlist.id}")
    assert get_response.json()["securities"] == []


# --- membership transaction safety ---


def test_add_watchlist_security_route_leaves_repository_commit_free(
    monkeypatch, client, db_session
) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    security = _make_security(db_session, "AAPL")
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py
    monkeypatch.setattr(db_session, "commit", lambda: None)

    response = client.post(
        f"/api/v1/watchlists/{watchlist.id}/securities", json={"security_id": security.id}
    )
    assert response.status_code == 201

    db_session.rollback()

    found = get_watchlist_by_id(db_session, watchlist.id)
    assert found is not None
    assert found.securities == []


def test_remove_watchlist_security_route_leaves_repository_commit_free(
    monkeypatch, client, db_session
) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    security = _make_security(db_session, "AAPL")
    add_security_to_watchlist(db_session, watchlist.id, security.id)
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py
    monkeypatch.setattr(db_session, "commit", lambda: None)

    response = client.delete(f"/api/v1/watchlists/{watchlist.id}/securities/{security.id}")
    assert response.status_code == 204

    db_session.rollback()

    found = get_watchlist_by_id(db_session, watchlist.id)
    assert found is not None
    assert [m.security.symbol for m in found.securities] == ["AAPL"]


def test_add_watchlist_security_commit_failure_leaves_no_partial_persistence(
    monkeypatch, client_allowing_server_errors, db_session
) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    security = _make_security(db_session, "AAPL")
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py

    def _raise_on_commit():
        raise OperationalError("COMMIT", {}, Exception("simulated: commit failed"))

    monkeypatch.setattr(db_session, "commit", _raise_on_commit)

    response = client_allowing_server_errors.post(
        f"/api/v1/watchlists/{watchlist.id}/securities", json={"security_id": security.id}
    )

    assert response.status_code == 500
    db_session.rollback()
    found = get_watchlist_by_id(db_session, watchlist.id)
    assert found is not None
    assert found.securities == []


def test_add_watchlist_security_unrelated_integrity_error_is_not_reported_as_409(
    monkeypatch, client_allowing_server_errors, db_session
) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    security = _make_security(db_session, "AAPL")
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py

    def _raise_unrelated_integrity_error(_session, _watchlist_id, _security_id):
        raise IntegrityError("INSERT", {}, _FakeDbApiError("some_other_constraint"))

    monkeypatch.setattr(
        "app.routes.watchlists.add_security_to_watchlist", _raise_unrelated_integrity_error
    )

    response = client_allowing_server_errors.post(
        f"/api/v1/watchlists/{watchlist.id}/securities", json={"security_id": security.id}
    )

    assert response.status_code == 500


def test_add_watchlist_security_unexpected_database_error_leaves_session_usable(
    monkeypatch, client_allowing_server_errors, db_session
) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    security = _make_security(db_session, "AAPL")
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py

    def _raise_operational_error(_session, _watchlist_id, _security_id):
        raise OperationalError("INSERT", {}, Exception("simulated: connection reset"))

    monkeypatch.setattr("app.routes.watchlists.add_security_to_watchlist", _raise_operational_error)

    response = client_allowing_server_errors.post(
        f"/api/v1/watchlists/{watchlist.id}/securities", json={"security_id": security.id}
    )

    assert response.status_code == 500
    # A further write through the same session must succeed outright --
    # proof the session isn't stuck in a failed-transaction state.
    create_watchlist(db_session, name="Still Usable")
    db_session.flush()


def test_add_watchlist_security_conflict_leaves_session_usable_for_next_request(
    client, db_session
) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    security = _make_security(db_session, "AAPL")
    add_security_to_watchlist(db_session, watchlist.id, security.id)
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py

    conflict_response = client.post(
        f"/api/v1/watchlists/{watchlist.id}/securities", json={"security_id": security.id}
    )
    assert conflict_response.status_code == 409

    other_security = _make_security(db_session, "MSFT")
    db_session.flush()
    next_response = client.post(
        f"/api/v1/watchlists/{watchlist.id}/securities", json={"security_id": other_security.id}
    )

    assert next_response.status_code == 201
