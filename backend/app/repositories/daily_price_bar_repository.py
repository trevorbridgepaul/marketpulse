from collections.abc import Sequence
from datetime import date

from sqlalchemy import select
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
