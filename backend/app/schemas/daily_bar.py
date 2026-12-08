from datetime import date
from decimal import Decimal

from pydantic import BaseModel, ConfigDict


class DailyBarOut(BaseModel):
    """One daily OHLCV bar.

    `open`/`high`/`low`/`close` serialize as JSON *strings* -- Pydantic
    v2's actual default for `Decimal` fields in this project's installed
    FastAPI/Pydantic versions (verified directly against a real response,
    not assumed), e.g. `"178.0800"`, never a bare JSON number. That means
    no client's JSON parser can silently round-trip a price through a
    64-bit float on the way in. A TypeScript client should treat these as
    opaque decimal strings for display, or parse them with a decimal-safe
    library before doing arithmetic -- never `parseFloat` a value that
    feeds back into a calculation.

    `volume` is a plain JSON integer. Real daily share volume is nowhere
    near JavaScript's 2**53 safe-integer ceiling today, but the column
    itself is BIGINT (up to 2**63 - 1) -- if that ever became a practical
    concern, the fix is changing this field's wire representation (e.g.
    to a string), not redesigning the database column. Not worth doing
    speculatively now.
    """

    model_config = ConfigDict(from_attributes=True)

    session_date: date
    open: Decimal
    high: Decimal
    low: Decimal
    close: Decimal
    volume: int
    data_provider: str
    feed: str


class DailyBarHistoryResponse(BaseModel):
    symbol: str
    security_id: int
    start: date
    end: date
    bars: list[DailyBarOut]
