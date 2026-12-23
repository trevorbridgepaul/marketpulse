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
the dashboard. Real-time streaming is still planned.

A separate entry point, a local CLI (`backend/scripts/market_data_cli.py`),
can register securities and run historical ingestion against the local
development database through the provider client, transformation
layer, and ingestion service described below. This path is implemented
and tested end to end, but has not yet been exercised against the real
Alpaca API, and nothing about it is reachable through the FastAPI
backend or the frontend.

```mermaid
graph LR
    subgraph Running Today
        FE["React + TypeScript Frontend<br/>(dashboard: security + date-range selection,<br/>price summary, price chart, performance metrics;<br/>compare: 2-5 securities, shared-baseline return chart)"]
        BE["FastAPI Backend<br/>(GET /health, read-only /api/v1/securities,<br/>/api/v1/watchlists CRUD + membership -- no frontend yet)"]
        CLI["market_data_cli.py<br/>(register-security, ingest-history)"]
        DB["PostgreSQL 16<br/>(securities, daily_price_bars,<br/>watchlists, watchlist_securities)"]
    end

    ALPACA["Alpaca Market Data API"]

    FE -->|REST over HTTP, via a Vite dev proxy| BE
    BE -->|SQLAlchemy, via repositories and Alembic| DB
    CLI -->|via the ingestion service and repository layer| DB
    CLI -->|historical daily bars -- implemented, not yet exercised against the real API| ALPACA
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
  calculations. `AppShell`'s Dashboard/Compare navigation switches
  between `DashboardPage` and a second page, `ComparisonPage`
  (`frontend/src/pages/ComparisonPage.tsx`), described next.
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
  membership to its referenced security. Applied to the test database
  via the same `-x target=test` convention as above; **not yet applied
  to the development database** — `alembic -x target=dev upgrade head`
  must be run before these tables exist there. Schema design and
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
  `httpx.MockTransport`; no real network call has been made yet.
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
  `AlpacaBarsClient`. Not yet exercised against the real Alpaca API.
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
   *Implemented and tested end to end — not yet exercised against the
   real Alpaca API.*
4. The response is returned to the frontend as validated JSON. *Not
   yet built.*

The record identity model, handling of adjusted vs. unadjusted prices,
duplicate and correction handling, and the idempotent-upsert strategy
for re-ingestion were resolved in
[ADR 002](decisions/002-market-data-schema.md) and are implemented as
designed. What remains unimplemented is exposing this flow through a
REST route and the frontend — the ingestion logic itself (steps 2–3)
is implemented, tested, and reachable today only through the CLI, not
through any running server process.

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

## Watchlist Request Flow

Unlike the ingestion flow above (still partially unbuilt) and the
comparison flow (entirely client-side), the watchlist backend is fully
implemented end to end today — it is simply not yet wired to any
frontend. A request to any of the seven `/api/v1/watchlists` routes
flows as:

1. An HTTP request arrives at the route
   (`backend/app/routes/watchlists.py`).
2. FastAPI validates the request body against the route's Pydantic
   schema (`backend/app/schemas/watchlist.py`) before the route body
   ever runs — e.g. a blank/whitespace-only `name` or a non-positive
   `security_id` is rejected with a 422 at this step.
3. The route calls the corresponding function in the watchlist
   repository (`backend/app/repositories/watchlist_repository.py`),
   which issues plain SQLAlchemy statements against PostgreSQL and
   never commits or rolls back itself.
4. For a write route (`POST`/`PATCH`/`DELETE`), the route commits only
   after that repository call succeeds. A duplicate-name or
   duplicate-membership `IntegrityError` (identified by the violated
   constraint's name) is rolled back and translated to a 409; a
   watchlist or security that doesn't exist is reported as a 404
   before any write is attempted; any other failure is rolled back and
   re-raised unchanged, never swallowed or mis-reported as a conflict.
5. The response is serialized from a fresh, eagerly-loaded `Watchlist`
   (re-fetched via `get_watchlist_by_id` after a successful write, so
   the response never depends on an attribute SQLAlchemy expired at
   commit) into the matching Pydantic response schema — `WatchlistOut`,
   with its nested, deterministically-ordered `securities`, or
   `WatchlistListResponse` for the collection route.

No frontend code calls any of these routes yet — the watchlist
frontend remains planned (see the README's Planned section).

## Testing Strategy

- **Backend:** pytest. Route-level tests via FastAPI's `TestClient`
  cover `/health`, the read-only `/api/v1/securities` routes, and all
  seven `/api/v1/watchlists` routes — including status codes,
  validation, nested-response serialization, N+1-query avoidance, and
  the watchlist write routes' commit/rollback and constraint-conflict
  behavior specifically. PostgreSQL integration tests (`backend/tests/`)
  run against a real, dedicated test database and verify two things:
  that the database's own constraints (uniqueness, foreign keys, OHLCV
  `CHECK` constraints) are actually enforced, not just declared in the
  ORM; and that each repository function — including the watchlist
  repository — behaves correctly against real PostgreSQL. A
  transactional test fixture opens one connection and one outer
  transaction per test and always rolls it back at teardown, so no
  test leaves persisted data behind.
- **Frontend:** Vitest + React Testing Library, testing component
  output against props rather than implementation details.
- **CI:** the backend job provisions a PostgreSQL service container,
  creates a dedicated test database, applies the Alembic migration to
  it, and runs the full backend test suite against it. The frontend
  job runs independently and in parallel. Both jobs run on every push
  and pull request targeting `main`.

## Architectural Boundaries and Tradeoffs

MarketPulse is built as a single deployable backend application,
internally separated by layer, rather than separate services per
domain (ingestion, API, analytics). This trades independent
scalability and deployment of individual components for
significantly simpler local development, testing, and reasoning at
the current scale. See [ADR 001](decisions/001-layered-monolith.md)
for the conditions under which this would be revisited.
