"""Operational wrapper around the existing, unmodified
`market_data_cli.py refresh-all` command.

This module is **not** a scheduler and does not itself contact Alpaca or
PostgreSQL -- it only ever shells out to the existing CLI as a
subprocess. All market-data validation, provider integration, and
persistence logic stays entirely inside that unmodified child; this
module adds orchestration only: argument forwarding, overlap
prevention (a local, advisory file lock), persistent logging, and
reliable subprocess/signal handling.

Every path-resolution function accepts its anchor explicitly
(`backend_root`, `runtime_dir`, ...) rather than hardcoding the real
project location internally -- this is what lets tests exercise every
function against a `tmp_path` fixture without ever touching the
developer's real `.venv`, `backend/.runtime/` directory, or the real
`market_data_cli.py`.
"""

from __future__ import annotations

import argparse
import errno
import fcntl
import logging
import logging.handlers
import os
import signal
import subprocess
import sys
import time
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

RUNTIME_DIR_NAME = ".runtime"
LOCK_FILE_NAME = "refresh_job.lock"
LOG_DIR_NAME = "logs"
LOG_FILE_NAME = "refresh_job.log"

_RUNTIME_DIR_MODE = 0o700
_LOCK_FILE_MODE = 0o600
_LOG_FILE_MODE = 0o600

_LOG_MAX_BYTES = 2 * 1024 * 1024
_LOG_BACKUP_COUNT = 5

# How long, after politely asking the child to terminate, this wrapper
# waits before escalating to SIGKILL. A judgment call, not dictated by
# any existing contract -- long enough that an in-flight security's own
# short-lived upsert transaction has a real chance to finish cleanly,
# short enough that an unattended invocation doesn't hang indefinitely
# on a child that never responds to SIGTERM.
_DEFAULT_GRACE_PERIOD_SECONDS = 10.0

_EXIT_LOCK_CONTENTION = 75
_EXIT_WRAPPER_FAILURE = 2
_EXIT_SIGINT = 130
_EXIT_SIGTERM = 143

_MODE_FLAGS = {
    "plan-only": "--plan-only",
    "dry-run": "--dry-run",
    "execute": "--execute",
}


class WrapperSetupError(Exception):
    """The wrapper's own local environment (interpreter, backend root,
    runtime directory, lock file) is missing or invalid -- raised before
    any child process would ever be attempted."""


class LockContentionError(Exception):
    """Another `run_refresh_job` instance already holds the refresh-job
    lock. This is an expected, normal outcome of two overlapping
    invocations -- never a sign of a broken environment."""


# --- argument parsing (no I/O) --------------------------------------------


def build_parser() -> argparse.ArgumentParser:
    """Exactly one of --plan-only/--dry-run/--execute is required --
    mirrors market_data_cli.py's own `refresh-all` mode group exactly, so
    omitting all three or supplying two both raise SystemExit via
    argparse itself, and no mode ever defaults to --execute.

    --symbol/--include-inactive are accepted here only to be forwarded
    to the underlying CLI unchanged -- this parser never validates or
    deduplicates symbols itself; that responsibility stays entirely
    inside market_data_cli.py's own select_securities_for_refresh.
    """
    parser = argparse.ArgumentParser(
        prog="run_refresh_job",
        description=(
            "Operational wrapper around `market_data_cli.py refresh-all`: "
            "adds overlap prevention and persistent logging around the "
            "existing, unmodified incremental refresh CLI."
        ),
    )
    mode_group = parser.add_mutually_exclusive_group(required=True)
    mode_group.add_argument(
        "--plan-only",
        action="store_true",
        help="Forwarded to refresh-all --plan-only: no provider calls, no writes.",
    )
    mode_group.add_argument(
        "--dry-run",
        action="store_true",
        help="Forwarded to refresh-all --dry-run: real provider calls, rolled back.",
    )
    mode_group.add_argument(
        "--execute",
        action="store_true",
        help="Forwarded to refresh-all --execute: successful writes are committed.",
    )
    parser.add_argument(
        "--symbol",
        action="append",
        help="Forwarded to refresh-all --symbol (repeatable). Omit to refresh every eligible security.",
    )
    parser.add_argument(
        "--include-inactive",
        action="store_true",
        help="Forwarded to refresh-all --include-inactive.",
    )
    return parser


def resolve_mode(args: argparse.Namespace) -> str:
    """Exactly one of args.plan_only/args.dry_run/args.execute is
    guaranteed true by the required, mutually-exclusive argparse group
    above -- there is no fourth, "none supplied" case to handle here."""
    if args.plan_only:
        return "plan-only"
    if args.dry_run:
        return "dry-run"
    return "execute"


# --- child-command construction (pure, never executed here) --------------


def build_child_argv(
    python_path: Path,
    mode: str,
    *,
    symbols: Sequence[str] | None = None,
    include_inactive: bool = False,
) -> list[str]:
    """The exact argv for `market_data_cli.py refresh-all`, as a plain
    list -- never a shell string -- mirroring backfill_runner.py's own
    `build_ingest_history_command` precedent exactly, for the same
    reason: no quoting or injection concern for a symbol value.

    Never executed by this function -- Phase 2B is responsible for
    actually running the returned argv. Never includes a credential or
    connection string: this wrapper has no credential of its own to
    include, and the child resolves its own `.env` independently.

    `symbols`, if given, is forwarded in the exact order supplied --
    this function does not deduplicate or reorder it; that is
    `select_securities_for_refresh`'s job inside the child CLI itself.
    """
    if mode not in _MODE_FLAGS:
        raise ValueError(f"unknown mode {mode!r} -- expected one of {sorted(_MODE_FLAGS)}")

    argv = [
        str(python_path),
        "-m",
        "scripts.market_data_cli",
        "refresh-all",
        _MODE_FLAGS[mode],
    ]
    for symbol in symbols or []:
        argv.extend(["--symbol", symbol])
    if include_inactive:
        argv.append("--include-inactive")
    return argv


# --- project path and interpreter resolution ------------------------------


def resolve_backend_root(start: Path | None = None) -> Path:
    """`backend/`, resolved relative to *this module's own file
    location* -- never the caller's shell working directory.
    `scripts/` sits directly under `backend/`, so this is simply that
    parent directory.

    `start` is an injectable override: pass this module's own `__file__`
    (or an equivalent path under a fake `scripts/` directory) to resolve
    against a `tmp_path` fixture in tests, instead of the real project
    layout.
    """
    module_path = (start if start is not None else Path(__file__)).resolve()
    return module_path.parent.parent


def resolve_project_interpreter(backend_root: Path) -> Path:
    """The project's own venv interpreter -- verified to actually exist
    as a file before ever being returned. Never silently falls back to
    `sys.executable` or a bare `python` resolved from the caller's own
    PATH; a missing interpreter is a `WrapperSetupError`, surfaced
    before any child process is ever attempted.
    """
    interpreter = backend_root / ".venv" / "bin" / "python"
    if not interpreter.is_file():
        raise WrapperSetupError(
            f"Project virtualenv interpreter not found at {interpreter} -- "
            "create it (python3 -m venv .venv; pip install -e '.[dev]') "
            "before running this wrapper."
        )
    return interpreter


def resolve_runtime_dir(backend_root: Path) -> Path:
    return backend_root / RUNTIME_DIR_NAME


def resolve_lock_path(runtime_dir: Path) -> Path:
    return runtime_dir / LOCK_FILE_NAME


def resolve_log_dir(runtime_dir: Path) -> Path:
    return runtime_dir / LOG_DIR_NAME


def resolve_log_path(log_dir: Path) -> Path:
    return log_dir / LOG_FILE_NAME


# --- runtime directory and file lock --------------------------------------


def ensure_runtime_dir(runtime_dir: Path) -> None:
    """Idempotent, owner-only (0700) creation of the runtime directory.

    Raises WrapperSetupError -- never silently proceeds -- if a
    non-directory file already occupies that path, or if creation or
    permission-setting fails for any other reason (e.g. a permissions
    problem in the parent directory).
    """
    try:
        runtime_dir.mkdir(parents=True, exist_ok=True)
    except FileExistsError as exc:
        # pathlib only suppresses FileExistsError via exist_ok=True when
        # the existing entry is already a directory -- reaching this
        # branch means something non-directory (a file, a symlink to a
        # file) occupies the path, and mkdir() correctly refused it.
        raise WrapperSetupError(
            f"{runtime_dir} already exists and is not a directory"
        ) from exc
    except OSError as exc:
        raise WrapperSetupError(f"could not create runtime directory {runtime_dir}: {exc}") from exc

    if not runtime_dir.is_dir():
        raise WrapperSetupError(f"{runtime_dir} already exists and is not a directory")

    try:
        os.chmod(runtime_dir, _RUNTIME_DIR_MODE)
    except OSError as exc:
        raise WrapperSetupError(f"could not set permissions on {runtime_dir}: {exc}") from exc


@contextmanager
def acquire_refresh_lock(lock_path: Path) -> Iterator[int]:
    """Acquire a nonblocking, exclusive `flock` on `lock_path`, held for
    the caller's entire `with` block -- in a later phase, that block
    will span the *entire* child-subprocess lifetime, not merely the
    moment of starting it.

    - Opens (creating if missing, **never truncating** an existing
      file) with `O_NOFOLLOW`, so a symlink placed at `lock_path` by
      another process is refused outright rather than silently
      followed -- a `WrapperSetupError`, not a security hole.
    - Sets the file to 0600 after opening.
    - Raises `LockContentionError` immediately (never blocks) if another
      process already holds the lock -- detected as `EAGAIN`/
      `EWOULDBLOCK` specifically; any *other* `OSError` from `flock()`
      (a genuinely broken environment) is raised as `WrapperSetupError`
      instead, never misreported as ordinary contention.
    - The file descriptor is closed exactly once, via a `finally`, on
      every path -- successful completion, an exception from the
      caller's own `with` block, or a setup failure before the lock was
      ever acquired.
    - The lock file itself is **never deleted or truncated**, on any
      path, by this function -- its content is irrelevant; only its
      stable path/inode matters, so every future invocation locks the
      exact same file. Releasing (explicitly here, or implicitly via
      the kernel on process death/crash) only ever unlocks and closes
      the descriptor.
    """
    try:
        fd = os.open(str(lock_path), os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, _LOCK_FILE_MODE)
    except OSError as exc:
        raise WrapperSetupError(f"could not open lock file {lock_path}: {exc}") from exc

    try:
        try:
            os.chmod(fd, _LOCK_FILE_MODE)
        except OSError as exc:
            raise WrapperSetupError(
                f"could not set permissions on lock file {lock_path}: {exc}"
            ) from exc

        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as exc:
            if exc.errno in (errno.EAGAIN, errno.EWOULDBLOCK):
                raise LockContentionError(
                    f"another refresh-job instance already holds the lock at {lock_path}"
                ) from exc
            raise WrapperSetupError(f"could not acquire lock at {lock_path}: {exc}") from exc

        try:
            yield fd
        finally:
            fcntl.flock(fd, fcntl.LOCK_UN)
    finally:
        os.close(fd)


# --- subprocess execution, signal handling, and logging (Phase 2B) -------


class _TerminationRequested(Exception):
    """Raised by our own explicit SIGTERM handler below.

    Python's default SIGTERM disposition terminates the process
    immediately -- no KeyboardInterrupt, no `finally` blocks, no
    cleanup -- unless a handler is installed. This exception is what
    lets a SIGTERM (e.g. from `kill`, or a future scheduler) unwind
    through exactly the same child-termination-then-lock-release path
    `except KeyboardInterrupt` already takes for SIGINT, instead of the
    wrapper dying on the spot and abandoning an active child.
    """


def _raise_termination_requested(signum: int, frame: object) -> None:
    raise _TerminationRequested()


@dataclass(frozen=True)
class _ChildOutcome:
    """What actually happened to the child process, exactly as observed
    -- never reinterpreted. `returncode` is the raw value Python's own
    `subprocess` module reports: zero or positive for a process that
    exited on its own (including a *handled* signal, like the child's
    own SIGINT-to-130 conversion), negative for a process killed by a
    signal it never caught itself (POSIX convention: `-N` means
    "terminated by signal N"). `interrupted_by` is set only when *this
    wrapper's own* wait was interrupted by one of its own signal
    handlers -- never inferred from `returncode` alone.
    """

    stdout: str
    stderr: str
    returncode: int
    interrupted_by: str | None  # "SIGINT" | "SIGTERM" | None


def _popen(argv: Sequence[str], *, cwd: Path) -> subprocess.Popen:
    """The one, thin, injectable boundary between this module and the
    real subprocess machinery -- tests monkeypatch this exact function
    (never `subprocess.Popen` directly) to substitute a fake child
    without spawning a real process. Deliberately plain: an argv list
    (never `shell=True`), the resolved backend directory as `cwd`, and
    `env=None` (inherit unchanged) -- the child resolves its own `.env`
    independently and this wrapper never constructs or strips anything.
    No new process group/session is created: keeping the child in this
    process's own group is what lets an interactive Ctrl-C's SIGINT
    reach both processes for free, via the terminal driver, before this
    module's own explicit signal handling ever needs to do anything.
    """
    return subprocess.Popen(
        list(argv),
        cwd=str(cwd),
        env=None,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )


def _terminate_then_escalate(
    process: subprocess.Popen, *, grace_period_seconds: float
) -> tuple[str, str]:
    """The exact pattern subprocess's own documentation recommends for
    `TimeoutExpired`: ask nicely (SIGTERM via `terminate()`), give the
    child `grace_period_seconds` to exit and be reaped, and only escalate
    to SIGKILL (`kill()`) if it still hasn't. Always returns only after
    the child has actually exited -- `communicate()` itself waits for
    and reaps the process, so there is nothing left running or
    unreaped by the time this returns.
    """
    process.terminate()
    try:
        return process.communicate(timeout=grace_period_seconds)
    except subprocess.TimeoutExpired:
        process.kill()
        return process.communicate()


def _execute_tracked(
    process: subprocess.Popen, *, grace_period_seconds: float = _DEFAULT_GRACE_PERIOD_SECONDS
) -> _ChildOutcome:
    """Waits for `process` to exit, capturing its stdout/stderr.

    On `KeyboardInterrupt` (this wrapper's own SIGINT) or
    `_TerminationRequested` (this wrapper's own SIGTERM, via the handler
    above), the child is asked to terminate and given a bounded grace
    period before being killed outright -- covering both: (A) an
    interactive Ctrl-C, where the child likely already received its own
    SIGINT via the shared process group and is already exiting on its
    own (in which case `terminate()` is a harmless, possibly-redundant
    no-op against an already-exiting process); and (B) a signal
    delivered only to this wrapper (e.g. `kill <wrapper-pid>`, or a
    future scheduler), where the child has no SIGTERM handling of its
    own and `terminate()` is what actually ends it.

    Any *other*, truly unexpected exception also triggers the same
    terminate-then-escalate cleanup before propagating -- the caller
    (and the lock this is wrapped in) must never observe a dangling,
    still-running child on any path out of this function.
    """
    try:
        try:
            stdout_data, stderr_data = process.communicate()
            return _ChildOutcome(
                stdout=stdout_data,
                stderr=stderr_data,
                returncode=process.returncode,
                interrupted_by=None,
            )
        except KeyboardInterrupt:
            stdout_data, stderr_data = _terminate_then_escalate(
                process, grace_period_seconds=grace_period_seconds
            )
            return _ChildOutcome(
                stdout=stdout_data,
                stderr=stderr_data,
                returncode=process.returncode,
                interrupted_by="SIGINT",
            )
        except _TerminationRequested:
            stdout_data, stderr_data = _terminate_then_escalate(
                process, grace_period_seconds=grace_period_seconds
            )
            return _ChildOutcome(
                stdout=stdout_data,
                stderr=stderr_data,
                returncode=process.returncode,
                interrupted_by="SIGTERM",
            )
    except BaseException:
        # Anything else unanticipated (a bug in this module included) --
        # still never leaves the child running or unreaped before the
        # exception continues propagating up toward the caller's own
        # lock-release `finally`.
        process.terminate()
        try:
            process.communicate(timeout=grace_period_seconds)
        except subprocess.TimeoutExpired:
            process.kill()
            process.communicate()
        raise


def _map_child_exit_code(outcome: _ChildOutcome) -> int:
    """The wrapper's own final exit code for a completed child outcome.

    If *this wrapper's own* wait was interrupted by one of its own
    signal handlers, that signal -- not the child's own exact
    returncode -- decides the wrapper's exit code (130/143): the
    wrapper is reporting why *it* stopped, regardless of whether the
    child happened to exit cleanly on its own first or had to be
    terminated/killed by this wrapper. The child's own precise
    returncode is still recorded separately in the log for diagnosis.

    Otherwise, the child's own `returncode` is forwarded -- except a
    *negative* value (POSIX "killed by signal N", meaning the child
    never ran its own exit-handling code at all) is mapped to the
    standard `128 + N` shell convention rather than passed through
    directly, which would otherwise hand a meaningless negative number
    to `sys.exit()`.
    """
    if outcome.interrupted_by == "SIGINT":
        return _EXIT_SIGINT
    if outcome.interrupted_by == "SIGTERM":
        return _EXIT_SIGTERM
    if outcome.returncode < 0:
        return 128 + (-outcome.returncode)
    return outcome.returncode


# --- logging ---------------------------------------------------------


def _initialize_logging(log_path: Path) -> tuple[logging.Logger, logging.Handler]:
    """Creates (or reuses) a private, rotating log file at `log_path` --
    0600 permissions, pre-created explicitly before `RotatingFileHandler`
    (which has no `mode=` parameter of its own) ever opens it.

    Raises `WrapperSetupError` -- with any partially-constructed handler
    explicitly closed first -- for any failure. The caller is expected
    to fail closed on this: no child is ever launched without a
    successfully initialized log.

    Deliberately **not** called until after this invocation's own lock
    has already been acquired (see `main` below) -- a losing, contended
    invocation must never open this same, shared, rotating log file at
    all, since two independent `RotatingFileHandler` instances in two
    separate processes writing to and rotating the same path can lose or
    misplace records. A lock-contention outcome is reported via stderr
    only, never through this handler.
    """
    handler: logging.handlers.RotatingFileHandler | None = None
    try:
        fd = os.open(
            str(log_path), os.O_CREAT | os.O_APPEND | os.O_WRONLY | os.O_NOFOLLOW, _LOG_FILE_MODE
        )
        os.close(fd)
        os.chmod(log_path, _LOG_FILE_MODE)

        handler = logging.handlers.RotatingFileHandler(
            str(log_path), maxBytes=_LOG_MAX_BYTES, backupCount=_LOG_BACKUP_COUNT
        )
        formatter = logging.Formatter("%(asctime)s %(levelname)s %(message)s")
        formatter.converter = time.gmtime  # log-line timestamps in UTC too
        handler.setFormatter(formatter)

        logger = logging.getLogger("run_refresh_job")
        logger.setLevel(logging.INFO)
        # Reset rather than append -- a second call within the same
        # process (e.g. across tests, or a hypothetical future re-init)
        # must never accumulate duplicate handlers writing the same
        # lines twice.
        for existing in list(logger.handlers):
            existing.close()
        logger.handlers = [handler]
        logger.propagate = False
        return logger, handler
    except OSError as exc:
        if handler is not None:
            handler.close()
        raise WrapperSetupError(f"could not initialize log file {log_path}: {exc}") from exc


# --- entry point -------------------------------------------------------


def _run_locked(
    *,
    interpreter: Path,
    backend_root: Path,
    mode: str,
    symbols: Sequence[str] | None,
    include_inactive: bool,
    logger: logging.Logger,
) -> int:
    """Runs while the refresh-job lock is held: builds the child argv,
    spawns it, waits for it (via `_execute_tracked`, which owns all
    signal handling), logs the full lifecycle, echoes the child's own
    output to this process's own stdout/stderr, and returns the
    wrapper's final exit code. Never returns, or lets an exception
    escape, with the child still running -- that invariant is
    `_execute_tracked`'s own responsibility, enforced before this
    function ever sees an exception from it.
    """
    argv = build_child_argv(interpreter, mode, symbols=symbols, include_inactive=include_inactive)

    start_instant = datetime.now(UTC)
    start_monotonic = time.monotonic()
    logger.info(
        "start mode=%s symbols=%s include_inactive=%s argv=%s",
        mode,
        list(symbols) if symbols else "all",
        include_inactive,
        argv,
    )

    process = _popen(argv, cwd=backend_root)
    outcome = _execute_tracked(process)

    duration_seconds = time.monotonic() - start_monotonic
    end_instant = datetime.now(UTC)

    # The child's own captured output is logged and echoed verbatim,
    # never reinterpreted -- this wrapper does not parse or trust any
    # claim inside it (e.g. a plan-only run's own "0 security(ies)
    # refreshed" line is the child's own business, not re-derived here).
    if outcome.stdout:
        logger.info("child stdout:\n%s", outcome.stdout)
    if outcome.stderr:
        logger.info("child stderr:\n%s", outcome.stderr)

    sys.stdout.write(outcome.stdout)
    sys.stdout.flush()
    if outcome.stderr:
        sys.stderr.write(outcome.stderr)
        sys.stderr.flush()

    wrapper_exit_code = _map_child_exit_code(outcome)

    logger.info(
        "end mode=%s child_returncode=%s interrupted_by=%s wrapper_exit=%s "
        "duration_seconds=%.3f start=%s end=%s",
        mode,
        outcome.returncode,
        outcome.interrupted_by,
        wrapper_exit_code,
        duration_seconds,
        start_instant.isoformat(),
        end_instant.isoformat(),
    )
    return wrapper_exit_code


def main(argv: list[str] | None = None, *, backend_root: Path | None = None) -> int:
    """`backend_root`, if given, overrides `resolve_backend_root()`'s own
    default (real-project) resolution -- the same injectable-anchor
    convention every path-resolution function in this module already
    uses, letting tests exercise the full, real `main()` lifecycle
    end-to-end against a `tmp_path` fixture instead of the developer's
    actual `backend/.runtime/` directory. `if __name__ == "__main__":`
    below never passes it, so real invocations are unaffected.
    """
    args = build_parser().parse_args(argv)
    mode = resolve_mode(args)

    try:
        if backend_root is None:
            backend_root = resolve_backend_root()
        interpreter = resolve_project_interpreter(backend_root)
        runtime_dir = resolve_runtime_dir(backend_root)
        ensure_runtime_dir(runtime_dir)
        log_dir = resolve_log_dir(runtime_dir)
        ensure_runtime_dir(log_dir)
    except WrapperSetupError as exc:
        print(f"Refusing to proceed: {exc}", file=sys.stderr)
        return _EXIT_WRAPPER_FAILURE

    lock_path = resolve_lock_path(runtime_dir)
    log_path = resolve_log_path(log_dir)

    previous_sigterm_handler = signal.signal(signal.SIGTERM, _raise_termination_requested)
    try:
        try:
            with acquire_refresh_lock(lock_path):
                # Only the lock's own winner ever opens the shared,
                # rotating log file -- see _initialize_logging's own
                # docstring for why this ordering is load-bearing, not
                # incidental.
                try:
                    logger, handler = _initialize_logging(log_path)
                except WrapperSetupError as exc:
                    print(
                        f"Refusing to proceed: could not initialize logging: {exc}",
                        file=sys.stderr,
                    )
                    return _EXIT_WRAPPER_FAILURE
                try:
                    return _run_locked(
                        interpreter=interpreter,
                        backend_root=backend_root,
                        mode=mode,
                        symbols=args.symbol,
                        include_inactive=args.include_inactive,
                        logger=logger,
                    )
                finally:
                    handler.close()
        except LockContentionError as exc:
            # Never the shared RotatingFileHandler -- see
            # _initialize_logging's docstring. stderr only.
            print(f"Refusing to proceed: {exc}", file=sys.stderr)
            return _EXIT_LOCK_CONTENTION
    except Exception as exc:  # noqa: BLE001 -- see module docstring: never silently exit 0
        print(f"Unexpected wrapper failure: {exc}", file=sys.stderr)
        return _EXIT_WRAPPER_FAILURE
    finally:
        signal.signal(signal.SIGTERM, previous_sigterm_handler)


if __name__ == "__main__":
    raise SystemExit(main())
