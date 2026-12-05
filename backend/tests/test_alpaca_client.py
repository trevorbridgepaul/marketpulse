"""Deterministic unit tests for AlpacaBarsClient.

Every test builds the client with `transport=httpx.MockTransport(...)`, so
no test here ever makes a real network call -- the mock transport intercepts
the request inside the process and returns a canned httpx.Response.
"""

import json
from collections.abc import Callable
from datetime import UTC, date, datetime
from decimal import Decimal

import httpx
import pytest

from app.providers.alpaca_client import (
    DEFAULT_BASE_DELAY_SECONDS,
    AlpacaAuthenticationError,
    AlpacaBarsClient,
    AlpacaClientError,
    AlpacaRequestError,
    _compute_delay,
)

API_KEY_ID = "test-key-id"
API_SECRET_KEY = "test-secret-key"

_VALID_BAR = {
    "t": "2026-01-05T05:00:00Z",
    "o": 178.26,
    "h": 178.34,
    "l": 177.76,
    "c": 178.08,
    "v": 60937,
}


def _make_client(handler, **kwargs) -> AlpacaBarsClient:
    # Retry logic now exists, so a test that doesn't care about retry timing
    # must not actually sleep -- a no-op is the default unless a test
    # explicitly overrides `sleep` to record delays.
    kwargs.setdefault("sleep", lambda _delay: None)
    return AlpacaBarsClient(
        api_key_id=API_KEY_ID,
        api_secret_key=API_SECRET_KEY,
        transport=httpx.MockTransport(handler),
        **kwargs,
    )


def _bars_response(
    symbol: str, bars: list[dict], next_page_token: str | None = None
) -> httpx.Response:
    body = {"bars": bars, "symbol": symbol, "next_page_token": next_page_token}
    return httpx.Response(200, text=json.dumps(body))


def _bar(timestamp: str, **overrides: object) -> dict:
    bar = {**_VALID_BAR, "t": timestamp}
    bar.update(overrides)
    return bar


def _sequence_handler(
    responses: list[httpx.Response | BaseException],
) -> tuple[Callable[[httpx.Request], httpx.Response], list[httpx.Request]]:
    """A MockTransport handler that returns (or raises) each item in
    `responses` in order on successive calls, recording every request it
    saw so tests can assert on exact call counts and request parameters.
    """
    captured_requests: list[httpx.Request] = []
    responses_iter = iter(responses)

    def handler(request: httpx.Request) -> httpx.Response:
        captured_requests.append(request)
        item = next(responses_iter)
        if isinstance(item, BaseException):
            raise item
        return item

    return handler, captured_requests


# --- request construction ---


def test_sends_correct_endpoint_and_query_parameters() -> None:
    captured = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["request"] = request
        return _bars_response("AAPL", [])

    client = _make_client(handler)
    client.get_daily_bars_page("AAPL", date(2026, 1, 1), date(2026, 1, 31))

    request = captured["request"]
    assert request.url.path == "/v2/stocks/AAPL/bars"
    params = request.url.params
    assert params["timeframe"] == "1Day"
    assert params["start"] == "2026-01-01"
    assert params["end"] == "2026-01-31"
    assert params["adjustment"] == "raw"
    assert params["feed"] == "iex"
    assert params["sort"] == "asc"
    assert "page_token" not in params


def test_includes_page_token_only_when_provided() -> None:
    captured = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["request"] = request
        return _bars_response("AAPL", [])

    client = _make_client(handler)
    client.get_daily_bars_page("AAPL", date(2026, 1, 1), date(2026, 1, 31), page_token="abc123")

    assert captured["request"].url.params["page_token"] == "abc123"


def test_sends_authentication_headers() -> None:
    captured = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["request"] = request
        return _bars_response("AAPL", [])

    client = _make_client(handler)
    client.get_daily_bars_page("AAPL", date(2026, 1, 1), date(2026, 1, 31))

    headers = captured["request"].headers
    assert headers["APCA-API-KEY-ID"] == API_KEY_ID
    assert headers["APCA-API-SECRET-KEY"] == API_SECRET_KEY


# --- decimal precision ---


def test_prices_parse_as_decimal_without_float_round_trip() -> None:
    bar = {**_VALID_BAR, "o": 19.99, "h": 20.01, "l": 19.95, "c": 20.00}

    def handler(request: httpx.Request) -> httpx.Response:
        return _bars_response("AAPL", [bar])

    client = _make_client(handler)
    page = client.get_daily_bars_page("AAPL", date(2026, 1, 1), date(2026, 1, 31))

    assert page.bars[0].open == Decimal("19.99")
    # The regression this guards against: converting the Python float 19.99
    # to Decimal directly (rather than parsing the original JSON text via
    # parse_float=Decimal) produces a different, imprecise value.
    price_as_float: float = 19.99
    naive_float_conversion = Decimal(price_as_float)
    assert naive_float_conversion != Decimal("19.99")


def test_whole_number_price_without_decimal_point_parses_exactly() -> None:
    bar = {**_VALID_BAR, "o": 100, "h": 101, "l": 99, "c": 100}
    body_text = json.dumps({"bars": [bar], "symbol": "AAPL", "next_page_token": None})

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, text=body_text)

    client = _make_client(handler)
    page = client.get_daily_bars_page("AAPL", date(2026, 1, 1), date(2026, 1, 31))

    assert page.bars[0].open == Decimal(100)


# --- timestamps ---


def test_bar_timestamp_is_timezone_aware() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return _bars_response("AAPL", [_VALID_BAR])

    client = _make_client(handler)
    page = client.get_daily_bars_page("AAPL", date(2026, 1, 1), date(2026, 1, 31))

    assert page.bars[0].timestamp == datetime(2026, 1, 5, 5, 0, 0, tzinfo=UTC)
    assert page.bars[0].timestamp.tzinfo is not None


def test_rejects_timestamp_without_timezone_information() -> None:
    bar = {**_VALID_BAR, "t": "2026-01-05T05:00:00"}

    def handler(request: httpx.Request) -> httpx.Response:
        return _bars_response("AAPL", [bar])

    client = _make_client(handler)
    with pytest.raises(AlpacaRequestError):
        client.get_daily_bars_page("AAPL", date(2026, 1, 1), date(2026, 1, 31))


# --- valid bars and pagination token ---


def test_valid_response_parses_bars_and_next_page_token() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return _bars_response("AAPL", [_VALID_BAR], next_page_token="token-123")

    client = _make_client(handler)
    page = client.get_daily_bars_page("AAPL", date(2026, 1, 1), date(2026, 1, 31))

    assert page.symbol == "AAPL"
    assert len(page.bars) == 1
    assert page.bars[0].volume == 60937
    assert isinstance(page.bars[0].volume, int)
    assert page.next_page_token == "token-123"


def test_valid_response_with_no_more_pages_has_none_token() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return _bars_response("AAPL", [_VALID_BAR], next_page_token=None)

    client = _make_client(handler)
    page = client.get_daily_bars_page("AAPL", date(2026, 1, 1), date(2026, 1, 31))

    assert page.next_page_token is None


def test_empty_bars_array_is_valid() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return _bars_response("AAPL", [])

    client = _make_client(handler)
    page = client.get_daily_bars_page("AAPL", date(2026, 1, 1), date(2026, 1, 31))

    assert page.bars == []


# --- malformed / missing fields ---


@pytest.mark.parametrize(
    "body_text",
    [
        pytest.param("not json", id="invalid-json"),
        pytest.param("[]", id="payload-not-an-object"),
        pytest.param(
            json.dumps({"symbol": "AAPL", "next_page_token": None}), id="missing-bars-key"
        ),
        pytest.param(json.dumps({"bars": "not-a-list", "symbol": "AAPL"}), id="bars-not-an-array"),
        pytest.param(
            json.dumps({"bars": [], "symbol": "AAPL", "next_page_token": 123}),
            id="next_page_token-not-string-or-null",
        ),
        pytest.param(
            json.dumps({"bars": [{"o": 1, "h": 2, "l": 1, "c": 1}], "symbol": "AAPL"}),
            id="bar-missing-volume-field",
        ),
        pytest.param(
            json.dumps({"bars": ["not-a-dict"], "symbol": "AAPL"}), id="bar-not-an-object"
        ),
        pytest.param(
            json.dumps({"bars": [{**_VALID_BAR, "v": 1.5}], "symbol": "AAPL"}),
            id="volume-is-not-an-integer",
        ),
        pytest.param(
            json.dumps({"bars": [{**_VALID_BAR, "v": True}], "symbol": "AAPL"}),
            id="volume-is-a-boolean",
        ),
    ],
)
def test_malformed_response_raises_request_error(body_text: str) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, text=body_text)

    client = _make_client(handler)
    with pytest.raises(AlpacaRequestError):
        client.get_daily_bars_page("AAPL", date(2026, 1, 1), date(2026, 1, 31))


def test_response_symbol_mismatch_raises_request_error() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return _bars_response("MSFT", [])

    client = _make_client(handler)
    with pytest.raises(AlpacaRequestError):
        client.get_daily_bars_page("AAPL", date(2026, 1, 1), date(2026, 1, 31))


# --- HTTP errors ---


@pytest.mark.parametrize("status_code", [401, 403])
def test_authentication_failure_raises_authentication_error(status_code: int) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(status_code, text=json.dumps({"message": "forbidden"}))

    client = _make_client(handler)
    with pytest.raises(AlpacaAuthenticationError):
        client.get_daily_bars_page("AAPL", date(2026, 1, 1), date(2026, 1, 31))


def test_authentication_error_message_never_contains_credentials() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, text=json.dumps({"message": "forbidden"}))

    client = _make_client(handler)
    with pytest.raises(AlpacaAuthenticationError) as excinfo:
        client.get_daily_bars_page("AAPL", date(2026, 1, 1), date(2026, 1, 31))

    assert API_KEY_ID not in str(excinfo.value)
    assert API_SECRET_KEY not in str(excinfo.value)


@pytest.mark.parametrize("status_code", [400, 429, 500, 503])
def test_other_http_errors_raise_request_error(status_code: int) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(status_code, text=json.dumps({"message": "error"}))

    client = _make_client(handler)
    with pytest.raises(AlpacaRequestError):
        client.get_daily_bars_page("AAPL", date(2026, 1, 1), date(2026, 1, 31))


# --- network failures ---


def test_timeout_raises_request_error_with_chained_cause() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectTimeout("connection timed out")

    client = _make_client(handler)
    with pytest.raises(AlpacaRequestError) as excinfo:
        client.get_daily_bars_page("AAPL", date(2026, 1, 1), date(2026, 1, 31))

    assert isinstance(excinfo.value.__cause__, httpx.ConnectTimeout)


def test_transport_failure_raises_request_error_with_chained_cause() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("connection refused")

    client = _make_client(handler)
    with pytest.raises(AlpacaRequestError) as excinfo:
        client.get_daily_bars_page("AAPL", date(2026, 1, 1), date(2026, 1, 31))

    assert isinstance(excinfo.value.__cause__, httpx.ConnectError)


# --- input validation ---


def test_start_after_end_raises_value_error_without_sending_request() -> None:
    request_sent = False

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal request_sent
        request_sent = True
        return _bars_response("AAPL", [])

    client = _make_client(handler)
    with pytest.raises(ValueError):
        client.get_daily_bars_page("AAPL", date(2026, 1, 31), date(2026, 1, 1))

    assert request_sent is False


@pytest.mark.parametrize(
    ("api_key_id", "api_secret_key"),
    [
        pytest.param(None, API_SECRET_KEY, id="missing-key-id"),
        pytest.param(API_KEY_ID, None, id="missing-secret-key"),
        pytest.param("", API_SECRET_KEY, id="empty-key-id"),
        pytest.param(API_KEY_ID, "", id="empty-secret-key"),
        pytest.param(None, None, id="missing-both"),
    ],
)
def test_missing_credentials_raises_value_error(
    api_key_id: str | None, api_secret_key: str | None
) -> None:
    with pytest.raises(ValueError):
        AlpacaBarsClient(api_key_id=api_key_id, api_secret_key=api_secret_key)


# --- resource cleanup ---


def test_close_closes_underlying_http_client() -> None:
    client = _make_client(lambda request: _bars_response("AAPL", []))

    client.close()

    assert client._client.is_closed


def test_context_manager_closes_client_on_exit() -> None:
    with _make_client(lambda request: _bars_response("AAPL", [])) as client:
        assert not client._client.is_closed

    assert client._client.is_closed


# --- pagination: get_daily_bars ---


def test_get_daily_bars_single_page_completion() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return _bars_response("AAPL", [_VALID_BAR], next_page_token=None)

    client = _make_client(handler)
    bars = client.get_daily_bars("AAPL", date(2026, 1, 1), date(2026, 1, 31))

    assert len(bars) == 1
    assert bars[0].volume == 60937


def test_get_daily_bars_multiple_pages_completion() -> None:
    responses = [
        _bars_response("AAPL", [_bar("2026-01-05T05:00:00Z")], next_page_token="token-1"),
        _bars_response("AAPL", [_bar("2026-01-06T05:00:00Z")], next_page_token="token-2"),
        _bars_response("AAPL", [_bar("2026-01-07T05:00:00Z")], next_page_token=None),
    ]
    handler, requests_seen = _sequence_handler(responses)

    client = _make_client(handler)
    bars = client.get_daily_bars("AAPL", date(2026, 1, 1), date(2026, 1, 31))

    assert len(requests_seen) == 3
    assert [bar.timestamp.day for bar in bars] == [5, 6, 7]


def test_get_daily_bars_empty_complete_history() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return _bars_response("AAPL", [], next_page_token=None)

    client = _make_client(handler)
    bars = client.get_daily_bars("AAPL", date(2026, 1, 1), date(2026, 1, 31))

    assert bars == []


def test_get_daily_bars_follows_empty_page_with_continuation_token() -> None:
    responses = [
        _bars_response("AAPL", [], next_page_token="token-1"),
        _bars_response("AAPL", [_bar("2026-01-06T05:00:00Z")], next_page_token=None),
    ]
    handler, requests_seen = _sequence_handler(responses)

    client = _make_client(handler)
    bars = client.get_daily_bars("AAPL", date(2026, 1, 1), date(2026, 1, 31))

    assert len(bars) == 1
    assert len(requests_seen) == 2


def test_get_daily_bars_preserves_request_parameters_across_pages() -> None:
    responses = [
        _bars_response("AAPL", [_bar("2026-01-05T05:00:00Z")], next_page_token="token-1"),
        _bars_response("AAPL", [_bar("2026-01-06T05:00:00Z")], next_page_token=None),
    ]
    handler, requests_seen = _sequence_handler(responses)

    client = _make_client(handler)
    client.get_daily_bars("AAPL", date(2026, 1, 1), date(2026, 1, 31))

    assert len(requests_seen) == 2
    for request in requests_seen:
        params = request.url.params
        assert params["timeframe"] == "1Day"
        assert params["adjustment"] == "raw"
        assert params["feed"] == "iex"
        assert params["sort"] == "asc"

    assert "page_token" not in requests_seen[0].url.params
    assert requests_seen[1].url.params["page_token"] == "token-1"


# --- pagination: cycle and max_pages safeguards ---


def test_get_daily_bars_detects_immediately_repeated_token() -> None:
    responses = [
        _bars_response("AAPL", [_bar("2026-01-05T05:00:00Z")], next_page_token="token-A"),
        _bars_response("AAPL", [_bar("2026-01-06T05:00:00Z")], next_page_token="token-A"),
    ]
    handler, requests_seen = _sequence_handler(responses)

    client = _make_client(handler)
    with pytest.raises(AlpacaRequestError, match="repeated pagination token"):
        client.get_daily_bars("AAPL", date(2026, 1, 1), date(2026, 1, 31))

    assert len(requests_seen) == 2


def test_get_daily_bars_detects_longer_pagination_cycle() -> None:
    responses = [
        _bars_response("AAPL", [_bar("2026-01-05T05:00:00Z")], next_page_token="token-A"),
        _bars_response("AAPL", [_bar("2026-01-06T05:00:00Z")], next_page_token="token-B"),
        _bars_response("AAPL", [_bar("2026-01-07T05:00:00Z")], next_page_token="token-A"),
    ]
    handler, requests_seen = _sequence_handler(responses)

    client = _make_client(handler)
    with pytest.raises(AlpacaRequestError, match="repeated pagination token"):
        client.get_daily_bars("AAPL", date(2026, 1, 1), date(2026, 1, 31))

    assert len(requests_seen) == 3


def test_get_daily_bars_enforces_max_pages() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        page_number = int(request.url.params.get("page_token", "0"))
        bar = _bar(f"2026-01-{page_number + 1:02d}T05:00:00Z")
        return _bars_response("AAPL", [bar], next_page_token=str(page_number + 1))

    client = _make_client(handler, max_pages=3)
    with pytest.raises(AlpacaRequestError, match="max_pages"):
        client.get_daily_bars("AAPL", date(2026, 1, 1), date(2026, 1, 31))


# --- strict chronological ordering ---


def test_get_daily_bars_rejects_duplicate_timestamps_within_a_page() -> None:
    duplicate_timestamp = "2026-01-05T05:00:00Z"

    def handler(request: httpx.Request) -> httpx.Response:
        return _bars_response(
            "AAPL", [_bar(duplicate_timestamp), _bar(duplicate_timestamp)], next_page_token=None
        )

    client = _make_client(handler)
    with pytest.raises(AlpacaRequestError, match="non-increasing"):
        client.get_daily_bars("AAPL", date(2026, 1, 1), date(2026, 1, 31))


def test_get_daily_bars_rejects_duplicate_timestamps_across_pages() -> None:
    duplicate_timestamp = "2026-01-05T05:00:00Z"
    responses = [
        _bars_response("AAPL", [_bar(duplicate_timestamp)], next_page_token="token-1"),
        _bars_response("AAPL", [_bar(duplicate_timestamp)], next_page_token=None),
    ]
    handler, _ = _sequence_handler(responses)

    client = _make_client(handler)
    with pytest.raises(AlpacaRequestError, match="non-increasing"):
        client.get_daily_bars("AAPL", date(2026, 1, 1), date(2026, 1, 31))


def test_get_daily_bars_rejects_decreasing_timestamps() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return _bars_response(
            "AAPL",
            [_bar("2026-01-06T05:00:00Z"), _bar("2026-01-05T05:00:00Z")],
            next_page_token=None,
        )

    client = _make_client(handler)
    with pytest.raises(AlpacaRequestError, match="non-increasing"):
        client.get_daily_bars("AAPL", date(2026, 1, 1), date(2026, 1, 31))


# --- pagination: failure handling ---


def test_get_daily_bars_raises_on_later_page_failure_without_partial_result() -> None:
    error_response = httpx.Response(500, text=json.dumps({"message": "error"}))
    responses: list[httpx.Response | BaseException] = [
        _bars_response("AAPL", [_bar("2026-01-05T05:00:00Z")], next_page_token="token-1"),
        error_response,
        error_response,
        error_response,
    ]
    handler, requests_seen = _sequence_handler(responses)

    client = _make_client(handler, max_attempts=3)
    with pytest.raises(AlpacaRequestError):
        client.get_daily_bars("AAPL", date(2026, 1, 1), date(2026, 1, 31))

    # Page 1 succeeded on its first attempt; page 2 was retried up to
    # max_attempts times before the whole call raised.
    assert len(requests_seen) == 4


# --- retries: transient failures recover ---


def test_get_daily_bars_page_retries_transient_500_then_succeeds() -> None:
    responses: list[httpx.Response | BaseException] = [
        httpx.Response(500, text=json.dumps({"message": "server error"})),
        _bars_response("AAPL", [_VALID_BAR], next_page_token=None),
    ]
    handler, requests_seen = _sequence_handler(responses)
    delays: list[float] = []

    client = _make_client(handler, sleep=delays.append)
    page = client.get_daily_bars_page("AAPL", date(2026, 1, 1), date(2026, 1, 31))

    assert len(page.bars) == 1
    assert len(requests_seen) == 2
    assert len(delays) == 1


def test_get_daily_bars_page_retries_429_then_succeeds() -> None:
    responses: list[httpx.Response | BaseException] = [
        httpx.Response(
            429, text=json.dumps({"message": "rate limited"}), headers={"Retry-After": "2"}
        ),
        _bars_response("AAPL", [_VALID_BAR], next_page_token=None),
    ]
    handler, requests_seen = _sequence_handler(responses)
    delays: list[float] = []

    client = _make_client(handler, sleep=delays.append)
    page = client.get_daily_bars_page("AAPL", date(2026, 1, 1), date(2026, 1, 31))

    assert len(page.bars) == 1
    assert len(requests_seen) == 2
    assert delays == [2.0]


def test_get_daily_bars_page_honors_rate_limit_reset_header_when_no_retry_after() -> None:
    fixed_now = 1_000_000.0
    responses: list[httpx.Response | BaseException] = [
        httpx.Response(
            429,
            text=json.dumps({"message": "rate limited"}),
            headers={"X-RateLimit-Reset": str(int(fixed_now) + 5)},
        ),
        _bars_response("AAPL", [_VALID_BAR], next_page_token=None),
    ]
    handler, _ = _sequence_handler(responses)
    delays: list[float] = []

    client = _make_client(handler, sleep=delays.append, now=lambda: fixed_now)
    client.get_daily_bars_page("AAPL", date(2026, 1, 1), date(2026, 1, 31))

    assert delays == [5.0]


def test_get_daily_bars_page_retries_timeout_then_succeeds() -> None:
    responses: list[httpx.Response | BaseException] = [
        httpx.ConnectTimeout("timed out"),
        _bars_response("AAPL", [_VALID_BAR], next_page_token=None),
    ]
    handler, requests_seen = _sequence_handler(responses)
    delays: list[float] = []

    client = _make_client(handler, sleep=delays.append)
    page = client.get_daily_bars_page("AAPL", date(2026, 1, 1), date(2026, 1, 31))

    assert len(page.bars) == 1
    assert len(requests_seen) == 2
    assert len(delays) == 1


def test_get_daily_bars_page_retries_connect_error_then_succeeds() -> None:
    responses: list[httpx.Response | BaseException] = [
        httpx.ConnectError("connection refused"),
        _bars_response("AAPL", [_VALID_BAR], next_page_token=None),
    ]
    handler, requests_seen = _sequence_handler(responses)

    client = _make_client(handler)
    page = client.get_daily_bars_page("AAPL", date(2026, 1, 1), date(2026, 1, 31))

    assert len(page.bars) == 1
    assert len(requests_seen) == 2


def test_get_daily_bars_page_retries_remote_protocol_error_then_succeeds() -> None:
    responses: list[httpx.Response | BaseException] = [
        httpx.RemoteProtocolError("peer closed connection"),
        _bars_response("AAPL", [_VALID_BAR], next_page_token=None),
    ]
    handler, requests_seen = _sequence_handler(responses)

    client = _make_client(handler)
    page = client.get_daily_bars_page("AAPL", date(2026, 1, 1), date(2026, 1, 31))

    assert len(page.bars) == 1
    assert len(requests_seen) == 2


# --- retries: exhaustion and non-retryable failures ---


def test_get_daily_bars_page_raises_after_exhausting_retries() -> None:
    error_response = httpx.Response(503, text=json.dumps({"message": "unavailable"}))
    handler, requests_seen = _sequence_handler([error_response, error_response, error_response])

    client = _make_client(handler, max_attempts=3)
    with pytest.raises(AlpacaRequestError):
        client.get_daily_bars_page("AAPL", date(2026, 1, 1), date(2026, 1, 31))

    assert len(requests_seen) == 3


@pytest.mark.parametrize("status_code", [400, 401, 403])
def test_non_retryable_http_status_fails_after_single_attempt(status_code: int) -> None:
    handler, requests_seen = _sequence_handler(
        [httpx.Response(status_code, text=json.dumps({"message": "error"}))]
    )

    client = _make_client(handler)
    with pytest.raises(AlpacaClientError):
        client.get_daily_bars_page("AAPL", date(2026, 1, 1), date(2026, 1, 31))

    assert len(requests_seen) == 1


def test_malformed_response_is_not_retried() -> None:
    handler, requests_seen = _sequence_handler([httpx.Response(200, text="not json")])

    client = _make_client(handler)
    with pytest.raises(AlpacaRequestError):
        client.get_daily_bars_page("AAPL", date(2026, 1, 1), date(2026, 1, 31))

    assert len(requests_seen) == 1


@pytest.mark.parametrize(
    "exc_factory",
    [
        pytest.param(lambda: httpx.WriteError("write failed"), id="write-error"),
        pytest.param(lambda: httpx.ProtocolError("protocol error"), id="generic-protocol-error"),
        pytest.param(lambda: httpx.ProxyError("proxy error"), id="proxy-error"),
    ],
)
def test_non_transient_transport_errors_fail_immediately(exc_factory) -> None:
    responses: list[httpx.Response | BaseException] = [exc_factory()]
    handler, requests_seen = _sequence_handler(responses)

    client = _make_client(handler)
    with pytest.raises(AlpacaRequestError) as excinfo:
        client.get_daily_bars_page("AAPL", date(2026, 1, 1), date(2026, 1, 31))

    assert len(requests_seen) == 1
    assert isinstance(excinfo.value.__cause__, httpx.TransportError)


# --- retry settings validation ---


@pytest.mark.parametrize(
    ("field", "value"),
    [
        pytest.param("max_attempts", 0, id="max_attempts-zero"),
        pytest.param("max_attempts", -1, id="max_attempts-negative"),
        pytest.param("max_attempts", True, id="max_attempts-bool"),
        pytest.param("max_attempts", 1.5, id="max_attempts-float"),
        pytest.param("max_pages", 0, id="max_pages-zero"),
        pytest.param("max_pages", -5, id="max_pages-negative"),
        pytest.param("max_pages", False, id="max_pages-bool"),
        pytest.param("base_delay", -1.0, id="base_delay-negative"),
        pytest.param("base_delay", float("nan"), id="base_delay-nan"),
        pytest.param("base_delay", float("inf"), id="base_delay-inf"),
        pytest.param("base_delay", True, id="base_delay-bool"),
        pytest.param("max_delay", -0.1, id="max_delay-negative"),
        pytest.param("max_delay", float("inf"), id="max_delay-inf"),
        pytest.param("max_delay", False, id="max_delay-bool"),
    ],
)
def test_invalid_retry_settings_raise_value_error(field: str, value: object) -> None:
    kwargs = {"api_key_id": API_KEY_ID, "api_secret_key": API_SECRET_KEY, field: value}
    with pytest.raises(ValueError):
        AlpacaBarsClient(**kwargs)


def test_invalid_retry_settings_error_message_never_contains_credentials() -> None:
    with pytest.raises(ValueError) as excinfo:
        AlpacaBarsClient(api_key_id=API_KEY_ID, api_secret_key=API_SECRET_KEY, max_attempts=0)

    assert API_KEY_ID not in str(excinfo.value)
    assert API_SECRET_KEY not in str(excinfo.value)


# --- malformed rate-limit headers fall back safely ---


def test_malformed_retry_after_falls_back_to_rate_limit_reset() -> None:
    fixed_now = 1_000_000.0
    responses: list[httpx.Response | BaseException] = [
        httpx.Response(
            429,
            text=json.dumps({"message": "rate limited"}),
            headers={
                "Retry-After": "not-a-number",
                "X-RateLimit-Reset": str(int(fixed_now) + 4),
            },
        ),
        _bars_response("AAPL", [_VALID_BAR], next_page_token=None),
    ]
    handler, _ = _sequence_handler(responses)
    delays: list[float] = []

    client = _make_client(handler, sleep=delays.append, now=lambda: fixed_now)
    client.get_daily_bars_page("AAPL", date(2026, 1, 1), date(2026, 1, 31))

    assert delays == [4.0]


def test_malformed_rate_limit_reset_falls_back_to_exponential_backoff() -> None:
    responses: list[httpx.Response | BaseException] = [
        httpx.Response(
            429,
            text=json.dumps({"message": "rate limited"}),
            headers={"X-RateLimit-Reset": "not-a-number"},
        ),
        _bars_response("AAPL", [_VALID_BAR], next_page_token=None),
    ]
    handler, _ = _sequence_handler(responses)
    delays: list[float] = []

    client = _make_client(handler, sleep=delays.append)
    client.get_daily_bars_page("AAPL", date(2026, 1, 1), date(2026, 1, 31))

    assert delays == [DEFAULT_BASE_DELAY_SECONDS]


def test_negative_retry_after_falls_back_to_exponential_backoff() -> None:
    responses: list[httpx.Response | BaseException] = [
        httpx.Response(
            429, text=json.dumps({"message": "rate limited"}), headers={"Retry-After": "-5"}
        ),
        _bars_response("AAPL", [_VALID_BAR], next_page_token=None),
    ]
    handler, _ = _sequence_handler(responses)
    delays: list[float] = []

    client = _make_client(handler, sleep=delays.append)
    client.get_daily_bars_page("AAPL", date(2026, 1, 1), date(2026, 1, 31))

    assert delays == [DEFAULT_BASE_DELAY_SECONDS]


def test_delay_is_capped_at_max_delay() -> None:
    responses: list[httpx.Response | BaseException] = [
        httpx.Response(
            429, text=json.dumps({"message": "rate limited"}), headers={"Retry-After": "1000"}
        ),
        _bars_response("AAPL", [_VALID_BAR], next_page_token=None),
    ]
    handler, _ = _sequence_handler(responses)
    delays: list[float] = []

    client = _make_client(handler, sleep=delays.append, max_delay=5.0)
    client.get_daily_bars_page("AAPL", date(2026, 1, 1), date(2026, 1, 31))

    assert delays == [5.0]


# --- _compute_delay: pure unit tests, no HTTP, no sleeping ---


def test_compute_delay_exponential_growth_without_headers() -> None:
    assert _compute_delay(1, base_delay=1.0, max_delay=30.0) == 1.0
    assert _compute_delay(2, base_delay=1.0, max_delay=30.0) == 2.0
    assert _compute_delay(3, base_delay=1.0, max_delay=30.0) == 4.0


def test_compute_delay_caps_exponential_growth() -> None:
    assert _compute_delay(10, base_delay=1.0, max_delay=5.0) == 5.0


def test_compute_delay_prefers_retry_after_over_rate_limit_reset() -> None:
    delay = _compute_delay(
        1,
        base_delay=1.0,
        max_delay=30.0,
        retry_after="3",
        rate_limit_reset="9999999999",
        now=lambda: 0.0,
    )
    assert delay == 3.0


def test_compute_delay_uses_rate_limit_reset_when_retry_after_absent() -> None:
    delay = _compute_delay(
        1, base_delay=1.0, max_delay=30.0, rate_limit_reset="100", now=lambda: 90.0
    )
    assert delay == 10.0


def test_compute_delay_falls_back_to_exponential_when_both_headers_malformed() -> None:
    delay = _compute_delay(
        2, base_delay=1.0, max_delay=30.0, retry_after="bogus", rate_limit_reset="bogus"
    )
    assert delay == 2.0


def test_compute_delay_never_negative() -> None:
    delay = _compute_delay(
        1, base_delay=1.0, max_delay=30.0, rate_limit_reset="0", now=lambda: 100.0
    )
    assert delay == 0.0
