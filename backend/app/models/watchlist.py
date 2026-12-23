from datetime import datetime
from typing import TYPE_CHECKING

from sqlalchemy import BigInteger, CheckConstraint, DateTime, Identity, Text, UniqueConstraint, func
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base

if TYPE_CHECKING:
    from app.models.watchlist_security import WatchlistSecurity


class Watchlist(Base):
    __tablename__ = "watchlists"
    __table_args__ = (
        UniqueConstraint("name", name="uq_watchlists_name"),
        # `trim()` only strips literal space characters in PostgreSQL, not
        # tabs/newlines -- a POSIX regex requiring at least one non-
        # whitespace character catches every blank/whitespace-only case,
        # not just all-space ones.
        CheckConstraint(r"name ~ '\S'", name="ck_watchlists_name_not_blank"),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(always=True), primary_key=True)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    securities: Mapped[list["WatchlistSecurity"]] = relationship(
        back_populates="watchlist", cascade="all, delete-orphan"
    )
