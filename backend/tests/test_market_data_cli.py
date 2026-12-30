"""Tests for scripts/market_data_cli.py.

Every test here exercises the module's *injectable* functions directly
(register_security, perform_ingestion, resolve_security_id, the pure
validation/safety helpers) with the existing `db_session` fixture and a
plain in-process fake client -- never the `run_register_security`/
`run_ingest_history` wrappers, since those call `get_settings()` and use
the real module-level `app.database.engine` internally. Testing those
wrappers directly would risk touching the real development database,
which is exactly what this suite must not do.

`verify_database_connection`'s success path is tested against the real
`test_engine` fixture (already established in conftest.py as safe --
it's the dedicated, already-migrated test database), which is a genuine,
real connection, just never the development one. Its failure branches
(below, "database safety failure tests") are tested with a fake
Engine/Connection and a monkeypatched `inspect` -- no real connection of
any kind, so a wrong-database or missing-table condition can be
simulated without touching any real schema.

A second group of tests ("CLI entry-point wiring") exercises `main()`,
`run_register_security()`, and `run_ingest_history()` themselves -- the
three functions the rest of this file deliberately avoids calling
directly, because they are the only ones that reach `get_settings()`,
the real `app.database.engine`, and a real `AlpacaBarsClient`. Those
three dependencies are always monkeypatched out first. Where a test
isn't exercising the Alpaca client at all, its fake `Settings.
alpaca_base_url` is still set to `https://example.invalid` -- a domain
RFC 2606 reserves to never resolve -- so that if a future change ever
let a real `AlpacaBarsClient` slip through unpatched, the test would
fail fast and loudly on a DNS lookup rather than silently attempting a
real request.

Note on commit/rollback tests: `db_session` wraps everything -- including
any `session.commit()` this module calls -- in one outer transaction that
is always rolled back at teardown (see conftest.py). That proves the
*decision logic* (did the write/rollback happen, as observed within this
test's own transaction) is correct. It cannot and does not prove that a
real commit persists across an independent database connection -- that
is a separate claim this suite does not make.
"""

import contextlib
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from types import SimpleNamespace
from typing import Self

import pytest
from sqlalchemy.engine import URL
from sqlalchemy.exc import IntegrityError, OperationalError

import scripts.market_data_cli as cli
from app.market_data.daily_bar import DailyBarValidationError
from app.models import DailyPriceBar, Security
from app.providers.alpaca_client import (
    AlpacaAuthenticationError,
    AlpacaDailyBar,
    AlpacaRequestError,
)
from app.repositories.daily_price_bar_repository import get_daily_price_bars
from app.services.ingestion_service import IngestionResult
from scripts.market_data_cli import (
    SecurityConflictError,
    _validate_date_range,
    _validate_symbol,
    assert_safe_database_target,
    build_parser,
    describe_database_target,
    format_result,
    perform_ingestion,
    register_security,
    require_alpaca_credentials,
    resolve_security_id,
    select_securities_for_refresh,
    verify_database_connection,
)


def _alpaca_bar(session_date: date, **overrides: object) -> AlpacaDailyBar:
    """Duplicated from test_ingestion_service.py's helper of the same
    shape -- see that file's note on why this isn't yet shared."""
    defaults: dict = {
        "timestamp": datetime(
            session_date.year, session_date.month, session_date.day, 5, 0, 0, tzinfo=UTC
        ),
        "open": Decimal("100.0000"),
        "high": Decimal("105.0000"),
        "low": Decimal("99.0000"),
        "close": Decimal("102.0000"),
        "volume": 1_000_000,
    }
    defaults.update(overrides)
    return AlpacaDailyBar(**defaults)


class _FakeDailyBarSource:
    """Duplicated from test_ingestion_service.py's fake of the same shape,
    extended with a `closed` flag and context-manager protocol to match
    AlpacaBarsClient's own close()/__enter__/__exit__ contract."""

    def __init__(
        self, *, bars: list[AlpacaDailyBar] | None = None, error: Exception | None = None
    ) -> None:
        self._bars = bars if bars is not None else []
        self._error = error
        self.closed = False

    def __enter__(self) -> Self:
        return self

    def __exit__(self, *exc_info: object) -> None:
        self.closed = True

    def get_daily_bars(self, symbol: str, start: date, end: date) -> list[AlpacaDailyBar]:
        if self._error is not None:
            raise self._error
        return self._bars


class _FakeMultiSymbolDailyBarSource:
    """Like _FakeDailyBarSource above, but keyed per symbol -- refresh-all
    calls get_daily_bars for more than one symbol within a single run, so
    a fake that returns the same bars/error regardless of symbol (as
    _FakeDailyBarSource deliberately does, for its own single-symbol
    tests) can't model different securities getting different
    responses."""

    def __init__(
        self,
        *,
        bars_by_symbol: dict[str, list[AlpacaDailyBar]] | None = None,
        errors_by_symbol: dict[str, Exception] | None = None,
    ) -> None:
        self._bars_by_symbol = bars_by_symbol or {}
        self._errors_by_symbol = errors_by_symbol or {}
        self.closed = False
        self.requested_symbols: list[str] = []

    def __enter__(self) -> Self:
        return self

    def __exit__(self, *exc_info: object) -> None:
        self.closed = True

    def get_daily_bars(self, symbol: str, start: date, end: date) -> list[AlpacaDailyBar]:
        self.requested_symbols.append(symbol)
        if symbol in self._errors_by_symbol:
            raise self._errors_by_symbol[symbol]
        return self._bars_by_symbol.get(symbol, [])


def _seed_latest_bar(db_session, security_id: int, session_date: date) -> None:
    """Inserts one bar directly via the ORM, bypassing upsert_daily_price_
    bar entirely -- these tests only need a security to already have a
    known latest stored session_date, not to exercise the upsert path
    itself (already covered by test_daily_price_bar_repository.py)."""
    db_session.add(
        DailyPriceBar(
            security_id=security_id,
            session_date=session_date,
            open=Decimal(100),
            high=Decimal(105),
            low=Decimal(99),
            close=Decimal(102),
            volume=1_000_000,
            data_provider="alpaca",
            feed="iex",
        )
    )
    db_session.flush()


# --- argument parsing and date validation ---


def test_build_parser_parses_register_security_arguments() -> None:
    args = build_parser().parse_args(
        ["register-security", "--symbol", "AAPL", "--name", "Apple Inc.", "--exchange", "NASDAQ"]
    )
    assert args.command == "register-security"
    assert args.symbol == "AAPL"
    assert args.name == "Apple Inc."
    assert args.exchange == "NASDAQ"


def test_build_parser_parses_ingest_history_dates() -> None:
    args = build_parser().parse_args(
        ["ingest-history", "--symbol", "AAPL", "--start", "2026-01-01", "--end", "2026-01-31"]
    )
    assert args.start == date(2026, 1, 1)
    assert args.end == date(2026, 1, 31)
    assert args.dry_run is False


def test_build_parser_parses_dry_run_flag() -> None:
    args = build_parser().parse_args(
        [
            "ingest-history",
            "--symbol",
            "AAPL",
            "--start",
            "2026-01-01",
            "--end",
            "2026-01-31",
            "--dry-run",
        ]
    )
    assert args.dry_run is True


def test_build_parser_rejects_invalid_date_string() -> None:
    with pytest.raises(SystemExit):
        build_parser().parse_args(
            ["ingest-history", "--symbol", "AAPL", "--start", "not-a-date", "--end", "2026-01-31"]
        )


def test_build_parser_requires_a_command() -> None:
    with pytest.raises(SystemExit):
        build_parser().parse_args([])


def test_validate_symbol_strips_whitespace_without_changing_case() -> None:
    assert _validate_symbol("  AAPL  ") == "AAPL"
    assert _validate_symbol("aapl") == "aapl"  # never silently normalized


def test_validate_symbol_rejects_empty() -> None:
    with pytest.raises(ValueError, match="empty"):
        _validate_symbol("   ")


def test_validate_date_range_accepts_exactly_90_days() -> None:
    _validate_date_range(date(2026, 1, 1), date(2026, 3, 31))  # inclusive 90-day span


def test_validate_date_range_rejects_91_days() -> None:
    with pytest.raises(ValueError, match="90-day cap"):
        _validate_date_range(date(2026, 1, 1), date(2026, 4, 1))


def test_validate_date_range_rejects_reversed_range() -> None:
    with pytest.raises(ValueError, match="must not be after"):
        _validate_date_range(date(2026, 1, 31), date(2026, 1, 1))


def test_validate_date_range_accepts_single_day() -> None:
    _validate_date_range(date(2026, 1, 5), date(2026, 1, 5))


# --- database target safety ---


def test_assert_safe_database_target_accepts_expected_values() -> None:
    assert_safe_database_target(host="localhost", port=5432, database="marketpulse")
    assert_safe_database_target(host="127.0.0.1", port=5432, database="marketpulse")


def test_assert_safe_database_target_rejects_test_database() -> None:
    with pytest.raises(ValueError, match="marketpulse_test"):
        assert_safe_database_target(host="localhost", port=5432, database="marketpulse_test")


def test_assert_safe_database_target_rejects_unknown_database_name() -> None:
    with pytest.raises(ValueError, match="database"):
        assert_safe_database_target(host="localhost", port=5432, database="some_other_db")


def test_assert_safe_database_target_rejects_non_local_host() -> None:
    with pytest.raises(ValueError, match="host"):
        assert_safe_database_target(host="db.example.com", port=5432, database="marketpulse")


def test_assert_safe_database_target_rejects_unexpected_port() -> None:
    with pytest.raises(ValueError, match="port"):
        assert_safe_database_target(host="localhost", port=5433, database="marketpulse")


def test_describe_database_target_never_includes_credentials() -> None:
    url = URL.create(
        drivername="postgresql+psycopg",
        username="dummy_user",
        password="super-secret-password",
        host="localhost",
        port=5432,
        database="marketpulse",
    )

    description = describe_database_target(url)

    assert description == "host=localhost port=5432 database=marketpulse"
    assert "super-secret-password" not in description
    assert "dummy_user" not in description


def test_verify_database_connection_succeeds_against_migrated_test_database(test_engine) -> None:
    verify_database_connection(test_engine)  # must not raise


# --- security registration ---


def test_register_security_creates_new_security(db_session) -> None:
    security, created = register_security(
        db_session, symbol="AAPL", name="Apple Inc.", exchange="NASDAQ"
    )

    assert created is True
    assert security.symbol == "AAPL"
    assert security.id is not None


def test_register_security_duplicate_identical_metadata_is_a_noop(db_session) -> None:
    first, _ = register_security(db_session, symbol="AAPL", name="Apple Inc.", exchange="NASDAQ")

    second, created = register_security(
        db_session, symbol="AAPL", name="Apple Inc.", exchange="NASDAQ"
    )

    assert created is False
    assert second.id == first.id


def test_register_security_conflicting_metadata_raises_without_writing(db_session) -> None:
    register_security(db_session, symbol="AAPL", name="Apple Inc.", exchange="NASDAQ")

    with pytest.raises(SecurityConflictError, match="already registered"):
        register_security(db_session, symbol="AAPL", name="Apple Incorporated", exchange="NASDAQ")


def test_resolve_security_id_raises_for_unregistered_symbol(db_session) -> None:
    with pytest.raises(ValueError, match="No registered Security"):
        resolve_security_id(db_session, "ZZZZ")


def test_resolve_security_id_returns_id_for_registered_symbol(db_session) -> None:
    security, _ = register_security(db_session, symbol="AAPL", name="Apple Inc.", exchange="NASDAQ")

    assert resolve_security_id(db_session, "AAPL") == security.id


# --- ingestion ---


def test_perform_ingestion_persists_bars_and_commits(db_session) -> None:
    security, _ = register_security(db_session, symbol="AAPL", name="Apple Inc.", exchange="NASDAQ")
    fake = _FakeDailyBarSource(bars=[_alpaca_bar(date(2026, 1, 5))])

    result = perform_ingestion(
        db_session,
        fake,
        security_id=security.id,
        symbol="AAPL",
        start=date(2026, 1, 1),
        end=date(2026, 1, 31),
        dry_run=False,
    )

    assert result.bars_written == 1
    persisted = get_daily_price_bars(db_session, security.id, date(2026, 1, 1), date(2026, 1, 31))
    assert len(persisted) == 1


def test_perform_ingestion_repeated_call_is_idempotent(db_session) -> None:
    security, _ = register_security(db_session, symbol="AAPL", name="Apple Inc.", exchange="NASDAQ")
    fake = _FakeDailyBarSource(bars=[_alpaca_bar(date(2026, 1, 5))])
    kwargs = {
        "security_id": security.id,
        "symbol": "AAPL",
        "start": date(2026, 1, 1),
        "end": date(2026, 1, 31),
        "dry_run": False,
    }

    first = perform_ingestion(db_session, fake, **kwargs)
    second = perform_ingestion(db_session, fake, **kwargs)

    assert first.bars_written == 1
    assert second.bars_written == 0
    assert second.bars_unchanged == 1


def test_perform_ingestion_dry_run_rolls_back(db_session) -> None:
    security, _ = register_security(db_session, symbol="AAPL", name="Apple Inc.", exchange="NASDAQ")
    fake = _FakeDailyBarSource(bars=[_alpaca_bar(date(2026, 1, 5))])

    result = perform_ingestion(
        db_session,
        fake,
        security_id=security.id,
        symbol="AAPL",
        start=date(2026, 1, 1),
        end=date(2026, 1, 31),
        dry_run=True,
    )

    assert result.bars_written == 1  # genuinely ran and reported...
    persisted = get_daily_price_bars(db_session, security.id, date(2026, 1, 1), date(2026, 1, 31))
    assert persisted == []  # ...but rolled back, nothing actually there


def test_perform_ingestion_provider_failure_propagates(db_session) -> None:
    security, _ = register_security(db_session, symbol="AAPL", name="Apple Inc.", exchange="NASDAQ")
    fake = _FakeDailyBarSource(error=AlpacaRequestError("simulated failure"))

    with pytest.raises(AlpacaRequestError):
        perform_ingestion(
            db_session,
            fake,
            security_id=security.id,
            symbol="AAPL",
            start=date(2026, 1, 1),
            end=date(2026, 1, 31),
            dry_run=False,
        )

    assert get_daily_price_bars(db_session, security.id, date(2026, 1, 1), date(2026, 1, 31)) == []


def test_perform_ingestion_invalid_data_propagates_and_writes_nothing(db_session) -> None:
    security, _ = register_security(db_session, symbol="AAPL", name="Apple Inc.", exchange="NASDAQ")
    fake = _FakeDailyBarSource(bars=[_alpaca_bar(date(2026, 1, 5), open=Decimal("-1.0000"))])

    with pytest.raises(DailyBarValidationError):
        perform_ingestion(
            db_session,
            fake,
            security_id=security.id,
            symbol="AAPL",
            start=date(2026, 1, 1),
            end=date(2026, 1, 31),
            dry_run=False,
        )

    assert get_daily_price_bars(db_session, security.id, date(2026, 1, 1), date(2026, 1, 31)) == []


def test_client_closed_on_success_and_on_failure(db_session) -> None:
    security, _ = register_security(db_session, symbol="AAPL", name="Apple Inc.", exchange="NASDAQ")

    successful_fake = _FakeDailyBarSource(bars=[_alpaca_bar(date(2026, 1, 5))])
    with successful_fake as client:
        perform_ingestion(
            db_session,
            client,
            security_id=security.id,
            symbol="AAPL",
            start=date(2026, 1, 1),
            end=date(2026, 1, 31),
            dry_run=True,
        )
    assert successful_fake.closed is True

    failing_fake = _FakeDailyBarSource(error=AlpacaRequestError("simulated failure"))
    with pytest.raises(AlpacaRequestError), failing_fake as client:
        perform_ingestion(
            db_session,
            client,
            security_id=security.id,
            symbol="AAPL",
            start=date(2026, 1, 1),
            end=date(2026, 1, 31),
            dry_run=True,
        )
    assert failing_fake.closed is True


# --- credentials ---


def test_require_alpaca_credentials_returns_values_unchanged() -> None:
    key_id, secret = require_alpaca_credentials(
        api_key_id="dummy-key-id", api_secret_key_value="dummy-secret-value"
    )

    assert key_id == "dummy-key-id"
    assert secret == "dummy-secret-value"


@pytest.mark.parametrize(
    ("api_key_id", "api_secret_key_value"),
    [(None, "x"), ("x", None), (None, None), ("", "x"), ("x", "")],
)
def test_require_alpaca_credentials_rejects_missing_values(
    api_key_id, api_secret_key_value
) -> None:
    with pytest.raises(ValueError, match="not configured"):
        require_alpaca_credentials(api_key_id=api_key_id, api_secret_key_value=api_secret_key_value)


def test_require_alpaca_credentials_never_prints(capsys) -> None:
    require_alpaca_credentials(api_key_id="dummy-key-id", api_secret_key_value="dummy-secret-value")

    captured = capsys.readouterr()
    assert captured.out == ""
    assert captured.err == ""


# --- result formatting ---


def test_format_result_marks_dry_run_unmistakably() -> None:
    result = IngestionResult(
        symbol="AAPL",
        security_id=1,
        start=date(2026, 1, 1),
        end=date(2026, 1, 31),
        bars_fetched=5,
        bars_written=3,
        bars_unchanged=2,
    )

    dry_run_text = format_result(result, dry_run=True)
    real_text = format_result(result, dry_run=False)

    assert "DRY RUN" in dry_run_text
    assert "rolled back" in dry_run_text
    assert "DRY RUN" not in real_text
    assert "committed" in real_text


# --- database safety failure tests (no real connection of any kind) ---


class _FakeInspectorResult:
    def __init__(self, tables: set[str]) -> None:
        self._tables = tables

    def get_table_names(self) -> set[str]:
        return self._tables


class _FakeConnection:
    def __init__(self, *, current_database: str) -> None:
        self._current_database = current_database

    def __enter__(self) -> Self:
        return self

    def __exit__(self, *exc_info: object) -> None:
        return None

    def execute(self, _statement: object) -> SimpleNamespace:
        return SimpleNamespace(scalar_one=lambda: self._current_database)


class _FakeEngine:
    """A stand-in for a SQLAlchemy Engine that never opens a real socket --
    `connect()` returns a fake Connection reporting whatever
    `current_database` this test wants, and `inspect()` is monkeypatched
    separately to report whatever tables this test wants."""

    def __init__(self, *, url_database: str, current_database: str) -> None:
        self.url = SimpleNamespace(database=url_database)
        self._current_database = current_database

    def connect(self) -> _FakeConnection:
        return _FakeConnection(current_database=self._current_database)


def test_verify_database_connection_rejects_mismatched_database(monkeypatch) -> None:
    monkeypatch.setattr(
        cli, "inspect", lambda _connection: _FakeInspectorResult({"securities", "daily_price_bars"})
    )
    fake_engine = _FakeEngine(url_database="marketpulse", current_database="some_other_database")

    with pytest.raises(RuntimeError, match="Connected to database 'some_other_database'"):
        verify_database_connection(fake_engine)


def test_verify_database_connection_rejects_missing_tables(monkeypatch) -> None:
    monkeypatch.setattr(cli, "inspect", lambda _connection: _FakeInspectorResult(set()))
    fake_engine = _FakeEngine(url_database="marketpulse", current_database="marketpulse")

    with pytest.raises(RuntimeError, match="Missing table"):
        verify_database_connection(fake_engine)


def test_verify_database_connection_rejects_partially_missing_tables(monkeypatch) -> None:
    monkeypatch.setattr(cli, "inspect", lambda _connection: _FakeInspectorResult({"securities"}))
    fake_engine = _FakeEngine(url_database="marketpulse", current_database="marketpulse")

    with pytest.raises(RuntimeError, match=r"daily_price_bars"):
        verify_database_connection(fake_engine)


def test_verify_database_connection_propagates_connection_failures() -> None:
    class _FailingEngine:
        url = SimpleNamespace(database="marketpulse")

        def connect(self) -> None:
            raise RuntimeError("simulated connection failure")

    with pytest.raises(RuntimeError, match="simulated connection failure"):
        verify_database_connection(_FailingEngine())


def test_verify_database_connection_failures_occur_before_any_write(monkeypatch) -> None:
    """verify_database_connection is read-only by construction -- it has
    no INSERT/UPDATE/DELETE statement anywhere in it. This test exists to
    make that an explicit, checked claim rather than an implicit one: the
    fake connection below has no write-capable method at all, so if this
    function ever tried to write through it, the attempt itself would
    raise AttributeError before any real statement could be built.
    """

    class _ReadOnlyConnection:
        def __enter__(self) -> Self:
            return self

        def __exit__(self, *exc_info: object) -> None:
            return None

        def execute(self, _statement: object) -> SimpleNamespace:
            return SimpleNamespace(scalar_one=lambda: "marketpulse")

    class _ReadOnlyEngine:
        url = SimpleNamespace(database="marketpulse")

        def connect(self) -> _ReadOnlyConnection:
            return _ReadOnlyConnection()

    monkeypatch.setattr(
        cli, "inspect", lambda _connection: _FakeInspectorResult({"securities", "daily_price_bars"})
    )

    verify_database_connection(
        _ReadOnlyEngine()
    )  # succeeds -- and nothing above could have written anything


# --- CLI entry-point wiring ---


@contextlib.contextmanager
def _session_scope_using(session):
    """A fake `session_scope` that hands back an already-open Session
    (the real `db_session` fixture) instead of opening/closing one of its
    own -- lets the real `run_register_security`/`run_ingest_history`
    wiring run against the safe test database with zero changes to their
    own code."""
    yield session


def _fake_settings() -> SimpleNamespace:
    return SimpleNamespace(
        postgres_host="localhost",
        postgres_port=5432,
        postgres_db="marketpulse",
        alpaca_api_key_id="fake-key-id",
        alpaca_api_secret_key=SimpleNamespace(get_secret_value=lambda: "fake-secret-value"),
        # RFC 2606 reserves .invalid to never resolve -- if a real
        # AlpacaBarsClient ever slipped through unpatched in one of these
        # tests, it would fail fast on DNS resolution, not silently
        # succeed or hang.
        alpaca_base_url="https://example.invalid",
    )


def test_main_dispatches_register_security_to_its_handler(monkeypatch) -> None:
    received = {}

    def _fake_handler(args):
        received["args"] = args
        return 0

    monkeypatch.setattr(cli, "run_register_security", _fake_handler)

    exit_code = cli.main(
        ["register-security", "--symbol", "AAPL", "--name", "Apple Inc.", "--exchange", "NASDAQ"]
    )

    assert exit_code == 0
    assert received["args"].symbol == "AAPL"


def test_main_dispatches_ingest_history_to_its_handler(monkeypatch) -> None:
    received = {}

    def _fake_handler(args):
        received["args"] = args
        return 0

    monkeypatch.setattr(cli, "run_ingest_history", _fake_handler)

    exit_code = cli.main(
        ["ingest-history", "--symbol", "AAPL", "--start", "2026-01-01", "--end", "2026-01-31"]
    )

    assert exit_code == 0
    assert received["args"].symbol == "AAPL"


def test_run_register_security_successful_flow(monkeypatch, db_session, capsys) -> None:
    monkeypatch.setattr(cli, "run_database_preflight", lambda: None)
    monkeypatch.setattr(cli, "session_scope", lambda: _session_scope_using(db_session))

    args = cli.build_parser().parse_args(
        ["register-security", "--symbol", "AAPL", "--name", "Apple Inc.", "--exchange", "NASDAQ"]
    )
    exit_code = cli.run_register_security(args)

    assert exit_code == 0
    assert "Registered 'AAPL'" in capsys.readouterr().out
    assert resolve_security_id(db_session, "AAPL") is not None


def test_run_ingest_history_successful_flow(monkeypatch, db_session, capsys) -> None:
    security, _ = register_security(db_session, symbol="AAPL", name="Apple Inc.", exchange="NASDAQ")

    monkeypatch.setattr(cli, "run_database_preflight", lambda: None)
    monkeypatch.setattr(cli, "session_scope", lambda: _session_scope_using(db_session))
    monkeypatch.setattr(cli, "get_settings", _fake_settings)
    fake_client = _FakeDailyBarSource(bars=[_alpaca_bar(date(2026, 1, 5))])
    monkeypatch.setattr(cli, "AlpacaBarsClient", lambda **_kwargs: fake_client)

    args = cli.build_parser().parse_args(
        ["ingest-history", "--symbol", "AAPL", "--start", "2026-01-01", "--end", "2026-01-31"]
    )
    exit_code = cli.run_ingest_history(args)

    captured = capsys.readouterr()
    assert exit_code == 0
    assert "Ingestion complete and committed." in captured.out
    assert fake_client.closed is True
    persisted = get_daily_price_bars(db_session, security.id, date(2026, 1, 1), date(2026, 1, 31))
    assert len(persisted) == 1


def test_run_ingest_history_dry_run_through_actual_command_path(
    monkeypatch, db_session, capsys
) -> None:
    security, _ = register_security(db_session, symbol="AAPL", name="Apple Inc.", exchange="NASDAQ")

    monkeypatch.setattr(cli, "run_database_preflight", lambda: None)
    monkeypatch.setattr(cli, "session_scope", lambda: _session_scope_using(db_session))
    monkeypatch.setattr(cli, "get_settings", _fake_settings)
    fake_client = _FakeDailyBarSource(bars=[_alpaca_bar(date(2026, 1, 5))])
    monkeypatch.setattr(cli, "AlpacaBarsClient", lambda **_kwargs: fake_client)

    args = cli.build_parser().parse_args(
        [
            "ingest-history",
            "--symbol",
            "AAPL",
            "--start",
            "2026-01-01",
            "--end",
            "2026-01-31",
            "--dry-run",
        ]
    )
    exit_code = cli.run_ingest_history(args)

    captured = capsys.readouterr()
    assert exit_code == 0
    assert "DRY RUN" in captured.out
    assert get_daily_price_bars(db_session, security.id, date(2026, 1, 1), date(2026, 1, 31)) == []


def test_run_ingest_history_provider_failure_exits_nonzero_and_closes_client(
    monkeypatch, db_session, capsys
) -> None:
    register_security(db_session, symbol="AAPL", name="Apple Inc.", exchange="NASDAQ")

    monkeypatch.setattr(cli, "run_database_preflight", lambda: None)
    monkeypatch.setattr(cli, "session_scope", lambda: _session_scope_using(db_session))
    monkeypatch.setattr(cli, "get_settings", _fake_settings)
    fake_client = _FakeDailyBarSource(error=AlpacaRequestError("simulated failure"))
    monkeypatch.setattr(cli, "AlpacaBarsClient", lambda **_kwargs: fake_client)

    args = cli.build_parser().parse_args(
        ["ingest-history", "--symbol", "AAPL", "--start", "2026-01-01", "--end", "2026-01-31"]
    )
    exit_code = cli.run_ingest_history(args)

    captured = capsys.readouterr()
    assert exit_code == 1
    assert "Alpaca request failed" in captured.err
    assert fake_client.closed is True


def test_run_ingest_history_missing_security_exits_nonzero_without_touching_client(
    monkeypatch, db_session, capsys
) -> None:
    monkeypatch.setattr(cli, "run_database_preflight", lambda: None)
    monkeypatch.setattr(cli, "session_scope", lambda: _session_scope_using(db_session))

    def _forbidden_client(**_kwargs):
        raise AssertionError(
            "AlpacaBarsClient must not be constructed when no security is registered"
        )

    monkeypatch.setattr(cli, "AlpacaBarsClient", _forbidden_client)

    args = cli.build_parser().parse_args(
        ["ingest-history", "--symbol", "ZZZZ", "--start", "2026-01-01", "--end", "2026-01-31"]
    )
    exit_code = cli.run_ingest_history(args)

    captured = capsys.readouterr()
    assert exit_code == 1
    assert "No registered Security" in captured.err


def test_run_ingest_history_stops_before_any_session_work_if_preflight_fails(
    monkeypatch, capsys
) -> None:
    def _unsafe_preflight():
        raise ValueError("simulated unsafe database target")

    def _forbidden_session_scope():
        raise AssertionError("session_scope must not be called when the database preflight fails")

    monkeypatch.setattr(cli, "run_database_preflight", _unsafe_preflight)
    monkeypatch.setattr(cli, "session_scope", _forbidden_session_scope)

    args = cli.build_parser().parse_args(
        ["ingest-history", "--symbol", "AAPL", "--start", "2026-01-01", "--end", "2026-01-31"]
    )
    exit_code = cli.run_ingest_history(args)

    captured = capsys.readouterr()
    assert exit_code == 1
    assert "Refusing to proceed: simulated unsafe database target" in captured.err


def test_run_register_security_stops_before_any_session_work_if_preflight_fails(
    monkeypatch, capsys
) -> None:
    def _unsafe_preflight():
        raise ValueError("simulated unsafe database target")

    def _forbidden_session_scope():
        raise AssertionError("session_scope must not be called when the database preflight fails")

    monkeypatch.setattr(cli, "run_database_preflight", _unsafe_preflight)
    monkeypatch.setattr(cli, "session_scope", _forbidden_session_scope)

    args = cli.build_parser().parse_args(
        ["register-security", "--symbol", "AAPL", "--name", "Apple Inc.", "--exchange", "NASDAQ"]
    )
    exit_code = cli.run_register_security(args)

    captured = capsys.readouterr()
    assert exit_code == 1
    assert "Refusing to proceed: simulated unsafe database target" in captured.err


# --- database connection failures (OperationalError/DBAPIError) ---


def _simulated_connection_failure() -> OperationalError:
    """A real sqlalchemy.exc.OperationalError, shaped like what a refused
    connection actually raises -- never a real connection attempt."""
    return OperationalError(
        "SELECT 1", {}, Exception("simulated: could not connect to server")
    )


def test_run_register_security_reports_database_unreachable_without_raw_traceback(
    monkeypatch, capsys
) -> None:
    def _unreachable_preflight():
        raise _simulated_connection_failure()

    def _forbidden_session_scope():
        raise AssertionError("session_scope must not be called when the database is unreachable")

    monkeypatch.setattr(cli, "run_database_preflight", _unreachable_preflight)
    monkeypatch.setattr(cli, "session_scope", _forbidden_session_scope)

    args = cli.build_parser().parse_args(
        ["register-security", "--symbol", "AAPL", "--name", "Apple Inc.", "--exchange", "NASDAQ"]
    )
    exit_code = cli.run_register_security(args)

    captured = capsys.readouterr()
    assert exit_code == 1
    assert "could not reach the database" in captured.err
    # The real driver/statement text must never surface verbatim.
    assert "simulated: could not connect" not in captured.err
    assert "SELECT 1" not in captured.err


def test_run_ingest_history_reports_database_unreachable_during_preflight(
    monkeypatch, capsys
) -> None:
    def _unreachable_preflight():
        raise _simulated_connection_failure()

    def _forbidden_session_scope():
        raise AssertionError("session_scope must not be called when the database is unreachable")

    def _forbidden_client(**_kwargs):
        raise AssertionError("AlpacaBarsClient must not be constructed when the database preflight fails")

    monkeypatch.setattr(cli, "run_database_preflight", _unreachable_preflight)
    monkeypatch.setattr(cli, "session_scope", _forbidden_session_scope)
    monkeypatch.setattr(cli, "AlpacaBarsClient", _forbidden_client)

    args = cli.build_parser().parse_args(
        ["ingest-history", "--symbol", "AAPL", "--start", "2026-01-01", "--end", "2026-01-31"]
    )
    exit_code = cli.run_ingest_history(args)

    captured = capsys.readouterr()
    assert exit_code == 1
    assert "could not reach the database" in captured.err
    assert "simulated: could not connect" not in captured.err


def test_run_ingest_history_reports_database_unreachable_during_security_resolution(
    monkeypatch, db_session, capsys
) -> None:
    def _unreachable_resolve(_session, _symbol):
        raise _simulated_connection_failure()

    def _forbidden_client(**_kwargs):
        raise AssertionError(
            "AlpacaBarsClient must not be constructed when security resolution fails"
        )

    monkeypatch.setattr(cli, "run_database_preflight", lambda: None)
    monkeypatch.setattr(cli, "session_scope", lambda: _session_scope_using(db_session))
    monkeypatch.setattr(cli, "resolve_security_id", _unreachable_resolve)
    monkeypatch.setattr(cli, "AlpacaBarsClient", _forbidden_client)

    args = cli.build_parser().parse_args(
        ["ingest-history", "--symbol", "AAPL", "--start", "2026-01-01", "--end", "2026-01-31"]
    )
    exit_code = cli.run_ingest_history(args)

    captured = capsys.readouterr()
    assert exit_code == 1
    assert "could not reach the database" in captured.err
    assert "simulated: could not connect" not in captured.err


def test_run_ingest_history_reports_database_unreachable_during_ingestion_execution(
    monkeypatch, db_session, capsys
) -> None:
    """A connection lost mid-perform_ingestion (after both preflight
    checks already passed) must still produce the safe, credential-free
    message -- not a raw traceback with the driver/SQL text in it."""
    register_security(db_session, symbol="AAPL", name="Apple Inc.", exchange="NASDAQ")

    def _unreachable_perform_ingestion(*_args, **_kwargs):
        raise _simulated_connection_failure()

    monkeypatch.setattr(cli, "run_database_preflight", lambda: None)
    monkeypatch.setattr(cli, "session_scope", lambda: _session_scope_using(db_session))
    monkeypatch.setattr(cli, "get_settings", _fake_settings)
    fake_client = _FakeDailyBarSource(bars=[_alpaca_bar(date(2026, 1, 5))])
    monkeypatch.setattr(cli, "AlpacaBarsClient", lambda **_kwargs: fake_client)
    monkeypatch.setattr(cli, "perform_ingestion", _unreachable_perform_ingestion)

    args = cli.build_parser().parse_args(
        ["ingest-history", "--symbol", "AAPL", "--start", "2026-01-01", "--end", "2026-01-31"]
    )
    exit_code = cli.run_ingest_history(args)

    captured = capsys.readouterr()
    assert exit_code == 1
    assert "could not reach the database" in captured.err
    assert "simulated: could not connect" not in captured.err
    assert "SELECT 1" not in captured.err


def test_run_ingest_history_integrity_error_during_ingestion_still_reported_specifically(
    monkeypatch, db_session, capsys
) -> None:
    """The new, broader DBAPIError handler must not swallow the existing,
    more specific IntegrityError message -- IntegrityError is itself a
    DBAPIError subclass, so clause ordering is what makes this work."""
    register_security(db_session, symbol="AAPL", name="Apple Inc.", exchange="NASDAQ")

    def _failing_perform_ingestion(*_args, **_kwargs):
        raise IntegrityError("simulated constraint violation", {}, Exception("simulated"))

    monkeypatch.setattr(cli, "run_database_preflight", lambda: None)
    monkeypatch.setattr(cli, "session_scope", lambda: _session_scope_using(db_session))
    monkeypatch.setattr(cli, "get_settings", _fake_settings)
    fake_client = _FakeDailyBarSource(bars=[_alpaca_bar(date(2026, 1, 5))])
    monkeypatch.setattr(cli, "AlpacaBarsClient", lambda **_kwargs: fake_client)
    monkeypatch.setattr(cli, "perform_ingestion", _failing_perform_ingestion)

    args = cli.build_parser().parse_args(
        ["ingest-history", "--symbol", "AAPL", "--start", "2026-01-01", "--end", "2026-01-31"]
    )
    exit_code = cli.run_ingest_history(args)

    captured = capsys.readouterr()
    assert exit_code == 1
    assert "Database write failed" in captured.err
    assert "could not reach the database" not in captured.err


def test_existing_value_error_preflight_failure_message_still_reported_verbatim(
    monkeypatch, capsys
) -> None:
    """Confirms the DBAPIError branch is additive -- the pre-existing,
    already-safe ValueError/RuntimeError handling for our own controlled
    messages (e.g. an unsafe database target) is unchanged."""

    def _unsafe_preflight():
        raise ValueError("simulated unsafe database target")

    monkeypatch.setattr(cli, "run_database_preflight", _unsafe_preflight)

    args = cli.build_parser().parse_args(
        ["register-security", "--symbol", "AAPL", "--name", "Apple Inc.", "--exchange", "NASDAQ"]
    )
    exit_code = cli.run_register_security(args)

    captured = capsys.readouterr()
    assert exit_code == 1
    assert "Refusing to proceed: simulated unsafe database target" in captured.err


# --- refresh-all ---

# January, not June: `_alpaca_bar`'s fixed 05:00 UTC timestamp only lands
# exactly on New York midnight during EST (UTC-5) -- during EDT (UTC-4,
# roughly March-November) it would land at 01:00 local time instead,
# which transform_daily_bar correctly rejects as not a daily-bar-shaped
# timestamp. Picking a plain winter date here sidesteps that entirely,
# consistent with every other existing _alpaca_bar(date(2026, 1, ...))
# call elsewhere in this file.
_REFRESH_TODAY = date(2026, 1, 20)
_REFRESH_YESTERDAY = _REFRESH_TODAY - timedelta(days=1)


def _patch_refresh_today(monkeypatch, today: date = _REFRESH_TODAY) -> None:
    monkeypatch.setattr(cli, "resolve_new_york_today", lambda: today)


def _run_refresh_all(argv: list[str]) -> int:
    args = cli.build_parser().parse_args(["refresh-all", *argv])
    return cli.run_refresh_all(args)


# --- resolve_new_york_today: pure clock-resolution behavior ---


def test_resolve_new_york_today_never_reads_the_real_clock_by_default_signature() -> None:
    # The injectable `now` parameter is what makes the rest of these
    # clock tests possible -- confirmed here only by signature/behavior,
    # not by patching datetime.now (an immutable C type that cannot be
    # monkeypatched directly).
    fixed = datetime(2026, 6, 18, 12, 0, 0, tzinfo=UTC)
    assert cli.resolve_new_york_today(now=lambda: fixed) == date(2026, 6, 18)


def test_resolve_new_york_today_converts_across_the_new_york_midnight_boundary() -> None:
    # 03:30 UTC is still 23:30 the *previous* day in New York (UTC-4 in
    # June, during EDT) -- a naive ".date()" on the raw UTC instant would
    # incorrectly report the next calendar day.
    just_after_utc_midnight = datetime(2026, 6, 18, 3, 30, 0, tzinfo=UTC)
    assert cli.resolve_new_york_today(now=lambda: just_after_utc_midnight) == date(2026, 6, 17)


def test_resolve_new_york_today_handles_a_dst_transition_date_correctly() -> None:
    # 2026-03-08 is the US spring-forward DST transition date; a fixed
    # instant comfortably after the transition must still resolve to the
    # correct New York calendar date, not drift by the DST offset change.
    after_transition = datetime(2026, 3, 8, 18, 0, 0, tzinfo=UTC)
    assert cli.resolve_new_york_today(now=lambda: after_transition) == date(2026, 3, 8)


def test_resolve_new_york_today_default_now_is_actually_utc_aware() -> None:
    # Confirms the default `now` callable itself produces a tz-aware UTC
    # datetime (required for .astimezone(NEW_YORK) to behave correctly) --
    # without ever asserting on its specific value, which would make this
    # test depend on the real current date.
    result = cli._utc_now()
    assert result.tzinfo is not None


# --- select_securities_for_refresh: pure selection logic ---


def _security(symbol: str, *, is_active: bool = True) -> Security:
    return Security(symbol=symbol, name=f"{symbol} Inc.", exchange="TEST", is_active=is_active)


def test_select_securities_defaults_to_every_active_security_sorted_by_symbol() -> None:
    securities = [_security("ZZZZ"), _security("AAPL"), _security("MSFT")]

    selection = select_securities_for_refresh(
        securities, requested_symbols=None, include_inactive=False
    )

    assert [s.symbol for s in selection.eligible] == ["AAPL", "MSFT", "ZZZZ"]
    assert selection.excluded_inactive_symbols == []


def test_select_securities_excludes_inactive_by_default() -> None:
    securities = [_security("AAPL"), _security("MSFT", is_active=False)]

    selection = select_securities_for_refresh(
        securities, requested_symbols=None, include_inactive=False
    )

    assert [s.symbol for s in selection.eligible] == ["AAPL"]
    assert selection.excluded_inactive_symbols == ["MSFT"]


def test_select_securities_include_inactive_overrides_the_default() -> None:
    securities = [_security("AAPL"), _security("MSFT", is_active=False)]

    selection = select_securities_for_refresh(
        securities, requested_symbols=None, include_inactive=True
    )

    assert {s.symbol for s in selection.eligible} == {"AAPL", "MSFT"}
    assert selection.excluded_inactive_symbols == []


def test_select_securities_requested_subset_is_resolved_and_sorted() -> None:
    securities = [_security("AAPL"), _security("MSFT"), _security("ZZZZ")]

    selection = select_securities_for_refresh(
        securities, requested_symbols=["ZZZZ", "AAPL"], include_inactive=False
    )

    assert [s.symbol for s in selection.eligible] == ["AAPL", "ZZZZ"]


def test_select_securities_unknown_requested_symbol_raises_naming_it() -> None:
    securities = [_security("AAPL")]

    with pytest.raises(ValueError, match="ZZZZ"):
        select_securities_for_refresh(
            securities, requested_symbols=["AAPL", "ZZZZ"], include_inactive=False
        )


def test_select_securities_every_unknown_symbol_is_named_at_once() -> None:
    securities: list[Security] = []

    with pytest.raises(ValueError) as excinfo:
        select_securities_for_refresh(
            securities, requested_symbols=["ZZZZ", "QQQQ"], include_inactive=False
        )

    assert "ZZZZ" in str(excinfo.value)
    assert "QQQQ" in str(excinfo.value)


def test_select_securities_explicitly_requested_inactive_symbol_is_excluded_not_unknown() -> None:
    securities = [_security("AAPL"), _security("MSFT", is_active=False)]

    selection = select_securities_for_refresh(
        securities, requested_symbols=["AAPL", "MSFT"], include_inactive=False
    )

    assert [s.symbol for s in selection.eligible] == ["AAPL"]
    assert selection.excluded_inactive_symbols == ["MSFT"]


def test_select_securities_explicit_inactive_symbol_with_include_inactive_is_eligible() -> None:
    securities = [_security("MSFT", is_active=False)]

    selection = select_securities_for_refresh(
        securities, requested_symbols=["MSFT"], include_inactive=True
    )

    assert [s.symbol for s in selection.eligible] == ["MSFT"]
    assert selection.excluded_inactive_symbols == []


def test_select_securities_empty_registry_returns_empty_selection() -> None:
    selection = select_securities_for_refresh([], requested_symbols=None, include_inactive=False)

    assert selection.eligible == []
    assert selection.excluded_inactive_symbols == []


# --- refresh-all: argument parsing / mode contract ---


def test_refresh_all_requires_exactly_one_mode() -> None:
    with pytest.raises(SystemExit):
        build_parser().parse_args(["refresh-all"])


def test_refresh_all_rejects_conflicting_modes() -> None:
    with pytest.raises(SystemExit):
        build_parser().parse_args(["refresh-all", "--plan-only", "--dry-run"])

    with pytest.raises(SystemExit):
        build_parser().parse_args(["refresh-all", "--dry-run", "--execute"])


def test_refresh_all_parses_repeated_symbol_and_include_inactive() -> None:
    args = build_parser().parse_args(
        ["refresh-all", "--plan-only", "--symbol", "AAPL", "--symbol", "MSFT", "--include-inactive"]
    )

    assert args.symbol == ["AAPL", "MSFT"]
    assert args.include_inactive is True


# --- refresh-all: plan-only mode ---


def test_refresh_all_plan_only_runs_preflight(monkeypatch, capsys) -> None:
    def _unsafe_preflight():
        raise ValueError("simulated unsafe database target")

    monkeypatch.setattr(cli, "run_database_preflight", _unsafe_preflight)

    exit_code = _run_refresh_all(["--plan-only"])

    captured = capsys.readouterr()
    assert exit_code == 1
    assert "Refusing to proceed: simulated unsafe database target" in captured.err


def test_refresh_all_plan_only_makes_no_provider_call_and_needs_no_credentials(
    monkeypatch, db_session, capsys
) -> None:
    aapl, _ = register_security(db_session, symbol="AAPL", name="Apple Inc.", exchange="NASDAQ")

    def _forbidden_client(**_kwargs):
        raise AssertionError("AlpacaBarsClient must not be constructed in --plan-only mode")

    settings_without_credentials = SimpleNamespace(
        postgres_host="localhost",
        postgres_port=5432,
        postgres_db="marketpulse",
        alpaca_api_key_id=None,
        alpaca_api_secret_key=None,
        alpaca_base_url="https://example.invalid",
    )

    monkeypatch.setattr(cli, "run_database_preflight", lambda: None)
    monkeypatch.setattr(cli, "session_scope", lambda: _session_scope_using(db_session))
    monkeypatch.setattr(cli, "get_settings", lambda: settings_without_credentials)
    monkeypatch.setattr(cli, "AlpacaBarsClient", _forbidden_client)
    _patch_refresh_today(monkeypatch)

    exit_code = _run_refresh_all(["--plan-only"])

    captured = capsys.readouterr()
    assert exit_code == 0
    assert "PLAN-ONLY" in captured.out
    assert "AAPL: refresh" in captured.out
    assert get_daily_price_bars(db_session, aapl.id, date(2000, 1, 1), date(2100, 1, 1)) == []


def test_refresh_all_plan_only_reports_backfill_and_inconsistent_with_nonzero_exit(
    monkeypatch, db_session, capsys
) -> None:
    old = register_security(db_session, symbol="OLD", name="Old Inc.", exchange="NASDAQ")[0]
    weird = register_security(db_session, symbol="WEIRD", name="Weird Inc.", exchange="NASDAQ")[0]
    _seed_latest_bar(db_session, old.id, _REFRESH_TODAY - timedelta(days=1000))
    _seed_latest_bar(db_session, weird.id, _REFRESH_TODAY + timedelta(days=5))

    monkeypatch.setattr(cli, "run_database_preflight", lambda: None)
    monkeypatch.setattr(cli, "session_scope", lambda: _session_scope_using(db_session))
    _patch_refresh_today(monkeypatch)

    exit_code = _run_refresh_all(["--plan-only"])

    captured = capsys.readouterr()
    assert exit_code == 1
    assert "OLD: BACKFILL REQUIRED" in captured.out
    assert "WEIRD: INCONSISTENT DATE STATE" in captured.out
    assert "Backfill required:      1" in captured.out
    assert "Inconsistent date:      1" in captured.out


def test_refresh_all_plan_only_empty_registry_is_reported_and_exits_zero(
    monkeypatch, db_session, capsys
) -> None:
    monkeypatch.setattr(cli, "run_database_preflight", lambda: None)
    monkeypatch.setattr(cli, "session_scope", lambda: _session_scope_using(db_session))
    _patch_refresh_today(monkeypatch)

    exit_code = _run_refresh_all(["--plan-only"])

    captured = capsys.readouterr()
    assert exit_code == 0
    assert "No eligible securities to refresh out of 0 registered." in captured.out


def test_refresh_all_plan_only_unknown_symbol_is_refused(monkeypatch, db_session, capsys) -> None:
    register_security(db_session, symbol="AAPL", name="Apple Inc.", exchange="NASDAQ")

    monkeypatch.setattr(cli, "run_database_preflight", lambda: None)
    monkeypatch.setattr(cli, "session_scope", lambda: _session_scope_using(db_session))
    _patch_refresh_today(monkeypatch)

    exit_code = _run_refresh_all(["--plan-only", "--symbol", "ZZZZ"])

    captured = capsys.readouterr()
    assert exit_code == 1
    assert "Unknown symbol(s)" in captured.err
    assert "ZZZZ" in captured.err


def test_refresh_all_plan_only_deterministic_symbol_ordering(monkeypatch, db_session, capsys) -> None:
    register_security(db_session, symbol="ZZZZ", name="Zzzz Inc.", exchange="NASDAQ")
    register_security(db_session, symbol="AAPL", name="Apple Inc.", exchange="NASDAQ")
    register_security(db_session, symbol="MSFT", name="Microsoft Inc.", exchange="NASDAQ")

    monkeypatch.setattr(cli, "run_database_preflight", lambda: None)
    monkeypatch.setattr(cli, "session_scope", lambda: _session_scope_using(db_session))
    _patch_refresh_today(monkeypatch)

    exit_code = _run_refresh_all(["--plan-only"])

    captured = capsys.readouterr()
    assert exit_code == 0
    plan_lines = [line for line in captured.out.splitlines() if ": refresh" in line]
    assert [line.strip().split(":")[0] for line in plan_lines] == ["AAPL", "MSFT", "ZZZZ"]


def test_refresh_all_plan_only_inactive_security_excluded_and_reported(
    monkeypatch, db_session, capsys
) -> None:
    security, _ = register_security(db_session, symbol="MSFT", name="Microsoft Inc.", exchange="NASDAQ")
    security.is_active = False
    db_session.flush()

    monkeypatch.setattr(cli, "run_database_preflight", lambda: None)
    monkeypatch.setattr(cli, "session_scope", lambda: _session_scope_using(db_session))
    _patch_refresh_today(monkeypatch)

    exit_code = _run_refresh_all(["--plan-only"])

    captured = capsys.readouterr()
    assert exit_code == 0
    assert "Excluded (inactive" in captured.out
    assert "MSFT" in captured.out
    assert "MSFT: refresh" not in captured.out


def test_refresh_all_plan_only_explicit_inactive_symbol_excluded_not_unknown(
    monkeypatch, db_session, capsys
) -> None:
    security, _ = register_security(db_session, symbol="MSFT", name="Microsoft Inc.", exchange="NASDAQ")
    security.is_active = False
    db_session.flush()

    monkeypatch.setattr(cli, "run_database_preflight", lambda: None)
    monkeypatch.setattr(cli, "session_scope", lambda: _session_scope_using(db_session))
    _patch_refresh_today(monkeypatch)

    exit_code = _run_refresh_all(["--plan-only", "--symbol", "MSFT"])

    captured = capsys.readouterr()
    assert exit_code == 0
    assert "Unknown symbol" not in captured.err
    assert "Excluded (inactive" in captured.out
    assert "MSFT" in captured.out


def test_refresh_all_plan_only_include_inactive_includes_it_in_the_plan(
    monkeypatch, db_session, capsys
) -> None:
    security, _ = register_security(db_session, symbol="MSFT", name="Microsoft Inc.", exchange="NASDAQ")
    security.is_active = False
    db_session.flush()

    monkeypatch.setattr(cli, "run_database_preflight", lambda: None)
    monkeypatch.setattr(cli, "session_scope", lambda: _session_scope_using(db_session))
    _patch_refresh_today(monkeypatch)

    exit_code = _run_refresh_all(["--plan-only", "--include-inactive"])

    captured = capsys.readouterr()
    assert exit_code == 0
    assert "MSFT: refresh" in captured.out


def test_refresh_all_plan_only_no_history_uses_initial_lookback(
    monkeypatch, db_session, capsys
) -> None:
    register_security(db_session, symbol="AAPL", name="Apple Inc.", exchange="NASDAQ")

    monkeypatch.setattr(cli, "run_database_preflight", lambda: None)
    monkeypatch.setattr(cli, "session_scope", lambda: _session_scope_using(db_session))
    _patch_refresh_today(monkeypatch)

    exit_code = _run_refresh_all(["--plan-only"])

    captured = capsys.readouterr()
    assert exit_code == 0
    expected_start = _REFRESH_YESTERDAY - timedelta(days=29)
    assert f"AAPL: refresh {expected_start} to {_REFRESH_YESTERDAY}" in captured.out


def test_refresh_all_plan_only_recent_observation_uses_overlap_window(
    monkeypatch, db_session, capsys
) -> None:
    security, _ = register_security(db_session, symbol="AAPL", name="Apple Inc.", exchange="NASDAQ")
    latest = _REFRESH_TODAY - timedelta(days=4)
    _seed_latest_bar(db_session, security.id, latest)

    monkeypatch.setattr(cli, "run_database_preflight", lambda: None)
    monkeypatch.setattr(cli, "session_scope", lambda: _session_scope_using(db_session))
    _patch_refresh_today(monkeypatch)

    exit_code = _run_refresh_all(["--plan-only"])

    captured = capsys.readouterr()
    assert exit_code == 0
    expected_start = latest - timedelta(days=6)
    assert f"AAPL: refresh {expected_start} to {_REFRESH_YESTERDAY}" in captured.out


def test_refresh_all_plan_only_database_unreachable_during_planning_read(
    monkeypatch, capsys
) -> None:
    monkeypatch.setattr(cli, "run_database_preflight", lambda: None)

    def _unreachable_session_scope():
        raise _simulated_connection_failure()

    monkeypatch.setattr(cli, "session_scope", _unreachable_session_scope)
    _patch_refresh_today(monkeypatch)

    exit_code = _run_refresh_all(["--plan-only"])

    captured = capsys.readouterr()
    assert exit_code == 1
    assert "could not reach the database" in captured.err
    assert "simulated: could not connect" not in captured.err


# --- refresh-all: dry-run and execute modes ---


def test_refresh_all_dry_run_rolls_back_every_security(monkeypatch, db_session, capsys) -> None:
    aapl, _ = register_security(db_session, symbol="AAPL", name="Apple Inc.", exchange="NASDAQ")
    msft, _ = register_security(db_session, symbol="MSFT", name="Microsoft Inc.", exchange="NASDAQ")

    fake_client = _FakeMultiSymbolDailyBarSource(
        bars_by_symbol={
            "AAPL": [_alpaca_bar(_REFRESH_YESTERDAY)],
            "MSFT": [_alpaca_bar(_REFRESH_YESTERDAY)],
        }
    )
    monkeypatch.setattr(cli, "run_database_preflight", lambda: None)
    monkeypatch.setattr(cli, "session_scope", lambda: _session_scope_using(db_session))
    monkeypatch.setattr(cli, "get_settings", _fake_settings)
    monkeypatch.setattr(cli, "AlpacaBarsClient", lambda **_kwargs: fake_client)
    _patch_refresh_today(monkeypatch)

    exit_code = _run_refresh_all(["--dry-run"])

    captured = capsys.readouterr()
    assert exit_code == 0
    assert "DRY-RUN" in captured.out
    assert "DRY RUN" in captured.out
    assert fake_client.closed is True
    assert get_daily_price_bars(db_session, aapl.id, date(2000, 1, 1), date(2100, 1, 1)) == []
    assert get_daily_price_bars(db_session, msft.id, date(2000, 1, 1), date(2100, 1, 1)) == []


def test_refresh_all_execute_commits_real_fake_provider_data(monkeypatch, db_session, capsys) -> None:
    aapl, _ = register_security(db_session, symbol="AAPL", name="Apple Inc.", exchange="NASDAQ")

    fake_client = _FakeMultiSymbolDailyBarSource(
        bars_by_symbol={"AAPL": [_alpaca_bar(_REFRESH_YESTERDAY)]}
    )
    monkeypatch.setattr(cli, "run_database_preflight", lambda: None)
    monkeypatch.setattr(cli, "session_scope", lambda: _session_scope_using(db_session))
    monkeypatch.setattr(cli, "get_settings", _fake_settings)
    monkeypatch.setattr(cli, "AlpacaBarsClient", lambda **_kwargs: fake_client)
    _patch_refresh_today(monkeypatch)

    exit_code = _run_refresh_all(["--execute"])

    captured = capsys.readouterr()
    assert exit_code == 0
    assert "EXECUTE" in captured.out
    assert "Ingestion complete and committed." in captured.out
    assert "Refreshed successfully: 1" in captured.out
    persisted = get_daily_price_bars(db_session, aapl.id, date(2000, 1, 1), date(2100, 1, 1))
    assert len(persisted) == 1


def test_refresh_all_execute_repeated_run_reports_unchanged_bars(
    monkeypatch, db_session, capsys
) -> None:
    register_security(db_session, symbol="AAPL", name="Apple Inc.", exchange="NASDAQ")

    fake_client = _FakeMultiSymbolDailyBarSource(
        bars_by_symbol={"AAPL": [_alpaca_bar(_REFRESH_YESTERDAY)]}
    )
    monkeypatch.setattr(cli, "run_database_preflight", lambda: None)
    monkeypatch.setattr(cli, "session_scope", lambda: _session_scope_using(db_session))
    monkeypatch.setattr(cli, "get_settings", _fake_settings)
    monkeypatch.setattr(cli, "AlpacaBarsClient", lambda **_kwargs: fake_client)
    _patch_refresh_today(monkeypatch)

    first_exit = _run_refresh_all(["--execute"])
    capsys.readouterr()
    second_exit = _run_refresh_all(["--execute"])

    captured = capsys.readouterr()
    assert first_exit == 0
    assert second_exit == 0
    assert "bars unchanged: 1" in captured.out


def test_refresh_all_execute_partial_success_continues_past_a_failing_security(
    monkeypatch, db_session, capsys
) -> None:
    aapl, _ = register_security(db_session, symbol="AAPL", name="Apple Inc.", exchange="NASDAQ")
    msft, _ = register_security(db_session, symbol="MSFT", name="Microsoft Inc.", exchange="NASDAQ")

    fake_client = _FakeMultiSymbolDailyBarSource(
        bars_by_symbol={"AAPL": [_alpaca_bar(_REFRESH_YESTERDAY)]},
        errors_by_symbol={"MSFT": AlpacaRequestError("simulated failure for MSFT")},
    )
    monkeypatch.setattr(cli, "run_database_preflight", lambda: None)
    monkeypatch.setattr(cli, "session_scope", lambda: _session_scope_using(db_session))
    monkeypatch.setattr(cli, "get_settings", _fake_settings)
    monkeypatch.setattr(cli, "AlpacaBarsClient", lambda **_kwargs: fake_client)
    _patch_refresh_today(monkeypatch)

    exit_code = _run_refresh_all(["--execute"])

    captured = capsys.readouterr()
    assert exit_code == 1
    assert "MSFT: FAILED" in captured.err
    assert "simulated failure for MSFT" in captured.err
    assert "Failed during execution: 1" in captured.out
    # The independently successful security is still committed...
    assert len(get_daily_price_bars(db_session, aapl.id, date(2000, 1, 1), date(2100, 1, 1))) == 1
    # ...while the failing one's transaction left nothing behind.
    assert get_daily_price_bars(db_session, msft.id, date(2000, 1, 1), date(2100, 1, 1)) == []
    assert set(fake_client.requested_symbols) == {"AAPL", "MSFT"}


def test_refresh_all_execute_skips_backfill_and_inconsistent_entries_entirely(
    monkeypatch, db_session, capsys
) -> None:
    ok, _ = register_security(db_session, symbol="AAPL", name="Apple Inc.", exchange="NASDAQ")
    old, _ = register_security(db_session, symbol="OLD", name="Old Inc.", exchange="NASDAQ")
    _seed_latest_bar(db_session, old.id, _REFRESH_TODAY - timedelta(days=1000))

    fake_client = _FakeMultiSymbolDailyBarSource(
        bars_by_symbol={"AAPL": [_alpaca_bar(_REFRESH_YESTERDAY)]}
    )
    monkeypatch.setattr(cli, "run_database_preflight", lambda: None)
    monkeypatch.setattr(cli, "session_scope", lambda: _session_scope_using(db_session))
    monkeypatch.setattr(cli, "get_settings", _fake_settings)
    monkeypatch.setattr(cli, "AlpacaBarsClient", lambda **_kwargs: fake_client)
    _patch_refresh_today(monkeypatch)

    exit_code = _run_refresh_all(["--execute"])

    captured = capsys.readouterr()
    assert exit_code == 1  # OLD still requires backfill
    assert fake_client.requested_symbols == ["AAPL"]  # OLD was never fetched at all
    assert "Backfill required:      1" in captured.out
    assert len(get_daily_price_bars(db_session, ok.id, date(2000, 1, 1), date(2100, 1, 1))) == 1


def test_refresh_all_execute_no_refreshable_plans_skips_credentials_and_client(
    monkeypatch, db_session, capsys
) -> None:
    old, _ = register_security(db_session, symbol="OLD", name="Old Inc.", exchange="NASDAQ")
    _seed_latest_bar(db_session, old.id, _REFRESH_TODAY - timedelta(days=1000))

    def _forbidden_client(**_kwargs):
        raise AssertionError("AlpacaBarsClient must not be constructed with nothing to refresh")

    monkeypatch.setattr(cli, "run_database_preflight", lambda: None)
    monkeypatch.setattr(cli, "session_scope", lambda: _session_scope_using(db_session))
    monkeypatch.setattr(cli, "AlpacaBarsClient", _forbidden_client)
    _patch_refresh_today(monkeypatch)

    exit_code = _run_refresh_all(["--execute"])

    captured = capsys.readouterr()
    assert exit_code == 1
    assert "No securities have a refreshable range to execute this run." in captured.out


def test_refresh_all_execute_missing_credentials_is_refused_before_any_client(
    monkeypatch, db_session, capsys
) -> None:
    register_security(db_session, symbol="AAPL", name="Apple Inc.", exchange="NASDAQ")

    def _forbidden_client(**_kwargs):
        raise AssertionError("AlpacaBarsClient must not be constructed without credentials")

    settings_without_credentials = SimpleNamespace(
        postgres_host="localhost",
        postgres_port=5432,
        postgres_db="marketpulse",
        alpaca_api_key_id=None,
        alpaca_api_secret_key=None,
        alpaca_base_url="https://example.invalid",
    )

    monkeypatch.setattr(cli, "run_database_preflight", lambda: None)
    monkeypatch.setattr(cli, "session_scope", lambda: _session_scope_using(db_session))
    monkeypatch.setattr(cli, "get_settings", lambda: settings_without_credentials)
    monkeypatch.setattr(cli, "AlpacaBarsClient", _forbidden_client)
    _patch_refresh_today(monkeypatch)

    exit_code = _run_refresh_all(["--execute"])

    captured = capsys.readouterr()
    assert exit_code == 1
    assert "Alpaca credentials are not configured" in captured.err


def test_refresh_all_execute_database_unreachable_during_preflight(monkeypatch, capsys) -> None:
    def _unreachable_preflight():
        raise _simulated_connection_failure()

    def _forbidden_client(**_kwargs):
        raise AssertionError("AlpacaBarsClient must not be constructed when the database is unreachable")

    monkeypatch.setattr(cli, "run_database_preflight", _unreachable_preflight)
    monkeypatch.setattr(cli, "AlpacaBarsClient", _forbidden_client)
    _patch_refresh_today(monkeypatch)

    exit_code = _run_refresh_all(["--execute"])

    captured = capsys.readouterr()
    assert exit_code == 1
    assert "could not reach the database" in captured.err
    assert "simulated: could not connect" not in captured.err


def test_refresh_all_never_leaks_the_alpaca_secret_value(monkeypatch, db_session, capsys) -> None:
    register_security(db_session, symbol="AAPL", name="Apple Inc.", exchange="NASDAQ")

    fake_client = _FakeMultiSymbolDailyBarSource(
        errors_by_symbol={"AAPL": AlpacaAuthenticationError("simulated auth rejection")}
    )
    monkeypatch.setattr(cli, "run_database_preflight", lambda: None)
    monkeypatch.setattr(cli, "session_scope", lambda: _session_scope_using(db_session))
    monkeypatch.setattr(cli, "get_settings", _fake_settings)
    monkeypatch.setattr(cli, "AlpacaBarsClient", lambda **_kwargs: fake_client)
    _patch_refresh_today(monkeypatch)

    exit_code = _run_refresh_all(["--execute"])

    captured = capsys.readouterr()
    assert exit_code == 1
    assert "fake-secret-value" not in captured.out
    assert "fake-secret-value" not in captured.err
    assert "fake-key-id" not in captured.out
    assert "fake-key-id" not in captured.err
