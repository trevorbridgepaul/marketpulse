"""PostgreSQL integration tests for get_security_by_symbol, create_security,
and list_securities.

Uses the existing `db_session` fixture (see test_database_constraints.py
for that fixture's own isolation guarantees) -- no new session or
transaction infrastructure is introduced here.
"""

import pytest
from sqlalchemy.exc import IntegrityError

from app.models import Security
from app.repositories.security_repository import (
    create_security,
    get_security_by_symbol,
    list_securities,
)


def _constraint_name(error: IntegrityError) -> str | None:
    """The actual PostgreSQL constraint name that caused this IntegrityError,
    read from psycopg's diagnostics -- not inferred from the row we sent.
    Duplicated from test_database_constraints.py's own helper of the same
    name: two occurrences of a two-line helper doesn't yet justify a shared
    module; revisit if a third file ever needs it.
    """
    return getattr(getattr(error.orig, "diag", None), "constraint_name", None)


def test_get_security_by_symbol_finds_existing_security(db_session) -> None:
    security = Security(symbol="AAPL", name="Apple Inc.", exchange="NASDAQ")
    db_session.add(security)
    db_session.flush()

    found = get_security_by_symbol(db_session, "AAPL")

    assert found is not None
    assert found.id == security.id
    assert found.symbol == "AAPL"


def test_get_security_by_symbol_returns_none_for_missing_symbol(db_session) -> None:
    assert get_security_by_symbol(db_session, "DOES_NOT_EXIST") is None


def test_get_security_by_symbol_returns_correct_security_when_multiple_exist(db_session) -> None:
    aapl = Security(symbol="AAPL", name="Apple Inc.", exchange="NASDAQ")
    msft = Security(symbol="MSFT", name="Microsoft Corp.", exchange="NASDAQ")
    db_session.add_all([aapl, msft])
    db_session.flush()

    found = get_security_by_symbol(db_session, "MSFT")

    assert found is not None
    assert found.id == msft.id
    assert found.symbol == "MSFT"


def test_get_security_by_symbol_preserves_caller_transaction_ownership(db_session) -> None:
    """Observable, not internal: if the repository had committed on the
    caller's behalf, a rollback issued right after the call would have
    nothing left of the seed insert to undo, and the row would still be
    found afterward within this same session. It isn't -- proving the
    repository performed only a SELECT and left transaction ownership
    with the caller.
    """
    security = Security(symbol="TXNOWNER", name="Txn Owner", exchange="TEST")
    db_session.add(security)
    db_session.flush()

    assert get_security_by_symbol(db_session, "TXNOWNER") is not None

    db_session.rollback()

    assert get_security_by_symbol(db_session, "TXNOWNER") is None


def test_get_security_by_symbol_uses_exact_case_sensitive_matching(db_session) -> None:
    security = Security(symbol="AAPL", name="Apple Inc.", exchange="NASDAQ")
    db_session.add(security)
    db_session.flush()

    assert get_security_by_symbol(db_session, "AAPL") is not None
    assert get_security_by_symbol(db_session, "aapl") is None


def test_create_security_inserts_successfully(db_session) -> None:
    security = create_security(db_session, symbol="GOOG", name="Alphabet Inc.", exchange="NASDAQ")

    assert security.symbol == "GOOG"
    assert security.name == "Alphabet Inc."
    assert security.exchange == "NASDAQ"


def test_create_security_populates_database_generated_id(db_session) -> None:
    security = create_security(db_session, symbol="GOOG", name="Alphabet Inc.", exchange="NASDAQ")

    assert security.id is not None


def test_create_security_does_not_commit(db_session) -> None:
    """Same observable pattern as the get_security_by_symbol transaction-
    ownership test: a rollback issued right after the call must undo the
    insert entirely, proving create_security never committed on the
    caller's behalf.
    """
    create_security(db_session, symbol="GOOG", name="Alphabet Inc.", exchange="NASDAQ")

    assert get_security_by_symbol(db_session, "GOOG") is not None

    db_session.rollback()

    assert get_security_by_symbol(db_session, "GOOG") is None


def test_create_security_rejects_duplicate_symbol(db_session) -> None:
    create_security(db_session, symbol="GOOG", name="Alphabet Inc.", exchange="NASDAQ")

    with pytest.raises(IntegrityError) as excinfo, db_session.begin_nested():
        create_security(db_session, symbol="GOOG", name="Alphabet Class A", exchange="NASDAQ")

    assert _constraint_name(excinfo.value) == "uq_securities_symbol"


def test_list_securities_returns_empty_sequence_for_empty_table(db_session) -> None:
    assert list(list_securities(db_session)) == []


def test_list_securities_returns_multiple_registered_securities(db_session) -> None:
    aapl = Security(symbol="AAPL", name="Apple Inc.", exchange="NASDAQ")
    msft = Security(symbol="MSFT", name="Microsoft Corp.", exchange="NASDAQ")
    db_session.add_all([aapl, msft])
    db_session.flush()

    results = list_securities(db_session)

    assert {security.symbol for security in results} == {"AAPL", "MSFT"}


def test_list_securities_orders_alphabetically_by_symbol(db_session) -> None:
    msft = Security(symbol="MSFT", name="Microsoft Corp.", exchange="NASDAQ")
    aapl = Security(symbol="AAPL", name="Apple Inc.", exchange="NASDAQ")
    goog = Security(symbol="GOOG", name="Alphabet Inc.", exchange="NASDAQ")
    # Deliberately inserted out of alphabetical order.
    db_session.add_all([msft, aapl, goog])
    db_session.flush()

    results = list_securities(db_session)

    assert [security.symbol for security in results] == ["AAPL", "GOOG", "MSFT"]
