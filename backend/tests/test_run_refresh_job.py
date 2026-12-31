"""Tests for scripts/run_refresh_job.py -- Phase 2A foundation only.

No subprocess execution, no signal handling, and no logging exist yet
in the module under test, so none of that is tested here either. Every
test uses `tmp_path` for any filesystem path and never touches the
developer's real `.venv` or `backend/.runtime/` directory. The one
genuine multi-process test (lock contention) spawns a small, inert
Python subprocess of its own -- never `market_data_cli.py` -- and never
contacts Alpaca or PostgreSQL.
"""

from __future__ import annotations

import errno
import os
import stat
import subprocess
import sys
from pathlib import Path

import pytest

from scripts.run_refresh_job import (
    LockContentionError,
    WrapperSetupError,
    acquire_refresh_lock,
    build_child_argv,
    build_parser,
    ensure_runtime_dir,
    resolve_backend_root,
    resolve_lock_path,
    resolve_mode,
    resolve_project_interpreter,
    resolve_runtime_dir,
)

# --- argument parsing -------------------------------------------------


def test_requires_exactly_one_mode() -> None:
    with pytest.raises(SystemExit):
        build_parser().parse_args([])


def test_missing_mode_rejected_same_as_requires_one() -> None:
    with pytest.raises(SystemExit):
        build_parser().parse_args(["--symbol", "AAPL"])


def test_conflicting_modes_rejected() -> None:
    with pytest.raises(SystemExit):
        build_parser().parse_args(["--plan-only", "--dry-run"])

    with pytest.raises(SystemExit):
        build_parser().parse_args(["--dry-run", "--execute"])


@pytest.mark.parametrize(
    ("flag", "expected_mode"),
    [("--plan-only", "plan-only"), ("--dry-run", "dry-run"), ("--execute", "execute")],
)
def test_valid_single_mode_is_accepted_and_resolved(flag, expected_mode) -> None:
    args = build_parser().parse_args([flag])
    assert resolve_mode(args) == expected_mode


def test_no_mode_never_defaults_to_execute() -> None:
    # The only way to reach "execute" is for the user to pass --execute
    # explicitly -- parse_args([]) must never succeed with execute=True.
    with pytest.raises(SystemExit):
        build_parser().parse_args([])


def test_repeated_symbol_is_forwarded_in_order() -> None:
    args = build_parser().parse_args(["--plan-only", "--symbol", "AAPL", "--symbol", "MSFT"])
    assert args.symbol == ["AAPL", "MSFT"]


def test_include_inactive_flag_is_parsed() -> None:
    args = build_parser().parse_args(["--plan-only", "--include-inactive"])
    assert args.include_inactive is True

    default_args = build_parser().parse_args(["--plan-only"])
    assert default_args.include_inactive is False


def test_omitting_symbol_leaves_it_none() -> None:
    args = build_parser().parse_args(["--plan-only"])
    assert args.symbol is None


# --- pure child-argv builder -------------------------------------------


def test_build_child_argv_minimal() -> None:
    argv = build_child_argv(Path("/fake/.venv/bin/python"), "plan-only")

    assert argv == [
        "/fake/.venv/bin/python",
        "-m",
        "scripts.market_data_cli",
        "refresh-all",
        "--plan-only",
    ]


@pytest.mark.parametrize(
    ("mode", "flag"), [("plan-only", "--plan-only"), ("dry-run", "--dry-run"), ("execute", "--execute")]
)
def test_build_child_argv_mode_flag_mapping(mode, flag) -> None:
    argv = build_child_argv(Path("/fake/python"), mode)
    assert argv[-1] == flag


def test_build_child_argv_forwards_symbols_in_order() -> None:
    argv = build_child_argv(
        Path("/fake/python"), "dry-run", symbols=["ZZZZ", "AAPL", "MSFT"]
    )

    assert argv == [
        "/fake/python",
        "-m",
        "scripts.market_data_cli",
        "refresh-all",
        "--dry-run",
        "--symbol",
        "ZZZZ",
        "--symbol",
        "AAPL",
        "--symbol",
        "MSFT",
    ]


def test_build_child_argv_forwards_include_inactive() -> None:
    argv = build_child_argv(Path("/fake/python"), "execute", include_inactive=True)

    assert argv == [
        "/fake/python",
        "-m",
        "scripts.market_data_cli",
        "refresh-all",
        "--execute",
        "--include-inactive",
    ]


def test_build_child_argv_combines_symbols_and_include_inactive() -> None:
    argv = build_child_argv(
        Path("/fake/python"), "execute", symbols=["AAPL"], include_inactive=True
    )

    assert argv == [
        "/fake/python",
        "-m",
        "scripts.market_data_cli",
        "refresh-all",
        "--execute",
        "--symbol",
        "AAPL",
        "--include-inactive",
    ]


def test_build_child_argv_never_includes_a_credential_looking_value() -> None:
    argv = build_child_argv(Path("/fake/python"), "execute", symbols=["AAPL"])
    joined = " ".join(argv).lower()
    for forbidden in ("alpaca_api", "secret", "password", "postgres"):
        assert forbidden not in joined


def test_build_child_argv_rejects_unknown_mode() -> None:
    with pytest.raises(ValueError):
        build_child_argv(Path("/fake/python"), "sometimes")


# --- backend root / interpreter resolution ------------------------------


def test_resolve_backend_root_default_matches_real_backend_directory() -> None:
    backend_root = resolve_backend_root()
    assert backend_root.name == "backend"
    assert (backend_root / "scripts" / "run_refresh_job.py").is_file()


def test_resolve_backend_root_honors_injected_start(tmp_path) -> None:
    fake_scripts_dir = tmp_path / "backend" / "scripts"
    fake_scripts_dir.mkdir(parents=True)
    fake_module = fake_scripts_dir / "run_refresh_job.py"
    fake_module.write_text("# fake")

    backend_root = resolve_backend_root(start=fake_module)

    assert backend_root == tmp_path / "backend"


def test_resolve_project_interpreter_succeeds_when_present(tmp_path) -> None:
    venv_bin = tmp_path / ".venv" / "bin"
    venv_bin.mkdir(parents=True)
    fake_python = venv_bin / "python"
    fake_python.write_text("#!/bin/sh\n")

    assert resolve_project_interpreter(tmp_path) == fake_python


def test_resolve_project_interpreter_rejects_missing_interpreter(tmp_path) -> None:
    with pytest.raises(WrapperSetupError, match="not found"):
        resolve_project_interpreter(tmp_path)


def test_resolve_project_interpreter_rejects_a_directory_at_that_path(tmp_path) -> None:
    venv_bin = tmp_path / ".venv" / "bin"
    venv_bin.mkdir(parents=True)
    (venv_bin / "python").mkdir()  # a directory, not an interpreter file

    with pytest.raises(WrapperSetupError, match="not found"):
        resolve_project_interpreter(tmp_path)


def test_resolve_runtime_dir_and_lock_path(tmp_path) -> None:
    runtime_dir = resolve_runtime_dir(tmp_path)
    assert runtime_dir == tmp_path / ".runtime"

    lock_path = resolve_lock_path(runtime_dir)
    assert lock_path == tmp_path / ".runtime" / "refresh_job.lock"


# --- runtime directory creation -----------------------------------------


def test_ensure_runtime_dir_creates_it_with_owner_only_permissions(tmp_path) -> None:
    runtime_dir = tmp_path / ".runtime"

    ensure_runtime_dir(runtime_dir)

    assert runtime_dir.is_dir()
    assert stat.S_IMODE(runtime_dir.stat().st_mode) == 0o700


def test_ensure_runtime_dir_is_idempotent(tmp_path) -> None:
    runtime_dir = tmp_path / ".runtime"

    ensure_runtime_dir(runtime_dir)
    ensure_runtime_dir(runtime_dir)  # must not raise the second time

    assert runtime_dir.is_dir()


def test_ensure_runtime_dir_rejects_a_conflicting_regular_file(tmp_path) -> None:
    runtime_dir = tmp_path / ".runtime"
    runtime_dir.write_text("not a directory")

    with pytest.raises(WrapperSetupError, match="not a directory"):
        ensure_runtime_dir(runtime_dir)


# --- file lock -----------------------------------------------------------


def test_first_lock_acquisition_succeeds_and_yields_a_file_descriptor(tmp_path) -> None:
    lock_path = tmp_path / "refresh_job.lock"

    with acquire_refresh_lock(lock_path) as fd:
        assert isinstance(fd, int)
        assert fd >= 0


def test_lock_file_has_owner_only_permissions(tmp_path) -> None:
    lock_path = tmp_path / "refresh_job.lock"

    with acquire_refresh_lock(lock_path):
        assert stat.S_IMODE(lock_path.stat().st_mode) == 0o600


def test_second_independent_acquisition_fails_nonblockingly(tmp_path) -> None:
    lock_path = tmp_path / "refresh_job.lock"

    with (
        acquire_refresh_lock(lock_path),
        pytest.raises(LockContentionError),
        acquire_refresh_lock(lock_path),
    ):
        pass  # pragma: no cover -- must never be reached


def test_lock_release_permits_reacquisition(tmp_path) -> None:
    lock_path = tmp_path / "refresh_job.lock"

    with acquire_refresh_lock(lock_path):
        pass

    # The first `with` has exited -- a fresh acquisition must succeed.
    with acquire_refresh_lock(lock_path):
        pass


def test_lock_is_released_even_if_the_protected_block_raises(tmp_path) -> None:
    lock_path = tmp_path / "refresh_job.lock"

    with pytest.raises(RuntimeError), acquire_refresh_lock(lock_path):
        raise RuntimeError("simulated failure inside the protected scope")

    # Released despite the exception -- a fresh acquisition must succeed.
    with acquire_refresh_lock(lock_path):
        pass


def test_lock_file_is_never_deleted(tmp_path) -> None:
    lock_path = tmp_path / "refresh_job.lock"

    with acquire_refresh_lock(lock_path):
        pass

    assert lock_path.exists()


def test_lock_file_is_never_truncated_by_a_later_acquisition(tmp_path) -> None:
    lock_path = tmp_path / "refresh_job.lock"
    lock_path.write_bytes(b"pre-existing content")

    with acquire_refresh_lock(lock_path):
        pass

    assert lock_path.read_bytes() == b"pre-existing content"


def test_non_contention_os_error_is_reported_as_setup_error_not_contention(
    tmp_path, monkeypatch
) -> None:
    lock_path = tmp_path / "refresh_job.lock"

    def _broken_flock(_fd, _operation):
        raise OSError(errno.EINVAL, "simulated unrelated flock failure")

    monkeypatch.setattr("scripts.run_refresh_job.fcntl.flock", _broken_flock)

    with pytest.raises(WrapperSetupError), acquire_refresh_lock(lock_path):
        pass  # pragma: no cover -- must never be reached


def test_symlink_at_lock_path_is_rejected_not_followed(tmp_path) -> None:
    real_target = tmp_path / "elsewhere.lock"
    real_target.write_text("not the intended lock file")
    symlink_path = tmp_path / "refresh_job.lock"
    symlink_path.symlink_to(real_target)

    with pytest.raises(WrapperSetupError), acquire_refresh_lock(symlink_path):
        pass  # pragma: no cover -- must never be reached

    # The symlink's real target was never opened/modified by the attempt.
    assert real_target.read_text() == "not the intended lock file"


def test_file_descriptor_is_closed_after_a_setup_failure(tmp_path, monkeypatch) -> None:
    """Confirms os.close() is still reached even when chmod fails after
    open() succeeds -- a partial-cleanup regression would leak the fd."""
    lock_path = tmp_path / "refresh_job.lock"
    closed_fds: list[int] = []
    real_close = os.close

    def _tracking_close(fd):
        closed_fds.append(fd)
        real_close(fd)

    def _broken_chmod(_fd, _mode):
        raise OSError(errno.EPERM, "simulated chmod failure")

    monkeypatch.setattr("scripts.run_refresh_job.os.chmod", _broken_chmod)
    monkeypatch.setattr("scripts.run_refresh_job.os.close", _tracking_close)

    with pytest.raises(WrapperSetupError), acquire_refresh_lock(lock_path):
        pass  # pragma: no cover -- must never be reached

    assert len(closed_fds) == 1


# --- real multi-process contention (deterministic, no sleeps) -----------


def test_real_second_process_cannot_acquire_a_held_lock(tmp_path) -> None:
    """Spawns one small, inert Python subprocess that holds the lock and
    signals readiness over its own stdout -- never market_data_cli.py,
    never Alpaca, never PostgreSQL. Synchronization is a blocking
    readline() on that signal, never an arbitrary sleep.
    """
    lock_path = tmp_path / "refresh_job.lock"
    backend_root = resolve_backend_root()

    child_script = (
        "import sys; "
        f"sys.path.insert(0, {str(backend_root)!r}); "
        "from scripts.run_refresh_job import acquire_refresh_lock; "
        f"ctx = acquire_refresh_lock({str(lock_path)!r}); "
        "ctx.__enter__(); "
        "print('LOCKED', flush=True); "
        "sys.stdin.readline(); "
        "ctx.__exit__(None, None, None)"
    )

    child = subprocess.Popen(
        [sys.executable, "-c", child_script],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
    )
    try:
        signal_line = child.stdout.readline()
        assert signal_line.strip() == "LOCKED"

        with pytest.raises(LockContentionError), acquire_refresh_lock(lock_path):
            pass  # pragma: no cover -- must never be reached
    finally:
        child.stdin.write("release\n")
        child.stdin.close()
        child.wait(timeout=5)

    # The child has released (and exited) -- a fresh acquisition succeeds.
    with acquire_refresh_lock(lock_path):
        pass
