from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from typing import Protocol

from sqlalchemy.orm import Session

from app.market_data.daily_bar import transform_daily_bar
from app.models import Security
from app.providers.alpaca_client import AlpacaDailyBar
from app.repositories.daily_price_bar_repository import upsert_daily_price_bar


class DailyBarSource(Protocol):
    """The exact surface this service depends on from an Alpaca client --
    declared here, at the point of use, so a test can satisfy it with a
    plain fake and never touch httpx. `AlpacaBarsClient` already satisfies
    this structurally; nothing about it needs to change."""

    def get_daily_bars(self, symbol: str, start: date, end: date) -> list[AlpacaDailyBar]: ...


@dataclass(frozen=True)
class IngestionResult:
    """What happened during one `ingest_daily_bars` call.

    `bars_written` counts every bar for which `upsert_daily_price_bar`
    returned a row -- a fresh insert and a correction are both counted
    here identically, because the repository's own return value cannot
    tell them apart (by design, see its docstring). `bars_unchanged`
    counts a true no-op retry (the repository returned None).

    These counts describe operations performed within the caller's
    transaction, not necessarily committed database changes -- if the
    caller's transaction is rolled back (or never committed), none of
    this persists, even though a result was returned reporting it.
    """

    symbol: str
    security_id: int
    start: date
    end: date
    bars_fetched: int
    bars_written: int
    bars_unchanged: int


def ingest_daily_bars(
    session: Session,
    client: DailyBarSource,
    *,
    security_id: int,
    symbol: str,
    start: date,
    end: date,
) -> IngestionResult:
    """Fetch, validate, and persist one symbol's complete daily-bar history
    for a date range against an already-identified Security.

    Sequence, strictly in this order:
      1. Fetch the complete history from the provider (HTTP only; the
         Session is not touched yet).
      2. Transform and validate every bar (pure; still no Session access).
         If any single bar is invalid, the whole call fails here, before
         any database work begins -- never a partial write.
      3. Verify `security_id` actually refers to a Security whose symbol
         is `symbol` (the first and only read against `session`).
      4. Upsert every validated bar via the existing repository function.

    Never commits or rolls back -- the caller owns the transaction via
    `session`. On any exception, nothing special happens here; the
    caller's transaction manager (e.g. `session_scope`) is relied on to
    roll back whatever this call already wrote.

    Does not create, update, or otherwise resolve a Security by symbol --
    only reads one that must already exist, identified by `security_id`.
    This is a verification check only. It does not solve ADR 002's
    broader ticker-reuse limitation (`symbol` is only a UNIQUE column, not
    a permanent identity -- a ticker can be renamed or recycled after a
    delisting without violating any constraint); it only catches a caller
    supplying a `security_id`/`symbol` pair that do not actually
    correspond to each other right now.
    """
    raw_bars = client.get_daily_bars(symbol, start, end)
    validated_bars = [transform_daily_bar(symbol, bar) for bar in raw_bars]

    _verify_security_identity(session, security_id=security_id, symbol=symbol)

    bars_written = 0
    bars_unchanged = 0
    for validated_bar in validated_bars:
        upserted = upsert_daily_price_bar(
            session,
            security_id=security_id,
            session_date=validated_bar.session_date,
            open=validated_bar.open,
            high=validated_bar.high,
            low=validated_bar.low,
            close=validated_bar.close,
            volume=validated_bar.volume,
        )
        if upserted is None:
            bars_unchanged += 1
        else:
            bars_written += 1

    return IngestionResult(
        symbol=symbol,
        security_id=security_id,
        start=start,
        end=end,
        bars_fetched=len(raw_bars),
        bars_written=bars_written,
        bars_unchanged=bars_unchanged,
    )


def _verify_security_identity(session: Session, *, security_id: int, symbol: str) -> None:
    security = session.get(Security, security_id)
    if security is None:
        raise ValueError(f"No Security exists with id={security_id!r}")
    if security.symbol != symbol:
        raise ValueError(
            f"Security id={security_id!r} has symbol {security.symbol!r}, "
            f"not the requested symbol {symbol!r}"
        )
