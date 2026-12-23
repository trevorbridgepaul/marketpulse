from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.dependencies import get_db_session
from app.models import Security, Watchlist
from app.repositories.watchlist_repository import (
    add_security_to_watchlist,
    create_watchlist,
    delete_watchlist,
    get_watchlist_by_id,
    list_watchlists,
    remove_security_from_watchlist,
    rename_watchlist,
)
from app.schemas.watchlist import (
    AddWatchlistSecurity,
    WatchlistCreate,
    WatchlistListResponse,
    WatchlistOut,
    WatchlistRename,
)

router = APIRouter(prefix="/api/v1", tags=["watchlists"])

_DUPLICATE_NAME_CONSTRAINT = "uq_watchlists_name"
_DUPLICATE_MEMBERSHIP_CONSTRAINT = "uq_watchlist_securities_watchlist_security"


def _constraint_name(error: IntegrityError) -> str | None:
    """The violated constraint's name, if the DBAPI driver reports one --
    same technique the repository's own test suite uses to assert on
    specific constraints, applied here to decide which IntegrityError
    cases become an HTTP 409 and which don't.
    """
    return getattr(getattr(error.orig, "diag", None), "constraint_name", None)


def _duplicate_name_conflict(exc: IntegrityError, name: str) -> HTTPException | None:
    if _constraint_name(exc) != _DUPLICATE_NAME_CONSTRAINT:
        return None
    return HTTPException(status_code=409, detail=f"A watchlist named {name!r} already exists")


def _duplicate_membership_conflict(
    exc: IntegrityError, watchlist_id: int, security_id: int
) -> HTTPException | None:
    if _constraint_name(exc) != _DUPLICATE_MEMBERSHIP_CONSTRAINT:
        return None
    return HTTPException(
        status_code=409,
        detail=f"Security {security_id} is already in watchlist {watchlist_id}",
    )


@router.get("/watchlists", response_model=WatchlistListResponse)
def get_watchlists(session: Session = Depends(get_db_session)) -> WatchlistListResponse:
    return WatchlistListResponse(watchlists=list_watchlists(session))


@router.get("/watchlists/{watchlist_id}", response_model=WatchlistOut)
def get_watchlist(watchlist_id: int, session: Session = Depends(get_db_session)) -> WatchlistOut:
    watchlist = get_watchlist_by_id(session, watchlist_id)
    if watchlist is None:
        raise HTTPException(
            status_code=404, detail=f"No watchlist registered for id {watchlist_id!r}"
        )
    return watchlist  # response_model converts via from_attributes


@router.post("/watchlists", response_model=WatchlistOut, status_code=201)
def create_watchlist_route(
    payload: WatchlistCreate, session: Session = Depends(get_db_session)
) -> WatchlistOut:
    try:
        watchlist = create_watchlist(session, name=payload.name)
        session.commit()
    except IntegrityError as exc:
        session.rollback()
        conflict = _duplicate_name_conflict(exc, payload.name)
        if conflict is not None:
            raise conflict from exc
        raise
    except Exception:
        # Not expected to fire for a commit this route makes (no FK or
        # uniqueness concern beyond the one already handled above), but
        # kept as a safety net: guarantees the session is left in a
        # usable, rolled-back state even if a commit fails for some
        # unrelated reason (e.g. the database connection dropping),
        # rather than left needing recovery the caller never performs.
        # A second rollback from `get_db_session`'s own exception
        # handling on the way out is a harmless no-op, never a conflict.
        session.rollback()
        raise
    # Re-fetched rather than returned directly: `commit()` expires every
    # attribute on `watchlist` (this session's default), and this is the
    # same eagerly-loaded, deterministically-ordered shape `GET` already
    # returns -- reusing it here means there's no second, separately
    # written serialization path to keep in sync, and no risk of the
    # nested `securities` collection lazy-loading (N+1) post-commit.
    return get_watchlist_by_id(session, watchlist.id)


@router.patch("/watchlists/{watchlist_id}", response_model=WatchlistOut)
def rename_watchlist_route(
    watchlist_id: int,
    payload: WatchlistRename,
    session: Session = Depends(get_db_session),
) -> WatchlistOut:
    try:
        watchlist = rename_watchlist(session, watchlist_id, name=payload.name)
        if watchlist is not None:
            session.commit()
    except IntegrityError as exc:
        session.rollback()
        conflict = _duplicate_name_conflict(exc, payload.name)
        if conflict is not None:
            raise conflict from exc
        raise
    except Exception:
        session.rollback()
        raise
    if watchlist is None:
        raise HTTPException(
            status_code=404, detail=f"No watchlist registered for id {watchlist_id!r}"
        )
    return get_watchlist_by_id(session, watchlist.id)


@router.delete("/watchlists/{watchlist_id}", status_code=204)
def delete_watchlist_route(watchlist_id: int, session: Session = Depends(get_db_session)) -> None:
    try:
        deleted = delete_watchlist(session, watchlist_id)
        if deleted:
            session.commit()
    except Exception:
        session.rollback()
        raise
    if not deleted:
        raise HTTPException(
            status_code=404, detail=f"No watchlist registered for id {watchlist_id!r}"
        )


@router.post("/watchlists/{watchlist_id}/securities", response_model=WatchlistOut, status_code=201)
def add_watchlist_security_route(
    watchlist_id: int,
    payload: AddWatchlistSecurity,
    session: Session = Depends(get_db_session),
) -> WatchlistOut:
    # Existence pre-checks exist only to give a precise, friendly 404 for
    # each missing resource and to pick watchlist-not-found over
    # security-not-found when both are missing. They are not what makes
    # duplicate membership safe under concurrency -- that's entirely the
    # job of `uq_watchlist_securities_watchlist_security`, caught below;
    # a membership racing in between this check and the insert still
    # raises IntegrityError and still becomes a 409, never a duplicate row.
    if session.get(Watchlist, watchlist_id) is None:
        raise HTTPException(
            status_code=404, detail=f"No watchlist registered for id {watchlist_id!r}"
        )
    if session.get(Security, payload.security_id) is None:
        raise HTTPException(
            status_code=404, detail=f"No security registered for id {payload.security_id!r}"
        )
    try:
        add_security_to_watchlist(session, watchlist_id, payload.security_id)
        session.commit()
    except IntegrityError as exc:
        session.rollback()
        conflict = _duplicate_membership_conflict(exc, watchlist_id, payload.security_id)
        if conflict is not None:
            raise conflict from exc
        raise
    except Exception:
        session.rollback()
        raise
    # Re-fetched for the same reason the write routes above do: a fresh,
    # eagerly-loaded, deterministically-ordered `WatchlistOut` shape with
    # no reliance on what's already attached to `session`'s identity map.
    return get_watchlist_by_id(session, watchlist_id)


@router.delete("/watchlists/{watchlist_id}/securities/{security_id}", status_code=204)
def remove_watchlist_security_route(
    watchlist_id: int, security_id: int, session: Session = Depends(get_db_session)
) -> None:
    if session.get(Watchlist, watchlist_id) is None:
        raise HTTPException(
            status_code=404, detail=f"No watchlist registered for id {watchlist_id!r}"
        )
    try:
        removed = remove_security_from_watchlist(session, watchlist_id, security_id)
        if removed:
            session.commit()
    except Exception:
        session.rollback()
        raise
    if not removed:
        raise HTTPException(
            status_code=404,
            detail=f"Security {security_id} is not a member of watchlist {watchlist_id}",
        )
