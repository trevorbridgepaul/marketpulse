from collections.abc import Generator

from sqlalchemy.orm import Session

from app.database import session_scope


def get_db_session() -> Generator[Session, None, None]:
    """FastAPI dependency wrapping the existing `session_scope` contract.

    Reuses the single shared engine/session factory already configured in
    `app.database` -- no new engine, no new transaction model. Read routes
    never call `session.commit()` themselves. If a route raises, FastAPI
    throws that exception back into this generator at the `yield` point,
    so `session_scope`'s own rollback-then-close behavior applies exactly
    as it already does everywhere else in this codebase.
    """
    with session_scope() as session:
        yield session
