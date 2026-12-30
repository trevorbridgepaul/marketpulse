"""A small, safe CLI for explicit security registration and controlled
historical daily-bar ingestion against the *local development* database
only.

Every function below that touches a database or the Alpaca client takes
its `Session`/client as an explicit parameter, rather than resolving
`get_settings()`/the real engine internally. That split is deliberate: it
is what lets tests exercise the real logic (`register_security`,
`perform_ingestion`, the safety checks) with `db_session` and a fake
client, with no risk of a test ever touching the real development
database. Only the thin `run_*` wrappers and `main()` wire this module up
to real settings, a real engine, and a real HTTP client.
"""

from __future__ import annotations

import argparse
import sys
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime

from sqlalchemy import inspect, text
from sqlalchemy.engine import URL, Engine
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.orm import Session

from app.config import get_settings
from app.database import engine, session_scope
from app.market_data.daily_bar import NEW_YORK, DailyBarValidationError
from app.models import Security
from app.providers.alpaca_client import (
    AlpacaAuthenticationError,
    AlpacaBarsClient,
    AlpacaRequestError,
)
from app.repositories.daily_price_bar_repository import get_latest_session_date
from app.repositories.security_repository import (
    create_security,
    get_security_by_symbol,
    list_securities,
)
from app.services.ingestion_service import DailyBarSource, IngestionResult, ingest_daily_bars
from app.services.refresh_policy import (
    BackfillRequired,
    InconsistentLatestDate,
    RefreshDecision,
    RefreshRange,
    compute_refresh_range,
)

# This CLI only ever operates on the one known-good local development
# target. These are deliberately hardcoded, not read from .env -- the
# whole point is to catch .env/environment misconfiguration, not trust it.
_EXPECTED_DATABASE = "marketpulse"
_EXPECTED_HOSTS = frozenset({"localhost", "127.0.0.1"})
_EXPECTED_PORT = 5432
_MAX_RANGE_DAYS = 90
_REQUIRED_TABLES = ("securities", "daily_price_bars")

# DBAPIError's own message can echo driver-level detail we don't control
# (and don't want to trust) -- e.g. OperationalError on a refused
# connection. Printed verbatim instead of this generic message, never.
_DATABASE_UNREACHABLE_MESSAGE = (
    "Refusing to proceed: could not reach the database "
    "(is PostgreSQL running? try `docker compose up -d`)"
)


class SecurityConflictError(ValueError):
    """A symbol is already registered with different name/exchange than
    requested. Never overwritten automatically."""


# --- pure argument validation (no I/O) ---


def _validate_symbol(raw_symbol: str) -> str:
    """Only strips incidental surrounding whitespace -- case and content
    are preserved exactly, matching get_security_by_symbol's own exact,
    case-sensitive matching. This CLI never silently uppercases or
    otherwise rewrites what the caller typed.
    """
    symbol = raw_symbol.strip()
    if not symbol:
        raise ValueError("symbol must not be empty")
    return symbol


def _validate_date_range(start: date, end: date, *, max_days: int = _MAX_RANGE_DAYS) -> None:
    if start > end:
        raise ValueError(f"start ({start}) must not be after end ({end})")
    span_days = (end - start).days + 1  # inclusive
    if span_days > max_days:
        raise ValueError(
            f"requested range spans {span_days} day(s), exceeding the {max_days}-day cap "
            f"(start={start}, end={end})"
        )


# --- database target safety ---


def assert_safe_database_target(*, host: str, port: int, database: str) -> None:
    """Best-effort guard against running this CLI against the wrong
    PostgreSQL instance.

    Checking `host` against a localhost allow-list does not independently
    prove the server is actually local -- an SSH tunnel or a forwarded
    port can make a remote server appear as "localhost" to this process.
    This catches configuration mistakes (a stray POSTGRES_DB/POSTGRES_HOST
    left over from running the test suite, or a typo), not a determined
    attempt to point this CLI somewhere else.
    """
    if database != _EXPECTED_DATABASE:
        raise ValueError(
            f"Refusing to target database {database!r} -- this CLI only operates on "
            f"{_EXPECTED_DATABASE!r} (rejecting this also catches 'marketpulse_test')"
        )
    if host not in _EXPECTED_HOSTS:
        raise ValueError(
            f"Refusing to target host {host!r} -- expected one of {sorted(_EXPECTED_HOSTS)}"
        )
    if port != _EXPECTED_PORT:
        raise ValueError(
            f"Refusing to target port {port!r} -- expected {_EXPECTED_PORT} "
            "(the local development default)"
        )


def describe_database_target(url: URL) -> str:
    """Only host/port/database -- never touches `url.username` or calls
    `str(url)`/`render_as_string()`, so there is nothing here that could
    ever include a password even if a future SQLAlchemy version changed
    its own default masking behavior.
    """
    return f"host={url.host} port={url.port} database={url.database}"


def verify_database_connection(db_engine: Engine) -> None:
    """Mirrors the exact technique `conftest.py`'s `test_engine` fixture
    already uses: a bare connection confirms the live `current_database()`
    matches what was configured, and that the expected tables already
    exist -- this never runs Alembic itself; a missing table fails with a
    message telling the operator to run the migration by hand.
    """
    with db_engine.connect() as connection:
        connected_database = connection.execute(text("SELECT current_database()")).scalar_one()
        existing_tables = set(inspect(connection).get_table_names())

    expected_database = db_engine.url.database
    if connected_database != expected_database:
        raise RuntimeError(
            f"Connected to database {connected_database!r} but the configured target was "
            f"{expected_database!r}"
        )

    missing_tables = [table for table in _REQUIRED_TABLES if table not in existing_tables]
    if missing_tables:
        raise RuntimeError(
            f"Missing table(s) {missing_tables} -- run `alembic -x target=dev upgrade head` first"
        )


# --- credentials ---


def require_alpaca_credentials(
    *, api_key_id: str | None, api_secret_key_value: str | None
) -> tuple[str, str]:
    """Pure: takes plain values, never a Settings object, and never
    prints anything -- the caller is responsible for passing the result
    straight into AlpacaBarsClient, not through a log or print statement.
    """
    if not api_key_id or not api_secret_key_value:
        raise ValueError(
            "Alpaca credentials are not configured -- set ALPACA_API_KEY_ID and "
            "ALPACA_API_SECRET_KEY in .env"
        )
    return api_key_id, api_secret_key_value


# --- security registration ---


def register_security(
    session: Session, *, symbol: str, name: str, exchange: str
) -> tuple[Security, bool]:
    """Returns (security, created). Commits only when it actually creates
    a new row -- an already-registered, identical symbol makes no write
    at all, and a conflicting one raises SecurityConflictError without
    writing anything. Never auto-creates during ingestion; this is the
    only place a Security is ever created by this CLI.
    """
    existing = get_security_by_symbol(session, symbol)
    if existing is not None:
        if existing.name == name and existing.exchange == exchange:
            return existing, False
        raise SecurityConflictError(
            f"Security {symbol!r} is already registered with name={existing.name!r}, "
            f"exchange={existing.exchange!r} -- requested name={name!r}, exchange={exchange!r}. "
            "Nothing was changed."
        )
    security = create_security(session, symbol=symbol, name=name, exchange=exchange)
    session.commit()
    return security, True


def resolve_security_id(session: Session, symbol: str) -> int:
    security = get_security_by_symbol(session, symbol)
    if security is None:
        raise ValueError(
            f"No registered Security for symbol {symbol!r} -- run register-security first"
        )
    return security.id


# --- ingestion ---


def perform_ingestion(
    session: Session,
    client: DailyBarSource,
    *,
    security_id: int,
    symbol: str,
    start: date,
    end: date,
    dry_run: bool,
) -> IngestionResult:
    """The injectable core of `ingest-history`. On a normal run, commits
    after a successful call. For a dry run, the exact same statements run
    against the database -- including the ON CONFLICT upserts -- but the
    transaction is rolled back instead of committed. A rollback does not
    undo everything: PostgreSQL sequences (and this schema's `Identity`
    primary keys) are explicitly non-transactional, so a dry run that
    would have inserted a new row still permanently consumes that row's
    identity value even though the row itself never persists. That is
    harmless for a surrogate key with no business meaning, but it is a
    real effect, not nothing.
    """
    result = ingest_daily_bars(
        session, client, security_id=security_id, symbol=symbol, start=start, end=end
    )
    if dry_run:
        session.rollback()
    else:
        session.commit()
    return result


def format_result(result: IngestionResult, *, dry_run: bool) -> str:
    lines = [
        "DRY RUN -- no changes were committed" if dry_run else "Ingestion complete and committed.",
        f"  symbol:         {result.symbol}",
        f"  security_id:    {result.security_id}",
        f"  range:          {result.start} to {result.end}",
        f"  bars fetched:   {result.bars_fetched}",
        f"  bars written:   {result.bars_written} (new or corrected -- not distinguished)",
        f"  bars unchanged: {result.bars_unchanged}",
    ]
    if dry_run:
        lines.append("  NOTE: the statements above ran against the database and were rolled back.")
    return "\n".join(lines)


# --- refresh-all: pure selection, planning, and execution logic ---
#
# Everything in this section is injectable/pure, following the exact same
# split the rest of this module already uses (perform_ingestion,
# register_security, etc.): no function here calls get_settings(), the
# real engine, or constructs a real AlpacaBarsClient itself. Only
# run_refresh_all (in the "real wiring" section below) does that.

_REFRESH_MODE_LABELS = {
    "plan-only": "PLAN-ONLY (database preflight and reads only -- no provider calls, no writes)",
    "dry-run": "DRY-RUN (real provider calls; every write rolled back, never committed)",
    "execute": "EXECUTE (real provider calls; successful per-security writes are committed)",
}


def _resolve_refresh_mode(args: argparse.Namespace) -> str:
    """Exactly one of --plan-only/--dry-run/--execute is guaranteed true by
    the mutually-exclusive, required argparse group build_parser() sets up
    below -- there is no fourth, "none supplied" case to handle here."""
    if args.plan_only:
        return "plan-only"
    if args.dry_run:
        return "dry-run"
    return "execute"


def _deduplicate_preserving_order(symbols: Sequence[str]) -> list[str]:
    """Mirrors backfill_runner.py's own `deduplicate_preserving_order` of
    the same purpose -- duplicated rather than imported, to avoid a new
    scripts-module-importing-another-scripts-module dependency for one
    small helper; see that file for the precedent."""
    seen: set[str] = set()
    result: list[str] = []
    for symbol in symbols:
        if symbol not in seen:
            seen.add(symbol)
            result.append(symbol)
    return result


def _utc_now() -> datetime:
    return datetime.now(UTC)


def resolve_new_york_today(*, now: Callable[[], datetime] = _utc_now) -> date:
    """The current calendar date in America/New_York, resolved from an
    injectable, already-UTC-aware `now` callable -- mirrors
    AlpacaBarsClient's own injectable `now`/`sleep` convention, so a test
    can supply a fixed instant near New York midnight or a DST transition
    without touching the real system clock. The host's own local
    timezone is never consulted -- `now()` is converted straight to
    `NEW_YORK` (the same `ZoneInfo` constant app/market_data/daily_bar.py
    already uses for session_date derivation), regardless of where this
    process happens to be running.

    Resolved exactly once per `refresh-all` invocation (see
    run_refresh_all below) and the same value is reused for every
    security's compute_refresh_range call -- never re-read per security.
    """
    return now().astimezone(NEW_YORK).date()


@dataclass(frozen=True)
class RefreshSecuritySelection:
    """The resolved, deterministically symbol-ordered set of securities a
    `refresh-all` invocation will actually plan for, plus which
    explicitly-requested symbols were excluded and why."""

    eligible: list[Security]
    excluded_inactive_symbols: list[str]


def select_securities_for_refresh(
    all_securities: Sequence[Security],
    *,
    requested_symbols: Sequence[str] | None,
    include_inactive: bool,
) -> RefreshSecuritySelection:
    """Pure: no I/O. `requested_symbols` is assumed already validated and
    deduplicated (see run_refresh_all) -- this function's own job is only
    to resolve those symbols against `all_securities` and decide
    eligibility, not to validate individual symbol strings.

    Raises ValueError naming every unknown requested symbol at once (not
    just the first) if `requested_symbols` contains one with no matching
    Security at all -- an explicit error, never a silent omission. An
    explicitly requested symbol that *does* exist but is inactive (and
    `include_inactive` is False) is never treated as unknown -- it is
    reported back via `excluded_inactive_symbols` instead, so the caller
    can tell the operator exactly why that one symbol was skipped rather
    than conflating it with "not registered at all".

    `eligible` is always sorted by symbol, regardless of the order
    `requested_symbols` was given in or the order `all_securities`
    arrived in -- the same deterministic order `list_securities` itself
    already returns, so the printed plan and the actual execution order
    always agree.
    """
    by_symbol = {security.symbol: security for security in all_securities}

    if requested_symbols is not None:
        unknown = [symbol for symbol in requested_symbols if symbol not in by_symbol]
        if unknown:
            raise ValueError(
                f"Unknown symbol(s) (not registered): {', '.join(unknown)} -- run "
                "register-security first"
            )
        candidates = [by_symbol[symbol] for symbol in requested_symbols]
    else:
        candidates = list(all_securities)

    eligible: list[Security] = []
    excluded_inactive_symbols: list[str] = []
    for security in candidates:
        if security.is_active or include_inactive:
            eligible.append(security)
        else:
            excluded_inactive_symbols.append(security.symbol)

    eligible.sort(key=lambda security: security.symbol)
    return RefreshSecuritySelection(
        eligible=eligible, excluded_inactive_symbols=excluded_inactive_symbols
    )


@dataclass(frozen=True)
class SecurityRefreshPlan:
    """One security's planned outcome. `decision` is exactly what
    compute_refresh_range returned -- never reinterpreted or narrowed
    here. Building this performs one read (get_latest_session_date) per
    security and no write of any kind."""

    security_id: int
    symbol: str
    decision: RefreshDecision


def build_refresh_plan(
    session: Session, securities: Sequence[Security], today: date
) -> list[SecurityRefreshPlan]:
    """The complete plan for every security in `securities`, in the exact
    order given -- callers (see select_securities_for_refresh) are
    responsible for that order already being deterministic. No ingestion,
    no Alpaca call, and no write happens here; this only reads each
    security's own latest stored session_date and asks the existing,
    already-approved refresh_policy.compute_refresh_range what to do
    about it. A latest stored date proves only that one bar exists on
    that date -- never completeness of anything before or after it (see
    refresh_policy.py's and get_latest_session_date's own docs)."""
    plans = []
    for security in securities:
        latest = get_latest_session_date(session, security.id)
        decision = compute_refresh_range(latest, today)
        plans.append(
            SecurityRefreshPlan(security_id=security.id, symbol=security.symbol, decision=decision)
        )
    return plans


def format_plan_line(plan: SecurityRefreshPlan) -> str:
    decision = plan.decision
    if isinstance(decision, RefreshRange):
        span_days = (decision.end - decision.start).days + 1
        return f"  {plan.symbol}: refresh {decision.start} to {decision.end} ({span_days} day(s))"
    if isinstance(decision, BackfillRequired):
        return f"  {plan.symbol}: BACKFILL REQUIRED -- {decision.reason}"
    # InconsistentLatestDate
    return f"  {plan.symbol}: INCONSISTENT DATE STATE -- {decision.reason}"


@dataclass(frozen=True)
class SecurityExecutionOutcome:
    """One security's actual execution outcome -- never built for a
    BackfillRequired/InconsistentLatestDate plan entry, which execute_
    refresh_plan below skips outright rather than attempting. Exactly one
    of `result`/`error` is set."""

    symbol: str
    result: IngestionResult | None
    error: str | None


def execute_refresh_plan(
    plans: Sequence[SecurityRefreshPlan], client: DailyBarSource, *, dry_run: bool
) -> list[SecurityExecutionOutcome]:
    """Processes only the `RefreshRange` entries of `plans`, sequentially,
    one security at a time -- no concurrency, no new worker pool. Each
    security gets its own, fresh session_scope(): a failure for one
    security rolls back only that security's own transaction (session_
    scope's own existing contract already guarantees this) and never
    prevents the next security in `plans` from being attempted. Reuses
    perform_ingestion unchanged -- no ingestion/validation/upsert logic
    is duplicated here.

    Never raises for an ordinary per-security failure -- every outcome,
    success or failure, is captured in the returned list instead. Only a
    narrow, explicit set of expected exception types is caught this way
    (the same ones run_ingest_history already distinguishes); anything
    else -- including KeyboardInterrupt, which is not a subclass of
    Exception and is therefore never caught by this except clause at
    all -- propagates straight out, so a genuine cancellation can never
    be mistaken for, or silently reported as, a successful or merely
    failed security.
    """
    outcomes: list[SecurityExecutionOutcome] = []
    for plan in plans:
        if not isinstance(plan.decision, RefreshRange):
            continue
        try:
            with session_scope() as session:
                result = perform_ingestion(
                    session,
                    client,
                    security_id=plan.security_id,
                    symbol=plan.symbol,
                    start=plan.decision.start,
                    end=plan.decision.end,
                    dry_run=dry_run,
                )
            outcomes.append(SecurityExecutionOutcome(symbol=plan.symbol, result=result, error=None))
        except (
            AlpacaAuthenticationError,
            AlpacaRequestError,
            DailyBarValidationError,
            ValueError,
            IntegrityError,
            DBAPIError,
        ) as exc:
            outcomes.append(SecurityExecutionOutcome(symbol=plan.symbol, result=None, error=str(exc)))
    return outcomes


# --- real wiring: settings, engine, HTTP client, argv ---


def run_database_preflight() -> None:
    settings = get_settings()
    assert_safe_database_target(
        host=settings.postgres_host, port=settings.postgres_port, database=settings.postgres_db
    )
    print(f"Target: {describe_database_target(engine.url)}")
    verify_database_connection(engine)


def run_register_security(args: argparse.Namespace) -> int:
    try:
        symbol = _validate_symbol(args.symbol)
        run_database_preflight()
    except (ValueError, RuntimeError) as exc:
        print(f"Refusing to proceed: {exc}", file=sys.stderr)
        return 1
    except DBAPIError:
        print(_DATABASE_UNREACHABLE_MESSAGE, file=sys.stderr)
        return 1

    with session_scope() as session:
        try:
            security, created = register_security(
                session, symbol=symbol, name=args.name, exchange=args.exchange
            )
        except SecurityConflictError as exc:
            print(f"Registration failed: {exc}", file=sys.stderr)
            return 1
        # Read these while the session is still open: `register_security`
        # may have committed, which expires attributes under this
        # sessionmaker's default `expire_on_commit=True` -- accessing them
        # after the session below closes (and the object detaches) would
        # raise DetachedInstanceError instead of transparently refreshing.
        registered_symbol = security.symbol
        registered_id = security.id

    if created:
        print(f"Registered {registered_symbol!r} (id={registered_id}).")
    else:
        print(f"{registered_symbol!r} is already registered (id={registered_id}); no changes made.")
    return 0


def run_ingest_history(args: argparse.Namespace) -> int:
    try:
        symbol = _validate_symbol(args.symbol)
        _validate_date_range(args.start, args.end)
        run_database_preflight()
    except (ValueError, RuntimeError) as exc:
        print(f"Refusing to proceed: {exc}", file=sys.stderr)
        return 1
    except DBAPIError:
        print(_DATABASE_UNREACHABLE_MESSAGE, file=sys.stderr)
        return 1

    # Short-lived preflight Session: resolves security_id and closes
    # before any Alpaca request is made. The ingestion Session below is
    # opened fresh afterward, so no database transaction is held open
    # while the HTTP request to Alpaca is in flight.
    try:
        with session_scope() as preflight_session:
            security_id = resolve_security_id(preflight_session, symbol)
    except ValueError as exc:
        print(f"Refusing to proceed: {exc}", file=sys.stderr)
        return 1
    except DBAPIError:
        print(_DATABASE_UNREACHABLE_MESSAGE, file=sys.stderr)
        return 1

    settings = get_settings()
    try:
        api_key_id, api_secret_key_value = require_alpaca_credentials(
            api_key_id=settings.alpaca_api_key_id,
            api_secret_key_value=(
                settings.alpaca_api_secret_key.get_secret_value()
                if settings.alpaca_api_secret_key
                else None
            ),
        )
    except ValueError as exc:
        print(f"Refusing to proceed: {exc}", file=sys.stderr)
        return 1

    try:
        with (
            AlpacaBarsClient(
                api_key_id=api_key_id,
                api_secret_key=api_secret_key_value,
                base_url=settings.alpaca_base_url,
            ) as client,
            session_scope() as session,
        ):
            result = perform_ingestion(
                session,
                client,
                security_id=security_id,
                symbol=symbol,
                start=args.start,
                end=args.end,
                dry_run=args.dry_run,
            )
    except AlpacaAuthenticationError as exc:
        print(f"Alpaca rejected credentials: {exc}", file=sys.stderr)
        return 1
    except AlpacaRequestError as exc:
        print(f"Alpaca request failed: {exc}", file=sys.stderr)
        return 1
    except DailyBarValidationError as exc:
        print(f"Invalid market data received from the provider: {exc}", file=sys.stderr)
        return 1
    except ValueError as exc:
        print(f"Refusing to proceed: {exc}", file=sys.stderr)
        return 1
    except IntegrityError as exc:
        print(f"Database write failed: {exc}", file=sys.stderr)
        return 1
    except DBAPIError:
        # Broader than IntegrityError above, so it must come after --
        # IntegrityError is itself a DBAPIError subclass, and the more
        # specific, more useful message must win for that case. This
        # catches everything else DB-connection-related (e.g. a lost
        # connection mid-ingestion), which IntegrityError does not.
        print(_DATABASE_UNREACHABLE_MESSAGE, file=sys.stderr)
        return 1

    print(format_result(result, dry_run=args.dry_run))
    return 0


def run_refresh_all(args: argparse.Namespace) -> int:
    """Computes and, for --dry-run/--execute, executes a bounded
    incremental refresh for already-registered securities -- reusing
    perform_ingestion/ingest_daily_bars unchanged, never a parallel
    implementation of ingestion itself. See the module-level "refresh-all"
    section above for every injectable piece this wires together.
    """
    mode = _resolve_refresh_mode(args)
    print(f"Mode: {_REFRESH_MODE_LABELS[mode]}")

    try:
        requested_symbols = (
            _deduplicate_preserving_order([_validate_symbol(s) for s in args.symbol])
            if args.symbol is not None
            else None
        )
        # Required before ANY database access, including --plan-only --
        # a read-only plan still reads the real target database, so the
        # same host/port/database-name safety checks apply unconditionally.
        run_database_preflight()
    except (ValueError, RuntimeError) as exc:
        print(f"Refusing to proceed: {exc}", file=sys.stderr)
        return 1
    except DBAPIError:
        print(_DATABASE_UNREACHABLE_MESSAGE, file=sys.stderr)
        return 1

    today = resolve_new_york_today()
    print(f"Today (America/New_York): {today}")

    try:
        with session_scope() as session:
            all_securities = list_securities(session)
            selection = select_securities_for_refresh(
                all_securities,
                requested_symbols=requested_symbols,
                include_inactive=args.include_inactive,
            )
            plans = build_refresh_plan(session, selection.eligible, today)
    except ValueError as exc:
        print(f"Refusing to proceed: {exc}", file=sys.stderr)
        return 1
    except DBAPIError:
        print(_DATABASE_UNREACHABLE_MESSAGE, file=sys.stderr)
        return 1

    if selection.excluded_inactive_symbols:
        print(
            "Excluded (inactive -- pass --include-inactive to include): "
            + ", ".join(selection.excluded_inactive_symbols)
        )

    if not plans:
        print(f"No eligible securities to refresh out of {len(all_securities)} registered.")
        return 0

    print("Plan:")
    for plan in plans:
        print(format_plan_line(plan))

    backfill_symbols = [p.symbol for p in plans if isinstance(p.decision, BackfillRequired)]
    inconsistent_symbols = [p.symbol for p in plans if isinstance(p.decision, InconsistentLatestDate)]
    refreshable_plans = [p for p in plans if isinstance(p.decision, RefreshRange)]

    failed_symbols: list[str] = []
    if mode == "plan-only":
        print(f"Plan-only -- {len(refreshable_plans)} security(ies) would be refreshed if executed.")
    elif refreshable_plans:
        settings = get_settings()
        try:
            api_key_id, api_secret_key_value = require_alpaca_credentials(
                api_key_id=settings.alpaca_api_key_id,
                api_secret_key_value=(
                    settings.alpaca_api_secret_key.get_secret_value()
                    if settings.alpaca_api_secret_key
                    else None
                ),
            )
        except ValueError as exc:
            print(f"Refusing to proceed: {exc}", file=sys.stderr)
            return 1

        dry_run = mode == "dry-run"
        try:
            with AlpacaBarsClient(
                api_key_id=api_key_id,
                api_secret_key=api_secret_key_value,
                base_url=settings.alpaca_base_url,
            ) as client:
                outcomes = execute_refresh_plan(refreshable_plans, client, dry_run=dry_run)
        except KeyboardInterrupt:
            print(
                "\nInterrupted -- stopping. Any security already committed above remains "
                "committed; no further security was attempted.",
                file=sys.stderr,
            )
            return 130

        print("Results:")
        for outcome in outcomes:
            if outcome.error is None:
                print(format_result(outcome.result, dry_run=dry_run))
            else:
                failed_symbols.append(outcome.symbol)
                print(f"  {outcome.symbol}: FAILED -- {outcome.error}", file=sys.stderr)
    else:
        print("No securities have a refreshable range to execute this run.")

    # "Refreshed successfully" only ever counts an actual --dry-run/
    # --execute attempt's own outcome, never a --plan-only count -- a
    # plan-only run never touched the provider or the database's write
    # path at all, so it has nothing to report here as "refreshed".
    refreshed_count = 0 if mode == "plan-only" else len(refreshable_plans) - len(failed_symbols)
    print("Summary:")
    print(f"  Refreshed successfully: {refreshed_count}")
    print(f"  Backfill required:      {len(backfill_symbols)}")
    print(f"  Inconsistent date:      {len(inconsistent_symbols)}")
    print(f"  Failed during execution: {len(failed_symbols)}")

    any_problem = bool(backfill_symbols) or bool(inconsistent_symbols) or bool(failed_symbols)
    return 1 if any_problem else 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="market_data_cli")
    subparsers = parser.add_subparsers(dest="command", required=True)

    register_parser = subparsers.add_parser(
        "register-security", help="Explicitly register a new security before ingesting its history."
    )
    register_parser.add_argument("--symbol", required=True)
    register_parser.add_argument("--name", required=True)
    register_parser.add_argument("--exchange", required=True)
    register_parser.set_defaults(handler=run_register_security)

    ingest_parser = subparsers.add_parser(
        "ingest-history",
        help="Fetch, validate, and persist a registered symbol's daily-bar history.",
    )
    ingest_parser.add_argument("--symbol", required=True)
    ingest_parser.add_argument("--start", required=True, type=date.fromisoformat)
    ingest_parser.add_argument("--end", required=True, type=date.fromisoformat)
    ingest_parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Run everything for real, then roll back instead of committing.",
    )
    ingest_parser.set_defaults(handler=run_ingest_history)

    refresh_parser = subparsers.add_parser(
        "refresh-all",
        help=(
            "Compute (and, for --dry-run/--execute, perform) a bounded incremental "
            "refresh for already-registered securities."
        ),
    )
    mode_group = refresh_parser.add_mutually_exclusive_group(required=True)
    mode_group.add_argument(
        "--plan-only",
        action="store_true",
        help="Show the computed per-security plan only -- no provider calls, no writes.",
    )
    mode_group.add_argument(
        "--dry-run",
        action="store_true",
        help="Run everything for real, then roll back every security's writes instead of committing.",
    )
    mode_group.add_argument(
        "--execute",
        action="store_true",
        help="Run for real; each security's successful ingestion is committed.",
    )
    refresh_parser.add_argument(
        "--symbol",
        action="append",
        help=(
            "Limit the refresh to one or more already-registered symbols (repeatable). "
            "Omit to refresh every eligible registered security."
        ),
    )
    refresh_parser.add_argument(
        "--include-inactive",
        action="store_true",
        help="Also include securities whose is_active flag is false (excluded by default).",
    )
    refresh_parser.set_defaults(handler=run_refresh_all)

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    return args.handler(args)


if __name__ == "__main__":
    raise SystemExit(main())
