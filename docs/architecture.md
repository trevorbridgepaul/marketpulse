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
against a real PostgreSQL database — but no HTTP route calls into
that layer yet, so the running FastAPI process itself still only
serves `GET /health`. The frontend still makes no network calls at
all, and no Alpaca integration exists.

```mermaid
graph LR
    subgraph Running Today
        FE["React + TypeScript Frontend<br/>(static landing page)"]
        BE["FastAPI Backend<br/>(GET /health only)"]
        DB["PostgreSQL 16<br/>(securities, daily_price_bars)"]
    end

    ALPACA["Alpaca Market Data API"]

    FE -.->|planned: REST over HTTP| BE
    BE -->|SQLAlchemy, via repositories and Alembic -- not yet behind any route| DB
    BE -.->|planned: historical + real-time fetch| ALPACA
```

## Currently Implemented Components

- **FastAPI application** (`backend/app/main.py`): a single app
  instance exposing `GET /health`. No route yet calls into the
  repository layer described below.
- **React frontend** (`frontend/src/`): a static landing page built
  from a reusable `FeatureCard` component. It makes no network calls.
- **PostgreSQL** (`docker-compose.yml`): a local Postgres 16 container
  with a named volume for persistence.
- **Database schema** (`backend/alembic/versions/`): one Alembic
  migration (`f94397fc584e`) creates `securities` and
  `daily_price_bars`, applied to both the development and a dedicated
  test database via an explicit `-x target=dev|test` selection, with
  downgrades blocked against the development target. Schema design and
  its constraints are documented in
  [ADR 002](decisions/002-market-data-schema.md).
- **SQLAlchemy ORM models** (`backend/app/models/`): `Security` and
  `DailyPriceBar`, mapped to the migrated schema, with `CHECK`,
  `UNIQUE`, and foreign-key constraints enforced by PostgreSQL itself
  — verified directly, not just declared in Python.
- **Database connection and session management**
  (`backend/app/database.py`): a shared SQLAlchemy engine and a
  `session_scope`/`get_session` contract in which the caller — never
  the data-access layer — owns transaction commit and rollback.
- **Repository layer** (`backend/app/repositories/`):
  `get_security_by_symbol`, `create_security`, and
  `get_daily_price_bars` — plain SQLAlchemy 2.x functions with no
  business logic or HTTP concerns. No route or service calls these
  yet; they are exercised directly by the integration test suite.
- **CI** (`.github/workflows/ci.yml`): the backend job provisions a
  PostgreSQL service container, creates a dedicated test database,
  applies the Alembic migration to it, and runs the full backend test
  suite — including the PostgreSQL integration tests below — against
  it. The frontend job runs independently and in parallel.

## Backend Layers

As real functionality is added, backend code is organized into layers
— created when the first feature needs them, not in advance:

- **`routes/`** — HTTP request/response handling only: parsing input,
  returning status codes, no business logic. *Not yet created.*
- **`services/`** — business logic (e.g., "get historical prices,
  fetching from the provider if not already stored"). *Not yet
  created.*
- **`repositories/`** — database access via SQLAlchemy; no business
  logic, no HTTP concerns. *Started:* `get_security_by_symbol`,
  `create_security`, `get_daily_price_bars`.
- **`providers/`** — external API integration (Alpaca), isolated
  behind an interface so it can be mocked in tests. *Not yet created.*

## Planned Ingestion Flow

Once implemented, a historical price request is expected to flow as:

1. Frontend calls a REST endpoint on the FastAPI backend.
2. The route delegates to a service, which checks the repository
   layer for existing data in PostgreSQL.
3. For missing data, the service calls the Alpaca provider client,
   normalizes the response, and persists it via the repository.
4. The response is returned to the frontend as validated JSON.

The record identity model, handling of adjusted vs. unadjusted prices,
duplicate and correction handling, and the idempotent-upsert strategy
for re-ingestion were resolved in
[ADR 002](decisions/002-market-data-schema.md) and are reflected in
the current schema and ORM models. What remains unimplemented is the
flow itself: no route, service, or Alpaca provider client exists yet,
and the conditional-upsert behavior ADR 002 specifies has not been
written.

## Testing Strategy

- **Backend:** pytest. Route-level tests via FastAPI's `TestClient`
  remain limited to the `/health` check, since no business routes
  exist yet. PostgreSQL integration tests (`backend/tests/`) run
  against a real, dedicated test database and verify two things: that
  the database's own constraints (uniqueness, foreign keys, OHLCV
  `CHECK` constraints) are actually enforced, not just declared in the
  ORM; and that each repository function behaves correctly against
  real PostgreSQL. A transactional test fixture opens one connection
  and one outer transaction per test and always rolls it back at
  teardown, so no test leaves persisted data behind.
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
