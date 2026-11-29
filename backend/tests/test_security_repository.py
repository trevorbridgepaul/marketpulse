"""PostgreSQL integration tests for get_security_by_symbol.

Uses the existing `db_session` fixture (see test_database_constraints.py
for that fixture's own isolation guarantees) -- no new session or
transaction infrastructure is introduced here.
"""

from app.models import Security
from app.repositories.security_repository import get_security_by_symbol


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
