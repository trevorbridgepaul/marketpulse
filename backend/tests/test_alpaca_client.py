"""Deterministic unit tests for AlpacaBarsClient.

Every test builds the client with `transport=httpx.MockTransport(...)`, so
no test here ever makes a real network call -- the mock transport intercepts
the request inside the process and returns a canned httpx.Response.
"""

import json
from datetime import UTC, date, datetime
from decimal import Decimal

import httpx
import pytest

from app.providers.alpaca_client import (
    AlpacaAuthenticationError,
    AlpacaBarsClient,
    AlpacaRequestError,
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
