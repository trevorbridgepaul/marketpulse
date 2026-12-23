from collections.abc import Sequence

from sqlalchemy import func, select, update
from sqlalchemy.orm import Session, selectinload

from app.models import Watchlist, WatchlistSecurity

_EAGER_LOAD_SECURITIES = selectinload(Watchlist.securities).selectinload(WatchlistSecurity.security)


def _sort_memberships_deterministically(watchlist: Watchlist) -> None:
    """Reorder an already-loaded `watchlist.securities` collection in
    place, by (added_at, id) -- the order the membership was actually
    created in, with `id` as a stable tiebreaker for two memberships added
    within the same transaction/timestamp.

    `list.sort()` is not one of the mutator methods SQLAlchemy's
    `InstrumentedList` instruments (append/remove/insert/pop/extend are);
    it reorders the underlying list in place without emitting any
    collection-mutation event, so this never marks the Session dirty or
    schedules any write -- it only affects what order Python sees the
    already-fetched objects in. No `order_by` was added to the
    `Watchlist.securities` relationship itself (that would require
    touching the already-reviewed model file for a read-only concern), so
    this is applied here, once, right after each eager load.
    """
    watchlist.securities.sort(key=lambda membership: (membership.added_at, membership.id))


def create_watchlist(session: Session, *, name: str) -> Watchlist:
    """Insert a new Watchlist and flush it to PostgreSQL.

    flush() is what makes the database-generated `id` (and the
    `created_at`/`updated_at` server defaults) available on the returned
    object -- same contract as `create_security`. Nothing is committed or
    rolled back here. A duplicate or blank/whitespace-only `name` raises
    IntegrityError (`uq_watchlists_name` / `ck_watchlists_name_not_blank`),
    which propagates to the caller unchanged.
    """
    watchlist = Watchlist(name=name)
    session.add(watchlist)
    session.flush()
    return watchlist


def get_watchlist_by_id(session: Session, watchlist_id: int) -> Watchlist | None:
    """One Watchlist by id, with its memberships and each membership's
    Security eagerly loaded via `selectinload` -- two extra queries total
    (one for `watchlist_securities`, one for the referenced `securities`),
    regardless of how many securities are in the list, never N+1. Returns
    `None` if no such watchlist exists, including for an empty watchlist's
    `securities` (an empty list, not an error). Never writes.
    """
    statement = (
        select(Watchlist).where(Watchlist.id == watchlist_id).options(_EAGER_LOAD_SECURITIES)
    )
    watchlist = session.scalars(statement).one_or_none()
    if watchlist is not None:
        _sort_memberships_deterministically(watchlist)
    return watchlist


def list_watchlists(session: Session) -> Sequence[Watchlist]:
    """Every Watchlist, ordered by name for a deterministic response --
    `name` is enforced UNIQUE, so this ordering alone is enough to make the
    response order stable across calls, mirroring `list_securities`'s own
    ordering by (also unique) `symbol`. Memberships and their Securities
    are eagerly loaded the same way as `get_watchlist_by_id`. Never writes.
    """
    statement = select(Watchlist).order_by(Watchlist.name).options(_EAGER_LOAD_SECURITIES)
    watchlists = session.scalars(statement).all()
    for watchlist in watchlists:
        _sort_memberships_deterministically(watchlist)
    return watchlists


def rename_watchlist(session: Session, watchlist_id: int, *, name: str) -> Watchlist | None:
    """Rename an existing Watchlist and refresh its `updated_at`.

    Issued as a single `UPDATE ... RETURNING` statement, the same pattern
    `upsert_daily_price_bar` uses for the same reason: `updated_at` has no
    ORM/DB-level auto-refresh on write in this schema (by design -- see
    `Watchlist`'s model), so it is set explicitly here, to the
    transaction's own `now()`, never a Python-side timestamp.
    `execution_options={"populate_existing": True}` forces an
    already-identity-mapped `Watchlist` object (e.g. one the caller
    already loaded earlier in this same session) to be refreshed from this
    statement's result rather than silently left stale.

    Returns the updated Watchlist, or `None` if no watchlist with this id
    exists -- the caller decides what that means (e.g. a 404); this
    function makes no HTTP-layer assumption. `id`, `created_at`, and
    existing memberships are untouched; a duplicate or blank name raises
    IntegrityError, propagated unchanged.
    """
    statement = (
        update(Watchlist)
        .where(Watchlist.id == watchlist_id)
        .values(name=name, updated_at=func.now())
        .returning(Watchlist)
    )
    result = session.scalars(statement, execution_options={"populate_existing": True})
    return result.one_or_none()


def delete_watchlist(session: Session, watchlist_id: int) -> bool:
    """Delete a Watchlist by id. Returns `True` if a watchlist was found
    and deleted, `False` if no watchlist with this id existed -- an
    unambiguous not-found outcome for the caller, same shape as
    `remove_security_from_watchlist` below.

    Relies on `Watchlist.securities`' `cascade="all, delete-orphan"` to
    delete membership rows as part of this same flush (backstopped, for
    any write that bypasses the ORM, by the `ON DELETE CASCADE` on
    `watchlist_securities.watchlist_id` itself). Never deletes any
    `Security` -- nothing here touches the `securities` table, and
    `security_id`'s `ON DELETE RESTRICT` would reject that regardless.
    """
    watchlist = session.get(Watchlist, watchlist_id)
    if watchlist is None:
        return False
    session.delete(watchlist)
    session.flush()
    return True


def add_security_to_watchlist(
    session: Session, watchlist_id: int, security_id: int
) -> WatchlistSecurity:
    """Create a membership linking an existing Watchlist to an existing
    Security, and flush it to PostgreSQL.

    Performs no existence pre-check against either id -- PostgreSQL's own
    foreign keys are the authority on whether `watchlist_id`/`security_id`
    refer to real rows, and `uq_watchlist_securities_watchlist_security` is
    the authority on duplicate membership; both are enforced at flush and
    raise IntegrityError, propagated to the caller unchanged, exactly like
    `create_security` does for its own duplicate-symbol case. Nothing is
    committed or rolled back here.
    """
    membership = WatchlistSecurity(watchlist_id=watchlist_id, security_id=security_id)
    session.add(membership)
    session.flush()
    return membership


def remove_security_from_watchlist(session: Session, watchlist_id: int, security_id: int) -> bool:
    """Remove the membership linking a Watchlist to a Security, if one
    exists. Returns `True` if a membership was found and removed, `False`
    if no such membership existed -- an unambiguous not-found outcome for
    the caller, never raising for a missing membership. Never deletes the
    referenced Security or Watchlist themselves, only the join row.
    """
    statement = select(WatchlistSecurity).where(
        WatchlistSecurity.watchlist_id == watchlist_id,
        WatchlistSecurity.security_id == security_id,
    )
    membership = session.scalars(statement).one_or_none()
    if membership is None:
        return False
    session.delete(membership)
    session.flush()
    return True
