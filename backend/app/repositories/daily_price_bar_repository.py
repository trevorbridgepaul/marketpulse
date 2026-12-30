from collections.abc import Sequence
from datetime import date
from decimal import Decimal

import sqlalchemy as sa
from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from app.models import DailyPriceBar


def get_daily_price_bars(
    session: Session,
    security_id: int,
    start_date: date,
    end_date: date,
) -> Sequence[DailyPriceBar]:
    """Daily price bars for one security within an inclusive date range,
    ordered by session_date ascending.

    Callers are expected to supply a valid range (start_date <= end_date).
    A backwards range is not rejected here -- it simply matches zero rows,
    since no session_date can be both >= a later start and <= an earlier
    end. Rejecting an invalid range with a clear error is a future
    service/API-layer validation concern, not this repository's.

    Never commits, and never opens a Session of its own -- it only reads
    from the Session the caller supplies.
    """
    statement = (
        select(DailyPriceBar)
        .where(
            DailyPriceBar.security_id == security_id,
            DailyPriceBar.session_date >= start_date,
            DailyPriceBar.session_date <= end_date,
        )
        .order_by(DailyPriceBar.session_date)
    )
    return session.scalars(statement).all()


def get_latest_session_date(session: Session, security_id: int) -> date | None:
    """The most recent session_date already stored for one security, or
    None if it has no daily bars at all.

    Answers only "what is the most recent session date currently stored
    for this security?" -- a single `MAX(session_date)` aggregate, never
    a full row fetch, so this stays O(1) result rows regardless of how
    many bars the security actually has. It does not, and cannot, prove
    that every session between the earliest and this latest date is
    actually present -- a future incremental-refresh caller must not
    treat this value as evidence of historical continuity, only as
    "the latest date already known."

    Never commits, flushes, or rolls back, and never opens a Session of
    its own -- it only reads from the Session the caller supplies, same
    as every other read in this module. A database error propagates to
    the caller unchanged.
    """
    statement = select(func.max(DailyPriceBar.session_date)).where(
        DailyPriceBar.security_id == security_id
    )
    return session.scalar(statement)


def upsert_daily_price_bar(
    session: Session,
    *,
    security_id: int,
    session_date: date,
    open: Decimal,
    high: Decimal,
    low: Decimal,
    close: Decimal,
    volume: int,
) -> DailyPriceBar | None:
    """Idempotently insert or correct one daily price bar.

    INSERT ... ON CONFLICT (security_id, session_date) DO UPDATE ...
    WHERE <mutable column> IS DISTINCT FROM EXCLUDED.<column> (for any of
    open/high/low/close/volume), per ADR 002. A retry with identical
    values is a true no-op: the UPDATE branch never executes, updated_at
    is left completely untouched, and this function returns None so the
    caller can distinguish "nothing changed" from "a row now exists with
    these values" (insert and update both return the ORM entity).

    data_provider/feed are hardcoded to "alpaca"/"iex" -- the only values
    the table's CHECK constraints currently allow; see ADR 002's Known
    Limitation #4 for what changing that would actually require.

    id, security_id, session_date, and created_at are never written by
    the UPDATE branch -- only open, high, low, close, volume, and
    updated_at are.

    Never commits or rolls back; transaction ownership stays entirely
    with the caller.
    """
    insert_statement = pg_insert(DailyPriceBar).values(
        security_id=security_id,
        session_date=session_date,
        open=open,
        high=high,
        low=low,
        close=close,
        volume=volume,
        data_provider="alpaca",
        feed="iex",
    )
    excluded = insert_statement.excluded
    upsert_statement = insert_statement.on_conflict_do_update(
        constraint="uq_daily_price_bars_security_session",
        set_={
            "open": excluded.open,
            "high": excluded.high,
            "low": excluded.low,
            "close": excluded.close,
            "volume": excluded.volume,
            "updated_at": func.now(),
        },
        where=sa.or_(
            DailyPriceBar.open.is_distinct_from(excluded.open),
            DailyPriceBar.high.is_distinct_from(excluded.high),
            DailyPriceBar.low.is_distinct_from(excluded.low),
            DailyPriceBar.close.is_distinct_from(excluded.close),
            DailyPriceBar.volume.is_distinct_from(excluded.volume),
        ),
    ).returning(DailyPriceBar)

    # populate_existing: if this Session already holds a DailyPriceBar
    # object for this row's identity (e.g. returned by an earlier call in
    # this same unit of work), the ORM's default load behavior leaves that
    # already-loaded object's attributes untouched rather than overwriting
    # them with this fresh row -- silently returning stale data on a real
    # update. populate_existing=True forces the identity-mapped object to
    # be refreshed from this statement's result instead.
    rows = session.scalars(upsert_statement, execution_options={"populate_existing": True})
    return rows.one_or_none()
