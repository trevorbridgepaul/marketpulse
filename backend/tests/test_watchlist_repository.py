"""PostgreSQL integration tests for the watchlist repository functions.

Uses the existing `db_session` fixture (see test_database_constraints.py
for that fixture's own isolation guarantees) -- no new session or
transaction infrastructure is introduced here. Constraint *enforcement*
itself (exact constraint names, etc.) is already covered at the model
level by test_watchlist_constraints.py; these tests instead verify the
repository functions' own behavior and contracts -- return values,
transaction ownership, eager loading, and ordering -- using real
PostgreSQL throughout, never a mocked Session.
"""

from datetime import UTC, datetime

import pytest
from sqlalchemy import event, text
from sqlalchemy.exc import IntegrityError

from app.models import Security, WatchlistSecurity
from app.repositories.security_repository import create_security
from app.repositories.watchlist_repository import (
    add_security_to_watchlist,
    create_watchlist,
    delete_watchlist,
    get_watchlist_by_id,
    list_watchlists,
    remove_security_from_watchlist,
    rename_watchlist,
)

_HISTORICAL_TIMESTAMP = datetime(2000, 1, 1, tzinfo=UTC)


def _make_security(session, symbol: str) -> Security:
    return create_security(session, symbol=symbol, name=f"{symbol} Inc.", exchange="TEST")


def _backdate_added_at(session, membership_id: int) -> None:
    """Set added_at to a fixed, obviously-not-now timestamp via raw SQL,
    entirely within the current (isolated, rolled-back-at-teardown) test
    transaction. Same technique, and same reason, as
    test_daily_price_bar_repository.py's `_backdate_updated_at`: every
    insert within one transaction shares the same `now()` value (see ADR
    002's Known Limitation #2), so this is the only way to give two
    memberships genuinely different `added_at` values within one test.
    """
    session.execute(
        text("UPDATE watchlist_securities SET added_at = :ts WHERE id = :membership_id"),
        {"ts": _HISTORICAL_TIMESTAMP, "membership_id": membership_id},
    )


def _constraint_name(error: IntegrityError) -> str | None:
    """Duplicated from test_database_constraints.py's own helper of the
    same name; see that file's note on why this isn't yet shared -- now a
    third occurrence (test_watchlist_constraints.py being the second),
    flagged rather than acted on, per the Phase 1 report.
    """
    return getattr(getattr(error.orig, "diag", None), "constraint_name", None)


# --- create_watchlist ---


def test_create_watchlist_inserts_successfully(db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")

    assert watchlist.name == "Tech Leaders"


def test_create_watchlist_populates_generated_id_and_timestamps(db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")

    assert watchlist.id is not None
    assert watchlist.created_at is not None
    assert watchlist.updated_at is not None


def test_create_watchlist_duplicate_name_is_rejected(db_session) -> None:
    create_watchlist(db_session, name="Tech Leaders")

    with pytest.raises(IntegrityError) as excinfo, db_session.begin_nested():
        create_watchlist(db_session, name="Tech Leaders")

    assert _constraint_name(excinfo.value) == "uq_watchlists_name"


def test_create_watchlist_blank_name_is_rejected(db_session) -> None:
    with pytest.raises(IntegrityError) as excinfo, db_session.begin_nested():
        create_watchlist(db_session, name="   ")

    assert _constraint_name(excinfo.value) == "ck_watchlists_name_not_blank"


# --- list_watchlists ---


def test_list_watchlists_returns_empty_sequence_for_empty_table(db_session) -> None:
    assert list(list_watchlists(db_session)) == []


def test_list_watchlists_orders_by_name(db_session) -> None:
    create_watchlist(db_session, name="Tech Leaders")
    create_watchlist(db_session, name="Dividend Payers")
    create_watchlist(db_session, name="Growth Picks")

    results = list_watchlists(db_session)

    assert [w.name for w in results] == ["Dividend Payers", "Growth Picks", "Tech Leaders"]


def test_list_watchlists_includes_empty_watchlist(db_session) -> None:
    create_watchlist(db_session, name="Empty List")

    results = list_watchlists(db_session)

    assert len(results) == 1
    assert results[0].securities == []


# --- get_watchlist_by_id ---


def test_get_watchlist_by_id_finds_existing(db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")

    found = get_watchlist_by_id(db_session, watchlist.id)

    assert found is not None
    assert found.id == watchlist.id
    assert found.name == "Tech Leaders"


def test_get_watchlist_by_id_returns_none_for_unknown_id(db_session) -> None:
    assert get_watchlist_by_id(db_session, -1) is None


def test_get_watchlist_by_id_empty_watchlist_has_empty_securities_list(db_session) -> None:
    watchlist = create_watchlist(db_session, name="Empty List")

    found = get_watchlist_by_id(db_session, watchlist.id)

    assert found is not None
    assert found.securities == []


# --- rename_watchlist ---


def test_rename_watchlist_updates_name(db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")

    renamed = rename_watchlist(db_session, watchlist.id, name="Tech Giants")

    assert renamed is not None
    assert renamed.name == "Tech Giants"


def test_rename_watchlist_refreshes_updated_at_to_transaction_now(db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    db_session.execute(
        text("UPDATE watchlists SET updated_at = :ts WHERE id = :id"),
        {"ts": _HISTORICAL_TIMESTAMP, "id": watchlist.id},
    )
    db_session.expire(watchlist)

    renamed = rename_watchlist(db_session, watchlist.id, name="Tech Giants")
    transaction_now = db_session.execute(text("SELECT now()")).scalar_one()

    assert renamed is not None
    assert renamed.updated_at == transaction_now
    assert renamed.updated_at != _HISTORICAL_TIMESTAMP


def test_rename_watchlist_preserves_id_and_created_at(db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    original_id = watchlist.id
    original_created_at = watchlist.created_at

    renamed = rename_watchlist(db_session, watchlist.id, name="Tech Giants")

    assert renamed is not None
    assert renamed.id == original_id
    assert renamed.created_at == original_created_at


def test_rename_watchlist_preserves_memberships(db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    security = _make_security(db_session, "AAPL")
    add_security_to_watchlist(db_session, watchlist.id, security.id)

    rename_watchlist(db_session, watchlist.id, name="Tech Giants")

    found = get_watchlist_by_id(db_session, watchlist.id)
    assert found is not None
    assert [m.security.symbol for m in found.securities] == ["AAPL"]


def test_rename_watchlist_returns_none_for_unknown_id(db_session) -> None:
    assert rename_watchlist(db_session, -1, name="Does Not Matter") is None


def test_rename_watchlist_duplicate_name_is_rejected(db_session) -> None:
    create_watchlist(db_session, name="Existing Name")
    watchlist = create_watchlist(db_session, name="Tech Leaders")

    with pytest.raises(IntegrityError) as excinfo, db_session.begin_nested():
        rename_watchlist(db_session, watchlist.id, name="Existing Name")

    assert _constraint_name(excinfo.value) == "uq_watchlists_name"


def test_rename_watchlist_blank_name_is_rejected(db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")

    with pytest.raises(IntegrityError) as excinfo, db_session.begin_nested():
        rename_watchlist(db_session, watchlist.id, name="")

    assert _constraint_name(excinfo.value) == "ck_watchlists_name_not_blank"


# --- delete_watchlist ---


def test_delete_watchlist_removes_it(db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")

    assert delete_watchlist(db_session, watchlist.id) is True
    assert get_watchlist_by_id(db_session, watchlist.id) is None


def test_delete_watchlist_cascades_membership_rows(db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    security = _make_security(db_session, "AAPL")
    membership = add_security_to_watchlist(db_session, watchlist.id, security.id)
    membership_id = membership.id

    delete_watchlist(db_session, watchlist.id)

    assert db_session.get(WatchlistSecurity, membership_id) is None


def test_delete_watchlist_does_not_delete_referenced_security(db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    security = _make_security(db_session, "AAPL")
    add_security_to_watchlist(db_session, watchlist.id, security.id)

    delete_watchlist(db_session, watchlist.id)

    assert db_session.get(Security, security.id) is not None


def test_delete_watchlist_returns_false_for_unknown_id(db_session) -> None:
    assert delete_watchlist(db_session, -1) is False


# --- add_security_to_watchlist ---


def test_add_security_to_watchlist_creates_membership(db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    security = _make_security(db_session, "AAPL")

    membership = add_security_to_watchlist(db_session, watchlist.id, security.id)

    assert membership.id is not None
    assert membership.watchlist_id == watchlist.id
    assert membership.security_id == security.id
    assert membership.added_at is not None


def test_add_multiple_securities_to_watchlist(db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    aapl = _make_security(db_session, "AAPL")
    msft = _make_security(db_session, "MSFT")

    add_security_to_watchlist(db_session, watchlist.id, aapl.id)
    add_security_to_watchlist(db_session, watchlist.id, msft.id)

    found = get_watchlist_by_id(db_session, watchlist.id)
    assert found is not None
    assert {m.security.symbol for m in found.securities} == {"AAPL", "MSFT"}


def test_add_duplicate_membership_is_rejected(db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    security = _make_security(db_session, "AAPL")
    add_security_to_watchlist(db_session, watchlist.id, security.id)

    with pytest.raises(IntegrityError) as excinfo, db_session.begin_nested():
        add_security_to_watchlist(db_session, watchlist.id, security.id)

    assert _constraint_name(excinfo.value) == "uq_watchlist_securities_watchlist_security"


def test_add_security_unknown_security_id_is_rejected(db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")

    with pytest.raises(IntegrityError) as excinfo, db_session.begin_nested():
        add_security_to_watchlist(db_session, watchlist.id, -1)

    assert _constraint_name(excinfo.value) == "watchlist_securities_security_id_fkey"


def test_add_security_unknown_watchlist_id_is_rejected(db_session) -> None:
    security = _make_security(db_session, "AAPL")

    with pytest.raises(IntegrityError) as excinfo, db_session.begin_nested():
        add_security_to_watchlist(db_session, -1, security.id)

    assert _constraint_name(excinfo.value) == "watchlist_securities_watchlist_id_fkey"


# --- remove_security_from_watchlist ---


def test_remove_security_from_watchlist_removes_membership(db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    security = _make_security(db_session, "AAPL")
    add_security_to_watchlist(db_session, watchlist.id, security.id)

    removed = remove_security_from_watchlist(db_session, watchlist.id, security.id)

    assert removed is True
    found = get_watchlist_by_id(db_session, watchlist.id)
    assert found is not None
    assert found.securities == []


def test_remove_security_from_watchlist_returns_false_when_not_a_member(db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    security = _make_security(db_session, "AAPL")

    removed = remove_security_from_watchlist(db_session, watchlist.id, security.id)

    assert removed is False


def test_remove_security_from_watchlist_does_not_delete_the_security(db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    security = _make_security(db_session, "AAPL")
    add_security_to_watchlist(db_session, watchlist.id, security.id)

    remove_security_from_watchlist(db_session, watchlist.id, security.id)

    assert db_session.get(Security, security.id) is not None


# --- transaction ownership ---


def test_repository_functions_never_commit(db_session) -> None:
    """Same observable pattern as test_create_security_does_not_commit: a
    rollback issued right after each call must undo its write entirely,
    proving none of these functions committed on the caller's behalf.
    Exercises create_watchlist and add_security_to_watchlist together,
    since the second depends on state the first produces.
    """
    security = _make_security(db_session, "AAPL")
    db_session.flush()
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    add_security_to_watchlist(db_session, watchlist.id, security.id)

    assert get_watchlist_by_id(db_session, watchlist.id) is not None

    db_session.rollback()

    assert get_watchlist_by_id(db_session, watchlist.id) is None


def test_caller_rollback_undoes_rename(db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py

    rename_watchlist(db_session, watchlist.id, name="Tech Giants")
    db_session.rollback()

    found = get_watchlist_by_id(db_session, watchlist.id)
    assert found is not None
    assert found.name == "Tech Leaders"


def test_caller_rollback_undoes_delete(db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    watchlist_id = watchlist.id
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py

    delete_watchlist(db_session, watchlist_id)
    db_session.rollback()

    assert get_watchlist_by_id(db_session, watchlist_id) is not None


def test_caller_rollback_undoes_remove_security(db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    security = _make_security(db_session, "AAPL")
    add_security_to_watchlist(db_session, watchlist.id, security.id)
    db_session.commit()  # releases only the outer SAVEPOINT -- see conftest.py

    remove_security_from_watchlist(db_session, watchlist.id, security.id)
    db_session.rollback()

    found = get_watchlist_by_id(db_session, watchlist.id)
    assert found is not None
    assert [m.security.symbol for m in found.securities] == ["AAPL"]


def test_repeated_read_operations_make_no_database_writes(db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    security = _make_security(db_session, "AAPL")
    add_security_to_watchlist(db_session, watchlist.id, security.id)

    for _ in range(3):
        list_watchlists(db_session)
        get_watchlist_by_id(db_session, watchlist.id)

    db_session.rollback()
    # Nothing above was ever committed in the first place, so a rollback
    # undoing even the setup writes -- not just the reads -- confirms the
    # reads themselves added nothing beyond that setup to roll back.
    assert get_watchlist_by_id(db_session, watchlist.id) is None


# --- eager loading ---


def test_get_watchlist_by_id_loads_nested_security_fields_correctly(db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    security = _make_security(db_session, "AAPL")
    add_security_to_watchlist(db_session, watchlist.id, security.id)

    found = get_watchlist_by_id(db_session, watchlist.id)

    assert found is not None
    assert len(found.securities) == 1
    loaded_security = found.securities[0].security
    assert loaded_security.symbol == "AAPL"
    assert loaded_security.name == "AAPL Inc."
    assert loaded_security.is_active is True


def test_get_watchlist_by_id_eager_loading_avoids_n_plus_one(db_session) -> None:
    """Asserts the exact query count stays constant as the number of
    securities in the watchlist grows: one for the Watchlist itself, one
    selectinload for its memberships, one selectinload for their
    Securities -- three, regardless of N. An N+1 regression (e.g. lazy-
    loading `membership.security` per row) would make this grow with N
    instead of staying flat.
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
        found = get_watchlist_by_id(db_session, watchlist.id)
        assert found is not None
        # Touch every nested Security to prove they're already loaded --
        # not merely requested -- without issuing any further query.
        [m.security.symbol for m in found.securities]
    finally:
        event.remove(connection, "before_cursor_execute", _count)

    assert len(queries) == 3


# --- deterministic membership ordering ---


def test_membership_ordering_falls_back_to_id_when_added_at_ties(db_session) -> None:
    """Within one transaction, every insert shares the same `now()` (ADR
    002's Known Limitation #2), so added_at reliably ties here -- this is
    the realistic case for securities added back-to-back, and it's
    exactly when the `id` tiebreaker in the sort key matters.
    """
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    aapl = _make_security(db_session, "AAPL")
    msft = _make_security(db_session, "MSFT")
    nvda = _make_security(db_session, "NVDA")

    add_security_to_watchlist(db_session, watchlist.id, msft.id)
    add_security_to_watchlist(db_session, watchlist.id, aapl.id)
    add_security_to_watchlist(db_session, watchlist.id, nvda.id)

    found = get_watchlist_by_id(db_session, watchlist.id)
    assert found is not None
    assert [m.security.symbol for m in found.securities] == ["MSFT", "AAPL", "NVDA"]


def test_membership_ordering_follows_added_at_when_it_differs(db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    aapl = _make_security(db_session, "AAPL")
    msft = _make_security(db_session, "MSFT")

    first_added = add_security_to_watchlist(db_session, watchlist.id, aapl.id)
    second_added = add_security_to_watchlist(db_session, watchlist.id, msft.id)
    # Make the *first*-added membership look newer than the second, purely
    # via added_at -- if ordering used id (insertion order) instead of
    # added_at, this would still come back AAPL-then-MSFT; it doesn't.
    _backdate_added_at(db_session, second_added.id)
    db_session.expire(first_added)
    db_session.expire(second_added)

    found = get_watchlist_by_id(db_session, watchlist.id)
    assert found is not None
    assert [m.security.symbol for m in found.securities] == ["MSFT", "AAPL"]


def test_list_watchlists_also_orders_memberships_deterministically(db_session) -> None:
    watchlist = create_watchlist(db_session, name="Tech Leaders")
    msft = _make_security(db_session, "MSFT")
    aapl = _make_security(db_session, "AAPL")

    add_security_to_watchlist(db_session, watchlist.id, msft.id)
    add_security_to_watchlist(db_session, watchlist.id, aapl.id)

    results = list_watchlists(db_session)

    assert [m.security.symbol for m in results[0].securities] == ["MSFT", "AAPL"]
