# 006. Watchlist Observed-Window Return Semantics

## Status

Accepted

## Context

The Watchlist Performance Overview lets a user select a watchlist and
see each of its current members' own historical price return over an
applied date range. The existing daily-bars API
(`/api/v1/securities/{symbol}/daily-bars`) returns ascending
observations that fall inside the requested `[start, end]` dates, but
it supplies none of the following: an exchange trading calendar,
complete-trading-session coverage metadata, a security's listing-date
metadata, or a total historical-availability boundary — confirmed
directly by inspecting the route, the ingestion/transformation layer,
and the database schema, not assumed. A requested range can therefore
return fewer observations than the number of real trading sessions it
spans, for reasons the API itself cannot distinguish: a calendar
holiday, a genuinely missing/un-ingested session, or a development
database that simply has not been backfilled past a certain date (see
[README.md](../../README.md), Historical Market Data Ingestion).

Some decision was needed about what, exactly, a per-member "return"
claims to represent given that uncertainty, and about what counts as
usable input to a watchlist-level summary (best/worst performer,
positive/negative/unchanged counts).

## Decision

- Display an **observed-window return** for each member: computed from
  that member's own actual first and last available observations
  inside the requested range, never assumed to represent the full
  requested calendar period.
- Reuse the existing `computePerformanceMetrics(bars).periodReturnPercent`
  calculation (`frontend/src/lib/performanceMetrics.ts`) verbatim — the
  same scaled-`bigint` close-to-close arithmetic already powering the
  dashboard's performance metrics panel. No new return-calculation
  logic was introduced for this feature.
- Include the actual observed start/end dates
  (`observedStart`/`observedEnd`) and whether each one exactly matches
  the requested date (`startMatchesRequested`/`endMatchesRequested`) as
  plain, factual metadata alongside the return.
- **Do not claim verified full-period coverage.** An exact start/end
  match is reported as an observed fact only — it is never relabeled
  "complete coverage," since no trading calendar exists to confirm
  every session in between was actually observed.
- Include every valid `'observed'` member's return in the
  watchlist-level summary's security counts (positive/negative/
  unchanged) and in best/worst-performer selection — a mismatched edge
  never excludes an otherwise valid, computable return from anything.
- Exclude `'unavailable'` (no-data, insufficient-observations,
  invalid-price) and `'failed'` (request error) members from those same
  counts and from best/worst — a missing or failed result is never
  treated as, or silently counted as, a 0% return.
- Do not compute an aggregate portfolio or average watchlist return —
  only independent, per-member figures and per-member summary
  classification exist.

## Alternatives Considered

- **Treat an exact requested-edge match as proof of complete
  coverage** — rejected: matching start/end dates say nothing about
  whether every session strictly between them was actually observed,
  and would misclassify an ordinary non-trading-day boundary (a
  weekend, a holiday) as some kind of data-quality signal it isn't.
- **An arbitrary calendar-day tolerance around the requested edges**
  (e.g. "within 3 days counts as complete") — rejected: it cannot
  distinguish a holiday from a genuinely missing session, and any
  chosen threshold would be an arbitrary number with no basis in this
  application's actual data.
- **Reuse `comparisonReturns.ts`'s shared-baseline methodology** (see
  [ADR 003](003-comparison-baseline-methodology.md)) — rejected: that
  methodology exists specifically to make *different* securities
  visually comparable against one shared starting point on one chart.
  A watchlist's per-member summary has the opposite goal — each
  member's own independent performance — and forcing a shared baseline
  here would incorrectly tie one member's reported window to whichever
  other member's history starts latest.
- **Display an average or equal-weighted return as the watchlist's
  "portfolio performance"** — rejected: this application has no
  holdings, position sizes, or weights for any watchlist member, so any
  such figure would misrepresent itself as a portfolio return it
  structurally cannot be.
- **Introduce an official exchange trading calendar or new
  coverage-metadata backend support** — deferred as beyond this
  feature's scope; the application has no such data source today, and
  adding one is a separate, larger backend effort unrelated to how this
  feature presents whatever data already exists.

## Consequences

- Every return and date shown is honest and directly verifiable against
  this installation's own already-ingested data — nothing is
  fabricated, forward-filled, or implied beyond what was actually
  observed.
- The existing, already-tested performance calculation is reused
  unchanged, rather than duplicated or reimplemented for this feature.
- Some observed windows are shorter than the calendar range the user
  actually selected — this is surfaced as factual metadata
  (`observedStart`/`observedEnd`, the match flags) rather than hidden.
- Stale or incomplete historical data in a given installation (e.g. a
  development database not backfilled through today) is explicitly
  identifiable from the actual observed dates shown, rather than
  silently misrepresented as current.
- Trading-session completeness cannot be, and is never claimed to be,
  guaranteed by this feature.
- Adding a real trading-calendar or coverage-metadata data source later
  is additive: it would let a future version distinguish "holiday" from
  "missing session" explicitly, without changing how the observed
  return itself is calculated or which members are eligible for the
  summary.
