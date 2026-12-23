from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.dependencies import get_db_session
from app.repositories.watchlist_repository import get_watchlist_by_id, list_watchlists
from app.schemas.watchlist import WatchlistListResponse, WatchlistOut

router = APIRouter(prefix="/api/v1", tags=["watchlists"])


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
