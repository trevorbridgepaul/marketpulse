from datetime import datetime

from pydantic import BaseModel, ConfigDict

from app.schemas.security import SecurityOut


class WatchlistSecurityOut(BaseModel):
    """API representation of one watchlist membership -- the referenced
    Security plus the membership's own `added_at`, never the membership
    row's internal `id`/`watchlist_id`/`security_id` columns.
    """

    model_config = ConfigDict(from_attributes=True)

    security: SecurityOut
    added_at: datetime


class WatchlistOut(BaseModel):
    """API representation of a Watchlist with its securities nested --
    field names match the ORM model's own columns, plus `securities` for
    the (already eagerly-loaded, already deterministically-ordered)
    membership collection.
    """

    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    created_at: datetime
    updated_at: datetime
    securities: list[WatchlistSecurityOut]


class WatchlistListResponse(BaseModel):
    watchlists: list[WatchlistOut]
