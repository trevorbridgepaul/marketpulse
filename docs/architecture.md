# Architecture Overview

MarketPulse is a layered monolith, not a microservices system — see
[ADR 001](decisions/001-layered-monolith.md) for the reasoning.

## Current State vs. Planned Integration

The diagram below shows what currently runs and connects locally
versus what is still planned. Solid boxes and arrows describe the
real, verified state of each component today; dashed arrows are
**planned** connections that do not exist in code yet.

The backend's repository layer and Alembic migrations connect
directly to PostgreSQL and are verified by integration tests run
against a real PostgreSQL database. Read-only `/api/v1/securities`
routes now call into that layer to serve registered securities and
their historical daily bars. The React frontend's dashboard shell
calls those routes directly (through a typed API client and a Vite
dev proxy) to let a user select a security, choose a date range, and
see a basic price summary, an interactive historical price chart
(`HistoricalPriceChart`), and a performance metrics panel
(`PerformanceMetrics`) — the metrics are computed client-side, in
pure TypeScript, from the same daily-bars response already fetched
for the chart, so no additional API requests or backend analytics
endpoints exist for them. A separate `ComparisonPage`, reachable via
the same frontend's Dashboard/Compare navigation, calls the same
`/api/v1/securities` daily-bars route concurrently for 2–5
user-selected securities and renders their cumulative percentage
returns, normalized to a single shared baseline date, on one chart
(`ComparisonChart`) — no new backend route or endpoint exists for
this; it reuses the same read-only daily-bars data already served for
the dashboard. Both `DashboardPage` and `ComparisonPage` also offer
four quick calendar-based date-range presets (1M/3M/6M/1Y) through a
shared `DateRangeControls` component and
`frontend/src/lib/calendarDate.ts` — see [Historical Date Range
Presets](#historical-date-range-presets) below — applied immediately
on click with no change to the backend contract above. Both charts are
also keyboard-navigable for inspecting individual observations — see
[Keyboard Chart Inspection](#keyboard-chart-inspection) below — again
with no change to the backend contract. A third page, `WatchlistsPage`, reachable via the same
navigation (now Dashboard/Compare/Watchlists), calls the seven
`/api/v1/watchlists` routes through a separate typed client
(`watchlistsApi.ts`) that shares its HTTP/error-handling plumbing
(`httpClient.ts`) with the market-data client above — see
[Watchlist Request Flow](#watchlist-request-flow) below for the full
path. Selecting a watchlist on that page now also shows a Performance
Overview, calling the same existing daily-bars route again (one
request per member, bounded concurrency) with no new backend endpoint
— see [Watchlist Performance Overview](#watchlist-performance-overview)
below. Real-time streaming is still planned.

A separate entry point, a local CLI (`backend/scripts/market_data_cli.py`),
can register securities and run historical ingestion against the local
development database through the provider client, transformation
layer, and ingestion service described below. This path is implemented
and tested end to end, and has since been exercised against the real
Alpaca API (via manual CLI backfill and incremental-refresh
verification — see [Incremental Refresh
Policy](#incremental-refresh-policy) below), but nothing about it is
reachable through the FastAPI backend or the frontend.

```mermaid
graph LR
    subgraph Running Today
        FE["React + TypeScript Frontend<br/>(dashboard: security + date-range selection,<br/>price summary, price chart, performance metrics;<br/>compare: 2-5 securities, shared-baseline return chart;<br/>watchlists: create/rename/delete, add/remove membership)"]
        BE["FastAPI Backend<br/>(GET /health, read-only /api/v1/securities,<br/>/api/v1/watchlists CRUD + membership)"]
        CLI["market_data_cli.py<br/>(register-security, ingest-history, refresh-all)"]
        DB["PostgreSQL 16<br/>(securities, daily_price_bars,<br/>watchlists, watchlist_securities)"]
    end

    ALPACA["Alpaca Market Data API"]

    FE -->|REST over HTTP, via a Vite dev proxy| BE
    BE -->|SQLAlchemy, via repositories and Alembic| DB
    CLI -->|via the ingestion service and repository layer| DB
    CLI -->|historical daily bars -- manually verified against the real API| ALPACA
```

## Currently Implemented Components

- **FastAPI application** (`backend/app/main.py`, `backend/app/routes/`):
  exposes `GET /health`, read-only `/api/v1/securities` routes (list,
  get-by-symbol, daily-bars history), and the full `/api/v1/watchlists`
  CRUD and membership routes described below, all calling into their
  respective repository layers.
- **React frontend** (`frontend/src/`): a dashboard shell
  (`AppShell`/`DashboardPage` and supporting components) that fetches
  registered securities and historical daily bars from the routes above
  through a typed API client (`frontend/src/api/`) and a Vite dev proxy for
  `/api`. Selecting a security, choosing a date range, a basic price
  summary, an interactive historical price chart (`HistoricalPriceChart`,
  TradingView Lightweight Charts), and a performance metrics panel
  (`PerformanceMetrics`) are all implemented. `DashboardPage` owns all
  fetching and state, including stale-response protection (an
  `AbortController` plus a per-effect `active` flag, so a response for a
  superseded security or date range is never shown); the chart and the
  metrics panel are both pure, prop-driven consumers of that same fetched
  `DailyBar[]` array, so neither issues its own requests. The metrics
  themselves (`frontend/src/lib/performanceMetrics.ts`) are pure
  TypeScript using scaled `bigint` fixed-point arithmetic, never
  `Number`/`parseFloat`, to avoid floating-point error in financial
  calculations. `AppShell`'s Dashboard/Compare/Watchlists navigation
  switches between `DashboardPage`, a second page, `ComparisonPage`
  (`frontend/src/pages/ComparisonPage.tsx`, described next), and a
  third, `WatchlistsPage` (`frontend/src/pages/WatchlistsPage.tsx`,
  described further below). `activeView` is owned by `App.tsx`, not
  `AppShell`; only one page is ever mounted at a time, and switching
  views unmounts the outgoing page rather than preserving its state —
  there is no React Router dependency anywhere in the frontend.
- **Multi-security comparison** (`frontend/src/pages/ComparisonPage.tsx`
  and supporting components): the user selects 2–5 registered securities
  (`ComparisonSecuritySelector`) and an applied date range; `ComparisonPage`
  fetches each selected security's daily bars from the same
  `/api/v1/securities` route concurrently (one request per symbol via
  `Promise.allSettled`, one shared `AbortController` per batch — a
  superseded selection or date range discards the whole in-flight batch
  rather than mixing partial results), tracking each symbol's
  success/error outcome independently. Successful outcomes are passed to
  `computeComparisonReturns` (`frontend/src/lib/comparisonReturns.ts`),
  which normalizes every non-empty security's bars into a cumulative
  percentage-return series against the earliest session date common to
  all of them — see
  [ADR 003](decisions/003-comparison-baseline-methodology.md) for the
  baseline methodology. The resulting series are rendered on one chart
  (`ComparisonChart`, TradingView Lightweight Charts) with a shared
  crosshair readout across securities. All comparison arithmetic reuses
  the same scaled `bigint` fixed-point helpers
  (`frontend/src/lib/decimal.ts`) that back `performanceMetrics.ts`, kept
  as a shared module rather than duplicated between the two features.
- **Watchlists frontend** (`frontend/src/pages/WatchlistsPage.tsx` and
  four reusable components: `WatchlistList`, `WatchlistNameForm`,
  `WatchlistSecurityList`, `AddSecurityToWatchlist`): the third page,
  calling the seven `/api/v1/watchlists` routes through
  `frontend/src/api/watchlistsApi.ts`. `WatchlistsPage` owns the
  watchlist list, the securities registry, the selected watchlist id,
  and every mutation's pending/error state; the four components are
  presentational and controlled, each taking its data and pending/error
  state as props and delegating every write back up to a page-owned
  handler rather than calling the API client itself. See
  [Reusable Watchlist Components](#reusable-watchlist-components),
  [Watchlist Request Flow](#watchlist-request-flow), and
  [Asynchronous State and Concurrency](#asynchronous-state-and-concurrency)
  below for the full design, and
  [ADR 005](decisions/005-watchlists-frontend.md) for the decisions
  behind it.
- **PostgreSQL** (`docker-compose.yml`): a local Postgres 16 container
  with a named volume for persistence.
- **Database schema** (`backend/alembic/versions/`): one Alembic
  migration (`f94397fc584e`) creates `securities` and
  `daily_price_bars`, applied to both the development and a dedicated
  test database via an explicit `-x target=dev|test` selection, with
  downgrades blocked against the development target. Schema design and
  its constraints are documented in
  [ADR 002](decisions/002-market-data-schema.md).
- **Watchlist schema** (`backend/alembic/versions/c938ca159e61_...py`):
  a second, purely additive Alembic migration creates `watchlists` and
  `watchlist_securities` — named groups of registered securities, with
  watchlist names enforced unique and non-blank, `(watchlist_id,
  security_id)` membership enforced unique, `ON DELETE CASCADE` from a
  watchlist to its memberships, and `ON DELETE RESTRICT` from a
  membership to its referenced security. Applied to both the test and
  development databases via the same `-x target=dev|test` convention
  as above — confirmed at head (`c938ca159e61`) on this project's own
  local development database. Schema design and
  alternatives are documented in
  [ADR 004](decisions/004-watchlist-schema-and-membership.md).
- **SQLAlchemy ORM models** (`backend/app/models/`): `Security` and
  `DailyPriceBar`, plus `Watchlist` and `WatchlistSecurity` mapped to
  the watchlist schema above, with `CHECK`, `UNIQUE`, and foreign-key
  constraints enforced by PostgreSQL itself — verified directly, not
  just declared in Python.
- **Database connection and session management**
  (`backend/app/database.py`): a shared SQLAlchemy engine and a
  `session_scope`/`get_session` contract in which the caller — never
  the data-access layer — owns transaction commit and rollback.
- **Repository layer** (`backend/app/repositories/`):
  `get_security_by_symbol`, `create_security`, `get_daily_price_bars`,
  and `upsert_daily_price_bar` — plain SQLAlchemy 2.x functions with no
  business logic or HTTP concerns. The read-only `/api/v1/securities`
  routes call `get_security_by_symbol`, `list_securities`, and
  `get_daily_price_bars`; `create_security` and `upsert_daily_price_bar`
  remain write-path functions reached only via the ingestion service and
  CLI below, not any route.
- **Watchlist repository** (`backend/app/repositories/watchlist_repository.py`):
  `create_watchlist`, `get_watchlist_by_id`, `list_watchlists`,
  `rename_watchlist`, `delete_watchlist`, `add_security_to_watchlist`,
  and `remove_security_from_watchlist` — following the same
  commit-free, no-business-logic convention as the repository layer
  above. `get_watchlist_by_id` and `list_watchlists` eagerly load each
  watchlist's memberships and their referenced securities via
  `selectinload` (a flat two extra queries regardless of membership
  count, never N+1), then sort the already-loaded membership collection
  by `(added_at, id)` in Python for a deterministic response order —
  `list.sort()` does not mark the collection dirty, so this never
  triggers a write.
- **Watchlist routes and schemas** (`backend/app/routes/watchlists.py`,
  `backend/app/schemas/watchlist.py`): seven REST endpoints under
  `/api/v1/watchlists` — `GET`/`POST` on the collection, `GET`/`PATCH`/
  `DELETE` on one watchlist by id, and `POST`/`DELETE` under
  `/api/v1/watchlists/{id}/securities` for adding or removing a single
  security's membership. These are the project's first write-capable
  routes: each `POST`/`PATCH`/`DELETE` route calls its repository
  function, then commits only after that call succeeds, and builds its
  response only after that commit. A unique-name or unique-membership
  `IntegrityError` (identified by the violated constraint's name) is
  rolled back and translated to a 409; an unknown watchlist or security
  is reported as 404 before any write is attempted; every other failure
  is rolled back and re-raised unchanged. See
  [ADR 004](decisions/004-watchlist-schema-and-membership.md) for the
  full transaction-ownership rationale.
- **Alpaca provider client** (`backend/app/providers/alpaca_client.py`):
  `AlpacaBarsClient` — historical daily stock bars, with complete
  pagination, cycle/max-page safeguards, and bounded retry with backoff
  for transient HTTP and transport failures. Tested entirely with
  `httpx.MockTransport` in the automated suite (no real network call in
  CI); manually exercised against the real Alpaca API via the CLI
  (`ingest-history`, `backfill_runner.py`, and `refresh-all`) on this
  project's own local development database — see [Incremental Refresh
  Policy](#incremental-refresh-policy) below for the most recent such
  verification.
- **Market-data transformation** (`backend/app/market_data/daily_bar.py`):
  `transform_daily_bar` converts one provider bar into a validated,
  database-ready `ValidatedDailyBar` — correct `Decimal` precision,
  `NUMERIC(12,4)` fit, OHLCV sanity, and New York trading-session date
  derivation — rejecting invalid data outright rather than silently
  rounding, clamping, or skipping it.
- **Ingestion service** (`backend/app/services/ingestion_service.py`):
  `ingest_daily_bars` composes the provider client, the transformation
  layer, and the repository layer to fetch, validate, and persist a
  security's complete daily-bar history for a date range. Never
  commits or rolls back itself — the caller owns the transaction.
- **Local CLI** (`backend/scripts/market_data_cli.py`): explicit
  security registration and controlled historical ingestion against
  the local development database only, with a rollback-based
  `--dry-run` mode and layered checks against targeting the wrong
  database (name, host, port, and a live `current_database()`
  confirmation).
- **CI** (`.github/workflows/ci.yml`): the backend job provisions a
  PostgreSQL service container, creates a dedicated test database,
  applies the Alembic migration to it, and runs the full backend test
  suite — including the PostgreSQL integration tests below — against
  it. The frontend job runs independently and in parallel.

## Backend Layers

As real functionality is added, backend code is organized into layers
— created when the first feature needs them, not in advance:

- **`routes/`** — HTTP request/response handling only: parsing input,
  returning status codes, no business logic. *Implemented:* read-only
  `/api/v1/securities` routes (`backend/app/routes/securities.py`) and
  the full `/api/v1/watchlists` CRUD and membership routes
  (`backend/app/routes/watchlists.py`) — the project's first
  write-capable routes, owning their own commit/rollback.
- **`services/`** — business logic. *Implemented:* `ingest_daily_bars`
  (`backend/app/services/ingestion_service.py`), composing the
  provider client, transformation layer, and repository layer. No
  route calls it yet; it is exercised by its own tests and by
  `backend/scripts/market_data_cli.py`.
- **`repositories/`** — database access via SQLAlchemy; no business
  logic, no HTTP concerns. *Implemented:* `get_security_by_symbol`,
  `create_security`, `get_daily_price_bars`, `upsert_daily_price_bar`,
  and the full watchlist repository
  (`backend/app/repositories/watchlist_repository.py`) listed above.
- **`providers/`** — external API integration (Alpaca), isolated
  behind an interface so it can be mocked in tests. *Implemented:*
  `AlpacaBarsClient`. Manually exercised against the real Alpaca API
  via the CLI (not yet reachable through any route).
- **`market_data/`** — provider-independent validation and
  transformation. *Implemented:* `transform_daily_bar`.

## Ingestion Flow

A historical price request flows as:

1. Frontend calls a REST endpoint on the FastAPI backend. *Not yet
   built — no route exists.*
2. The route delegates to a service, which checks the repository
   layer for existing data in PostgreSQL. *The service itself
   (`ingest_daily_bars`) is implemented and tested; no route delegates
   to it yet. Today it is only called directly by
   `backend/scripts/market_data_cli.py`.*
3. For missing data, the service calls the Alpaca provider client,
   normalizes the response, and persists it via the repository.
   *Implemented, tested end to end, and manually exercised against the
   real Alpaca API (via `ingest-history`, `backfill_runner.py`, and
   `refresh-all` — see [Incremental Refresh
   Policy](#incremental-refresh-policy) below for the most recent such
   verification).*
4. The response is returned to the frontend as validated JSON. *Not
   yet built.*

The record identity model, handling of adjusted vs. unadjusted prices,
duplicate and correction handling, and the idempotent-upsert strategy
for re-ingestion were resolved in
[ADR 002](decisions/002-market-data-schema.md) and are implemented as
designed. What remains unimplemented is exposing this flow through a
REST route and the frontend — the ingestion logic itself (steps 2–3)
is implemented, tested, manually verified against the real provider,
and reachable today only through the CLI, not through any running
server process.

## Incremental Refresh Policy

`backend/scripts/market_data_cli.py refresh-all` is a manually-triggered
convenience layer on top of the ingestion stack described above — it
introduces **no new validation, provider-integration, or persistence
logic**. The execution flow is:

```
security_repository.list_securities
  → daily_price_bar_repository.get_latest_session_date  (per security)
  → app.services.refresh_policy.compute_refresh_range    (pure)
  → market_data_cli's own plan (printed; no side effects yet)
  → AlpacaBarsClient / ingestion_service.ingest_daily_bars  (unchanged)
  → daily_price_bar_repository.upsert_daily_price_bar      (unchanged)
  → existing read-only /api/v1/securities/{symbol}/daily-bars route
```

**Planning and execution are fully separated.** The entire per-security
plan — every `compute_refresh_range` decision — is built before any
Alpaca request or database write happens, for every mode including
`--plan-only`. `--dry-run`/`--execute` then act on that already-built
plan; they never recompute it mid-run.

**One database preflight before any access, including `--plan-only`.**
The same `run_database_preflight()`/host-port-database-name safety
check `register-security`/`ingest-history` already use runs
unconditionally first — a read-only plan still reads the real target
database, so the safeguard applies regardless of mode.

**One consistent New York date per run.** `resolve_new_york_today()`
is called exactly once per invocation and the same resulting date is
passed into every security's `compute_refresh_range` call — no
security is evaluated against a slightly different "today" than
another, even across a long symbol list.

### Range policy (`app/services/refresh_policy.py`)

Pure, no I/O, no system-clock access — `today` is always supplied by
the caller:

- **End date is always yesterday** in America/New_York — never today
  (whose session may still be in progress with no trading calendar to
  consult) and never a future date.
- **Seven-calendar-day inclusive overlap**, anchored on the latest
  already-stored `session_date`: the computed start reaches 6 days
  before that date, so the returned range always re-requests that
  latest date plus the 6 days before it, alongside anything genuinely
  new through yesterday. This is a **chosen trade-off, not a
  guaranteed provider-correction window** — it gives a same-week
  revision a chance to be reprocessed (the existing idempotent upsert
  makes re-requesting already-stored days a safe no-op), but a
  correction issued further back than 7 days is not caught by this
  policy at all.
- **Thirty-day initial lookback** when a security has no stored
  history yet — a fixed, bounded window ending yesterday. A longer
  initial history remains `backfill_runner.py`'s job, not this
  policy's; `refresh-all` never attempts to substitute for a real
  backfill.
- **Ninety-day maximum inclusive request**, matching
  `market_data_cli.py`'s own existing `_MAX_RANGE_DAYS`/
  `backfill_runner.py`'s `MAX_CHUNK_DAYS` single-call cap. If the full
  proposed window (overlap included) would exceed it, the policy
  returns `BackfillRequired` — naming the earliest missing date and
  pointing at `backfill_runner.py` — rather than silently requesting a
  truncated range that could be mistaken for a complete catch-up.
- **`InconsistentLatestDate`** when the latest stored date is not
  strictly before the computed safe end date (i.e. the database
  already claims an observation for today or a future date) — surfaced
  as a distinct, explicit outcome rather than silently clamped.
- **A latest stored date is never treated as proof of historical
  continuity.** `get_latest_session_date` (and this policy built on
  top of it) only establishes that one bar exists on that date —
  nothing about every date before or after it. Neither this policy nor
  the CLI synthesizes a missing weekend or holiday session; a calendar
  date with no returned bar is simply absent, exactly as the existing
  ingestion path already treats it.
- Raw, unadjusted Alpaca IEX daily prices remain the existing data
  contract (ADR 002) — `refresh-all` requests and stores data through
  the exact same `ingest_daily_bars` path, with no change to that
  contract.

### Execution (`market_data_cli.py`)

- **Sequential, one security at a time** — no concurrency, no new
  worker pool.
- **One transaction/session boundary per security.** A failure for one
  security rolls back only that security's own transaction; every
  other independent security is still attempted, and a security that
  already succeeded and committed stays committed even if a later one
  fails.
- **`--dry-run` rolls back every security's writes** — the same
  real-request-then-rollback behavior `ingest-history --dry-run`
  already uses, applied per security.
- Reuses the existing `UNIQUE(security_id, session_date)` constraint
  and the existing `ON CONFLICT ... WHERE IS DISTINCT FROM` upsert
  unchanged — a provider correction within the overlap window updates
  the existing row; an identical re-fetch is a true no-op.
- **Operational reporting**: a printed plan (one line per security —
  its computed range, or its `BackfillRequired`/`InconsistentLatestDate`
  reason), a per-security result line reusing the existing
  `format_result` (`bars_fetched`/`bars_written`/`bars_unchanged` —
  `IngestionResult`'s own existing counters, never a fabricated
  inserted-vs-updated split), and a final summary with an explicit exit
  status: zero only if every selected security completed its
  applicable work with no backfill-required, inconsistent-date, or
  execution-failure condition.

### What this feature deliberately does not add

- **No new backend route or database migration** — `refresh-all`
  reads and writes through the exact same repository functions the
  existing CLI and tests already use.
- **No new dependency, background worker, or scheduler.** A thin,
  standard-library-only operational wrapper around `refresh-all` was
  added later (see [Operational Wrapper](#operational-wrapper-run_refresh_job)
  below) — it adds process orchestration only, never a worker or
  scheduler process of its own; see [Operational
  Scheduling](#operational-scheduling-not-installed) for what remains
  genuinely not installed regardless.
- **No frontend change** — the existing `GET
  /api/v1/securities/{symbol}/daily-bars` route and every frontend
  consumer of it are completely unaware of how or when their
  underlying rows were last refreshed.
- **No GitHub Actions involvement.** CI only ever runs against its own
  ephemeral, migrated-from-empty `marketpulse_ci`/test database inside
  the runner (see Testing Strategy, below) — GitHub Actions has no
  network path to a developer's own `127.0.0.1`-bound local PostgreSQL
  instance, and nothing in this design assumes otherwise.

See [ADR 007](decisions/007-incremental-market-data-refresh-policy.md)
for the decision record behind this policy, including the
alternatives considered and the trade-offs accepted.

### Operational Scheduling (not installed)

`refresh-all` (directly, or through the wrapper described in
[Operational Wrapper](#operational-wrapper-run_refresh_job) below) is
invoked manually today — **no scheduler of any kind is installed,
activated, or configured in this repository**, and nothing here runs
it automatically. An operator who has already verified
`--plan-only`/`--dry-run` output by hand could choose to automate
periodic invocation themselves, for example with `launchd` on macOS,
as a **separate, explicit operational step this repository does not
take for you.** The sketch below is illustrative only — **not
installed, not activated** — and is shown to document what a real
schedule would need to account for, not as a working file to copy in
as-is:

```xml
<!-- Illustrative only -- NOT installed or loaded by this repository.
     A real plist would need its own absolute paths, its own working
     directory, and a decision about whether --dry-run or --execute
     is appropriate for an unattended run (manual review first is
     strongly preferred; see the README's recommended workflow). This
     example targets the operational wrapper, not market_data_cli.py
     directly, so overlap prevention and logging apply automatically. -->
<plist version="1.0">
  <dict>
    <key>Label</key><string>com.example.marketpulse.refresh-job</string>
    <key>WorkingDirectory</key><string>/path/to/marketpulse/backend</string>
    <key>ProgramArguments</key>
    <array>
      <string>/path/to/marketpulse/backend/.venv/bin/python</string>
      <string>-m</string><string>scripts.run_refresh_job</string>
      <string>--execute</string>
    </array>
    <key>StartCalendarInterval</key>
    <dict><key>Hour</key><integer>7</integer><key>Minute</key><integer>0</integer></dict>
    <key>StandardOutPath</key><string>/path/to/launchd-stdout.log</string>
    <key>StandardErrorPath</key><string>/path/to/launchd-stderr.log</string>
  </dict>
</plist>
```

A real schedule would need to account for, at minimum:

- **Working directory** — the command must run from `backend/` (or an
  equivalent `PYTHONPATH`/`cwd` setup) for `python -m scripts...` to
  resolve.
- **Virtual environment** — the scheduler must invoke the project's
  own `.venv` interpreter, not a bare system `python`. (If targeting
  the wrapper, it already verifies this itself and refuses to proceed
  if `backend/.venv/bin/python` is missing — see Operational Wrapper,
  below.)
- **Local PostgreSQL availability** — `launchd` has no awareness of
  whether the `docker compose`-managed PostgreSQL container is
  running; an unreachable database should fail loudly (the existing
  `_DATABASE_UNREACHABLE_MESSAGE` path), not silently. **Even a
  correctly wake-triggered run still depends on the container actually
  being up by the time it fires** — `launchd` itself has no way to wait
  for or start it.
- **Environment/credential loading** — `.env` is read relative to the
  repository root (`app/config.py`); a scheduler's own minimal
  environment may not match an interactive shell's.
- **Logging and nonzero exit status** — the exit code (see Execution,
  above, or the wrapper's own exit-status table in the README) is
  meaningful; a schedule should actually capture and alert on it, not
  just redirect output to a file nobody reads. (The wrapper's own
  private, rotating log — see Operational Wrapper, below — already
  does the "capture" half of this.)
- **Sleep and power state, precisely**: a plain `launchd`
  `StartCalendarInterval` **can coalesce** a trigger that was missed
  while the Mac was asleep and run it shortly after wake — this is
  *not* identical to a naive scheduler (like a bare `cron` entry) that
  simply skips a missed invocation outright. It still **cannot** run
  anything at all while the machine is fully powered off; a missed run
  in that case is simply gone, not queued or retried, with nothing in
  this repository recording that it was ever expected to happen.
- **GitHub Actions is not an alternative here** — hosted runners have
  no network path to a database bound to `127.0.0.1` on a developer's
  own Mac; nothing in this design assumes otherwise.

No Alpaca data-publication-time guarantee is assumed or asserted
anywhere in this document — see [ADR 007](decisions/007-incremental-market-data-refresh-policy.md)
and [ADR 008](decisions/008-local-refresh-execution-wrapper.md) for
what was deliberately deferred rather than guessed at.

## Operational Wrapper (run_refresh_job)

`backend/scripts/run_refresh_job.py` is a thin, Python-standard-library-only
wrapper around `refresh-all`, added to make repeated, cooperative local
invocation safer — **it owns no ingestion or persistence logic of its
own.** The execution flow:

```
Scheduler (not installed) or a manual invocation
  → run_refresh_job wrapper
    → nonblocking local file lock (fcntl.flock, advisory, cooperative)
      → existing market_data_cli.py refresh-all, unchanged, with the
        exact mode/symbols/include-inactive flags given
        → existing approved-database preflight
        → existing refresh_policy.compute_refresh_range
        → existing AlpacaBarsClient / ingestion_service.ingest_daily_bars
        → existing daily_price_bar_repository upserts
```

and, independently, the operational-results flow:

```
Child CLI stdout/stderr and exit status
  → wrapper captures (Popen.communicate(), never a hand-rolled
    sequential pipe read)
    → private, rotated local log (backend/.runtime/logs/refresh_job.log)
    → terminal echo (when run interactively)
    → wrapper's own exit status (forwarded or wrapper-owned -- see the
      README's exit-code table)
```

**The wrapper manages process orchestration only** — argument
forwarding, a local lock, logging, and subprocess/signal handling.
**The existing CLI retains all domain logic** (validation, provider
integration, persistence) completely unchanged; nothing in
`market_data_cli.py`, `refresh_policy.py`, `backfill_runner.py`, or any
repository/service file was modified to build this wrapper. Consistent
with that: **no new database table or migration, no new dependency
(only Python's own `argparse`/`fcntl`/`subprocess`/`signal`/`logging`
standard-library modules), no worker/daemon/scheduler process, and no
new API route or frontend feature** exist anywhere in this wrapper.

### Lock scope and guarantees

- The lock is acquired **before** the wrapper's own log file is ever
  opened, and held for the **entire** child-subprocess lifetime —
  spawn, execution, any signal-driven termination, and final reaping —
  never released early. A losing (contended) invocation never opens
  the shared log file at all, reporting via stderr only, so it can
  never interfere with the winning invocation's own log rotation.
- The lock is **local, advisory, and cooperative** — it only prevents
  two `run_refresh_job` invocations on *this same machine* from
  overlapping. It **cannot** block someone from running
  `market_data_cli.py refresh-all` directly (bypassing the wrapper
  entirely), and it **cannot** prevent a second host pointed at the
  same database from running its own ingestion concurrently — nothing
  about this lock is database-wide or distributed.
- It therefore **does not guarantee that overlapping data from some
  other, uncoordinated process cannot race** with a wrapper-protected
  run. What it *does* guarantee, together with the existing schema, is
  that such a race is never destructive: **PostgreSQL's own
  `UNIQUE(security_id, session_date)` constraint and the existing
  `ON CONFLICT ... DO UPDATE ... WHERE IS DISTINCT FROM` upsert (ADR
  002) remain the actual source of data integrity** — the lock's job is
  reducing redundant provider workload between *cooperating* wrapper
  invocations, not substituting for the database's own guarantees.

### Shutdown and signal behavior

- Both SIGINT and SIGTERM are handled explicitly. An interactive
  Ctrl-C's SIGINT reaches both the wrapper and its child simultaneously
  (they deliberately share one process group — no new session is
  created); the wrapper additionally installs its own `SIGTERM`
  handler, since Python's default SIGTERM disposition terminates a
  process immediately with **no** `KeyboardInterrupt`, no `finally`
  blocks, and no cleanup otherwise.
- On either signal, the wrapper asks the child to terminate
  (`SIGTERM` via `Popen.terminate()`), waits a bounded grace period
  (10 seconds by default) for it to exit and be reaped, and escalates
  to `SIGKILL` (`Popen.kill()`) only if it hasn't — the exact pattern
  Python's own `subprocess` documentation recommends for a
  `TimeoutExpired`. The wrapper's own process does not exit, and the
  lock is not released, until the child has actually been reaped.
- **The child CLI (`market_data_cli.py`) currently has no SIGTERM
  handler of its own.** A wrapper-initiated `terminate()` therefore
  kills it via Python's default disposition, not the child's own
  graceful `except KeyboardInterrupt` path (which only ever fires for
  the child's *own* SIGINT). This is still data-safe, not merely
  convenient: each security's work happens inside its own short-lived
  database transaction, and an abruptly dropped connection causes
  PostgreSQL itself to roll back that one in-flight, uncommitted
  transaction server-side — at worst, one security's in-progress work
  is lost, never corrupted or partially committed data.
- **This is not fully protected against every form of unexpected
  termination.** A `SIGKILL` sent directly to the wrapper itself (not
  the child), or a full host power loss, bypasses every signal handler
  and `finally` block described above, including the lock's own
  explicit release — ordinary Python cleanup simply cannot run in
  either case. The lock is still not left permanently stuck (the
  kernel releases an `flock` the moment the wrapper process's file
  descriptors close, including on `SIGKILL`), but **the child process
  itself can be left orphaned and running, untracked, despite the lock
  itself being released** — a real, named limitation, not something
  this design claims to solve.

See [ADR 008](decisions/008-local-refresh-execution-wrapper.md) for the
decision record behind this wrapper, including every alternative
considered and explicitly not implemented.

### Incremental Refresh and Operational Wrapper: Verification Evidence

**Automated** (part of the project's full automated suite; see Testing
Strategy, below, for the complete breakdown): 642 backend tests
passing, including 72 dedicated to `run_refresh_job` (foundation,
subprocess execution, logging, and signal handling); `ruff check .`
clean.

**Real, manually-performed `--plan-only` verification** (read-only):
two real wrapper invocations, exit 0 both times, against all five
registered securities, computing the correct range from the actual
stored latest date and the actual current date each time — zero
Alpaca requests, zero persisted database changes (confirmed by an
unchanged SHA-256 content fingerprint before and after).

**Real, manually-performed `--dry-run` verification** (real provider,
rolled-back writes): one real wrapper invocation for AAPL alone, then
one for the remaining four securities — every security's real Alpaca
request returned 5 fetched bars, 1 would-be write, 4 unchanged; zero
committed market-data changes (confirmed, not merely trusted from the
CLI's own summary, by an unchanged SHA-256 content fingerprint across
both invocations); the local lock file and its own inode were
confirmed unchanged and reused throughout; the private log recorded
every invocation's mode, symbols, ranges, provider results, and exit
codes with no credential ever present.

**Not verified, explicitly:**

- **No real `--execute` invocation of the wrapper has ever been
  performed.** Every committed write described elsewhere in this
  document (the 1,305-bar, five-security state) was produced by
  `market_data_cli.py refresh-all --execute` directly, during Day 34 —
  **never** through `run_refresh_job`. Do not read the wrapper's
  `--dry-run` verification above as evidence that `--execute` through
  the wrapper has been exercised; it has not.
- No scheduler of any kind has been activated, so there is no
  "missed-run recovery" to verify — nothing has ever been scheduled to
  be missed.
- No independent, official exchange-trading-calendar completeness
  check exists or was performed — consistent with every other
  incremental-refresh verification in this project.
- No production or cloud deployment of any part of this wrapper exists.

## Comparison Data Flow

Unlike the ingestion flow above, this path is fully implemented today,
entirely client-side, against the existing read-only
`/api/v1/securities` daily-bars route — no new backend endpoint exists
for it:

1. The user picks 2–5 registered securities
   (`ComparisonSecuritySelector`) and an applied date range
   (`DateRangeControls`, shared with `DashboardPage`).
2. `ComparisonPage` issues one daily-bars request per selected symbol,
   concurrently, against the same `/api/v1/securities` route the
   dashboard uses, all sharing one `AbortController` for that batch.
3. Each request settles independently into a per-symbol success/error
   outcome (`Promise.allSettled`); a non-abort failure is recorded as
   that symbol's outcome rather than failing the whole batch. If the
   selection or date range changes before the batch settles, every
   request in that batch is aborted and the whole batch is discarded —
   a superseded batch is never mixed with, or allowed to overwrite, a
   newer one's results.
4. Successful outcomes are handed to `computeComparisonReturns`
   (`frontend/src/lib/comparisonReturns.ts`), which finds the earliest
   session date common to every non-empty security and normalizes each
   one's bars into a cumulative percentage return against that single
   shared baseline — see
   [ADR 003](decisions/003-comparison-baseline-methodology.md).
5. The resulting series are rendered on `ComparisonChart`. Securities
   with no usable data, or whose request failed outright, are excluded
   and reported, never silently dropped or forward-filled.

## Historical Date Range Presets

### Date calculation

`frontend/src/lib/calendarDate.ts` adds a `HistoricalRangePreset` type
(`'1M' | '3M' | '6M' | '1Y'`) and two functions on top of the module's
existing local-calendar-date helpers:

- `subtractCalendarMonths(value, months)` subtracts whole calendar
  months from a `YYYY-MM-DD` string, clamping the day-of-month to the
  target month's actual length (via a `daysInMonth` helper built on
  the same `setFullYear`-based, UTC-free convention as the rest of the
  module) rather than letting `Date#setMonth` overflow into the
  following month — "Mar 31 minus 1 month" clamps to Feb 28 (Feb 29 in
  a leap year), not "Apr 2".
- `calculatePresetDateRange(preset, end)` returns the inclusive
  `{ start, end }` window for a rolling preset ending on the given
  `end` date: `start = subtractCalendarMonths(end, PRESET_MONTHS[preset])`,
  with `PRESET_MONTHS` mapping `1M/3M/6M/1Y` to `1/3/6/12`. `end` is
  returned verbatim — the function never reads the clock itself;
  callers wanting "through today" pass `todayAsCalendarDate()` in
  themselves.

Both functions operate entirely in local-calendar semantics,
consistent with the rest of the module (never `toISOString()`, never
the multi-arg `Date` constructor) — a preset computed just before or
after local midnight is never off by a UTC day. `ALL` is deliberately
not a member of `HistoricalRangePreset`: it has no well-defined
calendar-month length, and there is no earliest-available-data
boundary yet to anchor it to.

### DateRangeControls

`frontend/src/components/DateRangeControls.tsx` renders four preset
buttons (`1M`, `3M`, `6M`, `1Y`, in that fixed order) only when a new,
optional `onPresetSelect` prop is supplied — omitted, the component
renders exactly as it did before presets existed, so no existing
caller's behavior changed. Each preset's range comes from
`calculatePresetDateRange`, the same shared utility described above;
`today` is read once per render (not once per button) so every
preset's active check and the click handler itself agree on the same
"now" within a single render.

Clicking a preset clears any existing validation message, computes its
range, mirrors `{ start, end }` into the draft inputs via the existing
`onDraftStartChange`/`onDraftEndChange` props (exactly as if the user
had typed those dates), and reports the range to the caller via
`onPresetSelect(preset, start, end)`. The component never calls
`onApply` itself — whether and when to actually apply a preset's range
is entirely the caller's decision, kept out of this component on
purpose.

Which preset (if any) is "active" is derived fresh on every render —
`isPresetActive` compares the current `draftStart`/`draftEnd` against
what each preset would compute right now — rather than tracked as
separate state. This is what makes editing a date away from a preset's
range clear its active indicator automatically: once a typed date
stops matching, the comparison simply stops being true, with nothing
to reset by hand. The active preset is surfaced via `aria-pressed` on
its button. The component makes no API calls of its own, for presets
or otherwise — it only computes dates and reports them via props, the
same division of responsibility it already had before presets existed.

### Dashboard and Compare integration

`DashboardPage` and `ComparisonPage` each wire
`onPresetSelect={(_preset, start, end) => applyRange(start, end)}`,
the same `applyRange` function their own Apply button already calls.
A preset's computed range is valid by construction, so it skips
Apply's own manual-input validation and applies immediately — in the
same React update as the mirrored draft-date change
`DateRangeControls` already made, so a preset click never produces an
intermediate render with mismatched draft/applied state.

Because `applyRange` only updates the applied date-range state, a
preset click never touches `selectedSymbol` (Dashboard) or the
selected comparison securities (Compare) — the currently selected
security/securities are preserved across a preset click exactly as
they are across a manual Apply. The resulting data fetch reuses each
page's existing `AbortController` + stale-response-guard effect
(Dashboard) and per-symbol `Promise.allSettled` batch with a shared
`AbortController` (Compare) completely unchanged — a preset-triggered
fetch is handled identically to a manual-Apply-triggered one,
including a rapid second preset click (or Apply) correctly
aborting/discarding the now-stale first batch. No backend route,
request shape, or API contract changed to support this feature.

### Responsive and accessible controls

The preset button row (`.date-range-controls__presets`) is a plain
`display: flex; flex-wrap: wrap` container, so buttons wrap onto
additional lines at narrow widths without a dedicated
breakpoint-specific media query. Manually verified in Chrome at 390px
and 320px, alongside the rest of each page's date-range and chart
controls, with no horizontal page overflow. Preset buttons are native
`<button type="button">` elements inside a `role="group"` with an
`aria-label`, so they receive standard keyboard focus and activation
behavior from the browser rather than custom key-handling code, and
pick up the same existing `:focus-visible` outline style already
defined for the rest of `.date-range-controls`. The active preset (if
any) is exposed via `aria-pressed`, computed as described above.
Keyboard activation was manually verified in Chrome: tabbing to a
preset button and activating it with either Enter or Space applied
that preset and updated the chart, consistent with the standard,
unmodified `<button>` semantics these controls rely on rather than any
custom key-handling code. The `aria-pressed` state was also manually
inspected directly in Chrome DevTools, confirming `aria-pressed="true"`
on the active preset and `aria-pressed="false"` on the others — this
is a manual inspection of the rendered markup, not a screen-reader
test. Dedicated screen-reader testing of this `role="group"`/
`aria-pressed` markup has not been performed in this phase; that
remains to be verified directly rather than assumed from native
semantics alone. Keyboard-accessible chart crosshair navigation —
unimplemented and future-tense when this section was first written —
is now implemented; see [Keyboard Chart Inspection](#keyboard-chart-inspection)
below. It is unrelated to this preset feature itself.

## Keyboard Chart Inspection

### Shared navigation

`frontend/src/lib/chartObservationNavigation.ts` exports a
`ChartNavigationKey` type (`'ArrowLeft' | 'ArrowRight' | 'Home' |
'End'`) and a pure function, `nextSelectedDate(axis, current, key)`,
that steps through an already-prepared, chronological, deduplicated
list of a chart's actual observation dates. It never synthesizes a
date absent from `axis` and never calls any calendar-arithmetic
function — this is observation-based navigation, not calendar-day
stepping: a 3-calendar-day gap between two real observations (e.g. a
Friday session followed by the next Monday's) is exactly one
navigation step, never two, and no non-trading day is ever invented
just to fill one. `Home`/`End` jump to the first/last date; `ArrowLeft`/
`ArrowRight` clamp at the boundaries rather than wrapping. `current ===
null`, or a `current` date absent from `axis` (e.g. left over from a
now-replaced dataset), is treated identically — modeling a chart's own
default "resting at the latest observation" state without this
function needing to know that: `ArrowRight`/`Home`/`End` land on an
explicit selection matching that implicit resting position, and
`ArrowLeft` steps one observation further back from it.

`frontend/src/lib/useKeyboardDateSelection.ts` wraps that pure
function in a small hook, `useKeyboardDateSelection(axis, owner)`,
returning `{ selectedDate, navigate, clear }`. It owns exactly one
piece of state, tagged with the exact reference it was selected
against — `{ sessionDate, forOwner }` — mirroring the
`InspectedPoint`/`forBars`/`forSeries` convention each chart's own
mouse-hover state already used before this feature existed.
`selectedDate` is derived at read time (`selection.forOwner === owner
? selection.sessionDate : null`), never reset by an effect: the
instant `owner`'s reference changes — a new security, a new applied
date range, a new Compare selection — a selection made against the
previous owner simply stops matching, with nothing to clear by hand.
This hook has no knowledge of DOM focus, keyboard events, chart
libraries, prices, or percent returns, and subscribes to no global
listener; it is used identically, unchanged, by both charts below.

### Chart integration

Both `HistoricalPriceChart` and `ComparisonChart` make their own
existing, already-owned canvas container (the `<div>` passed into
`createChart`, never a library-generated element) keyboard-focusable
(`tabIndex={0}`, `role="group"`, a descriptive `aria-label` naming the
chart and its keyboard instructions). A plain `onKeyDown` prop on that
one element — never a global or `document`-level listener — maps
`ArrowLeft`/`ArrowRight`/`Home`/`End` to the hook's `navigate` and
`Escape` to `clear`, calling `event.preventDefault()` only for those
five keys; every other key, including Tab/Shift+Tab, is left
completely untouched, so ordinary focus traversal is never trapped and
no other control (date inputs, Apply, a preset button, the security
selector) is ever reachable by this handler. `onBlur` also calls
`clear`, so moving focus away from the chart clears the selection the
same way Escape does.

Each chart's existing `aria-live="polite"` readout (already present
for mouse hover before this feature) remains the single, authoritative
accessible data source — there is no second live region, and the
existing non-live legend/caption structure is otherwise unchanged. A
genuine mouse hover always takes precedence over a keyboard selection,
exactly as it already did over nothing before this feature existed;
the keyboard selection reappears automatically the moment hover ends,
since it was only ever outranked, never actually cleared, while the
hover was active.

Both charts also position the installed TradingView Lightweight
Charts v5.4.0 library's own visual crosshair to match the keyboard
selection, via `IChartApiBase.setCrosshairPosition(price,
horizontalPosition, seriesApi)` and `.clearCrosshairPosition()` —
confirmed present and callable on a real chart instance by reading the
installed package's actual compiled source
(`node_modules/lightweight-charts/dist/lightweight-charts.development.mjs`),
not assumed from the type declarations alone. That same source reading
confirmed both methods hard-code `skipEvent: true` internally, so
**neither one can ever trigger `subscribeCrosshairMove`** — there is
no feedback loop into the existing mouse-hover state to guard against,
and an earlier defensive suppression flag plus a broad `try`/`catch`
around these calls (added speculatively before this was confirmed)
were removed once it was. **Programmatic crosshair positioning is
never treated as the accessible data source** — it is a one-way,
best-effort visual aid only, skipped entirely while a genuine mouse
hover is active (so it never fights the library's own pointer-driven
crosshair), and re-run whenever the keyboard selection changes,
including to `null` (Escape, blur, or a dataset change all funnel
through the same path, which is what clears a stale crosshair in every
one of those cases without case-specific cleanup code).

### Dashboard

`HistoricalPriceChart`'s existing `displayedBar` derivation gained one
more precedence tier: a genuine active mouse hover, then a valid
keyboard selection, then the existing latest-bar fallback
(`inspectedBar ?? keyboardBar ?? latestBar`). The closing-price
readout text and its `formatDecimalPrice` formatting are completely
unchanged — a keyboard-selected bar is displayed exactly as a
mouse-hovered one always was. The axis keyboard navigation moves along
is simply `bars.map(bar => bar.session_date)`, and `bars` itself (the
prop, not a copy) is the hook's owner identity, so a keyboard selection
is invalidated by the exact same reference change that already
invalidated mouse hover.

### Compare

`ComparisonChart`'s navigable axis is the chronological, deduplicated
**union** of every selected security's own observed dates (`Array.from(
new Set(series.flatMap(s => s.points.map(p => p.sessionDate)))).sort()`,
memoized on `series` alone — recomputing this over up to five
securities' full point arrays on every render would be wasted work on
a render that didn't change the data). `series` itself — never the
freshly built union array — is the hook's owner identity. A security
missing the keyboard-selected date is reported as `N/A` in the legend,
exactly as a security missing the mouse-hovered date already was —
never interpolated or forward-filled. The readout is the same
normalized cumulative percentage return the chart and legend already
display; Compare has no underlying-close-price readout at any
precedence tier, keyboard included, and none was added.

The existing mouse-hover caption (a bare formatted date, e.g. "Jan 6,
2026") is unchanged. A keyboard selection, which a sighted mouse user
isn't otherwise seeing updated live beside them the way the legend
already does, instead composes one fuller sentence naming every
selected security's value or `N/A` (e.g. "Jan 6, 2026 — AAPL +5.25%,
MSFT N/A") into that same single `aria-live` region — still exactly
one live region, never a second one, and the legend itself remains a
plain, non-live list either way.

Positioning the visual crosshair requires one representative series
API and price, not one per security. The first security in selection
order that actually has an observation on the selected date is used —
never unconditionally the first-selected security, and never an
interpolated or averaged value — with that security's own actual
`returnPercent`. A fall-through with no security having an observation
is guarded defensively but not reachable today, since the axis is
itself built from the union of every series' own dates. The existing
series-reconciliation effect (add/remove/keep-in-place by symbol,
untouched by this feature) always runs first in the same commit, so
the map of symbol → series API it maintains is already current by the
time the crosshair-positioning effect reads it.

### Accessibility and lifecycle

Both charts' focusable containers pick up a `:focus-visible` outline
(`.price-chart__canvas:focus-visible`, `.comparison-chart__canvas:focus-visible`
in `frontend/src/App.css`) matching the same `outline`/`outline-offset`
convention already used throughout the rest of the application's
controls. No global keyboard handler and no focus trap exists anywhere
in this feature — Tab/Shift+Tab are never intercepted, and leaving the
chart (by Tab, by click, or by Escape) always works exactly like
leaving any other focusable element. Keyboard-selection state attaches
via a plain `onKeyDown`/`onBlur` prop, not a new imperative subscription,
so there is nothing new to leak or double-subscribe under React
StrictMode's development-mode double-invoked effects; each chart's
existing chart-creation/removal lifecycle (verified safe under
StrictMode before this feature existed) is unmodified. A keyboard
selection is invalidated by the same dataset-reference-identity check
that already invalidated mouse hover, so a stale selection can never
survive a security change, an applied-date-range change (including via
a preset), or a Compare selection change — including when the exact
same date string happens to reappear in a replaced dataset.

**Dedicated screen-reader (VoiceOver) testing of either chart's
`role="group"`/`aria-live` markup has not been performed.** Native
focusable-`<button>`/`<div tabIndex>` semantics and the single
existing `aria-live="polite"` region are relied on, but this is not a
claim of complete accessibility coverage or certification — that
remains to be verified directly with a screen reader, not assumed from
markup alone.

## Application Navigation

`App.tsx` owns all navigation state via `useReducer(navigationReducer,
INITIAL_NAVIGATION_STATE)` (`frontend/src/lib/navigation.ts`) — not
just `activeView: AppView` (`'dashboard' | 'compare' | 'watchlists'`),
but `NavigationState = { activeView, handoff }`, where `handoff` is a
discriminated `NavigationHandoff` union (`{ view: 'dashboard'; symbol:
string } | { view: 'compare'; symbols: string[] } | null`) carrying a
one-shot initial selection for whichever page is about to mount.
`navigationReducer` is a pure function with three actions — `navigate`
(ordinary `AppShell` clicks), `openInDashboard`, and
`compareFromWatchlist` — each fully determining the next `{
activeView, handoff }` pair in one synchronous step: `navigate` always
sets `handoff: null` outright, and the other two always set
`activeView` and `handoff` together, atomically. There is no path
through the reducer that carries a prior handoff forward into an
unrelated later action, and no effect-based asynchronous clearing
anywhere — the one-shot guarantee comes entirely from the reducer's
own construction, verified directly by
`frontend/src/lib/navigation.test.ts` without rendering anything.

`App.tsx` narrows `handoff` explicitly (`handoff !== null &&
handoff.view === 'dashboard'`, never an `as` cast) to derive
`dashboardInitialSymbol`/`compareInitialSymbols`, passed as optional
`initialSymbol`/`initialSymbols` props to `DashboardPage`/
`ComparisonPage`. Each page reads its prop exactly once, via its own
`useState` lazy initializer at mount (`useState<string | null>
(initialSymbol || null)`, generalized to an array for Compare) — never
re-read on a later render, and never restored after a reload, since
`handoff` (like `activeView` itself) is in-memory `App.tsx` state with
no persistence. From the moment a page mounts, it owns every
subsequent selection itself, exactly as it already did before this
feature existed; a handoff only ever seeds the *initial* value a
page's own state starts from. `AppShell` holds no navigation state of
its own — it only renders what `App.tsx` tells it to and calls back
`onNavigate` on a click, unchanged by this feature. Exactly one page
is mounted at a time, conditionally rendered from `activeView`; there
is still no React Router dependency, no URL-based routing, and no
browser-history integration anywhere in the frontend. Switching views
still always unmounts the outgoing page and mounts the new one fresh —
a page's own local state (selections, drafts, in-progress mutations'
visual state) is never preserved across a switch. A full browser
reload still resets to `INITIAL_NAVIGATION_STATE` (`activeView:
'dashboard'`, `handoff: null`), regardless of which view, or which
handoff, was active before the reload.

Both existing API-fetching conventions are reused unchanged for a
handoff-seeded mount: `DashboardPage`'s `AbortController` + active-flag
stale-response guard fetches the handed-off symbol's bars exactly as it
would any user-selected symbol, and `ComparisonPage`'s concurrent
per-symbol `Promise.allSettled` batch runs against the handed-off
symbol list exactly as it would any user-made selection. Neither
page's fetching logic, nor any backend route, changed to support this
feature — a handoff is purely an *initial selection*, not a new data
path.

### Watchlists → Dashboard

Each row in `WatchlistSecurityList` has an "Open in Dashboard" button
(hidden entirely when `onOpenInDashboard` is omitted) that calls
`onOpenInDashboard(security.symbol)`, threaded up through
`WatchlistsPage` to `App.tsx`'s `dispatch({ type: 'openInDashboard',
symbol })`. This switches `activeView` to `'dashboard'` and sets
`handoff` to that symbol in the same reducer step; `DashboardPage`
remounts fresh with that symbol already selected and its chart already
loading, instead of Dashboard's own ordinary default. The action is
never disabled by a pending watchlist mutation (`membershipBusy`, an
in-flight delete) — unlike Remove/Confirm-remove, it calls no API and
mutates nothing, so there is no single-flight or duplicate-request risk
to guard against, consistent with plain top-nav navigation to Dashboard
also never being blocked by a pending mutation.

### Watchlists → Compare

`WatchlistsPage` derives `memberSymbols` from the selected watchlist's
already-fetched membership list (watchlist order, via `(added_at,
id)` — the same deterministic order `WatchlistSecurityList` renders),
then `compareSymbols = memberSymbols.slice(0, MAX_COMPARISON_SELECTION)`.
A single, watchlist-level "Compare securities" button (not one per
row) calls `onCompareWatchlist(compareSymbols)` →
`dispatch({ type: 'compareFromWatchlist', symbols })`, switching to
Compare with those members preselected. The button is disabled, with a
visible hint, whenever the watchlist has fewer than
`MIN_COMPARISON_SELECTION` (2) members; once it has more than
`MAX_COMPARISON_SELECTION` (5), the button stays enabled but a second
hint explains the truncation (e.g. "Compare will use the first 5 of 8
securities in this watchlist"). Both bounds are imported from
`ComparisonSecuritySelector.tsx`, the same constants Compare's own
manual selector already enforces, not a second, separately maintained
pair of numbers. Inactive members are included in the handoff like any
other member — Compare's own existing per-symbol exclusion of a
security with no data in the applied range (unchanged by this feature)
is what actually removes a security from the rendered chart, not this
selection step. Truncating at the first 5 in watchlist order, rather
than deduplicating, is sufficient because `(watchlist_id, security_id)`
is already enforced unique at the database level (ADR 004) — a
watchlist's own member list can never contain a duplicate symbol to
begin with.

```mermaid
sequenceDiagram
    participant U as User
    participant WP as WatchlistsPage
    participant A as App.tsx (navigationReducer)
    participant DP as DashboardPage
    participant CP as ComparisonPage

    U->>WP: Click "Open in Dashboard" on a row
    WP->>A: onOpenInDashboard(symbol)
    A->>A: dispatch({ type: 'openInDashboard', symbol })
    A->>DP: mount with initialSymbol
    DP->>DP: useState lazy init (one-shot)

    U->>WP: Click "Compare securities"
    WP->>A: onCompareWatchlist(symbols)
    A->>A: dispatch({ type: 'compareFromWatchlist', symbols })
    A->>CP: mount with initialSymbols
    CP->>CP: useState lazy init (one-shot)
```

### Mobile Membership-Action Layout

Adding the "Open in Dashboard" button to each `WatchlistSecurityList`
row (above) increased the row's action group from two buttons
(Remove/Confirm-remove plus Cancel during confirmation) to three,
which no longer fit on one non-wrapping flex line below ~480px — real
Chrome testing at 390px and 320px showed the label being squeezed to
near-zero width and, during removal confirmation, the actions
themselves overflowing the card. `frontend/src/App.css` addresses this
at the existing `max-width: 480px` breakpoint by stacking the label
above the actions (`flex-direction: column`) and letting the actions
wrap onto additional lines (`flex-wrap: wrap`) rather than refusing to
shrink; both the label and the actions group take the card's full
width at this breakpoint. This is CSS-only — no change to
`WatchlistSecurityList.tsx` — and desktop layout is unaffected, since
the new rules live entirely inside the media query.

## WatchlistsPage

`WatchlistsPage` (`frontend/src/pages/WatchlistsPage.tsx`) is the
single owner of every piece of state the Watchlists view needs:

- The watchlist list and the securities registry, each fetched once on
  mount via its own effect, independently of the other — a securities
  load failure never hides an already-loaded watchlist list, it only
  disables the add-security control.
- `selectedWatchlistId: number | null`, never auto-selected.
- The selected watchlist's own detail, *derived* rather than
  separately fetched: `watchlists.find(w => w.id ===
  selectedWatchlistId)`. The list endpoint already returns each
  watchlist's full nested `securities`, so there is no second,
  per-watchlist `GET` — see [Watchlist Request
  Flow](#watchlist-request-flow) below.
- Mutation pending/error state for every operation — create, rename,
  delete, add, remove — each tracked in its own `Record` keyed by
  watchlist id (and, for membership operations, carrying the specific
  security id involved), not one global "something is happening" flag.
- Refresh/reconciliation state: a `refreshState` distinct from any
  individual mutation's own pending/error, plus a monotonic sequence
  counter guarding against an out-of-order refresh response — see
  [Asynchronous State and
  Concurrency](#asynchronous-state-and-concurrency) below.

The four reusable components below render purely from the props
`WatchlistsPage` passes down; none of them fetches data or calls the
API client itself.

## Reusable Watchlist Components

Four presentational, controlled components, each used only by
`WatchlistsPage` (`frontend/src/components/`):

- **`WatchlistList`** — the watchlist list and selection control.
  Fully controlled: `watchlists` and `selectedWatchlistId` are props,
  `onSelect` is its only way of communicating a change; it holds no
  state of its own.
- **`WatchlistNameForm`** — one component for both create and rename
  (`mode: 'create' | 'rename'`). The text being typed (`draft`) is
  local state — a pure UI-editing concern with no server outcome of
  its own — while `pending` and `error` are props the page owns, since
  only the page knows the real outcome of the in-flight request. This
  split is what lets a failed submission preserve the user's draft
  automatically: nothing resets `draft` except the user typing or
  explicitly cancelling.
- **`WatchlistSecurityList`** — the selected watchlist's membership
  list, with an inline two-step Remove/Confirm-remove control per row
  (no `window.confirm()`, no modal). `pendingRemovalSecurityId` and
  `membershipBusy` are page-owned props; which row's confirmation step
  is currently open is local state.
- **`AddSecurityToWatchlist`** — a controlled `<select>` of securities
  not already in the current watchlist, plus an Add button. Which
  security is selected is local state, derived back to "nothing
  selected" automatically once that security becomes ineligible (i.e.
  once it is actually added) rather than reset by an effect.

## Watchlist Performance Overview

`WatchlistPerformanceOverview` (`frontend/src/components/WatchlistPerformanceOverview.tsx`)
renders beneath `WatchlistSecurityList`/`AddSecurityToWatchlist` on
`WatchlistsPage` whenever a watchlist is selected, keyed by
`` `performance-${selectedWatchlist.id}` ``. The heading inside it is an
`<h2>`, not an `<h3>` — confirmed directly in source that
`WatchlistsPage`, and the rest of this frontend, has no heading element
at all today, so an `<h3>` here would skip a level with nothing above
it to anchor to; no other heading structure anywhere in the app changed
to accommodate this.

### Component boundaries

- `WatchlistsPage`'s own scope is unchanged: it still owns watchlist
  selection, the watchlist list and securities registry, and every
  membership-mutation pending/error state. It passes only
  `selectedWatchlist.securities` into this component as its `members`
  prop — no performance-specific request, state, or error handling
  lives on the page itself.
- `WatchlistPerformanceOverview` owns everything performance-specific:
  its own date-range draft/applied state (the same
  `defaultDateRange()`/`DateRangeControls` convention Dashboard/Compare
  already use), its own fetch via `fetchWatchlistPerformance`, and its
  own rendering. It knows nothing about watchlist ids, CRUD, or
  navigation.
- Keyed by the selected watchlist's own id: switching watchlists
  unmounts the previous instance — cancelling its in-flight fetch
  through its own effect cleanup — and mounts a fresh one with its own
  default date range, the same remount-on-selection convention
  `WatchlistNameForm`/`WatchlistSecurityList`/`AddSecurityToWatchlist`
  already use elsewhere on this page.
- Editing the selected watchlist's own membership (add/remove a
  security) never changes `selectedWatchlist.id`, so it never remounts
  this component — only the `members` prop's content changes, which the
  component's own effect reacts to directly (see Request lifecycle,
  below), with no page-level involvement.

### Historical-data flow

- Reuses the existing read-only `/api/v1/securities` daily-bars
  endpoint — the same one Dashboard/Compare already call — through the
  existing typed `getDailyBars` client. No new backend endpoint exists
  for this feature.
- `fetchWatchlistPerformance` (`frontend/src/lib/fetchWatchlistPerformance.ts`)
  issues one independent historical-bars request per watchlist member
  symbol, with at most `MAX_CONCURRENT_WATCHLIST_REQUESTS` (4) requests
  in flight at once via a small worker-pool (`runWithBoundedConcurrency`)
  — unlike `ComparisonPage`'s own unbounded `Promise.allSettled` batch,
  which is safe only because Compare caps its own selection at 5
  securities; watchlists have no such cap, so an unbounded batch here
  could otherwise fire dozens of concurrent requests for a large
  watchlist.
- Every current member is included; the function never truncates a
  long watchlist.
- Each worker loop writes its result directly into the output array by
  index, so the returned array always matches the input symbol order
  regardless of which request actually settles first — a slower
  request for an earlier member never shifts a faster later member's
  result into the wrong position.
- Each symbol's request failure is independent: it becomes a `'failed'`
  entry at that symbol's position only, never discarding another
  member's successful result and never failing the whole batch.
- No retries, no caching, and no new backend endpoint — a failed
  request stays failed until the user changes the date range (which
  triggers a fresh batch) or the watchlist is reselected.

### Request lifecycle

- `deriveMembershipSignature` (sorted, comma-joined member symbols) is
  the component's own content-based identity for "has the actual
  membership changed," computed fresh on every render but used only as
  an effect dependency — never as the order rows are rendered in,
  which always comes from `members` itself, untouched.
  `selectedWatchlist.securities`, and therefore the `members` prop, gets
  a brand-new array/object reference after *any* successful mutation
  anywhere on `WatchlistsPage` (every mutation handler calls the shared
  `refreshWatchlists()`, which replaces the entire `watchlists` array —
  see [Watchlist Request Flow](#watchlist-request-flow) above), even
  when the selected watchlist's own membership didn't change at all.
  The fetch effect depends on `membershipSignature` and the applied
  date range, not on `members`' own reference, so a harmless
  object-reference replacement from an unrelated page refresh never
  triggers a redundant refetch.
- Each fetch owns its own `AbortController`; the effect's cleanup
  function aborts it and sets a local `active` flag to `false`, so a
  response for a superseded fetch (new membership, new applied range,
  or an unmount from switching watchlists) is never applied —  the
  same stale-response-guard convention `DashboardPage`/`ComparisonPage`
  already use.
- A fetched batch is only treated as current (`isBatchCurrent`) when
  its recorded signature and date range still match the current
  render's own values; otherwise the UI shows a loading state rather
  than a stale, no-longer-matching result — a newly applied date range
  can never briefly show the previous range's results.
- This effect's own `useEffect` dependency array intentionally omits
  `symbols` (read fresh from closure when the effect runs) in favor of
  `membershipSignature` — documented in source with an
  `eslint-disable-next-line react-hooks/exhaustive-deps` directly above
  it, not an oversight.
- Lifecycle is StrictMode-compatible: the effect's cleanup
  (`active = false; controller.abort()`) correctly tears down a
  simulated development double-invoke the same way it tears down a real
  unmount, consistent with every other `AbortController`-based effect
  in this app.

### Return calculations

- Reuses `computePerformanceMetrics(bars).periodReturnPercent`
  (`frontend/src/lib/performanceMetrics.ts`) verbatim, via
  `deriveObservedWindowResult` (`frontend/src/lib/watchlistPerformance.ts`)
  — the exact same scaled-`bigint` close-to-close calculation already
  powering the dashboard's performance metrics panel. No new return
  calculation exists for this feature.
- Each security's return is computed from its own first and last
  available observations inside the requested range — never a common
  multi-security baseline. This is a deliberate departure from
  `comparisonReturns.ts`'s shared-baseline methodology
  ([ADR 003](decisions/003-comparison-baseline-methodology.md)), which
  exists specifically to make *different* securities visually
  comparable on one chart; a per-watchlist-member summary has no such
  need, since each member is reported independently.
- No weighted-portfolio or equal-weight average return across the
  watchlist's members is computed anywhere — this app has no holdings,
  position sizes, or weights to compute one meaningfully from.
- No price is ever synthesized, forward-filled, or interpolated to
  cover a gap in a member's own data.
- A member's observed window is never assumed to be a *complete*
  trading-session history for the requested range — see Observed-window
  metadata, below.

### Observed-window metadata

`ObservedWindowReturn` (`watchlistPerformance.ts`) carries, alongside
`returnPercent`:

- `observedStart`/`observedEnd` — the member's own actual first/last
  observed `session_date` in the response, never the requested start/
  end date itself.
- `latestClose` and its own observation date (`observedEnd`) — a
  historical closing price from already-ingested data, never a live or
  real-time quote.
- `startMatchesRequested`/`endMatchesRequested` — whether `observedStart`/
  `observedEnd` exactly equal the dates this result was requested with.

This is exposed as **plain, factual metadata only**. The backend has no
exchange trading calendar, no complete-session-coverage metadata, no
listing-date metadata, and no total-historical-availability boundary —
confirmed directly by inspecting the daily-bars API and the database
schema, not assumed. Consequently:

- An exact edge match (`startMatchesRequested && endMatchesRequested`)
  does **not** prove every trading session in between was actually
  observed — it is still just an observed fact about the two endpoints,
  never relabeled "complete coverage."
- A mismatch never excludes an otherwise valid, computable return from
  anything — a valid `'observed'` result remains fully eligible for
  every summary/best/worst calculation below regardless of whether its
  edges match the request.
- Calendar holidays, genuinely sparse underlying data, and stale
  development data (a requested range extending past the last date this
  installation has actually ingested) can all independently cause
  `observedEnd` to fall short of the requested end date — this metadata
  cannot and does not distinguish between those causes from the data
  alone.

### Aggregation

`summarizeWatchlistPerformance` (`watchlistPerformance.ts`) aggregates
already-classified, independent per-member results:

- Each member carries one of three statuses — `'observed'` (a
  computable return existed), `'unavailable'` (no request failure, but
  fewer than two usable observations or a defensive invalid-price
  case), or `'failed'` (the request itself failed). `status` is always
  supplied by the caller (or by `deriveObservedWindowResult`), never
  inferred inside the summary function itself.
- Only `'observed'` members contribute to the positive/negative/
  unchanged counts and to best/worst — a missing or failed result is
  never counted as a 0% return, and `'unavailable'`/`'failed'` are both
  folded into one `unavailableCount` from this summary's point of view
  (a future per-row UI can still tell them apart via each member's own
  `status`).
- `returnPercent` is parsed into a scaled `bigint` for every comparison
  — never compared as a plain decimal string, which would compare
  incorrectly for values of different magnitude (e.g. `"12.00"` vs
  `"9.00"`).
- Best/worst ties keep the *first* member to reach a given extreme
  value, in the watchlist's own existing member order — a strict `>`/`<`
  comparison, not `>=`/`<=`.

### UI and accessibility

- Reuses the existing `DateRangeControls` component unchanged — the
  same 1M/3M/6M/1Y presets and custom Start/End inputs Dashboard/
  Compare already use — entirely independent state from whichever range
  is applied on those other pages.
- Semantic structure: one `<h2>` heading (see above), a `<dl>` for the
  summary counts/best/worst, and a `<ul>` for the per-member list —
  plain, pre-existing HTML list/description-list semantics, no custom
  ARIA widget.
- Each per-member failure/unavailable case renders one of four distinct,
  honest messages (no-data, insufficient-observations, invalid-price,
  request-failed) — never phrased as if a numeric return had been
  computed.
- Narrow-screen stacking behavior follows the same existing CSS
  conventions as the rest of the Watchlists page; no new breakpoint-
  specific layout code was introduced for this feature.
- No new dedicated screen-reader (VoiceOver) testing was performed for
  this feature specifically — it relies on the same native heading/
  list/button semantics the rest of the app already relies on, not a
  separate accessibility verification pass.

## Watchlist API Infrastructure

`frontend/src/api/httpClient.ts` is a shared module used by both
`marketDataApi.ts` and `watchlistsApi.ts`: one `ApiError` class
(`status` plus `kind: 'network' | 'http' | 'validation'`), one
`request()` fetch wrapper supporting `GET`/`POST`/`PATCH`/`DELETE` and
an optional JSON body, and the generic runtime-validation primitives
(`isPlainObject`, `isSafeInteger`, `malformed`, `withValidationError`)
both clients build their own shape-specific validators on top of.

`frontend/src/api/watchlistsApi.ts` exposes one typed function per
endpoint (`getWatchlists`, `getWatchlist`, `createWatchlist`,
`renameWatchlist`, `deleteWatchlist`, `addWatchlistSecurity`,
`removeWatchlistSecurity`). Every successful response is validated
field-by-field before being trusted — including each nested
`Security`, reusing `marketDataApi.ts`'s own `assertSecurity` rather
than a second, separately maintained validator for the same shape —
so a backend regression surfaces as a clear `ApiError`, never silently
malformed data reaching the UI.

Error handling: a 404/409 response carries a plain string `detail`; a
422 response carries FastAPI's array-of-validation-errors shape. Both
are normalized into one clean, human-readable `ApiError.message` by
`httpClient.ts`'s shared error-detail extraction, so the page never
branches on which shape a given failure used, and a malformed or
unrecognized error payload falls back to a generic, status-based
message rather than ever rendering a raw object. A network failure
(no response at all) becomes an `ApiError` with `status: 0, kind:
'network'`.

204 No Content (both `DELETE` routes) is detected by status code alone
and never passed to `response.json()` — attempting to parse an empty
body as JSON would itself throw and be misread as a malformed
response.

## Watchlist Request Flow

The watchlist feature is implemented end to end today, frontend and
backend alike. A create/rename/add/remove/delete action flows as:

1. A user action (a form submit, a confirm click) calls a page-owned
   handler in `WatchlistsPage` (e.g. `handleCreate`, `handleRename`,
   `handleAddSecurity`).
2. The handler sets that operation's pending slot, then calls the
   matching typed function in `watchlistsApi.ts`.
3. The API client issues the request (`POST`/`PATCH`/`DELETE`) via the
   shared `httpClient.ts`, with a JSON body where applicable.
4. FastAPI validates the request against the route's Pydantic schema
   (`backend/app/schemas/watchlist.py`) before the route body ever
   runs — e.g. a blank/whitespace-only `name` or a non-positive
   `security_id` is rejected with a 422 at this step.
5. The route calls the corresponding function in the watchlist
   repository (`backend/app/repositories/watchlist_repository.py`),
   which issues plain SQLAlchemy statements against PostgreSQL and
   never commits or rolls back itself.
6. For a write route, the route commits only after that repository
   call succeeds. A duplicate-name or duplicate-membership
   `IntegrityError` is rolled back and translated to a 409; a
   watchlist or security that doesn't exist is reported as a 404
   before any write is attempted; any other failure is rolled back and
   re-raised unchanged, never swallowed or mis-reported as a conflict.
7. The HTTP response reaches the frontend: a 2xx body is validated
   field-by-field by `watchlistsApi.ts` before being trusted; a 204 is
   never parsed as JSON; an error response's `detail` is normalized
   into one clean `ApiError.message`.
8. On success, the handler clears that operation's pending slot, then
   calls the shared `refreshWatchlists()` helper — never on failure,
   where the slot instead records the error message for display next
   to the control that triggered it.
9. `refreshWatchlists()` issues a fresh `GET /api/v1/watchlists` and,
   guarded by the sequence counter described in [Asynchronous State
   and Concurrency](#asynchronous-state-and-concurrency) below,
   replaces the authoritative `watchlists` state with its result.
10. React re-renders: the selected watchlist's detail (name, rename
    form, membership list, add-security choices) is re-derived from
    that freshly authoritative list, not patched locally — there is no
    optimistic update anywhere in this flow.

A plain read (selecting a watchlist, viewing its memberships) only
exercises steps 7–10, starting from the initial mount's own
`GET /api/v1/watchlists` and `GET /api/v1/securities` rather than a
user-triggered write.

## Asynchronous State and Concurrency

- **Reads** (the initial watchlist-list and securities-registry
  fetches) use the same `AbortController` + per-effect `active` flag
  convention `DashboardPage` established: a response for an effect
  that has since cleaned up (e.g. the page unmounted) is discarded,
  never applied.
- **A monotonic sequence counter guards every refresh.** Each call to
  the shared `refreshWatchlists()` helper — triggered after every
  successful mutation, and from a manual Retry — captures its own
  sequence number; only the result of the *most recently triggered*
  refresh is ever applied, regardless of which one's HTTP response
  actually arrives last.
- **Mutations are never cancelled by a selection or navigation
  change.** No `AbortSignal` is passed to any create/rename/delete/
  add/remove call, so switching the selected watchlist — or
  navigating away to Dashboard/Compare entirely — never cancels an
  in-flight write. A write already sent keeps running and completing
  server-side regardless of what the UI does next; its eventual
  result is simply discarded if the page has since unmounted.
- **Pending/error state is scoped per watchlist**, not global: each of
  `renameSlots`, `deleteSlots`, `addSlots`, `removeSlots` is a
  `Record` keyed by watchlist id, so an in-flight rename on watchlist
  A stays correctly pending even if the user switches to watchlist B
  and back, and never leaks into B's own controls.
- **At most one membership operation — add or remove — may be in
  flight per watchlist at a time.** `handleAddSecurity`/
  `handleRemoveSecurity` each check *both* slots for that watchlist,
  not just their own, and `membershipBusy` (derived from the same two
  slots) disables every control that could otherwise start a second
  one, so the restriction is visible rather than a silent no-op.
  Membership operations on two *different* watchlists remain fully
  independent.
- **Deleting a watchlist is blocked while a rename or membership
  operation is pending against it.** Once a delete is actually in
  flight, the entire rename/members/add section is replaced by a
  "Deleting…" status rather than merely disabled.
- **A successful write is never retroactively reported as failed by a
  later refresh failure.** A mutation's own pending/error slot clears
  to success *before* the triggered refresh is even attempted; a
  refresh failure only ever sets the separate `refreshState`, with its
  own Retry affordance that re-fetches without replaying the write.
- **React StrictMode compatibility.** `main.tsx` wraps the app in
  `<StrictMode>`, which double-invokes every mount effect once,
  synchronously, in development (mount → simulated cleanup →
  simulated remount). `WatchlistsPage`'s `isMountedRef` — checked by
  every mutation handler before applying a post-await state update —
  explicitly sets itself back to `true` in the effect's own setup, not
  only via `useRef`'s initial value, specifically so that simulated
  cleanup-then-remount cycle never leaves it permanently `false`.
  Without that line, every mutation handler would incorrectly treat
  the page as already unmounted after its very first mount in
  development, and silently skip clearing pending state or applying a
  refresh — a real bug found and fixed during this implementation; see
  [ADR 005](decisions/005-watchlists-frontend.md).

## Testing Strategy

- **Backend:** pytest — **642 passing tests in total.** Route-level
  tests via FastAPI's `TestClient` cover `/health`, the read-only
  `/api/v1/securities` routes, and all seven `/api/v1/watchlists`
  routes — including status codes, validation, nested-response
  serialization, N+1-query avoidance, and the watchlist write routes'
  commit/rollback and constraint-conflict behavior specifically.
  PostgreSQL integration tests (`backend/tests/`) run against a real,
  dedicated test database and verify two things: that the database's
  own constraints (uniqueness, foreign keys, OHLCV `CHECK`
  constraints) are actually enforced, not just declared in the ORM;
  and that each repository function — including the watchlist
  repository — behaves correctly against real PostgreSQL. A
  transactional test fixture opens one connection and one outer
  transaction per test and always rolls it back at teardown, so no
  test leaves persisted data behind.

  The incremental refresh feature (see [Incremental Refresh
  Policy](#incremental-refresh-policy) above) is covered at every
  layer, bringing the suite from 498 to 570: pure, deterministic
  date-boundary tests for `compute_refresh_range`
  (`backend/tests/test_refresh_policy.py`, 28 tests) — no history, an
  exact overlap/lookback/cap boundary in both directions, leap-year
  and year-rollover dates, weekend/holiday-like dates deliberately
  *not* special-cased, a future-dated or today-dated latest observation,
  and a `date.min`-adjacent edge case, with no system-clock access
  anywhere, confirmed by source inspection since `datetime.date` is an
  immutable type that cannot be monkeypatched directly; a PostgreSQL
  integration test for `get_latest_session_date`
  (`backend/tests/test_daily_price_bar_repository.py`, 7 tests) — no
  bars, one bar, several bars with insertion-order independence, and
  cross-security isolation; and CLI-level tests for `refresh-all`
  (`backend/tests/test_market_data_cli.py`, 37 tests) — all three
  modes, missing/conflicting mode rejection, repeated/unknown
  `--symbol` handling, active/inactive default exclusion and
  `--include-inactive`, empty-registry/no-refreshable-plan reporting,
  deterministic symbol ordering, New York midnight/DST clock
  resolution via an injectable `now` callable, `BackfillRequired`/
  `InconsistentLatestDate` handling and exit codes, per-security
  transaction isolation on a simulated partial failure, idempotent
  repeat execution, and no-credential-leakage on a failure path — all
  against a real, isolated PostgreSQL test database with a fake
  provider client, never a live Alpaca request.

  **Manual, real-provider verification** (not an automated or
  CI-reproducible test — it required this project's own local
  PostgreSQL instance and its own real Alpaca credentials) confirmed
  `refresh-all` end to end on 2026-12-30: a `--plan-only` pass changed
  nothing, confirmed by an exact SHA-256 content digest of every
  `daily_price_bars` row before and after; two real `--dry-run` passes
  against the live Alpaca API (one security, then all five) made real
  provider requests and real SQL statements while leaving the
  database digest-identical before and after; a real `--execute` for
  one security, then a separate real `--execute` for the remaining
  four, each inserted exactly 10 new daily bars per security with zero
  existing rows changed (every new row's `created_at` equals its
  `updated_at`; every previously-stored row kept its own original
  timestamp) and zero duplicate `(security_id, session_date)` rows,
  taking the database from 1,255 to 1,305 total bars (261 per
  security, latest session date 2026-12-29 for all five); a repeated
  `--dry-run` immediately after each `--execute` reported zero further
  writes, with the database digest again confirmed unchanged; and the
  existing `GET /api/v1/securities/{symbol}/daily-bars` route was
  confirmed to serve the newly persisted rows immediately. This
  verification did **not** check coverage against an official
  exchange trading calendar — only that returned/stored dates were
  internally consistent with each other and with ordinary weekend/
  holiday gaps.

  The operational wrapper (see [Operational
  Wrapper](#operational-wrapper-run_refresh_job) above) brings the
  suite from 570 to 642 with 72 tests in
  `backend/tests/test_run_refresh_job.py`: argument parsing and the
  pure child-argv builder; project-root/interpreter resolution with an
  injectable anchor; the nonblocking file lock, including symlink
  rejection, non-contention-error misclassification guards, and a
  genuine multi-process contention test (a real, separate, inert
  Python subprocess holding the lock, synchronized by a blocking
  `readline()` on its own stdout signal, never an arbitrary sleep);
  `main()`-level tests against fake child processes for every ordinary
  and signal-interrupted exit-code path, log creation/rotation/
  permissions, fail-closed log-initialization, and lock-contention
  reporting; and two tests that spawn a real, inert `python -c
  "time.sleep(30)"` child and deliver a real `SIGTERM` to the test
  process itself, confirming the wrapper's own signal handler, the
  real child's termination and reaping, and the lock's release timing
  against genuine OS-level behavior — never `market_data_cli.py`,
  never Alpaca, never PostgreSQL, anywhere in this file. One
  deliberately disclosed limitation: no test pins down the lock's
  availability at the *exact* midpoint of the terminate-then-escalate
  sequence specifically, since reliably hitting that sub-second window
  without flakiness was judged disproportionate to what the lock's own
  `with`-block scoping already guarantees structurally.

  **Manual, real-provider verification of the wrapper itself**
  (distinct from, and layered on top of, `refresh-all`'s own
  verification above): two real `--plan-only` invocations and two real
  `--dry-run` invocations (AAPL alone, then the remaining four
  securities) on 2026-12-31, all through `run_refresh_job`, not
  `market_data_cli.py` directly — zero persisted changes in every
  case, confirmed by an unchanged SHA-256 content fingerprint, with
  the local lock file's own inode and the private rotating log both
  confirmed correct across all four invocations. **No real `--execute`
  invocation of the wrapper has been performed** — see [Verification
  Evidence](#incremental-refresh-and-operational-wrapper-verification-evidence)
  above for the complete, explicit record of what was and was not run.
- **Frontend:** Vitest + React Testing Library, testing component
  output against props rather than implementation details — 716
  passing tests in total. The Watchlists feature is covered at every
  layer: the typed API client and shared `httpClient.ts` (mocked
  `fetch`, no real network calls), each of the four reusable
  components in isolation, `WatchlistsPage` itself (mutation
  lifecycle, concurrency guards, stale-refresh and
  write-vs-refresh-failure scenarios using deferred promises), and
  navigation integration (`App.tsx`/`AppShell.tsx`). A dedicated set
  of `WatchlistsPage` tests renders under `<StrictMode>` specifically
  to cover the mounted-ref regression described in [Asynchronous State
  and Concurrency](#asynchronous-state-and-concurrency) above and
  [ADR 005](decisions/005-watchlists-frontend.md) — a plain render
  without `<StrictMode>` cannot exercise that code path.

  Cross-view navigation (see [Application
  Navigation](#application-navigation) above) is tested at every
  layer: `navigationReducer`'s one-shot/atomic-transition guarantees
  in `frontend/src/lib/navigation.test.ts` — including a
  `@ts-expect-error` compile-time check that a Dashboard payload can
  never be read as a Compare payload; `DashboardPage`/`ComparisonPage`'s
  `initialSymbol`/`initialSymbols` seeding, in their own test files;
  and App-level integration tests in `frontend/src/App.test.tsx`
  covering both handoff paths end to end — clicking "Open in
  Dashboard"/"Compare securities" in a rendered `WatchlistsPage` and
  asserting the correct page mounts with the correct preselection,
  that ordinary navigation afterward restores each page's own default,
  and that rapid navigation across all three views never leaks a stale
  handoff. `WatchlistsPage.test.tsx` separately covers the Compare
  action's own boundary behavior: disabled with a hint under 2
  members, exactly 2 and exactly 5 members passed through unmodified,
  a 6+ member watchlist truncated to the first 5 in watchlist order
  with a visible truncation hint, and an inactive member still
  included in the comparison payload.

  The mobile membership-action wrapping fix (see [Mobile
  Membership-Action Layout](#mobile-membership-action-layout) above)
  is CSS-only, with no corresponding automated layout test — this
  project has no layout-testing infrastructure, and a CSS-class-name
  assertion would not meaningfully protect against a visual
  regression, so real-browser verification was used instead. Manual
  Chrome verification (not automated) confirmed, at desktop, 390px,
  and 320px: NVDA/MSFT opening in Dashboard with their correct
  historical charts, ordinary navigation restoring default selections,
  sub-2-member watchlists correctly blocked from comparison, 2-member
  and 5-member comparisons selecting the correct securities, no
  horizontal page overflow, removal-confirmation actions fully visible
  after the CSS fix, and visible keyboard focus indicators throughout.
  The 6+-member and inactive-security cases have automated coverage
  (above) but were not exercised in that manual pass, against the
  current five-security development registry.

  The historical date-range presets feature (see [Historical Date
  Range Presets](#historical-date-range-presets) above) is covered at
  every layer: calendar-arithmetic boundary tests for
  `calculatePresetDateRange` in `frontend/src/lib/calendarDate.test.ts`
  (each preset's exact month count, month-end/leap-year clamping
  applied through the preset helper itself, and confirmation that it
  never reads the clock); a dedicated `DateRangeControls` component
  test suite (`frontend/src/components/DateRangeControls.test.tsx`)
  covering all four preset buttons rendering only when
  `onPresetSelect` is supplied, correct per-preset computed ranges,
  the active-preset `aria-pressed` indicator and its clearing on a
  manual edit, a preset click never calling `onApply`, and existing
  manual-Apply/validation behavior remaining unaffected by the preset
  row's presence; and `DashboardPage`/`ComparisonPage` integration
  tests covering the four buttons rendering, the selected
  security/securities being preserved across a preset click, a second
  preset click correctly discarding a stale in-flight fetch (or
  comparison batch) when clicked before the first resolves, requiring
  Apply again after a manual edit that follows a preset click, a
  preset correctly replacing an invalid manual draft and clearing its
  validation message, and a preset applying correctly against a
  security/securities seeded by a Watchlists handoff. These bring the
  frontend suite to the 534 passing tests noted above (up from 486).

  Manual Chrome verification (not automated) separately confirmed 25
  of 25 checks, in four groups:

  - **Dashboard (6/6):** 1M/3M/6M/1Y each correctly update the applied
    dates and the rendered chart, the selected security is unaffected,
    and a preset applies without an extra Apply click.
  - **Compare (8/8):** all four presets refresh the rendered
    comparison, the selected securities are preserved, custom date
    edits still require Apply, rapid preset switching leaves only the
    latest range's results displayed, and the existing comparison
    legend and return calculations remain correct.
  - **Responsive/mobile (8/8):** at 390px and 320px, the preset row,
    date inputs, and charts fit without horizontal page overflow, with
    the preset buttons wrapping onto additional lines as needed.
  - **Additional validation/accessibility (3/3):** entering a Start
    date after the End date, clicking Apply, and confirming the
    validation error appears; then clicking the 1M preset and
    confirming the error disappears and the chart updates (invalid-date
    recovery through a preset); tabbing to a preset button and
    activating it with both Enter and Space, confirming the chart
    updates (keyboard activation); and inspecting the preset buttons in
    Chrome DevTools, confirming `aria-pressed="true"` on the active
    preset and `aria-pressed="false"` on the others (a manual markup
    inspection, not a screen-reader test).

  Dedicated screen-reader testing of the preset row's
  `role="group"`/`aria-pressed` markup has not been performed in this
  phase; that remains to be verified directly with a screen reader
  rather than assumed from native `<button>` semantics alone (see
  [Responsive and accessible
  controls](#responsive-and-accessible-controls) above).

  Keyboard chart inspection (see [Keyboard Chart
  Inspection](#keyboard-chart-inspection) above) is covered at every
  layer. Pure-function tests for `nextSelectedDate`
  (`frontend/src/lib/chartObservationNavigation.test.ts`) cover empty
  and single-date axes, initial navigation with no prior selection,
  normal forward/backward stepping, boundary clamping, nonconsecutive
  (sparse) observation gaps, month/year boundaries, an invalid or
  outdated `current` date falling back to the initial-navigation rule,
  immutability of the input axis, and a property-style check that
  every possible result is always a member of the given axis. Hook
  tests (`frontend/src/lib/useKeyboardDateSelection.test.ts`) cover
  initial state, navigation and boundary behavior through the hook,
  explicit clearing (standing in for both a blur handler and a future
  Escape handler), dataset-identity invalidation — including the same
  date string appearing in a new dataset never resurrecting a stale
  selection, and a fresh navigation after replacement using the
  initial-navigation rule rather than the stale raw date — and safe
  behavior on unmount.

  Both charts' own component test suites
  (`frontend/src/components/HistoricalPriceChart.test.tsx`,
  `frontend/src/components/ComparisonChart.test.tsx`) extend their
  existing, preserved hover/legend/reconciliation/cleanup tests with
  focusability and accessible-instructions checks; ArrowLeft/ArrowRight/
  Home/End navigation and boundary clamping; Escape and blur clearing;
  Tab/Shift+Tab non-interference (asserting a handled key's default is
  prevented while Tab's is not); mouse-hover precedence and its
  restoration once a hover ends, including a stale hover from a
  superseded dataset never overriding a valid current-dataset keyboard
  selection; dataset-reference invalidation, including the
  same-date-in-a-replaced-dataset case; crosshair positioning and
  clearing via the real installed API's mocked surface; and React
  StrictMode lifecycle safety. `ComparisonChart.test.tsx` additionally
  covers the union-axis construction directly (including the exact
  AAPL/MSFT worked example used to validate the design), `N/A` for a
  security missing the selected date, and representative-series
  crosshair positioning when the first selected security lacks an
  observation another security has.

  A mock-completeness defect was found and fixed during this work, not
  a runtime one: two other test files (`App.test.tsx`,
  `DashboardPage.test.tsx`) each maintain their own, independent
  `lightweight-charts` mock, neither of which had been updated to
  include `setCrosshairPosition`/`clearCrosshairPosition` when those
  calls were added to `HistoricalPriceChart.tsx` — reading the
  installed library's actual compiled source confirmed both methods
  are unconditionally present on a real chart instance, so a broad
  `try`/`catch` added as an initial, speculative guard around them was
  removed once this was confirmed, and the two stale mocks (plus, for
  symmetry, `ComparisonChart.test.tsx`/`ComparisonPage.test.tsx`'s own
  mocks) were corrected instead.

  These additions bring the frontend suite to **623 passing tests**
  (up from 534): the shared navigation utility and hook contributed 37
  (25 pure-function, 12 hook), Dashboard's integration contributed 26,
  and Compare's integration contributed 26. A prior report of Compare's
  own test-category breakdown summed to 25 rather than the actual 26 —
  the "representative-series crosshair positioning" describe block
  contains four tests, not three (`positions the crosshair against the
  first selected security that actually has an observation on the
  date`, `clears the crosshair via Escape`, `clears a stale crosshair
  when the series dataset is replaced`, and `uses the correct, current
  series API after a selected security is removed and re-added`) —
  reconciled directly by counting `it(` blocks before and after that
  work, with no test file modified to produce this count. This was a
  reporting slip, not a test or code failure.

  **Manual Chrome verification (not automated) confirmed 28 of 28
  completed checks**, in three groups: **Dashboard (12/12)** — keyboard
  focus and a visible focus ring; the accessible name naming the
  security and instructions; Tab focus alone never changing the
  displayed observation; ArrowLeft/ArrowRight/Home/End navigation and
  boundary clamping; the visual crosshair following the keyboard
  selection; the closing-price readout matching the selection; Escape
  and focus-loss clearing; Tab/Shift+Tab remaining unrestricted; mouse
  hover taking precedence while active and the keyboard selection
  restoring on mouse-leave; a date-preset change invalidating a stale
  selection; and a security change leaving no stale readout or
  crosshair. **Compare (10/10)** — the same focus/navigation/crosshair/
  precedence/clearing behavior, plus every selected security appearing
  in the legend, the keyboard caption including the date and each
  security's normalized return or `N/A` with no interpolation, a preset
  change invalidating a stale selection, adding/removing a security
  handled correctly, and no runtime console errors. **Mobile (6/6)** —
  390px and 320px, focus ring intact, no horizontal overflow, readouts
  readable, no clipping or layout shift, existing date presets still
  working.

  **Six VoiceOver checks were not performed and remain explicitly
  NOT VERIFIED, not failed** — this phase relies on native
  `<button>`/`tabIndex`/`aria-live` semantics, but that is not a claim
  of screen-reader-verified or fully accessible behavior; dedicated
  screen-reader testing remains outstanding (see [Accessibility and
  lifecycle](#accessibility-and-lifecycle) above). The
  representative-series crosshair-positioning path (Compare choosing a
  security other than the first-selected one) was likewise not
  exercised in Chrome — the current development dataset has identical
  date coverage across all five registered securities (verified
  directly by query, not assumed), so no naturally-occurring gap
  exists to test it against; it is covered by the automated test noted
  above only.

  The Watchlist Performance Overview feature (see [Watchlist
  Performance Overview](#watchlist-performance-overview) above) is
  covered at every layer: pure aggregation/classification tests for
  `summarizeWatchlistPerformance` and `deriveObservedWindowResult`
  (`frontend/src/lib/watchlistPerformance.test.ts`, 37 tests) —
  counting, sign classification, tie-breaking in watchlist order, and
  every `no-data`/`insufficient-observations`/`invalid-price` edge case;
  bounded-concurrency fetch tests
  (`frontend/src/lib/fetchWatchlistPerformance.test.ts`, 22 tests) —
  concurrency capping, original-order preservation regardless of
  settlement order, per-symbol failure isolation, symbol deduplication,
  and batch-level abort; component tests for
  `WatchlistPerformanceOverview` in isolation
  (`frontend/src/components/WatchlistPerformanceOverview.test.tsx`, 25
  tests) — including that an equivalent membership (same symbols, new
  array reference) does not trigger a redundant refetch; and page-level
  integration tests added to `WatchlistsPage.test.tsx` (9 tests) —
  mounting on selection, remounting on switching watchlists, unmounting
  on deleting the selected watchlist, refetching after an add/remove,
  **not** refetching for a same-membership mutation that leaves the
  selected watchlist's own symbols unchanged (distinguishing this
  page-level "stays mounted across an unrelated refresh" scenario from
  the component-level equivalent-membership test above), and that the
  existing Dashboard/Compare handoffs still work with the overview also
  mounted. These 93 tests bring the frontend suite to **716 passing
  tests** (up from 623).

  **Manual Chrome verification (not automated) confirmed 25 of 25
  checks**, in four groups: **Initial rendering and actual market data
  (7/7)** — no overview without a selected watchlist, the five existing
  dev securities' own observed returns and dates displayed, and summary
  counts/best/worst consistent with the per-member rows. **Date-range
  controls (6/6)** — each preset and valid/invalid custom dates,
  including insufficient-data scenarios. **Watchlist interactions
  (6/6)** — selection, add/remove, and rename, plus existing Dashboard/
  Compare navigation unaffected. **Responsive behavior and errors
  (6/6)** — 390px and 320px layout, keyboard focus and date-control
  operation, and rapid interaction without stale results displayed. No
  console errors or unexpected network failures were reported during
  this pass. This was a real-browser, user-performed Chrome pass, not
  automated Playwright testing, dedicated VoiceOver testing,
  cross-browser testing, verification against live/real-time market
  data, or coverage checked against a verified exchange trading
  calendar — none of those were performed or are claimed here.
- **CI:** three independent jobs, all running on every push and pull
  request targeting `main`. The backend job provisions a PostgreSQL
  service container, creates a dedicated test database, applies the
  Alembic migration to it, and runs the full backend test suite
  against it. A `Docker (backend image build)` job builds
  `backend/Dockerfile` on a clean, GitHub-hosted (`amd64`) runner,
  using a plain `docker build` — it does not push, run, or deploy the
  resulting image, and requires no registry credentials. The frontend
  job (oxlint, Vitest, production build) runs independently of both.
  The Docker build job's actual result on GitHub's hosted runner
  should be read from a real workflow run; a local build succeeding
  on this project's own (`arm64`) development machine is evidence the
  Dockerfile is buildable, not evidence of the separate, `amd64` CI
  result.

## Containerization and Deployment Path

See [ADR 009](decisions/009-local-backend-containerization-and-verification.md)
for the full reasoning, alternatives considered, and consequences
behind the design summarized here. This section distinguishes what
has actually been built and verified from what remains a future,
unimplemented conceptual target.

### Backend image (implemented, local only)

- A single-stage `backend/Dockerfile`, `python:3.12-slim`, packaging
  the existing `app` FastAPI package, `scripts/`, and `alembic/`
  together as one image — the same codebase, invoked differently,
  rather than separate images per entry point.
- Runs as a dedicated non-root user.
- Starts via a production Uvicorn command with no `--reload`; never
  runs a migration or ingestion script automatically.
- No credential is baked into the image; PostgreSQL connection
  details are supplied as real environment variables at runtime.
- This image has been built and run locally, including against a
  real PostgreSQL instance (see below) — it has **not** been
  published to any registry, deployed anywhere, or exposed publicly.

### Disposable verification environment (implemented, local only)

- `backend/docker-compose.verify.yml` defines a separate
  `marketpulse-verify` Compose project: the backend image above, plus
  its own `postgres:16` container.
- Both services communicate only over an `internal: true` Docker
  network — no host-published ports for either.
- PostgreSQL's data directory is mounted on `tmpfs`: nothing persists
  past the environment's teardown, and there is no volume object for
  a cleanup step to leave behind.
- A schema migration (`alembic -x target=dev upgrade head`) is applied
  only as an explicit, separately authorized command, after a
  read-only preflight confirms both the resolved configuration and
  the actual connected server's identity — never as a side effect of
  container startup.
- This environment has been exercised end to end against a real,
  disposable PostgreSQL instance: both migrations applied
  successfully (final revision `c938ca159e61`), `GET /health`
  returned `200`, and `GET /api/v1/securities` returned `200` with
  `{"securities":[]}` against the freshly migrated, never-seeded
  database — the test that actually proves the request path through
  FastAPI, SQLAlchemy, Docker's internal DNS, and PostgreSQL, since
  `/health` alone does not query the database. A simulated database
  outage produced an HTTP 500 on that same endpoint while the API
  process itself kept running. The environment was torn down
  afterward, and the real development PostgreSQL container was
  confirmed to have remained separate and untouched throughout.

### Production target (future, not implemented)

The longer-term, **not yet implemented**, conceptual direction is a
same-origin application: the React frontend served at `/`, and the
FastAPI backend served at `/api/v1/*`, under one origin, with
PostgreSQL privately reachable only to the backend. As of this phase:

- **No reverse proxy has been implemented** — the exact mechanism
  that would serve both the frontend and `/api/v1/*` under one origin
  is deliberately not selected or built yet.
- **No production hosting provider has been selected.**
- No public exposure, hosted database, hosted ingestion, scheduler,
  or authentication/authorization model exists for this target —
  each remains a separate, unauthorized, future decision.

## Architectural Boundaries and Tradeoffs

MarketPulse is built as a single deployable backend application,
internally separated by layer, rather than separate services per
domain (ingestion, API, analytics). This trades independent
scalability and deployment of individual components for
significantly simpler local development, testing, and reasoning at
the current scale. See [ADR 001](decisions/001-layered-monolith.md)
for the conditions under which this would be revisited.
