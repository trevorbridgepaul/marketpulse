"""Operational wrapper foundation around the existing, unmodified
`market_data_cli.py refresh-all` command.

This module is **not** a scheduler and does not itself contact Alpaca or
PostgreSQL -- it only ever shells out to the existing CLI as a
subprocess (added in a later phase). Phase 2A implements only the
pieces that involve no execution at all: argument parsing, a pure
child-argv builder, project-path/interpreter resolution, and a
nonblocking file lock -- deliberately with no `__main__` entry point,
so importing or testing this module can never accidentally trigger
real ingestion before the wrapper is complete and reviewed.

Every path-resolution function here accepts its anchor explicitly
(`backend_root`, `runtime_dir`, ...) rather than hardcoding the real
project location internally -- this is what lets tests exercise every
function against a `tmp_path` fixture without ever touching the
developer's real `.venv` or `backend/.runtime/` directory.
"""

from __future__ import annotations

import argparse
import errno
import fcntl
import os
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from pathlib import Path

RUNTIME_DIR_NAME = ".runtime"
LOCK_FILE_NAME = "refresh_job.lock"

_RUNTIME_DIR_MODE = 0o700
_LOCK_FILE_MODE = 0o600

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
