"""PostgreSQL integration tests proving the watchlist schema's constraints
are actually enforced by the database, not merely declared in `Watchlist`/
`WatchlistSecurity` -- same purpose and style as test_database_constraints.py
for the securities/daily_price_bars schema.

Every "expected to fail" case asserts the *exact* named constraint from the
real PostgreSQL diagnostics (`error.orig.diag.constraint_name`), not just
"some IntegrityError happened".

Uses only Alembic-created schema (via the `db_session` fixture in
conftest.py) -- never `Base.metadata.create_all()`/`drop_all()`. No
repository or route code is exercised here; these are plain ORM inserts
against the schema itself, the same level test_database_constraints.py
operates at.
"""

import pytest
from sqlalchemy.exc import IntegrityError

from app.models import Security, Watchlist, WatchlistSecurity

_VALID_SYMBOL = "TESTSEC"


def _make_security(**overrides) -> Security:
    defaults = {"symbol": _VALID_SYMBOL, "name": "Test Security", "exchange": "TEST"}
    defaults.update(overrides)
    return Security(**defaults)


def _make_watchlist(**overrides) -> Watchlist:
    defaults = {"name": "Tech Leaders"}
    defaults.update(overrides)
    return Watchlist(**defaults)


def _make_membership(watchlist_id, security_id, **overrides) -> WatchlistSecurity:
    defaults = {"watchlist_id": watchlist_id, "security_id": security_id}
    defaults.update(overrides)
    return WatchlistSecurity(**defaults)


def _constraint_name(error: IntegrityError) -> str | None:
    """The actual PostgreSQL constraint name that caused this IntegrityError,
    read from psycopg's diagnostics -- not inferred from the row we sent.
    Duplicated, by this project's own stated convention (see
    test_security_repository.py's identical helper), from
    test_database_constraints.py's copy -- this is now the third occurrence,
    which is the threshold that comment names for revisiting as a shared
    module, flagged in the implementation report rather than acted on here.
    """
    return getattr(getattr(error.orig, "diag", None), "constraint_name", None)


# --- valid inserts ---


def test_valid_watchlist_insert_is_accepted(db_session) -> None:
    watchlist = _make_watchlist()
    db_session.add(watchlist)
    db_session.flush()

    assert watchlist.id is not None
    db_session.refresh(watchlist)
    assert watchlist.created_at is not None
    assert watchlist.updated_at is not None


def test_valid_watchlist_security_insert_is_accepted(db_session) -> None:
    watchlist = _make_watchlist()
    security = _make_security()
    db_session.add_all([watchlist, security])
    db_session.flush()

    membership = _make_membership(watchlist.id, security.id)
    db_session.add(membership)
    db_session.flush()

    assert membership.id is not None
    assert membership.added_at is not None


# --- uniqueness ---


def test_duplicate_watchlist_name_is_rejected(db_session) -> None:
    db_session.add(_make_watchlist())
    db_session.flush()

    with pytest.raises(IntegrityError) as excinfo, db_session.begin_nested():
        db_session.add(_make_watchlist())
        db_session.flush()

    assert _constraint_name(excinfo.value) == "uq_watchlists_name"


def test_duplicate_watchlist_security_membership_is_rejected(db_session) -> None:
    watchlist = _make_watchlist()
    security = _make_security()
    db_session.add_all([watchlist, security])
    db_session.flush()

    db_session.add(_make_membership(watchlist.id, security.id))
    db_session.flush()

    with pytest.raises(IntegrityError) as excinfo, db_session.begin_nested():
        db_session.add(_make_membership(watchlist.id, security.id))
        db_session.flush()

    assert _constraint_name(excinfo.value) == "uq_watchlist_securities_watchlist_security"


# --- blank-name check constraint ---


@pytest.mark.parametrize(
    "blank_name",
    ["", "   ", "\t\n"],
    ids=["empty", "spaces", "tab-and-newline"],
)
def test_blank_watchlist_name_is_rejected(db_session, blank_name) -> None:
    with pytest.raises(IntegrityError) as excinfo, db_session.begin_nested():
        db_session.add(_make_watchlist(name=blank_name))
        db_session.flush()

    assert _constraint_name(excinfo.value) == "ck_watchlists_name_not_blank"


def test_watchlist_name_with_surrounding_whitespace_but_real_content_is_accepted(db_session) -> None:
    """The check constraint only rejects a name that is blank *after*
    trimming -- it does not itself trim the stored value. This asserts the
    boundary precisely: real content survives even with surrounding
    whitespace, unlike the all-whitespace cases above.
    """
    watchlist = _make_watchlist(name="  Tech Leaders  ")
    db_session.add(watchlist)
    db_session.flush()

    assert watchlist.id is not None
    assert watchlist.name == "  Tech Leaders  "


# --- referential integrity ---


def test_membership_foreign_key_violation_on_watchlist_id_is_rejected(db_session) -> None:
    security = _make_security()
    db_session.add(security)
    db_session.flush()

    with pytest.raises(IntegrityError) as excinfo, db_session.begin_nested():
        db_session.add(_make_membership(watchlist_id=-1, security_id=security.id))
        db_session.flush()

    assert _constraint_name(excinfo.value) == "watchlist_securities_watchlist_id_fkey"


def test_membership_foreign_key_violation_on_security_id_is_rejected(db_session) -> None:
    watchlist = _make_watchlist()
    db_session.add(watchlist)
    db_session.flush()

    with pytest.raises(IntegrityError) as excinfo, db_session.begin_nested():
        db_session.add(_make_membership(watchlist_id=watchlist.id, security_id=-1))
        db_session.flush()

    assert _constraint_name(excinfo.value) == "watchlist_securities_security_id_fkey"


# --- cascade / restrict delete behavior ---


def test_deleting_watchlist_cascades_to_its_memberships(db_session) -> None:
    watchlist = _make_watchlist()
    security = _make_security()
    db_session.add_all([watchlist, security])
    db_session.flush()

    membership = _make_membership(watchlist.id, security.id)
    db_session.add(membership)
    db_session.flush()
    membership_id = membership.id

    db_session.delete(watchlist)
    db_session.flush()

    assert db_session.get(WatchlistSecurity, membership_id) is None
    # The referenced Security itself is untouched by the cascade.
    assert db_session.get(Security, security.id) is not None


def test_deleting_security_referenced_by_a_membership_is_restricted(db_session) -> None:
    watchlist = _make_watchlist()
    security = _make_security()
    db_session.add_all([watchlist, security])
    db_session.flush()

    db_session.add(_make_membership(watchlist.id, security.id))
    db_session.flush()

    with pytest.raises(IntegrityError) as excinfo, db_session.begin_nested():
        db_session.delete(security)
        db_session.flush()

    assert _constraint_name(excinfo.value) == "watchlist_securities_security_id_fkey"
