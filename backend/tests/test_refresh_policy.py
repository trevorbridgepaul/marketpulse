"""Pure unit tests for app.services.refresh_policy.

No database, no HTTP, no system clock -- every `today` here is an
explicit, hardcoded `date` picked to exercise a specific boundary, never
`date.today()`. This mirrors `test_daily_bar_transform.py`'s own
pure-function testing style for the same reason: these are calendar
calculations, not integration behavior.
"""

from datetime import date, timedelta

import pytest

from app.services.refresh_policy import (
    DEFAULT_INITIAL_LOOKBACK_DAYS,
    DEFAULT_OVERLAP_DAYS,
    MAX_REQUEST_SPAN_DAYS,
    BackfillRequired,
    InconsistentLatestDate,
    RefreshRange,
    compute_refresh_range,
)

# A fixed, arbitrary "today" used by most tests -- a Thursday, chosen only
# so dates near it are easy to reason about. Its specific weekday/holiday
# status is irrelevant to the function, which is exactly what several
# tests below exist to confirm.
TODAY = date(2026, 6, 18)
YESTERDAY = TODAY - timedelta(days=1)


def _days_back(base: date, days: int) -> date:
    return base - timedelta(days=days)


class TestNoExistingHistory:
    def test_returns_bounded_initial_lookback_ending_yesterday(self):
        result = compute_refresh_range(None, TODAY)

        assert isinstance(result, RefreshRange)
        assert result.end == YESTERDAY
        assert result.start == YESTERDAY - timedelta(days=DEFAULT_INITIAL_LOOKBACK_DAYS - 1)

    def test_initial_lookback_span_is_exactly_the_configured_number_of_days(self):
        result = compute_refresh_range(None, TODAY)

        assert isinstance(result, RefreshRange)
        span_days = (result.end - result.start).days + 1
        assert span_days == DEFAULT_INITIAL_LOOKBACK_DAYS

    def test_custom_initial_lookback_days_is_respected(self):
        result = compute_refresh_range(None, TODAY, initial_lookback_days=10)

        assert isinstance(result, RefreshRange)
        assert result.start == YESTERDAY - timedelta(days=9)
        assert (result.end - result.start).days + 1 == 10


class TestMostRecentObservationYesterday:
    def test_returns_the_overlap_window_ending_yesterday(self):
        result = compute_refresh_range(YESTERDAY, TODAY)

        assert isinstance(result, RefreshRange)
        assert result.end == YESTERDAY
        assert result.start == YESTERDAY - timedelta(days=DEFAULT_OVERLAP_DAYS - 1)


class TestMostRecentObservationSeveralDaysAgo:
    def test_overlap_start_is_relative_to_the_latest_observation_not_yesterday(self):
        latest = _days_back(YESTERDAY, 10)  # 11 days before today
        result = compute_refresh_range(latest, TODAY)

        assert isinstance(result, RefreshRange)
        assert result.start == latest - timedelta(days=DEFAULT_OVERLAP_DAYS - 1)
        # The full gap through yesterday is always included -- never
        # silently dropped, even though it's wider than the overlap alone.
        assert result.end == YESTERDAY


class TestSevenDayOverlapInclusivity:
    def test_overlap_window_is_exactly_seven_days_including_the_latest_observation_itself(self):
        latest = _days_back(YESTERDAY, 20)
        result = compute_refresh_range(latest, TODAY)

        assert isinstance(result, RefreshRange)
        # The latest observation date itself falls inside [start, end] --
        # it is the window's last re-requested day, not excluded from it.
        assert result.start <= latest <= result.end
        assert (latest - result.start).days + 1 == DEFAULT_OVERLAP_DAYS

    def test_overlap_alone_is_unaffected_by_how_recent_the_observation_is(self):
        # Whether the gap beyond the overlap is small or large, the
        # overlap portion itself is always the same fixed 7-day window
        # anchored on latest_ingested_date.
        near = compute_refresh_range(_days_back(YESTERDAY, 1), TODAY)
        far = compute_refresh_range(_days_back(YESTERDAY, 30), TODAY)

        assert isinstance(near, RefreshRange)
        assert isinstance(far, RefreshRange)
        assert (near.end - near.start).days + 1 == 1 + DEFAULT_OVERLAP_DAYS
        assert (far.end - far.start).days + 1 == 30 + DEFAULT_OVERLAP_DAYS


class TestGapNearTheNinetyDayBoundary:
    def test_a_gap_that_keeps_the_full_window_at_exactly_the_cap_is_still_a_range(self):
        # candidate span = (yesterday - latest).days + overlap_days; solved
        # for span == MAX_REQUEST_SPAN_DAYS exactly.
        gap_days = MAX_REQUEST_SPAN_DAYS - DEFAULT_OVERLAP_DAYS
        latest = _days_back(YESTERDAY, gap_days)

        result = compute_refresh_range(latest, TODAY)

        assert isinstance(result, RefreshRange)
        assert (result.end - result.start).days + 1 == MAX_REQUEST_SPAN_DAYS

    def test_one_day_more_than_the_cap_requires_backfill_instead(self):
        gap_days = MAX_REQUEST_SPAN_DAYS - DEFAULT_OVERLAP_DAYS + 1
        latest = _days_back(YESTERDAY, gap_days)

        result = compute_refresh_range(latest, TODAY)

        assert isinstance(result, BackfillRequired)
        assert result.earliest_missing_date == latest + timedelta(days=1)
        assert result.latest_ingested_date == latest
        assert result.safe_end_date == YESTERDAY


class TestGapExceedingTheBoundary:
    def test_a_far_larger_gap_also_requires_backfill_never_a_truncated_range(self):
        latest = _days_back(YESTERDAY, 1000)

        result = compute_refresh_range(latest, TODAY)

        assert isinstance(result, BackfillRequired)
        assert "backfill" in result.reason.lower()
        assert result.earliest_missing_date == latest + timedelta(days=1)

    def test_backfill_required_reason_never_implies_a_partial_fetch_was_made(self):
        latest = _days_back(YESTERDAY, 1000)

        result = compute_refresh_range(latest, TODAY)

        assert isinstance(result, BackfillRequired)
        assert "complete" not in result.reason.lower()
        assert "caught up" not in result.reason.lower()


class TestInclusiveMaximumSpanRule:
    def test_custom_max_request_span_days_is_respected_at_its_own_boundary(self):
        custom_max = 20
        gap_at_boundary = custom_max - DEFAULT_OVERLAP_DAYS
        latest_at_boundary = _days_back(YESTERDAY, gap_at_boundary)
        latest_over_boundary = _days_back(YESTERDAY, gap_at_boundary + 1)

        at_boundary = compute_refresh_range(latest_at_boundary, TODAY, max_request_span_days=custom_max)
        over_boundary = compute_refresh_range(
            latest_over_boundary, TODAY, max_request_span_days=custom_max
        )

        assert isinstance(at_boundary, RefreshRange)
        assert (at_boundary.end - at_boundary.start).days + 1 == custom_max
        assert isinstance(over_boundary, BackfillRequired)


class TestLeapDaysAndRollover:
    def test_handles_a_leap_day_inside_the_overlap_window_correctly(self):
        # 2028 is a leap year; today = Mar 1 means yesterday = Feb 29.
        today = date(2028, 3, 1)
        latest = date(2028, 2, 20)

        result = compute_refresh_range(latest, today)

        assert isinstance(result, RefreshRange)
        assert result.end == date(2028, 2, 29)
        assert result.start == date(2028, 2, 14)  # latest - 6 days

    def test_handles_a_year_rollover_in_the_overlap_window(self):
        today = date(2027, 1, 2)
        latest = date(2026, 12, 29)

        result = compute_refresh_range(latest, today)

        assert isinstance(result, RefreshRange)
        assert result.end == date(2027, 1, 1)
        assert result.start == date(2026, 12, 23)  # latest - 6 days

    def test_handles_no_existing_history_with_a_lookback_crossing_a_year_boundary(self):
        today = date(2027, 1, 5)

        result = compute_refresh_range(None, today)

        assert isinstance(result, RefreshRange)
        assert result.end == date(2027, 1, 4)
        assert result.start == date(2026, 12, 6)  # 30 days ending Jan 4


class TestWeekendAndHolidayLikeDatesAreNotSpecialCased:
    def test_a_yesterday_that_falls_on_a_weekend_is_returned_exactly_like_any_other_day(self):
        # June 15, 2026 is a Monday, so "yesterday" is Sunday, June 14.
        # No trading-calendar exists anywhere in this app (see ADR 002's
        # Known Limitations) -- this function must never skip, shift, or
        # otherwise treat a weekend date differently from a weekday one.
        monday = date(2026, 6, 15)

        result = compute_refresh_range(None, monday)

        assert isinstance(result, RefreshRange)
        assert result.end == date(2026, 6, 14)  # the Sunday itself, untouched

    def test_a_well_known_holiday_date_inside_the_range_is_not_excluded(self):
        # Dec 25 is a US market holiday, but this function has no concept
        # of holidays at all -- it must appear in the range like any other
        # calendar day, exactly as ADR 002 requires nothing here pretend
        # to know the real trading calendar.
        today = date(2026, 12, 27)
        latest = date(2026, 12, 20)

        result = compute_refresh_range(latest, today)

        assert isinstance(result, RefreshRange)
        assert result.start <= date(2026, 12, 25) <= result.end


class TestFutureDatedLatestObservation:
    def test_a_latest_date_after_today_is_reported_as_inconsistent(self):
        latest = TODAY + timedelta(days=5)

        result = compute_refresh_range(latest, TODAY)

        assert isinstance(result, InconsistentLatestDate)
        assert result.latest_ingested_date == latest
        assert result.today == TODAY

    def test_inconsistent_result_never_silently_normalizes_the_date(self):
        latest = TODAY + timedelta(days=1)

        result = compute_refresh_range(latest, TODAY)

        assert isinstance(result, InconsistentLatestDate)
        # The original, unmodified input dates are preserved for the
        # caller to act on -- never clamped to something "safe" here.
        assert result.latest_ingested_date == latest
        assert result.today == TODAY


class TestLatestObservationEqualToToday:
    def test_is_also_reported_as_inconsistent_not_treated_as_up_to_date(self):
        result = compute_refresh_range(TODAY, TODAY)

        assert isinstance(result, InconsistentLatestDate)
        assert result.latest_ingested_date == TODAY


class TestTodayNearDateMin:
    def test_today_at_date_min_raises_rather_than_underflowing(self):
        with pytest.raises(ValueError, match="date.min"):
            compute_refresh_range(None, date.min)

    def test_today_one_day_after_date_min_clamps_the_lookback_start_instead_of_raising(self):
        today = date.min + timedelta(days=1)

        result = compute_refresh_range(None, today)

        assert isinstance(result, RefreshRange)
        assert result.end == date.min
        # A full 30-day lookback would underflow past date.min -- the
        # start is clamped there instead of raising OverflowError.
        assert result.start == date.min

    def test_overlap_start_is_also_clamped_near_date_min(self):
        today = date.min + timedelta(days=2)
        latest = date.min + timedelta(days=1)

        result = compute_refresh_range(latest, today)

        assert isinstance(result, RefreshRange)
        assert result.start == date.min


class TestInputValidation:
    def test_rejects_a_non_positive_overlap_days(self):
        with pytest.raises(ValueError):
            compute_refresh_range(YESTERDAY, TODAY, overlap_days=0)

    def test_rejects_a_non_positive_initial_lookback_days(self):
        with pytest.raises(ValueError):
            compute_refresh_range(None, TODAY, initial_lookback_days=0)

    def test_rejects_a_non_positive_max_request_span_days(self):
        with pytest.raises(ValueError):
            compute_refresh_range(YESTERDAY, TODAY, max_request_span_days=0)


class TestPurityAndDeterminism:
    def test_identical_inputs_always_produce_an_equal_result(self):
        first = compute_refresh_range(_days_back(YESTERDAY, 5), TODAY)
        second = compute_refresh_range(_days_back(YESTERDAY, 5), TODAY)

        assert first == second

    def test_never_reads_the_system_clock(self):
        # `datetime.date` is an immutable C type -- `date.today` cannot be
        # monkeypatched to assert it's never called (CPython raises
        # TypeError on the attempt). Source inspection is the reliable
        # equivalent: confirms neither this function nor any helper it
        # calls in this module references a clock-reading API at all.
        import inspect

        from app.services import refresh_policy

        source = inspect.getsource(refresh_policy)
        for forbidden in ("date.today(", "datetime.now(", "utcnow("):
            assert forbidden not in source
