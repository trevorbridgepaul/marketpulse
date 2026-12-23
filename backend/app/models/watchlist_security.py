from datetime import datetime
from typing import TYPE_CHECKING

from sqlalchemy import BigInteger, DateTime, ForeignKey, Identity, UniqueConstraint, func
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base

if TYPE_CHECKING:
    from app.models.security import Security
    from app.models.watchlist import Watchlist


class WatchlistSecurity(Base):
    __tablename__ = "watchlist_securities"
    __table_args__ = (
        UniqueConstraint(
            "watchlist_id", "security_id", name="uq_watchlist_securities_watchlist_security"
        ),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(always=True), primary_key=True)
    watchlist_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("watchlists.id", ondelete="CASCADE"), nullable=False
    )
    security_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("securities.id", ondelete="RESTRICT"), nullable=False
    )
    added_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    watchlist: Mapped["Watchlist"] = relationship(back_populates="securities")
    # Deliberately one-directional: Security gains no reverse relationship
    # here (no `back_populates`) -- nothing in this codebase yet needs to
    # navigate from a Security to the watchlists that contain it, and the
    # Security model itself is left untouched by this feature.
    security: Mapped["Security"] = relationship()
