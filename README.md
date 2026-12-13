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
upsert-based ingestion service, and a local CLI for explicit security
registration and controlled historical ingestion are all implemented and
tested — but have not yet been exercised against the real Alpaca API (no
live smoke test has been run). Read-only REST endpoints expose the
registered securities and their historical daily bars, and the React
dashboard now calls them directly; real-time streaming and interactive
charting are still planned.

### Implemented

- FastAPI backend with a `/health` endpoint, read-only `/api/v1/securities`
  endpoints (list, get-by-symbol, daily-bars history), and a pytest test
  suite
- React + TypeScript + Vite frontend with a first dashboard shell:
  selecting a registered security, choosing a date range, and viewing a
  basic historical-price summary — fetched live from the backend above
  through a typed API client and a Vite dev proxy (no charting yet)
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
  targeting the wrong database
- GitHub Actions CI: the backend job provisions a PostgreSQL service,
  creates a dedicated test database, applies the Alembic migration to
  it, then runs the full backend test suite against it; the frontend
  job (oxlint, Vitest, production build) runs independently and in
  parallel

### Planned (not yet implemented)

- Real-time price streaming via WebSocket
- Interactive charts (e.g. candlesticks) and technical-indicator analytics
  in the frontend — the current dashboard shows a static placeholder where
  the chart will go
- Watchlists, portfolio analytics, and news
- A live Alpaca smoke test against real market data — not yet performed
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
│   │   ├── models/           # SQLAlchemy ORM models (Security, DailyPriceBar)
│   │   └── repositories/     # Database access functions
│   ├── alembic/              # Database migrations
│   ├── tests/                # pytest suite, incl. PostgreSQL integration tests
│   └── pyproject.toml
├── frontend/                # React + TypeScript + Vite application
│   ├── src/
│   │   ├── App.tsx
│   │   ├── api/               # Typed API client and response validators
│   │   ├── components/
│   │   ├── lib/                # Calendar-date and price-formatting helpers
│   │   └── pages/              # DashboardPage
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
