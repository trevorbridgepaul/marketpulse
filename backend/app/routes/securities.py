from datetime import date

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.dependencies import get_db_session
from app.repositories.daily_price_bar_repository import get_daily_price_bars
from app.repositories.security_repository import get_security_by_symbol, list_securities
from app.schemas.daily_bar import DailyBarHistoryResponse
from app.schemas.security import SecurityListResponse, SecurityOut

router = APIRouter(prefix="/api/v1", tags=["securities"])


@router.get("/securities", response_model=SecurityListResponse)
def get_securities(session: Session = Depends(get_db_session)) -> SecurityListResponse:
    return SecurityListResponse(securities=list_securities(session))


@router.get("/securities/{symbol}", response_model=SecurityOut)
def get_security(symbol: str, session: Session = Depends(get_db_session)) -> SecurityOut:
    security = get_security_by_symbol(session, symbol)
    if security is None:
        raise HTTPException(status_code=404, detail=f"No security registered for symbol {symbol!r}")
    return security  # response_model converts via from_attributes


@router.get("/securities/{symbol}/daily-bars", response_model=DailyBarHistoryResponse)
def get_security_daily_bars(
    symbol: str,
    start: date,
    end: date,
    session: Session = Depends(get_db_session),
) -> DailyBarHistoryResponse:
    security = get_security_by_symbol(session, symbol)
    if security is None:
        raise HTTPException(status_code=404, detail=f"No security registered for symbol {symbol!r}")
    if start > end:
        raise HTTPException(
            status_code=422, detail=f"start ({start}) must not be after end ({end})"
        )

    bars = get_daily_price_bars(session, security.id, start, end)
    return DailyBarHistoryResponse(
        symbol=symbol, security_id=security.id, start=start, end=end, bars=bars
    )
