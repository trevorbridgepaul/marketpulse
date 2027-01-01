# 009. Local Backend Containerization and Disposable Database Verification

## Status

Accepted

## Context

MarketPulse's backend has, until now, run only directly on a
developer's own Mac — `uvicorn app.main:app --reload` against a
PostgreSQL instance managed by the repository's root
`docker-compose.yml`, which contains PostgreSQL only. There has been
no deployable packaging artifact for the backend itself: no
Dockerfile, no container image, nothing that could run the same
application code on a machine other than a contributor's own laptop.

Public hosting of this application remains explicitly out of scope
for this work: unauthenticated watchlist mutations are unacceptable
on an unprotected public deployment, market-data redistribution
rights have not been confirmed, and no hosted-database or
hosted-ingestion policy has been decided. None of that is resolved
here, and nothing in this decision depends on it being resolved.

What was missing, independent of any public-hosting question, was a
low-risk, local, intermediate portability milestone: proof that the
backend *can* run as a container at all, built reproducibly in
structure (if not in exact dependency versions), without touching the
real development database, and without requiring any of the
unresolved public-hosting decisions above to be made first.

## Decision

- **`python:3.12-slim`** as the base image, matching the Python
  version already validated in CI (not the incidentally newer version
  installed locally).
- **Single-stage build.** `psycopg[binary]` already ships prebuilt
  wheels, so no compiler stage is needed, and hatchling's wheel build
  (`packages = ["app"]`) needs the real source tree present at
  install time regardless, which limits how cleanly a classic
  manifest-then-source caching split would apply here anyway.
- **Non-root runtime** — a dedicated `app` system user, created
  before dependency installation (which needs root) and switched to
  afterward.
- **One Uvicorn worker**, no Gunicorn. The application's route
  handlers are synchronous; FastAPI's own internal threadpool already
  provides real concurrency within a single process. Multiple worker
  *processes* would each open their own SQLAlchemy connection pool,
  multiplying total PostgreSQL connections for no demonstrated
  benefit at this project's scale.
- **API, `scripts/`, and Alembic packaged in one image** — the same
  codebase, invoked differently (`uvicorn` for the API, `alembic` or
  a script module for a one-off command), rather than maintaining
  separate images per entry point.
- **No automatic migration or ingestion at container startup** — both
  remain distinct, explicit operator actions, never a side effect of
  the image's own `CMD`.
- **A dedicated `backend/.dockerignore`**, built from first
  principles for the `backend/`-rooted build context (not copied from
  the repository's root `.gitignore`), excluding secrets, the local
  `.venv`, bytecode/caches, test artifacts, and other local developer
  files from ever reaching the Docker build context.
- **Runtime-injected PostgreSQL configuration** — real environment
  variables only, never a baked or mounted `.env` file. `app/config.py`
  required no code change for this: pydantic-settings already treats
  a missing dotenv file as "no values found" and already prioritizes
  real environment variables over one regardless, and every required
  settings field already has no default, so a genuinely missing value
  fails fast and clearly.
- **A disposable PostgreSQL Compose verification environment**
  (`backend/docker-compose.verify.yml`, under its own
  `marketpulse-verify` Compose project name) — entirely separate
  credentials, database name, container names, and network from the
  real development project.
- **An internal-only Docker network** (`internal: true`) — the
  verification backend and PostgreSQL containers can reach each other
  by Compose service-name DNS, but neither can reach, or be reached
  from, anything outside that network, including the real development
  PostgreSQL container.
- **`tmpfs` storage** for the verification PostgreSQL's data
  directory, rather than a named volume — nothing persists past the
  environment's teardown, and there is no separate Docker volume
  object for a cleanup step to forget or leave behind.
- **Reused the existing `-x target=dev` Alembic migration path**,
  pointed at the disposable database only after an explicit, two-part,
  read-only identity preflight: printing the resolved configuration
  (host, port, database, username — never the password), then a live
  `SELECT current_database(), current_user` against the actual
  connection, both compared against documented expected values before
  the migration is ever run.
- **A Docker build-only CI job** (`Docker (backend image build)`),
  independent of the existing backend/frontend jobs, running a plain
  `docker build` against `backend/Dockerfile` on a GitHub-hosted
  runner — build only, no push, no registry credentials, no new
  workflow permissions.
- **No image registry and no deployment** of any kind. The image
  exists locally (and, for build verification only, transiently in
  CI); it is not published or run anywhere beyond a developer's own
  machine or the CI runner building it.

## Alternatives Considered

- **Continue host-native-only execution, no container at all** —
  rejected: leaves no path toward any future deployment, and provides
  no evidence the application's dependencies and startup behavior are
  actually portable beyond one specific, already-configured Mac.
- **One image that also serves the React frontend** — rejected for
  this phase: the approved architectural direction is a same-origin
  application, but that does not require colocating the frontend and
  API in a single container, and the reverse-proxy mechanism that
  would actually serve both under one origin has not been selected
  yet. Building a combined image now would be designing ahead of that
  undecided piece.
- **Multiple separate backend images** (e.g., one for the API, a
  second for ingestion/Alembic) — rejected: the safety guard that
  actually matters for ingestion (`assert_safe_database_target`'s
  localhost-only allowlist) is unaffected by which image it ships in,
  and one image invoked differently is simpler to build, version, and
  reason about than two images that would need to stay in lockstep.
- **Multi-stage Dockerfile** — rejected: no compiler or build-only
  dependency exists in this project's current dependency set that
  would justify the added complexity of a separate build stage.
- **Separate-origin frontend and API deployment** — not chosen as the
  target; the approved direction is same-origin. Neither is
  implemented in this phase regardless.
- **Reuse the existing development PostgreSQL for verification** —
  rejected outright: verifying against the real development database
  would risk its actual data and defeats the purpose of a disposable,
  low-risk verification step. Every verification credential, database
  name, and network is deliberately, unmistakably distinct from the
  real development project's own.
- **A persistent named verification volume** — considered, then
  rejected in favor of `tmpfs`. The official `postgres:16` image
  declares a `VOLUME` for its data directory, so an *anonymous*
  volume would be created regardless of an omitted `volumes:` entry,
  and a plain `down` (without `--volumes`) would leave it behind as an
  orphan. `tmpfs` removes that entire class of cleanup mistake: there
  is no volume object, ever, for any cleanup step to forget.
- **The existing `-x target=test` migration path** — considered
  first, then corrected away from: `target=test`'s URL is computed as
  `{database}_test`, a different physical database than the one the
  verification API container itself connects to (its own
  unsuffixed `database_url`). Using `target=dev` instead — which adds
  the existing downgrade-rejection guard, a stricter check, not a
  weaker one — makes the migration and the running API target the
  identical physical database by construction, using the exact same
  service-defined environment variables for both.
- **Automatic migration at API container startup** — rejected:
  migrating on every container start is a known anti-pattern (no
  human review point before a schema change, races between
  simultaneously starting replicas) and conflicts directly with
  keeping migrations a distinct, explicit operator action, which this
  project already treats as a firm boundary.
- **Deploy directly to a cloud host** — rejected outright for this
  phase: no production hosting provider has been selected, and
  several prerequisite decisions (authentication/read-only-demo
  policy, market-data redistribution rights, hosted-database
  authorization) remain deliberately unresolved. Nothing in this
  decision depends on, or moves toward, that being decided yet.
- **A full integration-test orchestration framework** (a dedicated
  pytest-based Docker-testing harness) — rejected as disproportionate:
  a documented, manual operator runbook
  (`backend/VERIFY_CONTAINER.md`) with exact commands serves the same
  verification need at far less ongoing complexity, consistent with
  this project's general preference for simplicity over premature
  tooling.

## Consequences

**Benefits:**

- A portable backend image now exists and has been built and run
  successfully, including against a real, disposable PostgreSQL
  instance.
- A clean, structural separation between ordinary local development
  (the real `docker-compose.yml`, the real database) and container
  verification (an entirely separate, disposable Compose project) —
  neither can accidentally affect the other.
- Non-root container execution has been verified directly, not
  merely asserted.
- The verification environment exercises genuinely deployment-like
  PostgreSQL connectivity (Docker service-name DNS, a real network
  boundary, a real migration) rather than simulating it.
- CI now has independent build coverage for the Dockerfile itself, on
  a different, GitHub-hosted platform than any local development
  machine.
- None of this required a cloud account, a registry, a credential, or
  any recurring cost.

**Limitations:**

- No public hosting exists, and nothing here authorizes or implements
  any.
- No authentication or authorization model protects watchlist
  mutations — unrelated to and unresolved by this work.
- Market-data redistribution/display rights with the upstream
  provider remain unconfirmed.
- No scheduled, hosted ingestion of any kind exists.
- The operational wrapper (`backend/scripts/run_refresh_job.py`)
  still hardcodes and requires `backend/.venv/bin/python` as its
  interpreter (`resolve_project_interpreter`) — a path that does not
  exist inside this container image, which installs dependencies
  directly into the system Python. The wrapper has not been adapted
  or verified as an operational job runnable inside the image; running
  it there today would fail with its own `WrapperSetupError`.
- No hosted Alembic migration target exists; `_SUPPORTED_TARGETS`
  remains exactly `("dev", "test")`, unchanged.
- No dependency lockfile exists for the backend — `pyproject.toml`
  pins only lower bounds, so exact resolved dependency versions are
  not guaranteed identical between builds, even with the base image
  tag pinned.
- The image has not been published to any container registry.
- No frontend deployment artifact exists; the React application is
  still only run via the Vite dev server or its own local
  `npm run build` output.
- `GET /health` reports process availability only — it does not query
  the database, so it would report success even if PostgreSQL were
  completely unreachable. `GET /api/v1/securities` is the endpoint
  that actually proves database connectivity, and was used as such
  during verification.
- A database outage currently surfaces as an unhandled `HTTP 500` on
  a database-dependent endpoint (confirmed directly: a
  `psycopg.OperationalError` wrapped in a generic `500`, with a full
  traceback in the server logs) — there is no graceful degradation
  behavior for this case today.
- Docker network isolation (`internal: true`, separate Compose
  projects) is a strong default boundary, not an absolute one — it
  does not protect against host networking mode, privileged
  containers, or direct manual network reattachment by someone with
  Docker daemon access.
