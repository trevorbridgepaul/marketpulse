from collections.abc import Sequence

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import Security


def get_security_by_symbol(session: Session, symbol: str) -> Security | None:
    statement = select(Security).where(Security.symbol == symbol)
    return session.scalars(statement).one_or_none()


def list_securities(session: Session) -> Sequence[Security]:
    """Every registered Security, ordered by symbol for a deterministic
    response. Never commits, and never opens a Session of its own."""
    statement = select(Security).order_by(Security.symbol)
    return session.scalars(statement).all()


def create_security(
    session: Session,
    *,
    symbol: str,
    name: str,
    exchange: str,
) -> Security:
    """Insert a new Security and flush it to PostgreSQL.

    flush() is what makes the database-generated `id` (and other server
    defaults) available on the returned object. Note that flush()
    synchronizes *all* of this Session's currently pending changes, not
    only this one object -- any other unflushed work the caller already
    added to the same session is sent to PostgreSQL as part of this same
    flush. Nothing is committed or rolled back here; a duplicate `symbol`
    raises IntegrityError, which propagates to the caller unchanged.
    """
    security = Security(symbol=symbol, name=name, exchange=exchange)
    session.add(security)
    session.flush()
    return security
