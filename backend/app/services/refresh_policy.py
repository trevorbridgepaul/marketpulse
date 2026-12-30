"""Pure incremental-refresh date-range policy.

Decides *what date range to request* for a convenient "catch me up"
refresh of one already-registered security, given only the latest
`session_date` already stored for it (or `None`) and an explicit
"today" supplied by the caller. This module does no I/O of any kind: no
database session, no HTTP client, no system clock. The caller is
expected to resolve `latest_ingested_date` from
`daily_price_bar_repository` (e.g. `max(session_date)` for a security)
and `today` from the America/New_York calendar -- the same convention
`app/market_data/daily_bar.py` already uses to derive `session_date`
itself -- and pass both in explicitly.

This module produces a *range*, never a decision to actually fetch or
persist anything. Nothing here calls `ingest_daily_bars`,
`AlpacaBarsClient`, or any repository function; wiring this policy's
output into the existing ingestion path is a later, separate
integration step.

Three possible outcomes, modeled as distinct frozen dataclasses rather
than one dataclass with a status flag -- callers are expected to
`isinstance`-narrow on the result, matching this codebase's existing
preference for explicit types over stringly-typed status fields (see
`AlpacaClientError`'s exception hierarchy for the same philosophy
applied to failures instead of results):

- `RefreshRange` -- a single, bounded `[start, end]` inclusive range,
  already guaranteed to respect `max_request_span_days` (90 by
  default, matching `market_data_cli.py`'s own `_MAX_RANGE_DAYS` and
  `backfill_runner.py`'s `MAX_CHUNK_DAYS`), ready to pass to
  `ingest_daily_bars` unchanged.
- `BackfillRequired` -- the gap between the latest stored observation
  and the safe refresh end date is too large to close in one call.
  Emitted instead of silently requesting a truncated range and letting
  a caller mistake that for a complete catch-up.
- `InconsistentLatestDate` -- `latest_ingested_date` is not strictly
  before the safe end date (i.e. the database claims to already have
  today's or a future observation). Returned rather than silently
  clamped or coerced into some "corrected" date -- an inconsistency
  like this reflects a database or caller bug that deserves to surface,
  not be papered over.

`MAX_REQUEST_SPAN_DAYS` below intentionally duplicates
`market_data_cli.py`'s `_MAX_RANGE_DAYS` value rather than importing
it: `scripts/` already depends on `app/` (never the other way), and
this module lives in `app/services/`, so importing from `scripts/`
here would invert that dependency direction. A future CLI-integration
phase may choose to have `market_data_cli.py` import this module's
constant instead, to remove the duplication -- not done here, since
that would touch files this phase is explicitly scoped not to modify.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, timedelta

MAX_REQUEST_SPAN_DAYS = 90
"""Mirrors `market_data_cli.py`'s `_MAX_RANGE_DAYS` / `backfill_runner.py`'s
`MAX_CHUNK_DAYS` (90 calendar days, inclusive of both endpoints) -- the
existing single-call cap this policy's output must always respect."""

DEFAULT_OVERLAP_DAYS = 7
"""How many of the most-recently-ingested calendar days are
re-requested alongside anything new, to give a provider-side historical
correction a chance to be reprocessed. See the module-level docstring
and the Phase 1 report for why 7 was chosen and what it can and cannot
catch."""

DEFAULT_INITIAL_LOOKBACK_DAYS = 30
"""How far back to look when a security has no stored history at all.
Deliberately small and bounded -- a real, longer backfill is
`backfill_runner.py`'s job, not this policy's."""


@dataclass(frozen=True)
class RefreshRange:
    """A single, bounded, inclusive `[start, end]` range -- already
    verified to span at most `max_request_span_days` days and to never
    reach today or a future date. Pass directly as `ingest_daily_bars`'s
    own `start`/`end` arguments; nothing further needs validating."""

    start: date
    end: date


@dataclass(frozen=True)
class BackfillRequired:
    """Catching up from `latest_ingested_date` through the safe end date,
    plus the usual correction overlap, would require a request wider
    than `max_request_span_days` -- too large to satisfy safely in one
    incremental call. No range is returned here on purpose: silently
    truncating one would let a caller treat a partial catch-up as
    complete. Resolve this with a real historical backfill (see
    `backfill_runner.py`) starting no later than `earliest_missing_date`,
    then retry an incremental refresh."""

    earliest_missing_date: date
    latest_ingested_date: date
    safe_end_date: date
    reason: str


@dataclass(frozen=True)
class InconsistentLatestDate:
    """`latest_ingested_date` is not strictly before the safe end date
    (`today` minus one day) -- the caller's own database state claims an
    observation for today or a future date, which this policy never
    requests and therefore never expects to already have. Returned
    rather than silently clamping `latest_ingested_date` back to
    something "safe", which would hide a real data/caller inconsistency
    instead of surfacing it."""

    latest_ingested_date: date
    today: date
    reason: str


RefreshDecision = RefreshRange | BackfillRequired | InconsistentLatestDate


def _require_positive_int(name: str, value: int) -> None:
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        raise ValueError(f"{name} must be a positive integer")


def compute_refresh_range(
    latest_ingested_date: date | None,
    today: date,
    *,
    overlap_days: int = DEFAULT_OVERLAP_DAYS,
    initial_lookback_days: int = DEFAULT_INITIAL_LOOKBACK_DAYS,
    max_request_span_days: int = MAX_REQUEST_SPAN_DAYS,
) -> RefreshDecision:
    """Decide what `[start, end]` range (if any) a refresh should request.

    `today` is never read from the system clock here -- the caller
    supplies it explicitly, resolved from the America/New_York calendar
    (the same convention `app/market_data/daily_bar.py` already uses for
    `session_date` itself), so this function stays pure and deterministic.

    The returned end date is always `today - 1 day` ("yesterday") when a
    range is returned at all -- this policy never requests `today` itself
    (whose trading session may still be in progress with no official
    trading calendar to consult) and never a future date.

    `overlap_days` (default 7): when history already exists, the
    returned range's start reaches `overlap_days - 1` days before
    `latest_ingested_date` -- an inclusive window of exactly
    `overlap_days` calendar days whose *last* day is
    `latest_ingested_date` itself. Re-requesting already-stored days is
    intentional: `upsert_daily_price_bar`'s existing idempotent
    `ON CONFLICT ... WHERE IS DISTINCT FROM` upsert already makes an
    identical re-fetch a no-op, and applies a genuine provider
    correction automatically if one occurred within that window. A
    correction issued further back than the overlap window is not
    caught by this policy -- see the Phase 1 report for that trade-off.

    `initial_lookback_days` (default 30): used only when
    `latest_ingested_date is None` (no stored history at all) -- the
    returned range is the `initial_lookback_days` calendar days ending
    yesterday. A longer initial backfill remains
    `backfill_runner.py`'s job, never this policy's.

    `max_request_span_days` (default `MAX_REQUEST_SPAN_DAYS`, 90): the
    existing single-call cap this policy's returned range must never
    exceed. When closing the full gap (overlap included) would exceed
    it, `BackfillRequired` is returned instead of a truncated range.

    Raises `ValueError` for a `today` so early (at or before
    `date.min`) that "yesterday" itself cannot be represented -- a
    caller error, not a normal outcome this function models as a typed
    result.
    """
    _require_positive_int("overlap_days", overlap_days)
    _require_positive_int("initial_lookback_days", initial_lookback_days)
    _require_positive_int("max_request_span_days", max_request_span_days)

    if today <= date.min:
        raise ValueError(
            f"today ({today}) is at or before date.min -- there is no valid "
            "'yesterday' to compute a refresh end date from"
        )
    end_date = today - timedelta(days=1)

    if latest_ingested_date is None:
        start = _subtract_days_clamped(end_date, initial_lookback_days - 1)
        return RefreshRange(start=start, end=end_date)

    if latest_ingested_date > end_date:
        return InconsistentLatestDate(
            latest_ingested_date=latest_ingested_date,
            today=today,
            reason=(
                f"latest ingested date {latest_ingested_date} is not before the safe "
                f"refresh end date {end_date} (today={today}); refusing to compute a "
                "refresh range from a database state that claims to already have "
                "today's or a future observation"
            ),
        )

    overlap_start = _subtract_days_clamped(latest_ingested_date, overlap_days - 1)
    candidate_span_days = (end_date - overlap_start).days + 1

    if candidate_span_days <= max_request_span_days:
        return RefreshRange(start=overlap_start, end=end_date)

    earliest_missing_date = latest_ingested_date + timedelta(days=1)
    return BackfillRequired(
        earliest_missing_date=earliest_missing_date,
        latest_ingested_date=latest_ingested_date,
        safe_end_date=end_date,
        reason=(
            f"the gap between the latest stored observation ({latest_ingested_date}) "
            f"and the safe refresh end date ({end_date}) is too large for one "
            f"incremental request (would require {candidate_span_days} days, "
            f"exceeding the {max_request_span_days}-day per-call cap); run a "
            f"historical backfill (see backfill_runner.py) starting no later than "
            f"{earliest_missing_date}, then retry an incremental refresh"
        ),
    )


def _subtract_days_clamped(value: date, days: int) -> date:
    """`value - timedelta(days=days)`, clamped so it never underflows past
    `date.min`. Mirrors `backfill_runner.py`'s own `chunk_date_range`
    technique of bounding a delta *before* applying it, rather than
    attempting the arithmetic and catching `OverflowError` after the
    fact -- relevant only for a contrived `today` supplied near the very
    beginning of `date`'s representable range, never in real use."""
    days_available = (value - date.min).days
    return value - timedelta(days=min(days, days_available))
