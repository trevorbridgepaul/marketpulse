# 007. Incremental Historical Market-Data Refresh Policy

## Status

Accepted

## Context

By the time this decision was needed, the historical-data ingestion
stack was already robust and complete: a retrying, paginating Alpaca
provider client, a strict provider-independent validation/
transformation layer, an idempotent `ON CONFLICT ... DO UPDATE ...
WHERE IS DISTINCT FROM` upsert repository function (ADR 002), and an
`ingest_daily_bars` service composing all of it with a caller-owned
transaction boundary. Two CLI entry points already existed on top of
that stack: `market_data_cli.py ingest-history` (one symbol, one
explicit `--start`/`--end`, capped at 90 inclusive calendar days per
call) and `backfill_runner.py` (the same command, chunked across
multiple symbols and longer ranges).

Both existing entry points require the operator to type exact dates
every time. There was no convenient way to say "bring every
already-registered security up to date" without first looking up each
one's own latest stored date and computing a sensible range by hand.
At the same time, this backend has **no official exchange trading
calendar and no completeness metadata of any kind** — confirmed
directly by inspecting the schema and the ingestion code, not assumed
— so any policy for "what to request next" has to work honestly
within that gap rather than pretend it doesn't exist.

## Decision

- **Use the latest already-stored `session_date` as the refresh
  anchor** for a given security (`get_latest_session_date`, a new,
  minimal, read-only `MAX(session_date)` repository query) — not a
  separate ingestion-state table, and not "today" itself.
- **A seven-calendar-day inclusive overlap**, anchored on that latest
  stored date: the computed range's start reaches six days before it,
  so the request always re-covers the latest stored date and the six
  days before it, in addition to anything genuinely new. This exists
  specifically to give a same-week provider correction a chance to be
  reprocessed through the existing idempotent upsert — it is a chosen
  trade-off, not a guarantee that every possible correction window is
  covered.
- **Yesterday in America/New_York as the safe end date** — resolved
  once per CLI invocation and reused for every security in that run,
  never read per security and never today's own date, since today's
  session may still be in progress with no trading calendar to confirm
  otherwise.
- **A thirty-day initial lookback** when a security has no stored
  history at all — bounded deliberately so this path is never mistaken
  for, or relied on as a substitute for, a real backfill.
- **A ninety-day maximum inclusive request**, matching the existing
  single-call cap `ingest-history`/`backfill_runner.py` already
  enforce. When the full proposed window (overlap included) would
  exceed it, the policy returns an explicit `BackfillRequired` outcome
  — naming the earliest missing date — instead of silently requesting
  a truncated range that could be mistaken for a complete catch-up.
- **An explicit `InconsistentLatestDate` outcome** when the latest
  stored date is not strictly before the computed safe end date (i.e.
  the database already claims an observation for today or a future
  date) — surfaced rather than silently clamped or ignored.
- **Three explicit, mutually-exclusive CLI modes** — `--plan-only`
  (reads and prints only, no provider call, no write, no credentials
  needed), `--dry-run` (a real provider request and real SQL,
  committed nowhere), `--execute` (committed per security) — with no
  default execution mode, so an accidental real write requires an
  explicit, deliberate flag every time.
- **Per-security transaction isolation**: each security is fetched,
  validated, and upserted inside its own transaction; one security's
  failure never rolls back, or blocks the attempt of, another
  independent security.
- **Reuse, not reimplementation**, of the existing provider client,
  validation layer, and upsert repository function, unchanged — this
  feature is a planning/orchestration layer on top of already-proven
  code, never a parallel ingestion path.

## Alternatives Considered

- **Fetch only the dates strictly after the latest stored date, with
  no overlap** — rejected: this would never give a same-week provider
  correction any chance to be reprocessed; the small cost of
  re-requesting a handful of already-stored days (made cheap and safe
  by the existing idempotent upsert) buys real, if bounded, correction
  coverage.
- **Fetch the entire available history on every run** — rejected: far
  more provider load than necessary for a routine refresh, and
  `backfill_runner.py` already exists for genuinely long historical
  ranges; this feature is explicitly for the common "catch me up"
  case, not a substitute for a deliberate backfill.
- **Silently truncate a too-large gap to fit the 90-day cap** —
  rejected: a caller would have no way to distinguish a truncated,
  partial catch-up from a genuinely complete one; `BackfillRequired`
  makes that gap an explicit, visible outcome instead.
- **Automatically ingest through today, including a possibly
  in-progress session** — rejected: with no trading calendar to
  confirm a session's actual state, requesting through today risks
  storing an incomplete or not-yet-finalized observation; capping at
  yesterday is the simplest policy that structurally avoids this,
  at the cost of trailing real time by one additional day.
- **Add a formal exchange trading-calendar subsystem** — deferred:
  would resolve the "is this gap a holiday or genuinely missing data"
  ambiguity more precisely, but is a substantial, separate effort with
  no current requirement forcing it; this feature works honestly
  within the gap instead of pretending to close it.
- **Add a dedicated ingestion-state/progress table** (e.g. explicitly
  tracking "last successful refresh" per security, independent of the
  data itself) — rejected for now: `MAX(session_date)` against the
  existing `daily_price_bars` table already answers the one question
  this feature needs, with no new schema or migration; a dedicated
  state table would be justified only if a future requirement needed
  to track something `MAX(session_date)` genuinely can't express.
- **A background worker process** (e.g. a long-running Python
  service polling for refresh opportunities) — rejected per this
  project's own stated engineering principles (CLAUDE.md: avoid
  introducing new long-running infrastructure without a clear
  architectural reason) and ADR 001's layered-monolith reasoning; a
  manually- or locally-scheduled CLI command is proportionate to a
  once-daily local refresh need.
- **Schedule this command via GitHub Actions** — rejected outright:
  GitHub Actions runners have no network path to a developer's own
  `127.0.0.1`-bound local PostgreSQL instance; this would require
  either a publicly reachable database or a different storage target
  entirely, neither of which this feature's actual need justifies.
  **Not implemented in any form** — only a manually-invoked local CLI
  command exists today.
- **Require whole-run transaction atomicity** (every security's write
  succeeds or the entire run is rolled back together) — rejected: this
  would make one security's provider hiccup block every other,
  unrelated security's genuinely successful refresh, for no benefit —
  the securities are independent of each other by construction.

## Consequences

- A repeatable, bounded refresh workflow exists for already-registered
  securities, without the operator needing to look up or compute a
  date range by hand.
- No duplicate rows are possible — the existing `UNIQUE(security_id,
  session_date)` constraint and idempotent upsert are reused unchanged.
- A recent (same-week) provider correction can be incorporated
  automatically on the next routine refresh, within the fixed 7-day
  overlap window; an older correction is not caught by this policy and
  would require a manual, explicit re-ingestion of that specific range.
- A security with a large gap since its last refresh is never silently
  given a partial, misleadingly-labeled catch-up — it is routed,
  explicitly, toward the existing backfill tooling instead.
- **Interior missing observations are not detected automatically** by
  this feature — `get_latest_session_date` establishes only that one
  bar exists on the latest date, nothing about continuity before it;
  a gap strictly between two already-stored dates would not surface as
  `BackfillRequired` (which only looks at the *trailing* gap to
  "today") and would require a separate, manual check to discover.
- **No guarantee of official-exchange-calendar completeness** is made
  or implied anywhere in this feature — a missing calendar date is
  reported as absent, consistent with every other part of this
  backend's existing, documented stance (ADR 002).
- **No background scheduling exists yet.** This remains a manually
  invoked CLI command; any future automation is a separate, explicit
  decision an operator would make locally, not something this ADR
  authorizes or assumes is already running.
- **Overlapping, independently-run invocations of this command** (e.g.
  a human running it by hand while, hypothetically, some future local
  schedule also fires) are not corrupting — the per-row upsert is
  atomic — but could cause redundant provider requests and database
  work. No run-level locking exists to prevent this; it is an accepted
  gap, not a currently-observed problem.
