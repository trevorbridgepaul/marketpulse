# Backend Container Verification (Disposable Environment)

## Purpose

`docker-compose.verify.yml` defines a disposable, local, isolated
PostgreSQL + backend environment used only to verify the backend
container image (`backend/Dockerfile`) against a real PostgreSQL
instance.

It must never contact, connect to, or modify the real development
database (`marketpulse-postgres`, defined in the root
`docker-compose.yml`). Every resource in this environment uses its own
project name, its own credentials, its own database name, and its own
internal-only network, entirely separate from the development stack.

This document is a manual runbook, not a script. Every step below is
a command to run and inspect individually, not a sequence to automate
into one unattended invocation.

## Required command prefix

Every executable example in this document uses the full, explicit
prefix:

```
docker compose -p marketpulse-verify -f backend/docker-compose.verify.yml
```

Never shorten this. Omitting `-p marketpulse-verify` lets Compose fall
back to a directory-inferred project name, which could collide with or
obscure the development project's own resources.

## Preflight

Before running anything, confirm:

```
git branch --show-current
# expect: feat/backend-containerization (or the branch this file
# was reviewed on)

docker context show
# expect: desktop-linux

docker info --format '{{.ServerVersion}}'
# confirms the Docker daemon is reachable at all
```

Resolve and read the full configuration before starting anything:

```
docker compose -p marketpulse-verify -f backend/docker-compose.verify.yml config
```

Read the output. Confirm:
- No `ports:` are published for either service.
- No `volumes:` bind mounts appear anywhere.
- The only network is `verify_internal`, marked `internal: true`.
- Both services' environment blocks show only the
  `marketpulse_verify*` values below — never a real credential.

`docker compose config` only resolves and prints the configuration; it
does not start anything and does not make the subsequent `up` risk-free
by itself — still perform the other checks below before proceeding.

Confirm no unexpected resources already exist under this project:

```
docker compose -p marketpulse-verify -f backend/docker-compose.verify.yml ps
```

This should show nothing before a session's first run. If it shows
anything, see **Failure conditions** below — do not assume it is safe
to remove.

Confirm no shared resources with the development stack:

```
docker volume ls --filter name=marketpulse
docker network ls --filter name=marketpulse
```

The development project's resources are `marketpulse_postgres_data`
(volume) and `marketpulse_default` (network). Nothing produced by this
environment should ever share those names — everything here is scoped
under the `marketpulse-verify` project prefix instead.

## Database identity

Expected values for this environment:

| Item | Value |
|---|---|
| Compose project | `marketpulse-verify` |
| Database | `marketpulse_verify` |
| Database user | `marketpulse_verify_user` |
| Database hostname (inside the network) | `postgres` |
| Network | `marketpulse-verify_verify_internal` |

None of these values match anything in the real development database.
If any resolved or observed value below doesn't match this table
exactly, stop and do not proceed.

## Start procedure

Start only the disposable PostgreSQL service first:

```
docker compose -p marketpulse-verify -f backend/docker-compose.verify.yml up -d postgres
```

Wait for it to report healthy:

```
docker compose -p marketpulse-verify -f backend/docker-compose.verify.yml ps
```

Do not start the backend service yet, and do not run a migration as
part of this step. Nothing in this environment runs a migration
automatically — it is always a separate, explicit command (see below).

## Migration-target verification

Before running any migration, perform both of these read-only checks.

**1. Print the resolved configuration (no password, no network call):**

```
docker compose -p marketpulse-verify -f backend/docker-compose.verify.yml run --rm backend \
  python -c "from app.config import get_settings; u = get_settings().database_url; print('host=', u.host, 'port=', u.port, 'database=', u.database, 'user=', u.username)"
```

Expected output:

```
host= postgres port= 5432 database= marketpulse_verify user= marketpulse_verify_user
```

**2. Connect and read the actual live server identity:**

```
docker compose -p marketpulse-verify -f backend/docker-compose.verify.yml run --rm backend \
  python -c "from sqlalchemy import create_engine, text; from app.config import get_settings; e = create_engine(get_settings().database_url); c = e.connect(); print(c.execute(text('SELECT current_database(), current_user')).one()); c.close()"
```

Expected output:

```
('marketpulse_verify', 'marketpulse_verify_user')
```

Compare both outputs against the **Database identity** table above.
Only if both match exactly, proceed to the migration command.

**Approved migration command:**

```
docker compose -p marketpulse-verify -f backend/docker-compose.verify.yml run --rm backend \
  alembic -x target=dev upgrade head
```

`target=dev` resolves to the configured `database_url` — the same
property the backend service itself connects with, and the same one
just verified above. It targets the disposable verification database
only because the preflight above has already confirmed what that
configuration actually resolves to and actually connects to; the
target name `dev` carries no meaning beyond "whichever database these
environment variables point at," and these environment variables point
only at `marketpulse-verify-postgres`.

`target=dev` additionally installs Alembic's existing downgrade-
rejection guard (`app/db_migration_safety.py`) — a stricter check than
`target=test`, not a weaker one. Nothing here modifies, bypasses, or
loosens any existing Alembic safeguard, including the
`connected_database == expected_database` check in `alembic/env.py`,
which still runs unmodified and independently of this preflight.

## Backend startup

After migration, start the backend service using the image's existing,
unmodified default command:

```
docker compose -p marketpulse-verify -f backend/docker-compose.verify.yml up -d backend
```

Do not override the container's `CMD`. It already runs
`exec uvicorn app.main:app --host 0.0.0.0 --port 8000` with no
`--reload`, as built in Phase 2A.

## Runtime verification

**Non-root execution:**

```
docker compose -p marketpulse-verify -f backend/docker-compose.verify.yml exec backend whoami
```
Expect `app`, never `root`.

**Uvicorn as PID 1, no `--reload`:**

`python:3.12-slim` does not include `ps`/`ps aux`. Use `docker top` or
read `/proc/1/cmdline` directly instead:

```
docker compose -p marketpulse-verify -f backend/docker-compose.verify.yml top backend
```
or
```
docker compose -p marketpulse-verify -f backend/docker-compose.verify.yml exec backend \
  python -c "print(open('/proc/1/cmdline','rb').read().replace(b'\x00', b' '))"
```
Confirm the command line shows `uvicorn app.main:app ...` with no
`--reload` flag anywhere.

**HTTP health check (proves HTTP availability only, not database
connectivity):**

```
docker compose -p marketpulse-verify -f backend/docker-compose.verify.yml exec backend \
  python -c "import urllib.request; print(urllib.request.urlopen('http://127.0.0.1:8000/health').read())"
```
`/health` does not query the database. A `200` response here proves
only that Uvicorn is running and answering requests — nothing about
the database.

**Database-dependent GET check (the actual database-connectivity
proof):**

```
docker compose -p marketpulse-verify -f backend/docker-compose.verify.yml exec backend \
  python -c "import json, urllib.request; print(json.loads(urllib.request.urlopen('http://127.0.0.1:8000/api/v1/securities').read()))"
```
Inspect the actual parsed JSON structure rather than assuming its
shape in advance — confirm the response is valid JSON, confirm which
top-level key(s) it actually contains, and confirm any list found
there is empty (expected, since the freshly migrated database has
never been seeded with any security).

**Other checks:**
- No migration or ingestion runs as a side effect of backend startup —
  confirmed by the Dockerfile's `CMD`, which never invokes Alembic or
  any script.
- No Alpaca request is possible — no Alpaca environment variable is
  set anywhere in `docker-compose.verify.yml`.
- No host port is published for either service — confirm with:
  ```
  docker compose -p marketpulse-verify -f backend/docker-compose.verify.yml ps
  ```
  and confirm the ports column is empty for both services.

## Optional database-unavailable test

Stop only the verification PostgreSQL service, leaving the backend
process running:

```
docker compose -p marketpulse-verify -f backend/docker-compose.verify.yml stop postgres
```

Repeat the database-dependent GET check above. The backend process
itself should remain running (check with `ps` / `top`) while the
database-dependent request fails visibly. Do not assume in advance
which HTTP status code this produces — observe and record the actual
response rather than asserting a specific code without having checked.

Afterward, restart Postgres if continuing the session:

```
docker compose -p marketpulse-verify -f backend/docker-compose.verify.yml start postgres
```

## Graceful shutdown

```
docker compose -p marketpulse-verify -f backend/docker-compose.verify.yml stop backend
```

Inspect the logs for the same graceful-shutdown sequence already
verified in Phase 2A (`Shutting down`, `Application shutdown
complete`):

```
docker compose -p marketpulse-verify -f backend/docker-compose.verify.yml logs backend
```

## Cleanup

```
docker compose -p marketpulse-verify -f backend/docker-compose.verify.yml down
```

Before running this, confirm every resource it will remove belongs to
the `marketpulse-verify` project (re-run the `ps` command above and
review it). Because PostgreSQL's data directory is mounted via
`tmpfs`, no Docker volume object is ever created for it — there is
nothing for `down` to leak, and no verification database contents are
expected to persist past this command, whether or not `--volumes` is
also passed.

Never run `docker system prune`, and never run an unscoped
`docker compose down` without the `-p marketpulse-verify -f
backend/docker-compose.verify.yml` prefix.

## Development database check

Before and after every verification session, confirm the real
development database was not affected:

```
docker ps --filter name=marketpulse-postgres --format '{{.Names}} {{.Status}}'
```

This should read `Up ... (healthy)` both times. Note that this only
confirms the container kept running throughout — it does not, by
itself, prove its data was unchanged. If there is any reason to
suspect the real database might have been touched, verify its actual
contents directly rather than relying solely on the container's
running status.

## Failure conditions

Stop and do not proceed automatically if any of the following occur:

- `docker context show` reports anything other than `desktop-linux`.
- `docker compose -p marketpulse-verify ... ps` shows resources before
  this session's first `up`.
- Any resource under the `marketpulse-verify` project name has
  ownership or labels that don't match what this document describes.
- `docker compose ... config` shows a published port, a bind mount, or
  an external/shared network that this document does not describe.
- The backend service resolves different credentials or a different
  database name than the **Database identity** table above.
- The migration-target preflight's resolved configuration or actual
  connected identity does not exactly match the expected values.
- PostgreSQL fails to become healthy.
- A migration fails, or Alembic's own existing guards reject it.
- The API behaves unexpectedly in a way not explained by this
  document.
- Any resource's ownership cannot be confirmed.

In every case: stop, report the exact mismatch, and wait for an
explicit decision before removing or modifying anything. Never
automatically delete a resource whose ownership is uncertain.
