from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field, field_validator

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


class _WatchlistNamePayload(BaseModel):
    """Shared `name` validation for the write request bodies below.

    Deliberately separate from the response schemas above -- `WatchlistOut`
    has no such constraint to share, since the database is the sole source
    of truth for an already-persisted name.
    """

    name: str

    @field_validator("name")
    @classmethod
    def _name_must_not_be_blank(cls, value: str) -> str:
        # Mirrors the database's own `ck_watchlists_name_not_blank`
        # (requires at least one non-whitespace character) without
        # normalizing `value` itself -- a name with meaningful leading/
        # trailing whitespace is preserved exactly as given, same as the
        # database constraint allows.
        if not value.strip():
            raise ValueError("name must not be blank")
        return value


class WatchlistCreate(_WatchlistNamePayload):
    pass


class WatchlistRename(_WatchlistNamePayload):
    pass


class AddWatchlistSecurity(BaseModel):
    """Request body for adding an existing, already-registered Security to
    a watchlist by id -- deliberately no symbol-based lookup here; the
    frontend already has ids from the existing securities registry.
    """

    security_id: int = Field(gt=0)
