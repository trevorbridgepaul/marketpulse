![CI](https://github.com/trevorbridgepaul/marketpulse/actions/workflows/ci.yml/badge.svg)

# MarketPulse

MarketPulse is a full-stack financial market data analytics platform
under active development. It is designed to ingest and analyze
historical and real-time market data using Python, FastAPI,
PostgreSQL, React, and TypeScript.

## Project Goals

- Ingest historical and real-time financial market data
- Persist normalized market data reliably in PostgreSQL
- Expose that data through a well-tested REST API
- Present interactive analytics through a React/TypeScript frontend
- Demonstrate production-quality full-stack engineering practices

## Current Status

**Milestone 1 — Project Foundation** (complete): backend and frontend
scaffolding, local PostgreSQL infrastructure, and CI are in place.

**Milestone 2 — Market Data Persistence & Ingestion** (in progress): the
PostgreSQL schema, ORM models, database migrations, connection/session
management, and repository layer are implemented and verified against a
real PostgreSQL database. A synchronous Alpaca Market Data API client, a
provider-independent validation/transformation layer, an idempotent
upsert-based ingestion service, a local CLI for explicit security
registration and controlled historical ingestion, and a repeatable
multi-symbol backfill runner built on top of that CLI are all
implemented and tested. Live ingestion against the real Alpaca API has
been verified end to end — see
[Historical Market Data Ingestion](#historical-market-data-ingestion)
below for specifics and for how to run it yourself; that verified
history lives only in the local development database(s) it was
actually run against, never in this repository. Read-only REST
endpoints expose whatever securities and bars a given installation has
actually ingested, and the React dashboard calls them directly to
render an interactive historical price chart and a performance
metrics panel over the selected range. Both Dashboard and Compare also
offer four quick calendar-based date-range presets (1M/3M/6M/1Y) —
rolling periods ending on today's local calendar date, computed with
calendar-aware month subtraction and month-end clamping — that apply
their computed range immediately, alongside the existing custom
Start/End date inputs and Apply button; a preset click never changes
which security or securities are currently selected (see Implemented,
below). Both charts can also be inspected with a keyboard — arrow
keys, Home, and End move through actual observations, with a
programmatic visual crosshair and an accessible readout kept in sync
alongside the existing mouse hover (see Implemented, below). A
separate Compare view lets a
user select 2–5 registered securities and see their cumulative
percentage returns plotted on one shared-baseline chart. A persistent,
PostgreSQL-backed watchlist feature — seven REST endpoints to create,
list, retrieve, rename, and delete named watchlists and to manage
which registered securities belong to one, plus a third Watchlists
view in the React frontend to create, select, rename, and delete a
watchlist and to add or remove a registered security's membership in
one — is implemented and tested end to end, backend and frontend
alike (see Implemented, below). A security selected from a watchlist
can also be opened directly in Dashboard with its own chart already
loaded, and a selected watchlist's members (the first five, if more
are present) can be opened directly in Compare, both through a
one-shot navigation handoff that `App.tsx` owns and that resets as
soon as the user navigates normally again — see Implemented, below,
and [Application Navigation](docs/architecture.md#application-navigation)
for the mechanism. A selected watchlist now also shows a Performance
Overview beneath its membership controls — each current member's own
observed-window historical return, latest close, and best/worst
performer across an independently adjustable date range (see
Implemented, below). Real-time streaming is still planned.

### Implemented

- FastAPI backend with a `/health` endpoint, read-only `/api/v1/securities`
  endpoints (list, get-by-symbol, daily-bars history), and a pytest test
  suite
- React + TypeScript + Vite frontend with a dashboard shell: selecting
  a registered security, choosing a date range, and viewing a basic
  historical-price summary and an interactive historical price chart
  (TradingView Lightweight Charts) — fetched live from the backend
  above through a typed API client and a Vite dev proxy
- A top-level Dashboard/Compare/Watchlists navigation
  (`frontend/src/components/AppShell.tsx`): switches between the
  single-security dashboard, the multi-security comparison page
  described below, and the Watchlists page described further down;
  each page owns its own state and remounts fresh on switch. Navigation
  state (`activeView`) is owned by `frontend/src/App.tsx`, not
  `AppShell`, and defaults to Dashboard on every fresh page load —
  there is no React Router dependency, and no browser-history
  integration, so a full reload always returns to Dashboard regardless
  of which view was last active.
- A multi-security comparison page
  (`frontend/src/pages/ComparisonPage.tsx`): select 2–5 of the
  registered securities
  (`frontend/src/components/ComparisonSecuritySelector.tsx`) and an
  applied date range to fetch each selected security's daily bars
  concurrently and plot their cumulative percentage returns on one
  chart (`frontend/src/components/ComparisonChart.tsx`), normalized
  against a single baseline date shared by every included security
  (`frontend/src/lib/comparisonReturns.ts` — see
  [ADR 003](docs/decisions/003-comparison-baseline-methodology.md)).
  Every included series starts at exactly 0% on that shared baseline
  date. A security with no data in range, or whose fetch fails
  outright, is excluded and reported rather than silently dropped or
  substituted with fabricated values; a per-symbol fetch failure is
  reported separately from an empty/no-overlap result. Requires at
  least two securities with usable, overlapping data to produce a
  comparison. As with the dashboard, stale requests from a superseded
  selection or date range are aborted or discarded rather than shown.
- A performance metrics panel on the dashboard
  (`frontend/src/components/PerformanceMetrics.tsx`): the latest
  daily absolute and percentage price change, the selected period's
  close-to-close percentage return, and the period's high/low —
  computed client-side with exact `bigint` fixed-point arithmetic
  (`frontend/src/lib/performanceMetrics.ts`) over whatever date range
  is currently applied, not the database's overall latest date. A
  single-bar range shows "N/A" for daily change and period return
  (there is no prior bar to compare against). Period return is a raw,
  unadjusted close-to-close price return and excludes dividends.
- Quick historical date-range presets on Dashboard and Compare
  (`frontend/src/lib/calendarDate.ts`,
  `frontend/src/components/DateRangeControls.tsx`): four buttons —
  1M, 3M, 6M, 1Y — each a rolling calendar period ending on today's
  local calendar date, computed by `calculatePresetDateRange` via
  calendar-aware month subtraction (`subtractCalendarMonths`) with
  month-end and leap-year clamping (e.g. a "1M" preset ending Mar 31
  starts Feb 28/29, never rolling forward into March) rather than
  fixed-30-day arithmetic; both the start and end dates are inclusive,
  consistent with the backend's existing inclusive daily-bars
  filtering. `ALL` is deliberately not offered — there is no
  well-defined calendar-month length for it, and no
  earliest-available-data boundary yet to anchor it to. Clicking a
  preset mirrors its computed range into the existing Start/End date
  inputs and applies it immediately (via each page's own existing
  `applyRange`), without a second Apply click; the existing custom
  Start/End inputs and Apply button remain fully available and still
  require an explicit Apply for a hand-typed range. A preset click
  never changes which security (Dashboard) or securities (Compare)
  are currently selected, and reuses each page's existing
  `AbortController` and stale-response protections for the resulting
  fetch exactly as a manual Apply would. Which preset, if any, is
  currently "active" is derived fresh on every render by comparing
  the draft dates to what each preset would compute right now — there
  is no separate stored flag, so editing a date away from a preset's
  range clears its active indicator for free. Preset buttons are
  native `<button type="button">` elements in a `role="group"`,
  marked with `aria-pressed`, wrap onto additional lines rather than
  overflow at narrow widths, and were manually verified in Chrome at
  390px and 320px alongside the rest of each page's controls. Preset
  ranges are calendar periods, not limited to actual trading
  sessions — a chart or comparison still only shows whatever daily
  bars actually exist in that range; no data is invented to fill
  non-trading days, and no live/real-time price is implied. Selected
  ranges are not persisted in the URL or across a reload, consistent
  with the rest of this app's in-memory-only navigation and selection
  state. Covered by dedicated calendar-arithmetic boundary tests
  (`frontend/src/lib/calendarDate.test.ts`), component tests
  (`frontend/src/components/DateRangeControls.test.tsx`), and
  Dashboard/Compare integration tests exercising preservation of the
  selected security/securities, rapid-preset stale-batch discarding,
  and interaction with manual editing and Watchlists-handoff-seeded
  selections — part of the 623 frontend tests noted below; see
  [Historical Date Range
  Presets](docs/architecture.md#historical-date-range-presets) for the
  full design.
- Keyboard-accessible chart inspection on both Dashboard and Compare
  (`frontend/src/lib/chartObservationNavigation.ts`,
  `frontend/src/lib/useKeyboardDateSelection.ts`,
  `frontend/src/components/HistoricalPriceChart.tsx`,
  `frontend/src/components/ComparisonChart.tsx`): each chart's
  existing canvas container is keyboard-focusable (`tabIndex={0}`,
  with a visible focus ring matching the rest of the app's controls)
  and carries a descriptive accessible name plus short instructions.
  ArrowLeft/ArrowRight step through the chart's actual observations —
  Dashboard's selected security's own bars, or Compare's chronological
  union of every selected security's own observed dates, never a
  per-security axis — and Home/End jump to the first/last, all
  clamping rather than wrapping at the boundaries. Escape, or moving
  focus away from the chart, clears the keyboard selection. The
  existing React-owned, `aria-live="polite"` readout on each chart
  (Dashboard's closing-price caption; Compare's comparison caption,
  extended so a keyboard selection names every selected security's
  normalized return or "N/A" in one sentence) is the one authoritative
  accessible data source — never the chart library's own visual
  crosshair, which is positioned programmatically
  (`setCrosshairPosition`/`clearCrosshairPosition`) purely as a
  best-effort visual aid for sighted keyboard users, confirmed by
  reading the installed TradingView Lightweight Charts v5.4.0 source
  directly to never feed back into the existing mouse-hover state. An
  active mouse hover always takes precedence over a keyboard selection,
  and the keyboard selection reappears the instant the mouse leaves;
  changing the selected security, the applied date range (including
  via a preset), or the Compare selection invalidates a stale keyboard
  selection through the same dataset-reference-identity check the
  existing mouse-hover state already used, so a prior selection can
  never resurrect merely because an identical date string happens to
  reappear in a new dataset. Compare's keyboard readout exposes the
  same normalized cumulative percentage returns the chart and legend
  already show — never underlying close prices, which remain outside
  Compare's scope entirely, unchanged by this feature; a security with
  no observation on the selected date is reported as "N/A", never
  interpolated or forward-filled. No new dependency was introduced.
  Covered by dedicated pure-function and hook tests
  (`frontend/src/lib/chartObservationNavigation.test.ts`,
  `frontend/src/lib/useKeyboardDateSelection.test.ts`) and extensive
  component-level tests on both charts — part of the 623 frontend
  tests noted below (up from 534); see [Keyboard Chart
  Inspection](docs/architecture.md#keyboard-chart-inspection) for the
  full design. Manually verified in Chrome: 28 of 28 completed checks
  passed across Dashboard, Compare, and responsive layouts at 390px
  and 320px — see [Testing Strategy](docs/architecture.md#testing-strategy)
  for the exact breakdown. Dedicated VoiceOver testing was not
  performed; six screen-reader checks remain unverified, not failed.
  The representative-series crosshair-positioning path (Compare
  choosing a security other than the first-selected one, when that
  first security lacks an observation another has) is covered by
  automated tests only — the current development dataset has identical
  date coverage across all five registered securities, so this
  specific path has not been exercised in Chrome.
- PostgreSQL 16 running locally via Docker Compose, with a named
  volume for data persistence
- SQLAlchemy ORM models (`Security`, `DailyPriceBar`) for historical
  daily OHLCV data, with the schema design documented in
  [ADR 002](docs/decisions/002-market-data-schema.md)
- Alembic database migrations, applied to both the development and a
  dedicated test database via an explicit `-x target=dev|test`
  selection (there is no default), with downgrades blocked outright
  against the development target
- SQLAlchemy engine and session management (`backend/app/database.py`),
  where the caller — never the data-access layer — owns transaction
  commit and rollback
- A repository layer (`backend/app/repositories/`):
  `get_security_by_symbol`, `create_security`, `get_daily_price_bars`,
  and `upsert_daily_price_bar` (idempotent, conditional `INSERT ... ON
  CONFLICT ... DO UPDATE ... WHERE ...`, per
  [ADR 002](docs/decisions/002-market-data-schema.md)) — plain
  SQLAlchemy 2.x functions with no business logic or HTTP concerns
- PostgreSQL integration tests verifying that the database's own
  constraints (uniqueness, foreign keys, OHLCV `CHECK` constraints) are
  actually enforced, and that the repository functions behave
  correctly against a real database, using an isolated transactional
  test fixture that leaves no persisted rows behind
- A persistent, PostgreSQL-backed watchlist backend
  (`backend/app/models/watchlist.py`, `watchlist_security.py`,
  `backend/app/repositories/watchlist_repository.py`,
  `backend/app/routes/watchlists.py`): seven REST endpoints under
  `/api/v1/watchlists` — create, list, retrieve by id, rename, and
  delete a watchlist, plus add and remove a registered security's
  membership in one. Watchlist names are enforced unique and
  non-blank, and a security can belong to a given watchlist at most
  once, both enforced by PostgreSQL constraints rather than only
  application code. Request validation and error handling are
  consistent across all seven endpoints — 422 for invalid input, 404
  for an unknown watchlist or security, 409 for a duplicate name or
  duplicate membership — and every write commits only after its
  repository call succeeds, with the session rolled back on any
  failure. Schema design and the transaction-ownership convention are
  documented in
  [ADR 004](docs/decisions/004-watchlist-schema-and-membership.md).
  Covered by 131 of the project's 498 backend tests (repository,
  database-constraint, and FastAPI integration tests together).
- A Watchlists frontend (`frontend/src/pages/WatchlistsPage.tsx`,
  `frontend/src/components/WatchlistList.tsx`,
  `WatchlistNameForm.tsx`, `WatchlistSecurityList.tsx`,
  `AddSecurityToWatchlist.tsx`, `frontend/src/api/watchlistsApi.ts`):
  a third navigation view, alongside Dashboard and Compare, that calls
  the seven watchlist endpoints above through a typed API client
  (`watchlistsApi.ts`) and a shared HTTP/error-handling module
  (`frontend/src/api/httpClient.ts`, also used by the market-data
  client) with the same runtime response validation convention as the
  rest of the frontend. Supports creating, selecting, renaming, and
  deleting a watchlist, and adding or removing a registered security's
  membership in one — all backed by the persistent PostgreSQL storage
  and existing securities registry described above, not any new
  client-side data store. `WatchlistsPage` owns the watchlist and
  securities-registry data, the selected watchlist id, and all
  mutation pending/error state; the selected watchlist's own detail is
  derived from the already-fetched list response rather than a second
  per-watchlist request. Every successful create/rename/delete/add/
  remove triggers an authoritative re-fetch of the watchlist list
  rather than an optimistic local update, with guards against a stale
  refresh overwriting newer state, a failed refresh being reported as
  a failed write, and more than one membership operation running
  against the same watchlist at once; deleting a watchlist is blocked
  while a rename or membership operation is still pending against it.
  Destructive actions (deleting a watchlist, removing a membership)
  use an accessible inline two-step confirm/cancel control, not
  `window.confirm()` or a modal. Name validation (non-blank, trimmed)
  happens client-side before any request, mirroring the database's own
  constraint. Covered by a dedicated share of the project's 623
  frontend tests (component, page-level, and navigation-integration
  tests together), including coverage for React StrictMode's
  development-mode double-invoked effects. See
  [ADR 005](docs/decisions/005-watchlists-frontend.md) for the
  frontend architecture decisions.
- Cross-view navigation from Watchlists
  (`frontend/src/lib/navigation.ts`, `frontend/src/App.tsx`): each
  watchlist membership row has an "Open in Dashboard" action that
  switches to the Dashboard view with that security already selected
  and its chart already loaded, instead of Dashboard's own ordinary
  default. The selected watchlist also has one "Compare securities"
  action (not one per row) that switches to the Compare view with that
  watchlist's members preselected — disabled, with a visible hint,
  until the watchlist has at least the 2 securities Compare itself
  requires; once it has more than the 5 Compare can use, the button
  stays enabled and uses the first 5 members in watchlist order, with
  a second visible hint explaining the truncation (e.g. "Compare will
  use the first 5 of 8 securities in this watchlist"). Inactive
  members are included in the handoff like any other member — Compare's
  own existing exclusion of a security with no data in the applied
  range, unchanged by this feature, is what actually removes one from
  the rendered chart. Both actions hand off through a single,
  `App.tsx`-owned, one-shot `NavigationState` (`activeView` plus a
  discriminated `NavigationHandoff` union) managed by a pure
  `navigationReducer`, not two separate ad hoc fields, so a Dashboard
  payload can never be misread as a Compare payload — enforced by
  TypeScript's discriminated-union narrowing, not a runtime check.
  Ordinary `AppShell` navigation (clicking Dashboard/Compare/Watchlists
  directly) always clears any pending handoff and restores each page's
  own existing default selection; a handoff is consumed exactly once,
  via `initialSymbol`/`initialSymbols` props read only by each page's
  own `useState` lazy initializer at mount, and is never re-read on a
  later render. Like the rest of this app's navigation, this state is
  in-memory only — not URL-based, not bookmarkable, and not persisted
  across a reload (see [ADR 005](docs/decisions/005-watchlists-frontend.md)).
  Watchlist membership row actions (Open in Dashboard, Remove, Confirm
  remove, Cancel) wrap onto additional lines below ~480px rather than
  overflowing the card, verified in Chrome at 390px and 320px. Covered
  by dedicated reducer tests (`frontend/src/lib/navigation.test.ts`),
  initial-selection tests on `DashboardPage`/`ComparisonPage`, and
  App-level handoff integration tests (`frontend/src/App.test.tsx`),
  part of the 623 frontend tests noted above — see
  [Testing Strategy](docs/architecture.md#testing-strategy) for the
  full breakdown, including which parts of this feature were verified
  manually in Chrome rather than by an automated test.
- A Watchlist Performance Overview
  (`frontend/src/components/WatchlistPerformanceOverview.tsx`,
  `frontend/src/lib/watchlistPerformance.ts`,
  `frontend/src/lib/fetchWatchlistPerformance.ts`): selecting a
  watchlist on the Watchlists page now shows a Performance Overview
  beneath its existing membership controls, keyed to that watchlist's
  id so switching watchlists remounts it fresh with its own default
  date range; editing the selected watchlist's own membership updates
  it without remounting. For each of the watchlist's current members,
  independently: an observed-window historical return (reusing the
  same close-to-close `computePerformanceMetrics` calculation already
  used by the dashboard's performance metrics panel, never a new or
  different calculation), that member's own actual observed start/end
  dates in the applied range (which can differ from the requested
  dates), and its latest available historical closing price together
  with the date it was observed on. A summary across the current
  members shows positive/negative/unchanged/unavailable counts and the
  best and worst observed performers, in the watchlist's own existing
  member order. The same 1M/3M/6M/1Y presets and custom Start/End date
  controls (`DateRangeControls`) already used by Dashboard/Compare are
  reused here, entirely independent of whichever range is applied
  elsewhere in the app. A member with no data in range, only one
  observation, a computed-price edge case, or a failed request is shown
  with its own distinct, honest message rather than a fabricated or
  zero return. Existing "Open in Dashboard" and "Compare securities"
  handoffs are unaffected by this feature. Controls are keyboard-
  accessible and wrap onto additional lines at narrow widths like the
  rest of the page. This is price-based historical analysis only — no
  live quotes, dividends, position sizing, weights, or portfolio-level
  returns are computed or implied anywhere in this feature. See
  [ADR 006](docs/decisions/006-watchlist-observed-window-return-semantics.md)
  for the observed-window-return decision behind this, and [Watchlist
  Performance Overview](docs/architecture.md#watchlist-performance-overview)
  for the full design. Covered by a dedicated share of the project's
  716 frontend tests (up from 623) — see [Testing
  Strategy](docs/architecture.md#testing-strategy) for the full
  breakdown, including the 25 of 25 manual Chrome checks that verified
  it against real, already-ingested market data.
- An Alpaca Market Data API client (`backend/app/providers/`): a
  synchronous `httpx`-based client for historical daily stock bars,
  with complete pagination, cycle/max-page safeguards, and bounded
  retry with backoff for transient failures — tested entirely with
  `httpx.MockTransport`, no real network calls in CI
- A provider-independent validation/transformation layer
  (`backend/app/market_data/`): converts one provider bar into a
  validated, database-ready value (correct `Decimal` precision,
  `NUMERIC(12,4)` fit, OHLCV sanity, New York trading-session date
  derivation), rejecting invalid data outright rather than rounding,
  clamping, or skipping it
- A historical ingestion service (`backend/app/services/`): composes
  the provider client, the transformation layer, and the repository
  layer to fetch, validate, and persist a security's complete
  daily-bar history for a date range, with an explicit, caller-owned
  transaction boundary
- A local CLI (`backend/scripts/market_data_cli.py`) for explicit
  security registration and controlled historical ingestion against
  the local development database only, including a rollback-based
  `--dry-run` mode and layered safeguards against accidentally
  targeting the wrong database — verified against the real Alpaca API
- A repeatable backfill runner (`backend/scripts/backfill_runner.py`)
  that orchestrates the CLI above across multiple symbols and date
  ranges longer than its 90-day-per-call limit, with plan-only,
  dry-run, and normal execution modes — see
  [Historical Market Data Ingestion](#historical-market-data-ingestion)
  below
- GitHub Actions CI, three independent jobs on every push and pull
  request targeting `main`: the backend job provisions a PostgreSQL
  service, creates a dedicated test database, applies the Alembic
  migration to it, then runs the full backend test suite against it;
  a `Docker (backend image build)` job builds `backend/Dockerfile`
  on a clean, GitHub-hosted runner (build only — it does not push,
  run, or deploy the resulting image); and the frontend job (oxlint,
  Vitest, production build) runs independently and in parallel with
  both. The Docker build job's success on GitHub's hosted (amd64)
  runner should be confirmed from an actual workflow run, not
  inferred from a local (arm64) build succeeding — those are
  different platforms.

### Planned (not yet implemented)

- Real-time price streaming via WebSocket
- Candlestick charts and technical-indicator analytics in the frontend
  — an interactive line chart and a performance-metrics panel are
  already implemented (see above); richer chart types and indicators
  are not
- Portfolio analytics and news
- Any production deployment, scheduler, or automated/background
  ingestion — ingestion is triggered manually via the CLI only

See [docs/architecture.md](docs/architecture.md) for how these pieces
are intended to fit together.

## Technology Stack

- **Backend:** Python, FastAPI, Uvicorn, SQLAlchemy, Alembic
- **Frontend:** React, TypeScript, Vite
- **Charting:** [TradingView Lightweight Charts](https://github.com/tradingview/lightweight-charts)
  v5.4.0 (Apache License 2.0). Its required NOTICE text (from the
  project's `NOTICE` file at that version, not included in the npm
  package itself) is reproduced verbatim below:

  ```
  TradingView Lightweight Charts™
  Copyright (с) 2025 TradingView, Inc. https://www.tradingview.com/
  ```

  Its `attributionLogo` chart option is kept at its default (`true`) in
  `frontend/src/components/HistoricalPriceChart.tsx` — per the library's
  own published guidance, this satisfies the separate requirement to link
  to <https://www.tradingview.com/> on any page shown to users. Do not
  disable it without reproducing that link elsewhere on the page instead.
- **Database:** PostgreSQL
- **Market Data (planned):** Alpaca API
- **Local Infrastructure:** Docker Compose
- **Testing:** pytest (backend), Vitest + React Testing Library (frontend)
- **CI/CD:** GitHub Actions

## Prerequisites

- Python 3.11 or later
- Node.js 22 and npm
- Docker and Docker Compose
- Git

## Local Development

MarketPulse runs as three independent local processes during
development — PostgreSQL (in Docker), the FastAPI backend, and the
Vite dev server. FastAPI serves `GET /health` and the read-only
`/api/v1/securities` endpoints, querying PostgreSQL for stored market
data. The Vite dev server proxies development `/api` requests to
FastAPI at `http://127.0.0.1:8000`; through that proxy, React retrieves
registered securities and their historical daily bars via the typed
frontend API client, and the dashboard renders historical closing
prices with TradingView Lightweight Charts. Historical data ingestion
is performed separately, through the existing CLI
(`backend/scripts/market_data_cli.py`) — browsing the dashboard never
triggers Alpaca ingestion.

Clone the repository:

```bash
git clone https://github.com/trevorbridgepaul/marketpulse.git
cd marketpulse
```

### Environment Configuration

Copy the example environment file and adjust values for local use:

```bash
cp .env.example .env
```

| Variable             | Purpose                                            |
|-----------------------|-----------------------------------------------------|
| `POSTGRES_USER`       | Database role used by the dev container             |
| `POSTGRES_PASSWORD`   | Local-only password (never commit `.env`)            |
| `POSTGRES_DB`         | Database name created on first container startup    |
| `POSTGRES_PORT`       | Host port Postgres is exposed on (`127.0.0.1` only)  |

### PostgreSQL

Start the database:

```bash
docker compose up -d
```

Check it's healthy:

```bash
docker compose ps
```

Stop it (data persists in the named volume):

```bash
docker compose down
```

Stop it **and delete all data**:

```bash
docker compose down -v
```

### Backend (FastAPI)

```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -e ".[dev]"
uvicorn app.main:app --reload
```

Visit `http://127.0.0.1:8000/health`.

#### Database Migrations (Alembic)

Schema changes are applied exclusively through Alembic, never through
`Base.metadata.create_all()`. Every command requires an explicit
`-x target=dev|test` argument — there is no default, so a migration
can never run against the wrong database by omission.

Apply the schema to your local development database:

```bash
alembic -x target=dev upgrade head
```

The backend test suite runs against a separate, dedicated test
database, which must already exist before it can be migrated:

```bash
PGPASSWORD=<POSTGRES_PASSWORD> psql -h localhost -U <POSTGRES_USER> -d <POSTGRES_DB> \
  -c "CREATE DATABASE <POSTGRES_DB>_test"
alembic -x target=test upgrade head
```

(Substitute the values you set in `.env`.) Downgrades are blocked
outright against `target=dev` — both from the command line and
programmatically — and are only ever run against `target=test`, as a
deliberate, occasional verification step rather than routine use.

Run tests (requires the test database above to be migrated first):

```bash
pytest
```

Run linting:

```bash
ruff check .
```

#### Historical Market Data Ingestion

Historical daily bars are ingested explicitly, via
`backend/scripts/market_data_cli.py` — never automatically, and never
by browsing the dashboard. A fresh clone and migration starts with
empty `securities` and `daily_price_bars` tables; nothing here is
committed to Git, and no installation has any ingested data until
these commands are run against it.

**Register a security** (once per symbol, before ingesting its history):

```bash
python -m scripts.market_data_cli register-security \
  --symbol AAPL --name "Apple Inc." --exchange NASDAQ
```

**Ingest its history for a date range** — at most 90 inclusive calendar
days per call:

```bash
python -m scripts.market_data_cli ingest-history \
  --symbol AAPL --start 2026-11-30 --end 2026-12-04
```

**Preview the same call without committing anything** — makes a real
Alpaca request and runs the real SQL upserts, then rolls back:

```bash
python -m scripts.market_data_cli ingest-history \
  --symbol AAPL --start 2026-11-30 --end 2026-12-04 --dry-run
```

Both commands run only against the local `marketpulse` development
database (never `marketpulse_test`, never a non-local host) and refuse
to proceed otherwise.

**Verified live history on this project's own local development
database** — this describes what has actually been run here, not
something any fresh installation already has, and reflects a
progression rather than one single step: an initial live request
retrieved 5 real AAPL bars (Nov 30–Dec 4, 2026), with dry-run rollback
and commit-then-idempotent-rerun both confirmed; a later backfill
expanded that to 67 AAPL bars (Sep 1–Dec 4, 2026), with a repeat of
that backfill correctly reporting 0 written / 62 unchanged. A
subsequent multi-security backfill then superseded both of those —
see Verified Multi-Security Backfill, below, for that state (251 bars
per security across five securities, 1,255 total, spanning 2025-12-15
through 2026-12-14) and the exact command and verification queries. A
later incremental refresh (see Incremental Refresh, below) then
superseded that in turn — the actual current state, as of this
project's own last verified run, is 1,305 bars total (261 per
security), latest session date 2026-12-29 for all five. A fresh
installation holds none of this until it runs the same commands
itself.

##### Backfilling Multiple Symbols or Longer Ranges

`backend/scripts/backfill_runner.py` orchestrates the CLI above across
multiple symbols and date ranges longer than a single `ingest-history`
call's 90-day limit, automatically splitting the requested range into
contiguous, at-most-90-day chunks. It reuses `market_data_cli.py`
unchanged — one real `ingest-history` subprocess call per symbol per
chunk — rather than reimplementing any Alpaca request, validation, or
database logic itself.

Every requested symbol must already be registered (via
`register-security`, above) before the runner will ingest anything —
it never registers one automatically.

**A. Plan-only** — prints the full symbol/chunk plan and the exact
command for every operation; makes no database connection, no
subprocess call, and no network request of any kind:

```bash
python -m scripts.backfill_runner \
  --symbol AAPL --symbol MSFT --symbol NVDA --symbol SPY --symbol QQQ \
  --start 2025-12-15 --end 2026-12-14 \
  --plan-only
```

This plans 5 symbols × 5 chunks each = 25 operations for the one-year
range above.

**B. Dry-run** — a real Alpaca request and real SQL statements for the
one planned chunk, rolled back instead of committed:

```bash
python -m scripts.backfill_runner \
  --symbol AAPL --start 2026-11-30 --end 2026-12-04 --dry-run
```

(This particular range is already fully ingested on this project's own
database, so running it is safe to try — it correctly reports 5 bars
fetched, 0 written, 5 unchanged, rather than creating anything new.)

**C. Normal mode** — the same one chunk, committed:

```bash
python -m scripts.backfill_runner \
  --symbol AAPL --start 2026-11-30 --end 2026-12-04
```

As with the underlying CLI, a dry run's upserts still advance
PostgreSQL's identity sequence for `daily_price_bars` even though the
rows themselves are rolled back — the runner prints a reminder of this
in its summary whenever `--dry-run` was used.

**Behavior worth knowing before relying on it:**

- Fails fast: the first chunk that fails stops the entire run
  immediately — no further chunks or symbols are attempted.
- Chunks already committed before a failure stay committed; a failure
  never undoes earlier, successful work.
- Rerunning the full plan is database-safe — the underlying upsert is
  idempotent, so an already-ingested chunk reports as unchanged, not
  duplicated — but it is **not** a no-op: every chunk, including ones
  already ingested, still makes a real request to Alpaca. The runner
  does not track progress between runs and does **not** automatically
  resume from the last successful chunk — rerunning means rerunning
  the whole plan from the start.
- Plan-only mode never checks whether the requested symbols are
  registered; that check only happens once real execution (dry-run or
  normal) begins.

##### Verified Multi-Security Backfill (2025-12-15 to 2026-12-14)

The commands above have been run for real, for five securities across
the full one-year range: **AAPL, MSFT, NVDA, SPY, QQQ**, each covering
**2025-12-15 to 2026-12-14**.

```bash
python -m scripts.backfill_runner \
  --symbol AAPL --symbol MSFT --symbol NVDA --symbol SPY --symbol QQQ \
  --start 2025-12-15 --end 2026-12-14
```

All 25/25 planned operations (5 symbols × 5 chunks) completed
successfully. The resulting local database holds exactly 251 daily
bars per security (1,255 total), with zero duplicate
`(security_id, session_date)` rows. Read-only queries to check this
yourself:

```sql
-- Bars and date range per security
SELECT s.symbol, count(b.id) AS bar_count,
       min(b.session_date) AS earliest, max(b.session_date) AS latest
FROM securities s LEFT JOIN daily_price_bars b ON b.security_id = s.id
GROUP BY s.symbol ORDER BY s.symbol;

-- Duplicate (security_id, session_date) rows -- should return none
SELECT security_id, session_date, count(*)
FROM daily_price_bars
GROUP BY security_id, session_date HAVING count(*) > 1;

-- Session dates not shared by all five securities -- should return none
SELECT session_date, count(DISTINCT security_id) AS securities_with_bar
FROM daily_price_bars
GROUP BY session_date HAVING count(DISTINCT security_id) <> 5;
```

The third query confirms the five securities' session dates agree with
*each other* exactly — it is **not** an audit against an official
NYSE/NASDAQ trading calendar. It would not, for example, catch a
session all five securities are genuinely missing in the same way, or
independently confirm a given date is a real holiday rather than a
coincidental gap; it only shows cross-security consistency, which is
what was actually checked here.

**This data exists only in the local PostgreSQL volume where these
commands were run.** It is not committed to Git and will not appear on
a fresh clone — a new installation starts with empty `securities` and
`daily_price_bars` tables, same as described above, regardless of this
history.

The dashboard (unmodified — no API or frontend changes were needed)
was manually tested against this full five-security, one-year dataset
across 12 integration checks (security selection, date-range changes,
chart rendering, and related flows).

##### Incremental Refresh

`backend/scripts/market_data_cli.py refresh-all` is a convenience
command on top of everything above: instead of typing an explicit
`--start`/`--end` for each already-registered security by hand, it
computes a safe, bounded date range per security from what that
security already has stored, and reuses the exact same validation,
Alpaca client, and idempotent-upsert path `ingest-history` already
uses — **it introduces no new ingestion logic of its own.**

**This is a manually triggered CLI command, not an installed or
running scheduler.** Nothing in this project currently invokes it
automatically; see [Local Scheduling](#local-scheduling-optional-and-not-installed)
below for how an operator could choose to automate it themselves.

Exactly one of three modes must be given — there is no default, and no
way to accidentally trigger a real write by omission:

```bash
# 1. Inspect: compute and print the plan only -- no Alpaca call, no write.
python -m scripts.market_data_cli refresh-all --plan-only

# 2. Validate: a real Alpaca request and real SQL statements, rolled back.
python -m scripts.market_data_cli refresh-all --dry-run

# 3. Execute: the same real request, with successful writes committed.
python -m scripts.market_data_cli refresh-all --execute
```

**Recommended, safe workflow** — in this order, reviewing each step's
output before moving to the next:

1. Run `--plan-only` and read the printed per-security plan.
2. Run `--dry-run` and confirm the fetched/written/unchanged counts
   look reasonable.
3. Only after reviewing that output, run `--execute`.
4. Inspect the newly persisted rows — via a direct read-only SQL query
   or the existing `GET /api/v1/securities/{symbol}/daily-bars` route —
   to confirm what was actually written.

**`--execute` permanently modifies the configured, approved local
development database.** There is no separate confirmation prompt
beyond choosing that flag explicitly; review the `--dry-run` output
first.

All three modes — including `--plan-only` — run the existing,
unchanged approved-database preflight (the same host/port/database-name
safety checks `register-security`/`ingest-history` already enforce)
before touching anything; a read-only plan still reads the real target
database, so the same safeguard applies unconditionally. `--plan-only`
makes no Alpaca call and needs no Alpaca credentials configured at all;
`--dry-run`/`--execute` do.

Optional flags, composable with any of the three modes:

- `--symbol SYMBOL` (repeatable) — limit to one or more already
  -registered symbols; omit to consider every eligible registered
  security. A symbol with no matching registered `Security` at all is
  an explicit error (`Refusing to proceed: Unknown symbol(s)...`),
  never a silent omission.
- `--include-inactive` — also consider securities whose `is_active`
  flag is false. **Inactive securities are excluded by default.**

Securities are always processed in deterministic, symbol-sorted order,
each in its own independent transaction — one security failing (a
provider error, a validation failure, a lost connection) is reported
and the run continues with every other independent security rather
than stopping outright; the final exit code is nonzero if anything
required attention (a failure, a security needing backfill, or an
inconsistent stored date), even if every other security succeeded.

**A successful `refresh-all` run is not proof that a security's
historical data is complete.** It only reports what the provider
returned for the specific range it asked for, reusing the latest
already-stored date as its anchor — a latest stored date proves only
that one bar exists on that date, nothing about every date before or
after it. See [ADR 007](docs/decisions/007-incremental-market-data-refresh-policy.md)
for the full reasoning behind the exact range this command computes,
and [Incremental Refresh Policy](docs/architecture.md#incremental-refresh-policy)
for the architecture.

**Manually verified on this project's own local development
database** (2026-12-30, America/New_York): starting from the 1,255-bar,
five-security state described above, a `--plan-only` read-only pass
was verified against the real database with zero changes (confirmed
by an exact SHA-256 content digest before and after); two real
`--dry-run` passes against the live Alpaca API (AAPL alone, then all
five) were verified to make real provider requests and real SQL
statements while leaving the database byte-for-byte unchanged (digest
again confirmed identical before and after); a real `--execute` for
AAPL, then a separate real `--execute` for the remaining four
securities, each inserted exactly 10 new daily bars per security with
zero existing observations changed (confirmed directly: every new
row's `created_at` equals its `updated_at`, and every previously-stored
row's own original timestamp was untouched) and zero duplicate
`(security_id, session_date)` rows; a repeated `--dry-run` immediately
after each `--execute` reported zero further writes, with the database
digest again confirmed unchanged. The resulting database holds 1,305
bars total (261 per security), latest session date **2026-12-29** for
all five. This was a local, manually performed, real-provider
verification — not an automated CI test, and not something a fresh
clone or CI run can reproduce without its own Alpaca credentials and
its own real provider access.

###### Operational Wrapper (run_refresh_job)

`backend/scripts/run_refresh_job.py` is a small, standard-library-only
wrapper around `refresh-all` above — it adds overlap prevention,
persistent logging, and reliable subprocess/signal handling, but
**introduces no ingestion or database logic of its own.** It invokes
the existing, unmodified `market_data_cli.py refresh-all` as a
subprocess and nothing else; the wrapper itself never contacts Alpaca
or PostgreSQL directly.

From `backend/`, with the project's own virtual environment (the
wrapper requires `backend/.venv/bin/python` to actually exist — it
never falls back to a bare `python` on your shell's `PATH`):

```bash
python -m scripts.run_refresh_job --plan-only
python -m scripts.run_refresh_job --dry-run
python -m scripts.run_refresh_job --execute

# Optional filtering, composable with any mode:
python -m scripts.run_refresh_job --plan-only --symbol AAPL
```

Exactly one of `--plan-only`/`--dry-run`/`--execute` is required —
omitting all three or supplying more than one is rejected outright by
the argument parser itself; there is no implicit mode and no path that
triggers live ingestion by default. Each mode maps directly onto the
identically-named mode on the underlying `refresh-all` command, with
no reinterpretation in between. `--symbol` (repeatable) and
`--include-inactive` are forwarded to the child exactly as given —
this wrapper never validates, deduplicates, or resolves a symbol
itself; that responsibility stays entirely inside `market_data_cli.py`.

**The approved-database preflight is still enforced by the child CLI,
not the wrapper** — the wrapper never connects to PostgreSQL itself;
every safety check `refresh-all` already performs (including for
`--plan-only`) runs exactly as before, for every invocation.

Running it creates two small, private, local files on first use:
`backend/.runtime/refresh_job.lock` and
`backend/.runtime/logs/refresh_job.log` — **the entire
`backend/.runtime/` directory is Git-ignored** and never committed.

**Safe operator sequence** (the same order recommended for `refresh-all`
itself, now through the wrapper):

1. `--plan-only` — read the printed per-security plan.
2. `--dry-run` — confirm the real provider's fetched/written/unchanged
   counts look reasonable; nothing is committed.
3. `--execute` — only after intentionally reviewing that output.
   **This permanently modifies the configured, approved development
   database**, exactly as the underlying `refresh-all --execute`
   already does.
4. Inspect the recorded results — the wrapper's own log
   (`backend/.runtime/logs/refresh_job.log`) and/or a direct read-only
   query or the existing daily-bars API, same as before.

**Day 35's own verification of this wrapper used only `--plan-only`
and `--dry-run`, against the real database and the real Alpaca API —
`--execute` was never invoked through the wrapper.** See [Verification
Evidence](docs/architecture.md#incremental-refresh-and-operational-wrapper-verification-evidence)
for the complete record of what was, and was not, actually run.

###### Operational Exit Statuses

| Exit code | Meaning |
|---|---|
| `0` | The child completed successfully (including a `--plan-only` run with nothing requiring attention, or a run with no eligible securities at all). |
| `1` | The child CLI itself reported a failure (a `BackfillRequired`/`InconsistentLatestDate` outcome, or an execution failure for at least one security). |
| `2` | A wrapper-level setup, logging, or internal failure — the child was never even launched. |
| `75` | Another cooperating wrapper invocation already holds the local lock — refused immediately, without launching anything. |
| `130` | The wrapper was interrupted by SIGINT. |
| `143` | The wrapper was interrupted by SIGTERM. |

Any other exit code the child itself reports is forwarded unchanged.
If the child process is terminated by a signal it never caught itself
(Python's `subprocess` module reports this as a *negative* return
code), the wrapper translates it to the standard, shell-compatible
`128 + signal number` convention rather than ever returning a negative
number from `sys.exit()`.

These codes are genuinely distinct outcomes worth telling apart when
reading a log later: **no eligible securities** (`0`, nothing to do)
is not the same as **a successful plan-only inspection** (`0`, a real
plan was computed and printed) is not the same as **a completed,
successful ingestion** (`0`, real writes committed) is not the same as
**a failed ingestion** (`1`) is not the same as **an invocation refused
because the lock was already held** (`75`) is not the same as **a
security whose gap is too large and needs manual backfill**
(`1`, reported explicitly as `BackfillRequired`, with the earliest
missing date named). **None of these codes, including `0`, is a
guarantee of complete historical coverage** — see the existing
`refresh-all` disclaimer above, which applies identically here.

###### Operational Logs and Locking

- **Log**: `backend/.runtime/logs/refresh_job.log`, rotated via Python's
  standard-library `RotatingFileHandler` at `maxBytes=2 MiB`,
  `backupCount=5` — bounded, never unbounded growth.
- **Lock**: `backend/.runtime/refresh_job.lock` — an empty file used only
  for its `flock`; **never deleted as part of normal cleanup, on any
  run, successful or not** — the same file is reused by every future
  invocation, which is what makes the lock mechanism correct across
  separate processes.
- Both the `backend/.runtime/` and `backend/.runtime/logs/` directories
  are created mode `0700` (owner-only); the lock and log files are
  created mode `0600` (owner-only) — private by default, not merely by
  convention.
- Every log record uses UTC, timezone-aware timestamps; duration is
  measured with Python's monotonic clock, never wall-clock subtraction.
- The child's captured stdout and stderr are logged **separately and
  labeled**, and the full per-security plan/result output
  `refresh-all` already prints is preserved verbatim — nothing is
  re-parsed or summarized away. The same output is also echoed to the
  terminal when run interactively.
- **If the wrapper cannot initialize its own log file, it refuses to
  launch the child at all** (fail-closed) — an unattended run is never
  silently "less visible"; it simply doesn't run.
- A contended invocation (the lock already held) reports this via
  **stderr only** — it never opens or writes to the active rotating log
  file at all, so a losing invocation can never interfere with the
  winning one's own log rotation.
- **Captured child output is persisted verbatim and should be treated
  as sensitive local operational data** — the existing CLI is designed,
  and tested, never to print a credential, but this wrapper's log is a
  generic capture of whatever the child actually prints; it is not a
  redaction layer, and should be handled with the same care as a
  terminal scrollback, never casually shared.

###### Local Scheduling (optional, and not installed)

**The operational wrapper above is now available — no scheduler of any
kind is installed, activated, or configured in this repository.**
Nothing here runs `run_refresh_job`/`refresh-all` automatically. An
operator who has already verified `--plan-only`/`--dry-run` output by
hand could choose to automate periodic invocation of the wrapper
themselves, for example via `launchd` on macOS, as a **separate,
explicit operational step** this repository does not take for you.
See [Operational Scheduling](docs/architecture.md#operational-scheduling-not-installed)
for a concrete, clearly-optional example and the operational details
(working directory, virtual environment, database availability,
credential loading, logging, exit status, and the machine's sleep/power
state) a real schedule would need to account for — including the
correction that `launchd`'s own `StartCalendarInterval` can *coalesce*
a trigger that was missed while the Mac was asleep and run it shortly
after wake (it is not identical to a naive scheduler that simply skips
a missed run outright), though it still cannot run anything at all
while the machine is fully powered off, and even a wake-triggered run
still depends on the local PostgreSQL container actually being up by
the time it fires. **GitHub Actions' hosted runners have no network
path to a database bound to `127.0.0.1` on a developer's own Mac** —
nothing in this project's design assumes otherwise.

### Containerization

The backend can be built as a standalone, reproducible-in-structure
Docker image (`backend/Dockerfile`). Its purpose is portability and a
packaging artifact to evaluate — **this builds an image locally; it
does not publish, deploy, or publicly expose anything.**

- Base image: `python:3.12-slim`, matching the Python version CI
  already validates against.
- Runs as a dedicated non-root user, never `root`.
- Starts with a production Uvicorn command
  (`uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000}`) —
  **no `--reload`.**
- Does **not** run a database migration or any ingestion script as a
  side effect of starting; both remain separate, explicit operator
  actions.
- Requires PostgreSQL connection details
  (`POSTGRES_HOST`, `POSTGRES_PORT`, `POSTGRES_USER`,
  `POSTGRES_PASSWORD`, `POSTGRES_DB`) supplied as real environment
  variables at runtime — the same settings fields `app/config.py`
  already requires locally, just sourced differently. **No credential
  is baked into the image**, and no `.env` file is copied or mounted
  into it.
- `backend/.dockerignore` keeps the build context free of secrets,
  the local `.venv`, bytecode/caches, test artifacts, and other local
  developer files.
- Dependency resolution is only **partially** reproducible: the base
  image tag is pinned, but `backend/pyproject.toml` has no lockfile,
  so exact dependency versions can still float between builds.

Build it locally from the repository root:

```bash
docker build -f backend/Dockerfile -t marketpulse-backend:local backend/
```

### Disposable Container Verification

`backend/docker-compose.verify.yml`, together with the operator
runbook at [`backend/VERIFY_CONTAINER.md`](backend/VERIFY_CONTAINER.md),
defines a separate, **disposable** environment for verifying the
backend image against a real PostgreSQL instance — distinct from
both the real local development database and from CI. See that
runbook for the full, exact command sequence; this section only
summarizes why it's shaped the way it is.

- A dedicated `marketpulse-verify` Compose project, isolated from the
  real development project's containers, network, and volume.
- Its own `postgres:16` instance, with disposable credentials and
  database name, reachable only on an `internal: true` Docker
  network — no host-published ports for either service.
- Database storage on `tmpfs` — nothing persists past the
  environment's teardown.
- A migration is only ever applied as an explicit, separately
  authorized command, after a read-only preflight that prints and
  confirms the resolved configuration and the actual connected
  server's identity — never automatically.
- `GET /health` is deliberately **not** treated as proof of database
  connectivity — it never queries the database, so it would respond
  successfully even with PostgreSQL unreachable. `GET
  /api/v1/securities` was used as the real smoke test instead,
  because it is the endpoint that actually exercises FastAPI's
  router, SQLAlchemy, Docker's internal DNS, and the disposable
  PostgreSQL connection together.
- This environment is local and temporary by design — it exists to
  verify the image, not to run anywhere continuously. Every
  verification session ends with a scoped `docker compose ... down`
  and a confirmation that the real development PostgreSQL container
  was left running and unaffected throughout.

### Frontend (React + Vite)

```bash
cd frontend
npm ci
npm run dev
```

Visit the URL Vite prints (typically `http://localhost:5173`).

Run tests:

```bash
npm run test
```

Run linting:

```bash
npm run lint
```

Build for production:

```bash
npm run build
```

`npm ci` is used here (rather than `npm install`) because
`package-lock.json` is committed — it installs exactly what's locked,
the same way CI does.

## Repository Structure

```
marketpulse/
├── backend/                # FastAPI application
│   ├── app/
│   │   ├── main.py          # App instance, /health route
│   │   ├── config.py        # Settings (env-driven database config)
│   │   ├── database.py      # SQLAlchemy engine/session management
│   │   ├── models/           # SQLAlchemy ORM models (Security, DailyPriceBar, Watchlist, WatchlistSecurity)
│   │   └── repositories/     # Database access functions
│   ├── alembic/              # Database migrations
│   ├── scripts/               # market_data_cli.py, backfill_runner.py
│   ├── tests/                # pytest suite, incl. PostgreSQL integration tests
│   └── pyproject.toml
├── frontend/                # React + TypeScript + Vite application
│   ├── src/
│   │   ├── App.tsx
│   │   ├── api/               # Typed API clients, shared httpClient, response validators
│   │   ├── components/        # AppShell, Watchlist* components, chart/selector components
│   │   ├── lib/                # Calendar-date, decimal, and comparison-return helpers
│   │   └── pages/              # DashboardPage, ComparisonPage, WatchlistsPage
│   └── package.json
├── docs/
│   ├── architecture.md
│   └── decisions/
├── docker-compose.yml       # Local PostgreSQL
├── .env.example
└── .github/workflows/ci.yml
```

## Documentation

- [Architecture Overview](docs/architecture.md)
- [Architecture Decisions](docs/decisions/)
