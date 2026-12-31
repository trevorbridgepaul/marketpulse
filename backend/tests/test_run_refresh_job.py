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
import signal
import stat
import subprocess
import sys
import threading
from pathlib import Path

import pytest

from scripts import run_refresh_job
from scripts.run_refresh_job import (
    LockContentionError,
    WrapperSetupError,
    _execute_tracked,
    _map_child_exit_code,
    _raise_termination_requested,
    _TerminationRequested,
    acquire_refresh_lock,
    build_child_argv,
    build_parser,
    ensure_runtime_dir,
    resolve_backend_root,
    resolve_lock_path,
    resolve_log_dir,
    resolve_log_path,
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


# =======================================================================
# Phase 2B: subprocess execution, logging, and signal handling.
#
# No test in this section invokes the real market_data_cli.py, contacts
# Alpaca, or touches PostgreSQL. Fake processes stand in for the child
# everywhere except the one deliberately real-subprocess/real-signal
# test at the end, which spawns a small, inert `python -c` child of its
# own and sends it a real OS signal.
# =======================================================================


def _make_backend_root(tmp_path: Path) -> Path:
    """A fake `backend/` under `tmp_path`, with a fake, executable-looking
    `.venv/bin/python` already present -- everything `main()` needs to
    get past its own setup checks without touching the real project."""
    backend_root = tmp_path / "backend"
    venv_bin = backend_root / ".venv" / "bin"
    venv_bin.mkdir(parents=True)
    (venv_bin / "python").write_text("#!/bin/sh\n")
    return backend_root


class _ImmediateFakeProcess:
    """A fake child whose `communicate()` returns immediately, as if it
    had already finished -- the common, non-interrupted case."""

    def __init__(self, *, stdout: str = "", stderr: str = "", returncode: int = 0) -> None:
        self.stdout_text = stdout
        self.stderr_text = stderr
        self.returncode = returncode
        self.terminate_called = False
        self.kill_called = False

    def communicate(self, timeout=None):
        return self.stdout_text, self.stderr_text

    def terminate(self) -> None:
        self.terminate_called = True

    def kill(self) -> None:
        self.kill_called = True


class _InterruptThenExitFakeProcess:
    """The first `communicate()` call raises `raises` (simulating this
    wrapper's own wait being interrupted); a later call, made only after
    `terminate()` was called, succeeds within the grace period -- the
    "child already exiting on its own" / "child responds to SIGTERM"
    case."""

    def __init__(
        self, *, raises: BaseException, stdout: str = "", stderr: str = "", returncode_after: int = 0
    ) -> None:
        self._raises = raises
        self.stdout_text = stdout
        self.stderr_text = stderr
        self.returncode: int | None = None
        self._returncode_after = returncode_after
        self.terminate_called = False
        self.kill_called = False
        self._first_call = True

    def communicate(self, timeout=None):
        if self._first_call:
            self._first_call = False
            raise self._raises
        assert self.terminate_called, "terminate() must be called before the retry succeeds"
        self.returncode = self._returncode_after
        return self.stdout_text, self.stderr_text

    def terminate(self) -> None:
        self.terminate_called = True

    def kill(self) -> None:
        self.kill_called = True


class _UnresponsiveFakeProcess:
    """Ignores `terminate()` entirely (the retry still times out); only
    settles once `kill()` has actually been called -- the escalation
    path."""

    def __init__(
        self, *, raises: BaseException, stdout: str = "", stderr: str = "", returncode_after_kill: int = -9
    ) -> None:
        self._raises = raises
        self.stdout_text = stdout
        self.stderr_text = stderr
        self.returncode: int | None = None
        self._returncode_after_kill = returncode_after_kill
        self.terminate_called = False
        self.kill_called = False
        self._stage = 0

    def communicate(self, timeout=None):
        if self._stage == 0:
            self._stage = 1
            raise self._raises
        if self._stage == 1:
            self._stage = 2
            raise subprocess.TimeoutExpired(cmd="fake", timeout=timeout)
        assert self.kill_called, "kill() must be called before the final retry succeeds"
        self.returncode = self._returncode_after_kill
        return self.stdout_text, self.stderr_text

    def terminate(self) -> None:
        self.terminate_called = True

    def kill(self) -> None:
        self.kill_called = True


def _patch_popen(monkeypatch, process):
    calls: list[dict] = []

    def _fake_popen(argv, *, cwd):
        calls.append({"argv": list(argv), "cwd": cwd})
        return process

    monkeypatch.setattr(run_refresh_job, "_popen", _fake_popen)
    return calls


# --- _execute_tracked / _map_child_exit_code (pure-ish, fake processes) --


def test_execute_tracked_normal_completion_has_no_interruption() -> None:
    process = _ImmediateFakeProcess(stdout="out", stderr="", returncode=0)

    outcome = _execute_tracked(process)

    assert outcome == run_refresh_job._ChildOutcome(
        stdout="out", stderr="", returncode=0, interrupted_by=None
    )


def test_execute_tracked_sigint_terminates_and_reports_interrupted_by() -> None:
    process = _InterruptThenExitFakeProcess(raises=KeyboardInterrupt(), returncode_after=130)

    outcome = _execute_tracked(process)

    assert outcome.interrupted_by == "SIGINT"
    assert outcome.returncode == 130
    assert process.terminate_called is True
    assert process.kill_called is False


def test_execute_tracked_sigterm_terminates_and_reports_interrupted_by() -> None:
    process = _InterruptThenExitFakeProcess(raises=_TerminationRequested(), returncode_after=-15)

    outcome = _execute_tracked(process)

    assert outcome.interrupted_by == "SIGTERM"
    assert process.terminate_called is True


def test_execute_tracked_escalates_to_kill_when_unresponsive() -> None:
    process = _UnresponsiveFakeProcess(raises=_TerminationRequested())

    outcome = _execute_tracked(process, grace_period_seconds=0.01)

    assert process.terminate_called is True
    assert process.kill_called is True
    assert outcome.interrupted_by == "SIGTERM"
    assert outcome.returncode == -9


def test_execute_tracked_cleans_up_child_on_unexpected_exception() -> None:
    class _BrokenProcess(_ImmediateFakeProcess):
        def communicate(self, timeout=None):
            raise RuntimeError("simulated bug")

    process = _BrokenProcess()

    with pytest.raises(RuntimeError):
        _execute_tracked(process, grace_period_seconds=0.01)

    assert process.terminate_called is True


def test_map_child_exit_code_sigint_is_130_regardless_of_child_returncode() -> None:
    outcome = run_refresh_job._ChildOutcome(stdout="", stderr="", returncode=130, interrupted_by="SIGINT")
    assert _map_child_exit_code(outcome) == 130


def test_map_child_exit_code_sigterm_is_143() -> None:
    outcome = run_refresh_job._ChildOutcome(stdout="", stderr="", returncode=-15, interrupted_by="SIGTERM")
    assert _map_child_exit_code(outcome) == 143


def test_map_child_exit_code_forwards_ordinary_codes_unchanged() -> None:
    for code in (0, 1, 130, 42):
        outcome = run_refresh_job._ChildOutcome(stdout="", stderr="", returncode=code, interrupted_by=None)
        assert _map_child_exit_code(outcome) == code


def test_map_child_exit_code_maps_negative_signal_returncode_to_128_plus_n() -> None:
    # -9 (SIGKILL), not -15 (SIGTERM), specifically to avoid coinciding
    # with this module's own _EXIT_SIGTERM=143 constant -- 128+9=137 is
    # unambiguous proof the mapping, not a hardcoded wrapper constant,
    # produced this value.
    outcome = run_refresh_job._ChildOutcome(stdout="", stderr="", returncode=-9, interrupted_by=None)
    assert _map_child_exit_code(outcome) == 137


def test_raise_termination_requested_raises_the_expected_type() -> None:
    with pytest.raises(_TerminationRequested):
        _raise_termination_requested(15, None)


# --- _popen itself: a real (trivial) process, proving no shell=True ------


def test_popen_never_uses_a_shell(monkeypatch) -> None:
    captured = {}
    real_popen = subprocess.Popen

    def _tracking_popen(args, **kwargs):
        captured["args"] = args
        captured["kwargs"] = kwargs
        return real_popen(args, **kwargs)

    monkeypatch.setattr(run_refresh_job.subprocess, "Popen", _tracking_popen)

    process = run_refresh_job._popen([sys.executable, "-c", "print('ok')"], cwd=Path.cwd())
    process.communicate()

    assert isinstance(captured["args"], list)
    assert captured["kwargs"].get("shell", False) is False
    assert captured["kwargs"]["env"] is None


# --- main(): argument forwarding, cwd/interpreter, modes ------------------


def test_main_requires_exactly_one_mode() -> None:
    with pytest.raises(SystemExit):
        run_refresh_job.main([])


def test_main_forwards_symbols_and_include_inactive_in_child_argv(tmp_path, monkeypatch) -> None:
    backend_root = _make_backend_root(tmp_path)
    calls = _patch_popen(monkeypatch, _ImmediateFakeProcess(returncode=0))

    exit_code = run_refresh_job.main(
        ["--plan-only", "--symbol", "AAPL", "--symbol", "MSFT", "--include-inactive"],
        backend_root=backend_root,
    )

    assert exit_code == 0
    assert len(calls) == 1
    argv = calls[0]["argv"]
    assert argv[0] == str(backend_root / ".venv" / "bin" / "python")
    assert argv[1:] == [
        "-m",
        "scripts.market_data_cli",
        "refresh-all",
        "--plan-only",
        "--symbol",
        "AAPL",
        "--symbol",
        "MSFT",
        "--include-inactive",
    ]
    assert calls[0]["cwd"] == backend_root


def test_main_does_not_retry_on_child_failure(tmp_path, monkeypatch) -> None:
    backend_root = _make_backend_root(tmp_path)
    calls = _patch_popen(monkeypatch, _ImmediateFakeProcess(returncode=1))

    exit_code = run_refresh_job.main(["--dry-run"], backend_root=backend_root)

    assert exit_code == 1
    assert len(calls) == 1  # never retried


@pytest.mark.parametrize("code", [0, 1, 130, 42])
def test_main_forwards_ordinary_child_exit_codes_unchanged(tmp_path, monkeypatch, code) -> None:
    backend_root = _make_backend_root(tmp_path)
    _patch_popen(monkeypatch, _ImmediateFakeProcess(returncode=code))

    exit_code = run_refresh_job.main(["--execute"], backend_root=backend_root)

    assert exit_code == code


def test_main_missing_interpreter_returns_2_without_launching_child(tmp_path, monkeypatch) -> None:
    backend_root = tmp_path / "backend"
    backend_root.mkdir()  # no .venv at all

    def _forbidden_popen(argv, *, cwd):
        raise AssertionError("the child must never be launched when the interpreter is missing")

    monkeypatch.setattr(run_refresh_job, "_popen", _forbidden_popen)

    exit_code = run_refresh_job.main(["--plan-only"], backend_root=backend_root)

    assert exit_code == 2


# --- logging ---------------------------------------------------------


def test_log_file_created_with_private_permissions_after_successful_run(tmp_path, monkeypatch) -> None:
    backend_root = _make_backend_root(tmp_path)
    _patch_popen(monkeypatch, _ImmediateFakeProcess(stdout="hello", returncode=0))

    run_refresh_job.main(["--plan-only"], backend_root=backend_root)

    log_path = resolve_log_path(resolve_log_dir(resolve_runtime_dir(backend_root)))
    assert log_path.is_file()
    assert stat.S_IMODE(log_path.stat().st_mode) == 0o600


def test_log_contains_start_and_end_records_with_mode_and_duration(tmp_path, monkeypatch) -> None:
    backend_root = _make_backend_root(tmp_path)
    _patch_popen(monkeypatch, _ImmediateFakeProcess(returncode=0))

    run_refresh_job.main(["--dry-run"], backend_root=backend_root)

    log_text = resolve_log_path(resolve_log_dir(resolve_runtime_dir(backend_root))).read_text()
    assert "start mode=dry-run" in log_text
    assert "end mode=dry-run" in log_text
    assert "duration_seconds=" in log_text
    assert "wrapper_exit=0" in log_text


def test_log_distinguishes_stdout_and_stderr(tmp_path, monkeypatch) -> None:
    backend_root = _make_backend_root(tmp_path)
    _patch_popen(
        monkeypatch,
        _ImmediateFakeProcess(stdout="plan line here", stderr="a warning here", returncode=1),
    )

    run_refresh_job.main(["--execute"], backend_root=backend_root)

    log_text = resolve_log_path(resolve_log_dir(resolve_runtime_dir(backend_root))).read_text()
    assert "child stdout:\nplan line here" in log_text
    assert "child stderr:\na warning here" in log_text


def test_terminal_echo_of_child_stdout_and_stderr(tmp_path, monkeypatch, capsys) -> None:
    backend_root = _make_backend_root(tmp_path)
    _patch_popen(
        monkeypatch, _ImmediateFakeProcess(stdout="plan output\n", stderr="an error\n", returncode=1)
    )

    run_refresh_job.main(["--execute"], backend_root=backend_root)

    captured = capsys.readouterr()
    assert "plan output" in captured.out
    assert "an error" in captured.err
    assert "plan output" not in captured.err
    assert "an error" not in captured.out


def test_log_rotation_creates_bounded_backup_files(tmp_path, monkeypatch) -> None:
    backend_root = _make_backend_root(tmp_path)
    monkeypatch.setattr(run_refresh_job, "_LOG_MAX_BYTES", 200)
    monkeypatch.setattr(run_refresh_job, "_LOG_BACKUP_COUNT", 2)

    big_output = "x" * 300
    for _ in range(5):
        # A fresh lock acquisition each call -- main() itself re-acquires
        # and releases per invocation, exactly as repeated real
        # invocations would.
        _patch_popen(monkeypatch, _ImmediateFakeProcess(stdout=big_output, returncode=0))
        run_refresh_job.main(["--plan-only"], backend_root=backend_root)

    log_dir = resolve_log_dir(resolve_runtime_dir(backend_root))
    rotated = sorted(p.name for p in log_dir.iterdir())
    assert "refresh_job.log" in rotated
    # At most backupCount (2) rotated backups, never unbounded growth.
    backups = [name for name in rotated if name.startswith("refresh_job.log.")]
    assert len(backups) <= 2
    assert len(backups) >= 1  # rotation genuinely happened at least once


def test_log_initialization_failure_refuses_subprocess_launch(tmp_path, monkeypatch) -> None:
    backend_root = _make_backend_root(tmp_path)

    def _forbidden_popen(argv, *, cwd):
        raise AssertionError("the child must never be launched when logging cannot be initialized")

    monkeypatch.setattr(run_refresh_job, "_popen", _forbidden_popen)

    def _broken_logging(_log_path):
        raise WrapperSetupError("simulated log initialization failure")

    monkeypatch.setattr(run_refresh_job, "_initialize_logging", _broken_logging)

    exit_code = run_refresh_job.main(["--execute"], backend_root=backend_root)

    assert exit_code == 2


def test_initialize_logging_closes_partial_handler_on_failure(tmp_path, monkeypatch) -> None:
    log_path = tmp_path / "refresh_job.log"
    closed = []
    real_handler_cls = run_refresh_job.logging.handlers.RotatingFileHandler

    class _TrackedHandler(real_handler_cls):
        def close(self):
            closed.append(True)
            super().close()

    monkeypatch.setattr(run_refresh_job.logging.handlers, "RotatingFileHandler", _TrackedHandler)

    def _broken_chmod(_path, _mode):
        raise OSError(errno.EPERM, "simulated chmod failure after handler construction")

    # chmod happens before the handler is constructed in this module's
    # actual ordering, so simulate the failure *inside* the formatter
    # step instead, after the handler already exists, to exercise the
    # "partially-constructed handler must be closed" path specifically.
    def _broken_formatter(*_args, **_kwargs):
        raise OSError(errno.EPERM, "simulated formatter failure")

    monkeypatch.setattr(run_refresh_job.logging, "Formatter", _broken_formatter)

    with pytest.raises(WrapperSetupError):
        run_refresh_job._initialize_logging(log_path)

    assert closed == [True]


# --- lock contention and release -------------------------------------


def test_lock_contention_returns_75_without_launching_or_logging(tmp_path, monkeypatch) -> None:
    backend_root = _make_backend_root(tmp_path)
    lock_path = resolve_lock_path(resolve_runtime_dir(backend_root))

    def _forbidden_popen(argv, *, cwd):
        raise AssertionError("the child must never be launched during lock contention")

    monkeypatch.setattr(run_refresh_job, "_popen", _forbidden_popen)

    ensure_runtime_dir(resolve_runtime_dir(backend_root))
    with acquire_refresh_lock(lock_path):
        exit_code = run_refresh_job.main(["--plan-only"], backend_root=backend_root)

    assert exit_code == 75
    # Contention is reported via stderr only -- the shared rotating log
    # must never have been opened/written by the losing invocation.
    log_path = resolve_log_path(resolve_log_dir(resolve_runtime_dir(backend_root)))
    assert not log_path.exists()


def test_lock_contention_message_on_stderr(tmp_path, monkeypatch, capsys) -> None:
    backend_root = _make_backend_root(tmp_path)
    lock_path = resolve_lock_path(resolve_runtime_dir(backend_root))
    monkeypatch.setattr(run_refresh_job, "_popen", lambda *a, **k: (_ for _ in ()).throw(AssertionError))

    ensure_runtime_dir(resolve_runtime_dir(backend_root))
    with acquire_refresh_lock(lock_path):
        run_refresh_job.main(["--plan-only"], backend_root=backend_root)

    captured = capsys.readouterr()
    assert "Refusing to proceed" in captured.err
    assert "lock" in captured.err.lower()


def test_lock_released_after_child_failure_permits_reacquisition(tmp_path, monkeypatch) -> None:
    backend_root = _make_backend_root(tmp_path)
    _patch_popen(monkeypatch, _ImmediateFakeProcess(returncode=1))

    exit_code = run_refresh_job.main(["--execute"], backend_root=backend_root)
    assert exit_code == 1

    lock_path = resolve_lock_path(resolve_runtime_dir(backend_root))
    with acquire_refresh_lock(lock_path):
        pass  # must succeed immediately -- the prior run released it


def test_lock_released_after_sigint_interruption(tmp_path, monkeypatch) -> None:
    backend_root = _make_backend_root(tmp_path)
    _patch_popen(
        monkeypatch,
        _InterruptThenExitFakeProcess(raises=KeyboardInterrupt(), returncode_after=130),
    )

    exit_code = run_refresh_job.main(["--execute"], backend_root=backend_root)
    assert exit_code == 130

    lock_path = resolve_lock_path(resolve_runtime_dir(backend_root))
    with acquire_refresh_lock(lock_path):
        pass


# --- .gitignore coverage -----------------------------------------------


def test_runtime_directory_is_covered_by_gitignore() -> None:
    repo_root = resolve_backend_root().parent
    gitignore_text = (repo_root / ".gitignore").read_text()
    assert "backend/.runtime/" in gitignore_text


# --- real subprocess + real signal (the one genuine OS-level proof) ----


def test_real_child_is_terminated_and_reaped_on_real_sigterm() -> None:
    """Spawns one small, inert, real `python -c` child (never
    market_data_cli.py) and sends this *test process itself* a real
    SIGTERM while blocked inside the wrapper's own `_execute_tracked`.

    Timing note: the signal is sent from a background thread after a
    short, fixed delay rather than a synchronization handshake -- this
    is deliberately *not* claimed to be perfectly event-synchronized.
    It is reliable in practice because the real child's own sleep (30s)
    gives a window many orders of magnitude wider than the delay, not
    because the delay itself proves anything about exact timing. See
    the Phase 2B report for this explicitly disclosed trade-off.
    """
    real_child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"])
    previous_handler = signal.signal(signal.SIGTERM, _raise_termination_requested)
    timer = threading.Timer(0.2, lambda: os.kill(os.getpid(), signal.SIGTERM))
    try:
        timer.start()
        outcome = _execute_tracked(real_child, grace_period_seconds=5.0)
    finally:
        timer.cancel()
        signal.signal(signal.SIGTERM, previous_handler)
        if real_child.poll() is None:  # pragma: no cover -- safety net only
            real_child.kill()
            real_child.wait(timeout=5)

    assert outcome.interrupted_by == "SIGTERM"
    # The real child has actually exited (and been reaped by
    # communicate()) by the time _execute_tracked returns -- never left
    # running or orphaned.
    assert real_child.poll() is not None


def test_lock_is_held_across_a_real_terminated_child_then_released(tmp_path) -> None:
    """Combines the real-signal proof above with the lock: the lock is
    acquired *before* the real child starts and released only *after*
    `_execute_tracked` has returned (i.e. after the real child has been
    terminated and reaped) -- proving the lock's own `with` block, not
    merely `_execute_tracked` in isolation, spans the full lifetime.
    """
    lock_path = tmp_path / "refresh_job.lock"
    previous_handler = signal.signal(signal.SIGTERM, _raise_termination_requested)
    timer = threading.Timer(0.2, lambda: os.kill(os.getpid(), signal.SIGTERM))
    try:
        with acquire_refresh_lock(lock_path):
            real_child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"])
            try:
                timer.start()
                outcome = _execute_tracked(real_child, grace_period_seconds=5.0)
            finally:
                if real_child.poll() is None:  # pragma: no cover -- safety net only
                    real_child.kill()
                    real_child.wait(timeout=5)
    finally:
        timer.cancel()
        signal.signal(signal.SIGTERM, previous_handler)

    assert outcome.interrupted_by == "SIGTERM"
    # Released now that the `with` block (and the real child within it)
    # has fully completed -- a fresh acquisition succeeds immediately.
    with acquire_refresh_lock(lock_path):
        pass
