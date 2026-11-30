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

**Milestone 2 — Market Data Persistence** (in progress): the
PostgreSQL schema, ORM models, database migrations, connection/session
management, and an initial repository layer are implemented and
verified against a real PostgreSQL database. Market data ingestion and
any API surface for historical prices are not yet implemented, and the
frontend does not yet communicate with the backend at all.

### Implemented

- FastAPI backend with a `/health` endpoint and a pytest test suite
- React + TypeScript + Vite frontend with a static landing page built
  from a reusable `FeatureCard` component. **The frontend does not yet
  call the backend** — it makes no network requests today.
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
- An initial repository layer (`backend/app/repositories/`):
  `get_security_by_symbol`, `create_security`, and
  `get_daily_price_bars` — plain SQLAlchemy 2.x functions with no
  business logic or HTTP concerns
- PostgreSQL integration tests verifying that the database's own
  constraints (uniqueness, foreign keys, OHLCV `CHECK` constraints) are
  actually enforced, and that the repository functions behave
  correctly against a real database, using an isolated transactional
  test fixture that leaves no persisted rows behind
- GitHub Actions CI: the backend job provisions a PostgreSQL service,
  creates a dedicated test database, applies the Alembic migration to
  it, then runs the full backend test suite against it; the frontend
  job (oxlint, Vitest, production build) runs independently and in
  parallel

### Planned (not yet implemented)

- Alpaca API integration for historical and real-time market data —
  no ingestion code exists yet
- REST endpoints for querying historical prices — no API routes exist
  yet
- Idempotent re-ingestion via conditional upserts (`INSERT ... ON
  CONFLICT ... DO UPDATE ... WHERE ...`), as designed in
  [ADR 002](docs/decisions/002-market-data-schema.md) but not yet built
- Real-time price streaming via WebSocket
- Interactive charts and analytics in the frontend
- Frontend integration with the backend

See [docs/architecture.md](docs/architecture.md) for how these pieces
are intended to fit together.

## Technology Stack

- **Backend:** Python, FastAPI, Uvicorn, SQLAlchemy, Alembic
- **Frontend:** React, TypeScript, Vite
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
Vite dev server. The running FastAPI process and the Vite dev server
do not currently communicate with each other. The backend's database
layer (migrations, ORM models, and repository functions) does connect
to and is verified against a real PostgreSQL database — but no HTTP
route calls into that layer yet, so the running backend process itself
still only serves `GET /health`.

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
│   │   └── components/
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
