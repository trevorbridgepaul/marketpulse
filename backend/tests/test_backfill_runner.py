"""Tests for scripts/backfill_runner.py.

Pure logic (chunking, plan construction, command construction, symbol
dedup) is tested with no mocking at all. `execute_plan` and the
`main()`-level control flow are tested with `subprocess.run` and the
preflight functions monkeypatched -- never a real subprocess, never a
real Alpaca request. The one test that touches a real database
(`test_find_unregistered_symbols_against_real_test_database`) uses the
existing `db_session` fixture against the dedicated test database,
exactly like `test_market_data_cli.py`'s own registration tests --
never the development `marketpulse` database.
"""

from datetime import date, timedelta
from itertools import pairwise
from types import SimpleNamespace

import pytest
from sqlalchemy.exc import OperationalError

import scripts.backfill_runner as runner
from app.repositories.security_repository import create_security


def _simulated_connection_failure() -> OperationalError:
    """A real sqlalchemy.exc.OperationalError, shaped like what a refused
    connection actually raises -- never a real connection attempt."""
    return OperationalError(
        "SELECT 1", {}, Exception("simulated: could not connect to server")
    )

# --- chunk_date_range ------------------------------------------------


def test_chunk_date_range_single_day() -> None:
    assert runner.chunk_date_range(date(2026, 1, 5), date(2026, 1, 5)) == [
        (date(2026, 1, 5), date(2026, 1, 5))
    ]


def test_chunk_date_range_89_days_is_one_chunk() -> None:
    start, end = date(2026, 1, 1), date(2026, 3, 30)
    assert (end - start).days + 1 == 89
    assert runner.chunk_date_range(start, end) == [(start, end)]


def test_chunk_date_range_exactly_90_days_is_one_chunk() -> None:
    start, end = date(2026, 1, 1), date(2026, 3, 31)
    assert (end - start).days + 1 == 90
    assert runner.chunk_date_range(start, end) == [(start, end)]


def test_chunk_date_range_91_days_is_two_contiguous_chunks() -> None:
    start, end = date(2026, 1, 1), date(2026, 4, 1)
    assert (end - start).days + 1 == 91

    chunks = runner.chunk_date_range(start, end)

    assert chunks == [
        (date(2026, 1, 1), date(2026, 3, 31)),  # 90 days
        (date(2026, 4, 1), date(2026, 4, 1)),  # 1 day
    ]
    # No gap, no overlap.
    assert chunks[1][0] == chunks[0][1] + (chunks[1][0] - chunks[0][1])
    assert (chunks[1][0] - chunks[0][1]).days == 1


def test_chunk_date_range_month_boundary() -> None:
    start, end = date(2026, 1, 20), date(2026, 2, 15)
    chunks = runner.chunk_date_range(start, end)
    assert chunks == [(start, end)]
    assert (end - start).days + 1 == 27


def test_chunk_date_range_year_boundary() -> None:
    start, end = date(2025, 12, 15), date(2026, 3, 14)
    span = (end - start).days + 1

    chunks = runner.chunk_date_range(start, end)

    assert span == 90
    assert chunks == [(start, end)]


def test_chunk_date_range_leap_day_produces_an_extra_chunk() -> None:
    # 2028 is a leap year: Jan(31)+Feb(29)+Mar(31) = 91 days -> 2 chunks.
    leap_chunks = runner.chunk_date_range(date(2028, 1, 1), date(2028, 3, 31))
    # The identical month/day range in a non-leap year: 90 days -> 1 chunk.
    non_leap_chunks = runner.chunk_date_range(date(2026, 1, 1), date(2026, 3, 31))

    assert len(leap_chunks) == 2
    assert len(non_leap_chunks) == 1
    assert leap_chunks[0] == (date(2028, 1, 1), date(2028, 3, 30))
    assert leap_chunks[1] == (date(2028, 3, 31), date(2028, 3, 31))


def test_chunk_date_range_several_chunks_cover_the_full_range_with_no_gaps_or_overlaps() -> None:
    start, end = date(2024, 1, 1), date(2026, 12, 31)  # multi-year, crosses a leap year

    chunks = runner.chunk_date_range(start, end)

    assert len(chunks) > 2
    assert chunks[0][0] == start
    assert chunks[-1][1] == end
    for chunk_start, chunk_end in chunks:
        assert chunk_start <= chunk_end
        assert (chunk_end - chunk_start).days + 1 <= runner.MAX_CHUNK_DAYS
    for (_, prev_end), (next_start, _) in pairwise(chunks):
        assert (next_start - prev_end).days == 1  # no gap, no overlap
    total_days = sum((chunk_end - chunk_start).days + 1 for chunk_start, chunk_end in chunks)
    assert total_days == (end - start).days + 1


def test_chunk_date_range_rejects_reversed_range() -> None:
    with pytest.raises(ValueError, match="must not be after"):
        runner.chunk_date_range(date(2026, 1, 31), date(2026, 1, 1))


def test_chunk_date_range_handles_date_max_boundary_without_overflow() -> None:
    chunks = runner.chunk_date_range(date.max, date.max)
    assert chunks == [(date.max, date.max)]


def test_chunk_date_range_multi_chunk_up_to_date_max_without_overflow() -> None:
    start = date.max.replace(year=date.max.year - 1)  # ~365 days before date.max

    chunks = runner.chunk_date_range(start, date.max)

    assert chunks[-1][1] == date.max
    assert chunks[0][0] == start
    for chunk_start, chunk_end in chunks:
        assert (chunk_end - chunk_start).days + 1 <= runner.MAX_CHUNK_DAYS


# --- plan / command construction (pure) -------------------------------


def test_deduplicate_preserving_order() -> None:
    assert runner.deduplicate_preserving_order(["AAPL", "MSFT", "AAPL", "NVDA", "MSFT"]) == [
        "AAPL",
        "MSFT",
        "NVDA",
    ]


def test_build_plan_produces_one_operation_per_symbol_per_chunk() -> None:
    operations = runner.build_plan(["AAPL", "MSFT"], date(2026, 1, 1), date(2026, 4, 1))

    assert len(operations) == 4  # 2 symbols * 2 chunks (90 + 1 days)
    assert [op.symbol for op in operations] == ["AAPL", "AAPL", "MSFT", "MSFT"]
    assert operations[0].chunk_index == 1
    assert operations[0].chunk_count == 2


def test_build_ingest_history_command_exact_construction() -> None:
    command = runner.build_ingest_history_command(
        "AAPL", date(2026, 1, 1), date(2026, 3, 31), dry_run=False
    )

    assert command == [
        runner.sys.executable,
        "-m",
        "scripts.market_data_cli",
        "ingest-history",
        "--symbol",
        "AAPL",
        "--start",
        "2026-01-01",
        "--end",
        "2026-03-31",
    ]


def test_build_ingest_history_command_forwards_dry_run_flag() -> None:
    command = runner.build_ingest_history_command(
        "AAPL", date(2026, 1, 1), date(2026, 3, 31), dry_run=True
    )

    assert command[-1] == "--dry-run"


def test_build_ingest_history_command_omits_dry_run_flag_when_not_requested() -> None:
    command = runner.build_ingest_history_command(
        "AAPL", date(2026, 1, 1), date(2026, 3, 31), dry_run=False
    )

    assert "--dry-run" not in command


# --- argument parsing --------------------------------------------------


def test_build_parser_rejects_invalid_date_string() -> None:
    with pytest.raises(SystemExit):
        runner.build_parser().parse_args(
            ["--symbol", "AAPL", "--start", "not-a-date", "--end", "2026-01-31"]
        )


def test_build_parser_requires_symbol_start_and_end() -> None:
    with pytest.raises(SystemExit):
        runner.build_parser().parse_args(["--start", "2026-01-01", "--end", "2026-01-31"])
    with pytest.raises(SystemExit):
        runner.build_parser().parse_args(["--symbol", "AAPL", "--end", "2026-01-31"])
    with pytest.raises(SystemExit):
        runner.build_parser().parse_args(["--symbol", "AAPL", "--start", "2026-01-01"])


def test_build_parser_accepts_repeated_symbol() -> None:
    args = runner.build_parser().parse_args(
        [
            "--symbol",
            "AAPL",
            "--symbol",
            "MSFT",
            "--start",
            "2026-01-01",
            "--end",
            "2026-01-31",
        ]
    )
    assert args.symbols == ["AAPL", "MSFT"]


# --- main(): validation and conflicting flags ---------------------------


def _forbidden_subprocess_run(*_args, **_kwargs):
    raise AssertionError("subprocess.run must not be called")


def _forbidden_database_preflight():
    raise AssertionError("run_database_preflight must not be called")


def _forbidden_registration_preflight(_symbols):
    raise AssertionError("run_registration_preflight must not be called")


def test_main_rejects_conflicting_plan_only_and_dry_run(monkeypatch, capsys) -> None:
    monkeypatch.setattr(runner.subprocess, "run", _forbidden_subprocess_run)
    monkeypatch.setattr(runner, "run_database_preflight", _forbidden_database_preflight)
    monkeypatch.setattr(runner, "run_registration_preflight", _forbidden_registration_preflight)

    exit_code = runner.main(
        [
            "--symbol",
            "AAPL",
            "--start",
            "2026-01-01",
            "--end",
            "2026-01-31",
            "--plan-only",
            "--dry-run",
        ]
    )

    assert exit_code == 1
    assert "cannot be used together" in capsys.readouterr().err


def test_main_rejects_invalid_symbol(monkeypatch, capsys) -> None:
    monkeypatch.setattr(runner.subprocess, "run", _forbidden_subprocess_run)
    monkeypatch.setattr(runner, "run_database_preflight", _forbidden_database_preflight)

    exit_code = runner.main(
        ["--symbol", "   ", "--start", "2026-01-01", "--end", "2026-01-31"]
    )

    assert exit_code == 1
    assert "empty" in capsys.readouterr().err


def test_main_rejects_reversed_range(monkeypatch, capsys) -> None:
    monkeypatch.setattr(runner.subprocess, "run", _forbidden_subprocess_run)
    monkeypatch.setattr(runner, "run_database_preflight", _forbidden_database_preflight)

    exit_code = runner.main(
        ["--symbol", "AAPL", "--start", "2026-01-31", "--end", "2026-01-01"]
    )

    assert exit_code == 1
    assert "must not be after" in capsys.readouterr().err


# --- main(): plan-only mode ---------------------------------------------


def test_main_plan_only_never_touches_database_or_subprocess(monkeypatch, capsys) -> None:
    monkeypatch.setattr(runner.subprocess, "run", _forbidden_subprocess_run)
    monkeypatch.setattr(runner, "run_database_preflight", _forbidden_database_preflight)
    monkeypatch.setattr(runner, "run_registration_preflight", _forbidden_registration_preflight)

    exit_code = runner.main(
        [
            "--symbol",
            "AAPL",
            "--start",
            "2026-01-01",
            "--end",
            "2026-04-01",
            "--plan-only",
        ]
    )

    captured = capsys.readouterr()
    assert exit_code == 0
    assert "PLAN ONLY" in captured.out
    assert "Total operations: 2" in captured.out
    assert "ingest-history" in captured.out
    assert "--symbol AAPL" in captured.out


def test_main_plan_only_shows_dry_run_in_planned_commands_without_running_anything(
    monkeypatch, capsys
) -> None:
    # --plan-only alone (not combined with --dry-run, which is rejected
    # above) still reflects whatever dry-run value was given in the
    # printed command preview.
    monkeypatch.setattr(runner.subprocess, "run", _forbidden_subprocess_run)

    exit_code = runner.main(
        ["--symbol", "AAPL", "--start", "2026-01-01", "--end", "2026-01-10", "--plan-only"]
    )

    assert exit_code == 0
    assert "--dry-run" not in capsys.readouterr().out


# --- main(): database and registration preflight ------------------------


def test_main_stops_before_ingestion_when_database_preflight_fails(monkeypatch, capsys) -> None:
    def _unsafe_preflight():
        raise ValueError("simulated unsafe database target")

    monkeypatch.setattr(runner, "run_database_preflight", _unsafe_preflight)
    monkeypatch.setattr(runner, "run_registration_preflight", _forbidden_registration_preflight)
    monkeypatch.setattr(runner.subprocess, "run", _forbidden_subprocess_run)

    exit_code = runner.main(["--symbol", "AAPL", "--start", "2026-01-01", "--end", "2026-01-31"])

    assert exit_code == 1
    assert "simulated unsafe database target" in capsys.readouterr().err


def test_main_stops_before_ingestion_when_a_symbol_is_unregistered(monkeypatch, capsys) -> None:
    monkeypatch.setattr(runner, "run_database_preflight", lambda: None)
    monkeypatch.setattr(runner, "run_registration_preflight", lambda symbols: ["MSFT"])
    monkeypatch.setattr(runner.subprocess, "run", _forbidden_subprocess_run)

    exit_code = runner.main(
        [
            "--symbol",
            "AAPL",
            "--symbol",
            "MSFT",
            "--start",
            "2026-01-01",
            "--end",
            "2026-01-31",
        ]
    )

    captured = capsys.readouterr()
    assert exit_code == 1
    assert "MSFT" in captured.err
    assert "register-security" in captured.err
    assert "AAPL" not in captured.err  # only the missing symbol is reported


def test_main_reports_database_unreachable_during_database_preflight(monkeypatch, capsys) -> None:
    def _unreachable_preflight():
        raise _simulated_connection_failure()

    monkeypatch.setattr(runner, "run_database_preflight", _unreachable_preflight)
    monkeypatch.setattr(runner, "run_registration_preflight", _forbidden_registration_preflight)
    monkeypatch.setattr(runner.subprocess, "run", _forbidden_subprocess_run)

    exit_code = runner.main(["--symbol", "AAPL", "--start", "2026-01-01", "--end", "2026-01-31"])

    captured = capsys.readouterr()
    assert exit_code == 1
    assert "could not reach the database" in captured.err
    # The real driver/statement text must never surface verbatim.
    assert "simulated: could not connect" not in captured.err
    assert "SELECT 1" not in captured.err


def test_main_reports_database_unreachable_during_registration_preflight(monkeypatch, capsys) -> None:
    def _unreachable_registration_check(_symbols):
        raise _simulated_connection_failure()

    monkeypatch.setattr(runner, "run_database_preflight", lambda: None)
    monkeypatch.setattr(runner, "run_registration_preflight", _unreachable_registration_check)
    monkeypatch.setattr(runner.subprocess, "run", _forbidden_subprocess_run)

    exit_code = runner.main(["--symbol", "AAPL", "--start", "2026-01-01", "--end", "2026-01-31"])

    captured = capsys.readouterr()
    assert exit_code == 1
    assert "could not reach the database" in captured.err
    assert "simulated: could not connect" not in captured.err


def test_find_unregistered_symbols_against_real_test_database(db_session) -> None:
    create_security(db_session, symbol="AAPL", name="Apple Inc.", exchange="NASDAQ")

    missing = runner.find_unregistered_symbols(db_session, ["AAPL", "MSFT"])

    assert missing == ["MSFT"]


# --- execute_plan: success, failure, interruption ------------------------


def _operations(count: int) -> list[runner.Operation]:
    return [
        runner.Operation(
            symbol="AAPL",
            start=date(2026, 1, 1) + timedelta(days=i),
            end=date(2026, 1, 1) + timedelta(days=i),
            chunk_index=i + 1,
            chunk_count=count,
        )
        for i in range(count)
    ]


def test_execute_plan_runs_every_operation_on_success(monkeypatch, capsys) -> None:
    calls = []

    def _fake_run(command, **_kwargs):
        calls.append(command)
        return SimpleNamespace(returncode=0, stdout="Ingestion complete and committed.\n", stderr="")

    monkeypatch.setattr(runner.subprocess, "run", _fake_run)

    exit_code = runner.execute_plan(_operations(3), dry_run=False)

    assert exit_code == 0
    assert len(calls) == 3
    assert "Completed:     3/3 operations" in capsys.readouterr().out


def test_execute_plan_stops_on_first_failure(monkeypatch, capsys) -> None:
    calls = []

    def _fake_run(command, **_kwargs):
        calls.append(command)
        if len(calls) == 2:
            return SimpleNamespace(returncode=1, stdout="", stderr="Alpaca request failed: boom")
        return SimpleNamespace(returncode=0, stdout="ok\n", stderr="")

    monkeypatch.setattr(runner.subprocess, "run", _fake_run)

    exit_code = runner.execute_plan(_operations(5), dry_run=False)

    captured = capsys.readouterr()
    assert exit_code == 1
    assert len(calls) == 2  # never attempted chunks 3, 4, 5
    assert "Alpaca request failed: boom" in captured.err
    assert "Completed:     1/5 operations" in captured.out
    assert "Not attempted: 3 remaining operations" in captured.out


def test_execute_plan_preserves_underlying_cli_error_message(monkeypatch, capsys) -> None:
    def _fake_run(command, **_kwargs):
        return SimpleNamespace(
            returncode=1, stdout="", stderr="Invalid market data received from the provider: bad bar"
        )

    monkeypatch.setattr(runner.subprocess, "run", _fake_run)

    runner.execute_plan(_operations(1), dry_run=False)

    assert "Invalid market data received from the provider: bad bar" in capsys.readouterr().err


def test_execute_plan_dry_run_prints_sequence_advance_note(monkeypatch, capsys) -> None:
    monkeypatch.setattr(
        runner.subprocess,
        "run",
        lambda command, **_kwargs: SimpleNamespace(returncode=0, stdout="DRY RUN\n", stderr=""),
    )

    runner.execute_plan(_operations(1), dry_run=True)

    assert "identity sequences" in capsys.readouterr().out


def test_execute_plan_handles_keyboard_interrupt_and_stops(monkeypatch, capsys) -> None:
    calls = []

    def _fake_run(command, **_kwargs):
        calls.append(command)
        if len(calls) == 2:
            raise KeyboardInterrupt
        return SimpleNamespace(returncode=0, stdout="ok\n", stderr="")

    monkeypatch.setattr(runner.subprocess, "run", _fake_run)

    exit_code = runner.execute_plan(_operations(5), dry_run=False)

    captured = capsys.readouterr()
    assert exit_code == 130
    assert len(calls) == 2  # no further chunks started after the interrupt
    assert "Interrupted" in captured.err
    assert "Completed:     1/5 operations" in captured.out
