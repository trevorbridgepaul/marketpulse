from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import Security


def get_security_by_symbol(session: Session, symbol: str) -> Security | None:
    statement = select(Security).where(Security.symbol == symbol)
    return session.scalars(statement).one_or_none()
