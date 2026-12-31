# 008. Local Refresh Execution Wrapper and Cooperative Locking

## Status

Accepted

## Context

Day 34 ([ADR 007](007-incremental-market-data-refresh-policy.md))
introduced a safe, manually-invoked incremental refresh command
(`market_data_cli.py refresh-all`), with explicit `--plan-only`/
`--dry-run`/`--execute` modes, per-security transaction isolation, and
a bounded, documented date-range policy. That command is complete and
already independently verified against the real Alpaca API and the
real local database.

What it does not address is a set of purely *operational* concerns
that only matter once a command like this might be invoked repeatedly,
possibly unattended, over time:

- **Nothing prevents two overlapping invocations** from running at
  once — redundant provider requests and database work, even though
  the existing schema already prevents them from corrupting anything.
- **Nothing persists a durable record** of what actually happened on a
  given invocation beyond whatever a terminal happened to be showing
  at the time.
- **Exit codes from a failed or interrupted invocation are not
  reliably distinguishable** from a scripting/automation perspective
  without parsing printed text.
- **Nothing manages the subprocess lifecycle carefully** if an
  invocation needs to be interrupted — a bare Ctrl-C or `kill` could
  leave a child process's state ambiguous.

This project remains explicitly `localhost`-bound (ADR 001's
layered-monolith framing; `assert_safe_database_target`'s own
hardcoded local-only allowlist) — any solution here has to work within
that constraint, not attempt to route around it.

## Decision

- **A thin Python standard-library-only wrapper**
  (`backend/scripts/run_refresh_job.py`), not a rewrite or
  reimplementation of anything `refresh-all` already does.
- **Reuse the existing CLI completely unchanged** — the wrapper's only
  interaction with ingestion logic is spawning
  `market_data_cli.py refresh-all` as a subprocess with the exact
  mode/symbols/include-inactive flags given; no validation, provider
  integration, or persistence logic is duplicated.
- **A mandatory, explicit execution mode** — `--plan-only`/`--dry-run`/
  `--execute`, mirroring the underlying CLI's own mutually-exclusive,
  required group exactly, so there is no default and no implicit path
  to a live write.
- **A verified project interpreter** — the wrapper resolves and checks
  for `backend/.venv/bin/python` itself before ever attempting to use
  it, rather than trusting `sys.executable` or a bare `python` from
  whatever environment invoked the wrapper.
- **A local, nonblocking `fcntl.flock`** — exclusive, advisory,
  held for the entire child-subprocess lifetime (spawn through
  reaping), never released early, never deleted or truncated.
- **Private, rotating local logs** (`RotatingFileHandler`, 2 MiB per
  file, 5 backups) — opened only *after* the lock is held, so a
  contended (losing) invocation never writes to or rotates the same
  shared file a concurrent winner may be using.
- **Fail-closed log initialization** — if the log cannot be opened,
  the child is never launched at all; an unattended run is never
  silently "less visible" by continuing without one.
- **Explicit SIGINT and SIGTERM handling** — a dedicated SIGTERM
  handler (since Python's own default disposition for it does nothing
  resembling cleanup), a bounded grace period before escalating a
  requested child termination to an outright kill, and the child
  always reaped before the wrapper itself exits or the lock is
  released.
- **No automatic retry of a failed invocation, and no scheduler
  installation of any kind** — the wrapper decides nothing about *when*
  it runs; that remains entirely an operator's own, separate choice.

## Alternatives Considered

- **Use the existing CLI directly, with no wrapper at all** — rejected
  as the sole path forward: it already works and remains fully
  supported, but leaves every operational concern above (overlap,
  durable logs, exit-code clarity, subprocess/signal handling) entirely
  unaddressed for anyone who wants to run it repeatedly or
  unattended.
- **A Bash wrapper instead of Python** — rejected: POSIX file locking,
  signal handling with a bounded grace period and kill escalation, and
  structured rotating logs are all meaningfully more error-prone to
  get right in Bash than in Python's own standard library, for no
  offsetting benefit on a project that is already all-Python on the
  backend.
- **`launchd` alone, with no wrapper** — rejected as a substitute for
  the wrapper specifically: `launchd` can schedule *a* command, but has
  no concept of overlap prevention, structured logging, or graceful
  subprocess shutdown on its own; those remain real gaps whether or
  not a schedule is ever installed. (Using `launchd` to schedule the
  *wrapper* later remains a legitimate, separate, still-not-taken step
  — see [Operational Scheduling](../architecture.md#operational-scheduling-not-installed).)
- **`cron` alone** — rejected for the same reason as `launchd` alone,
  with the added downside of less idiomatic macOS integration and a
  typically even more minimal execution environment.
- **PostgreSQL advisory locks instead of a local file lock** — rejected
  for this specific problem: the actual race being mitigated is
  "two processes on this one machine redundantly duplicating provider
  work," not a database-level coordination problem — the database's
  own `UNIQUE`/upsert constraints already make the *data* safe
  regardless. A local file lock solves the actual problem with zero
  new SQL surface and no session-lifecycle coupling to a database
  connection; an advisory lock would add real complexity (acquiring
  and holding it across a lock's intended scope through a database
  session) to solve a problem a plain `flock` already solves.
- **An in-process Python scheduler** (e.g. a long-running process
  polling for refresh opportunities) — rejected per this project's own
  engineering principles (CLAUDE.md: avoid new long-running
  infrastructure without a clear architectural reason) and ADR 001's
  layered-monolith reasoning — disproportionate to a once-daily,
  five-security local workload.
- **A GitHub Actions scheduled workflow** — rejected outright, again:
  hosted runners have no network path to a `127.0.0.1`-bound local
  PostgreSQL instance; this would require a publicly reachable database
  or a different storage target entirely, neither of which this
  feature's actual need justifies. **Not implemented in any form.**
- **A cloud-hosted scheduled ingestion job** — rejected for now: real
  new infrastructure cost and a production-deployment decision this
  project has explicitly deferred (ADR 001; README's "Planned"
  section), disproportionate to the current, local-only need.
- **An external worker/queue** (Celery, a dedicated job queue, etc.) —
  rejected per the same engineering-principles reasoning as the
  in-process scheduler above; nothing about a once-daily, five-security
  refresh justifies this class of infrastructure.
- **Whole-run database transaction** (every security's write succeeds
  or the entire run rolls back together) — rejected, consistent with
  ADR 007's own reasoning: the securities are independent of each
  other by construction, and forcing single-transaction atomicity
  across all of them would make one security's provider hiccup block
  every other, unrelated security's genuinely successful refresh, for
  no benefit.

None of the alternatives above have been implemented in any form —
they are documented here as the reasoning behind choosing the wrapper
design actually built, not as deferred work already begun.

## Consequences

- **Easier local operational debugging** — a durable, timestamped,
  rotated log of exactly what was invoked, what the provider returned,
  and what the exit code was, without needing to have been watching a
  terminal at the time.
- **Reduced duplicate work between cooperating invocations** — two
  `run_refresh_job` calls on the same machine no longer redundantly
  hit the provider for the same securities at the same time.
- **No new infrastructure** — no new dependency, service, table,
  migration, route, or frontend feature; the entire wrapper is
  orchestration code around an already-proven, unmodified CLI.
- **The lock is local only, not distributed** — it does not, and is
  never claimed to, prevent a direct `market_data_cli.py` invocation or
  a second host from running concurrently; the database's own
  constraints, not this lock, remain the actual integrity guarantee.
- **Persistent log files require the same care as any other local
  operational data** — they capture child output verbatim; the
  existing CLI is designed and tested never to print a credential, but
  the log itself is not a redaction layer and should be handled
  accordingly.
- **The Mac's sleep/power state still matters** if scheduling is ever
  enabled later — a coalesced wake-triggered run is possible
  (`launchd`'s own behavior, not something this wrapper adds), but a
  fully powered-off machine still cannot run anything, and nothing
  here records or alerts on a run that was expected but never
  happened.
- **No missed-run monitoring or automatic recovery exists** — this
  wrapper only makes a run's own outcome visible after the fact; it
  does not detect or recover from a run that should have happened but
  didn't.
- **No production-grade unattended-execution guarantee is made or
  implied** — this remains explicitly local-development tooling.
- **SIGKILL and host power loss remain unprotected** — ordinary Python
  cleanup, including the explicit lock release, cannot run in either
  case; the kernel still releases the lock on process death, but a
  child process can be left orphaned despite that.
- **No automatic provider retry beyond what `AlpacaBarsClient` already
  does** — the wrapper does not retry a failed invocation of the
  child CLI itself; that remains an explicit, separate decision for
  whatever invokes the wrapper (an operator, or a future schedule) to
  make.
- **No guaranteed complete trading-calendar coverage** — unchanged from
  ADR 007; this wrapper changes nothing about that limitation, only
  about how safely and visibly the existing command can be run
  repeatedly.
