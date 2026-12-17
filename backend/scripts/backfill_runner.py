"""A small, repeatable orchestrator for backfilling longer historical
date ranges across multiple securities, by invoking the existing
`ingest-history` CLI command once per symbol/chunk.

This module contains no Alpaca API logic, no pagination, no
retry/backoff, no OHLCV validation, no database upsert logic, and no
transaction handling -- all of that already exists in
`scripts/market_data_cli.py` and is reused here, unchanged, as a
subprocess (`sys.executable -m scripts.market_data_cli ingest-history`).
This file is only responsible for: computing a chunk plan from a date
range, validating inputs, checking that every requested symbol is
already registered (a read-only check, never a write), and invoking
the existing CLI once per planned chunk, stopping immediately on the
first failure.
"""

from __future__ import annotations

import argparse
import subprocess
import sys
from dataclasses import dataclass
from datetime import date, timedelta

from sqlalchemy.exc import DBAPIError

from app.database import session_scope
from app.repositories.security_repository import get_security_by_symbol
from scripts.market_data_cli import (
    _DATABASE_UNREACHABLE_MESSAGE,
    _validate_symbol,
    run_database_preflight,
)
from scripts.market_data_cli import (
    _MAX_RANGE_DAYS as MAX_CHUNK_DAYS,
)

# --- pure date chunking (no I/O) -----------------------------------------


def chunk_date_range(
    start: date, end: date, *, max_days: int = MAX_CHUNK_DAYS
) -> list[tuple[date, date]]:
    """Split an inclusive [start, end] range into contiguous chunks of at
    most `max_days` inclusive calendar days each -- no gaps, no overlaps,
    chronological order preserved.

    `timedelta` day arithmetic is calendar-agnostic by construction, so
    month boundaries, year boundaries, and leap years need no special
    casing here. The one real hazard is `date.max`: adding `max_days - 1`
    days to a `chunk_start` already near `date.max` would raise
    `OverflowError` before any clamping could happen, so the delta is
    bounded *before* the addition, not after.
    """
    if start > end:
        raise ValueError(f"start ({start}) must not be after end ({end})")

    chunks: list[tuple[date, date]] = []
    chunk_start = start
    while chunk_start <= end:
        days_to_max = (date.max - chunk_start).days
        chunk_span = min(max_days - 1, days_to_max)
        chunk_end = min(chunk_start + timedelta(days=chunk_span), end)
        chunks.append((chunk_start, chunk_end))
        if chunk_end == date.max:
            break
        chunk_start = chunk_end + timedelta(days=1)
    return chunks


# --- plan construction (no I/O) -------------------------------------------


@dataclass(frozen=True)
class Operation:
    """One planned `ingest-history` invocation: one symbol, one chunk."""

    symbol: str
    start: date
    end: date
    chunk_index: int
    chunk_count: int


def deduplicate_preserving_order(symbols: list[str]) -> list[str]:
    seen: set[str] = set()
    result: list[str] = []
    for symbol in symbols:
        if symbol not in seen:
            seen.add(symbol)
            result.append(symbol)
    return result


def build_plan(symbols: list[str], start: date, end: date) -> list[Operation]:
    chunks = chunk_date_range(start, end)
    return [
        Operation(
            symbol=symbol,
            start=chunk_start,
            end=chunk_end,
            chunk_index=index,
            chunk_count=len(chunks),
        )
        for symbol in symbols
        for index, (chunk_start, chunk_end) in enumerate(chunks, start=1)
    ]


def build_ingest_history_command(
    symbol: str, start: date, end: date, *, dry_run: bool
) -> list[str]:
    """The exact argv for one `ingest-history` invocation -- a list, never
    a shell string, so there is no quoting/injection concern for a symbol
    or date value."""
    command = [
        sys.executable,
        "-m",
        "scripts.market_data_cli",
        "ingest-history",
        "--symbol",
        symbol,
        "--start",
        start.isoformat(),
        "--end",
        end.isoformat(),
    ]
    if dry_run:
        command.append("--dry-run")
    return command


# --- registration preflight (read-only) -----------------------------------


def find_unregistered_symbols(session, symbols: list[str]) -> list[str]:
    """Injectable, read-only core: which of `symbols` have no registered
    Security. Never writes, never registers anything."""
    return [symbol for symbol in symbols if get_security_by_symbol(session, symbol) is None]


def run_registration_preflight(symbols: list[str]) -> list[str]:
    """Real wiring: opens its own short-lived, read-only session against
    the already-safety-checked database target."""
    with session_scope() as session:
        return find_unregistered_symbols(session, symbols)


# --- output -----------------------------------------------------------


def _format_mode(*, plan_only: bool, dry_run: bool) -> str:
    if plan_only:
        return "PLAN ONLY (no network, no database, no subprocess)"
    if dry_run:
        return (
            "DRY RUN (real Alpaca requests and SQL statements, rolled back -- "
            "PostgreSQL identity sequences may still advance; see note below)"
        )
    return "LIVE (commits will be made)"


def print_plan_header(
    symbols: list[str],
    start: date,
    end: date,
    chunk_count: int,
    *,
    plan_only: bool,
    dry_run: bool,
) -> None:
    span_days = (end - start).days + 1
    print("Backfill plan:")
    print(f"  Symbols: {', '.join(symbols)}")
    print(f"  Range:   {start} to {end} ({span_days} days)")
    print(f"  Chunks per symbol: {chunk_count} (max {MAX_CHUNK_DAYS} days each)")
    print(f"  Total operations: {len(symbols) * chunk_count}")
    print(f"  Mode: {_format_mode(plan_only=plan_only, dry_run=dry_run)}")
    print()


def print_plan_only(operations: list[Operation], *, dry_run: bool) -> None:
    for index, op in enumerate(operations, start=1):
        command = build_ingest_history_command(op.symbol, op.start, op.end, dry_run=dry_run)
        print(f"[{index}/{len(operations)}] {op.symbol}  chunk {op.chunk_index}/{op.chunk_count}  {op.start} to {op.end}")
        print(f"  {' '.join(command)}")


def print_summary(
    completed: int,
    total: int,
    *,
    failed: Operation | None = None,
    interrupted: bool = False,
    dry_run: bool = False,
) -> None:
    print()
    print("Summary:")
    print(f"  Completed:     {completed}/{total} operations")
    if failed is not None:
        print(
            f"  Failed:        {failed.symbol} chunk {failed.chunk_index}/{failed.chunk_count} "
            f"({failed.start} to {failed.end})"
        )
    if interrupted:
        print("  Interrupted:   stopped by user; no further chunks were started")
    remaining = total - completed - (1 if failed is not None else 0)
    if remaining > 0:
        print(f"  Not attempted: {remaining} remaining operations")
    if dry_run and completed > 0:
        print(
            "  NOTE: dry run -- PostgreSQL identity sequences for daily_price_bars may "
            "have advanced for every chunk that ran, even though nothing was committed."
        )


# --- execution -----------------------------------------------------------


def _print_indented(text: str, *, file=None) -> None:
    for line in text.rstrip("\n").splitlines():
        print(f"  {line}", file=file)


def execute_plan(operations: list[Operation], *, dry_run: bool) -> int:
    total = len(operations)
    completed = 0
    try:
        for index, op in enumerate(operations, start=1):
            print(
                f"[{index}/{total}] {op.symbol}  chunk {op.chunk_index}/{op.chunk_count}  "
                f"{op.start} to {op.end}"
            )
            command = build_ingest_history_command(op.symbol, op.start, op.end, dry_run=dry_run)
            result = subprocess.run(
                command, check=False, capture_output=True, text=True, shell=False
            )

            if result.stdout:
                _print_indented(result.stdout)

            if result.returncode != 0:
                if result.stderr:
                    _print_indented(result.stderr, file=sys.stderr)
                print(f"  -> FAILED (exit {result.returncode}) -- stopping.", file=sys.stderr)
                print_summary(completed, total, failed=op, dry_run=dry_run)
                return 1

            print("  -> OK")
            completed += 1
    except KeyboardInterrupt:
        print("\nInterrupted -- stopping. No further chunks will be started.", file=sys.stderr)
        print_summary(completed, total, interrupted=True, dry_run=dry_run)
        return 130

    print_summary(completed, total, dry_run=dry_run)
    return 0


# --- argument parsing and wiring ------------------------------------------


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="backfill_runner")
    parser.add_argument("--symbol", action="append", dest="symbols", required=True)
    parser.add_argument("--start", required=True, type=date.fromisoformat)
    parser.add_argument("--end", required=True, type=date.fromisoformat)
    parser.add_argument("--plan-only", action="store_true")
    parser.add_argument("--dry-run", action="store_true")
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    if args.plan_only and args.dry_run:
        print(
            "Refusing to proceed: --plan-only and --dry-run cannot be used together",
            file=sys.stderr,
        )
        return 1

    try:
        symbols = deduplicate_preserving_order([_validate_symbol(s) for s in args.symbols])
    except ValueError as exc:
        print(f"Refusing to proceed: {exc}", file=sys.stderr)
        return 1

    try:
        chunks = chunk_date_range(args.start, args.end)
    except ValueError as exc:
        print(f"Refusing to proceed: {exc}", file=sys.stderr)
        return 1

    operations = build_plan(symbols, args.start, args.end)
    print_plan_header(
        symbols,
        args.start,
        args.end,
        len(chunks),
        plan_only=args.plan_only,
        dry_run=args.dry_run,
    )

    if args.plan_only:
        print_plan_only(operations, dry_run=args.dry_run)
        return 0

    try:
        run_database_preflight()
    except (ValueError, RuntimeError) as exc:
        print(f"Refusing to proceed: {exc}", file=sys.stderr)
        return 1
    except DBAPIError:
        print(_DATABASE_UNREACHABLE_MESSAGE, file=sys.stderr)
        return 1

    try:
        missing = run_registration_preflight(symbols)
    except DBAPIError:
        print(_DATABASE_UNREACHABLE_MESSAGE, file=sys.stderr)
        return 1

    if missing:
        print("Refusing to proceed: the following symbols are not registered:", file=sys.stderr)
        for symbol in missing:
            print(
                f"  {symbol} -- run: python -m scripts.market_data_cli register-security "
                f"--symbol {symbol} --name <NAME> --exchange <EXCHANGE>",
                file=sys.stderr,
            )
        return 1

    return execute_plan(operations, dry_run=args.dry_run)


if __name__ == "__main__":
    raise SystemExit(main())
