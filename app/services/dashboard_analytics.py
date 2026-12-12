"""Date windows and Search history shared by the dashboard and Analytics pages.

Ranges bucket on Asia/Manila days: daily buckets for week and month, seven-day
buckets for all time, each bucket labelled with its first Manila day, matching
``services/fixtures/dashboardAnalytics.ts``.

Searches come from ``public."UserHistory"``, one row per navigation session -
see the Usage analytics section of CONTEXT.md for what counts as a Search.
"""

from datetime import date, datetime, timedelta, timezone
import re

from extensions import db
from model.app_user import AppUser, UserInfo
from model.user_history import UserHistory

# A fixed +08:00 rather than ZoneInfo("Asia/Manila"): the Philippines has not
# observed DST since 1978, so the offset is the whole of the rule, the frontend
# fixture buckets on the same fixed offset, and ZoneInfo needs the tzdata
# package on Windows, where this is developed. One offset, one answer, no
# dependency that can be missing on a teammate's machine.
MANILA = timezone(timedelta(hours=8))

# Days in the current period. None is every day there is data for.
RANGE_DAYS = {"week": 7, "month": 30, "all": None}

# All time is bucketed weekly so a long history stays a readable line.
RANGE_BUCKET_DAYS = {"week": 1, "month": 1, "all": 7}

# A Facility is a Building for the purpose of these charts, as the frontend's
# DestinationType says.
DESTINATION_TYPES = ("Building", "Room", "Laboratory", "Office", "Restroom")

def manila_day(moment):
    """The Manila calendar date a timestamp falls on."""

    if moment is None:
        return None
    # A naive timestamp is read as UTC, which is what the database stores and
    # what every writer in this repository passes.
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    return moment.astimezone(MANILA).date()


def _day_span(start, end):
    """Every date from ``start`` to ``end`` inclusive."""

    return [start + timedelta(days=offset) for offset in range((end - start).days + 1)]


def _bucket_starts(days, size):
    """The first day of each bucket, in order."""

    return [days[index] for index in range(0, len(days), size)]


def _bucket_of(day, days, size):
    """Which bucket start a day belongs to, or None if it is outside the window."""

    try:
        position = days.index(day)
    except ValueError:
        return None
    return days[position - (position % size)]


def _history_rows(start=None, end=None):
    """Search rows in a Manila date window, as ``(day, user_id, building, location)``.

    Read into Python rather than grouped in SQL because the bucket boundaries
    are Manila dates while the column is UTC, and because the same rows feed
    four different groupings - day, user, destination and destination type.
    One pass over a table of this size is cheaper than four date-shifted
    aggregate queries, and it keeps the SQLite the tests run on honest.
    """

    query = db.session.query(
        UserHistory.created_at,
        UserHistory.user_id,
        UserHistory.building_id,
        UserHistory.location_id,
    )
    if start is not None:
        # One day of slack at each edge, because the UTC column and the Manila
        # window disagree by eight hours.
        query = query.filter(UserHistory.created_at >= _utc_floor(start))
    if end is not None:
        query = query.filter(UserHistory.created_at < _utc_ceiling(end))

    rows = []
    for created_at, user_id, building_id, location_id in query.all():
        day = manila_day(created_at)
        if day is None:
            continue
        if start is not None and day < start:
            continue
        if end is not None and day > end:
            continue
        rows.append((day, user_id, building_id, location_id))
    return rows


def _utc_floor(day):
    """The UTC instant Manila's ``day`` begins."""

    return datetime(day.year, day.month, day.day, tzinfo=MANILA).astimezone(timezone.utc)


def _utc_ceiling(day):
    """The UTC instant after Manila's ``day`` ends."""

    return _utc_floor(day + timedelta(days=1))


def search_window(days, now=None):
    """The UTC ``(start, end)`` of the last ``days`` Manila calendar days.

    Today and the ``days - 1`` days before it, the window the Analytics tab
    calls the current period. The Overview summary reads through this too, so
    the two screens count the same Searches.
    """

    today = manila_day(now or datetime.now(timezone.utc))
    return _utc_floor(today - timedelta(days=days - 1)), _utc_ceiling(today)


def _app_accounts():
    """App accounts joined to their registration details.

    Registrations are counted from accounts that have registration details, so
    an orphan ``userInfo`` row with no account is not a registration. An account
    without details, or with an unrecognized type, still counts in Registered
    Users on the summary but not in the registrations chart.
    """

    return db.session.query(AppUser).join(UserInfo, AppUser.info_id == UserInfo.id)


def earliest_analytics_day():
    """The first Manila day with any Search or registration, or None."""

    first_search = db.session.query(db.func.min(UserHistory.created_at)).scalar()
    first_signup = _app_accounts().with_entities(db.func.min(UserInfo.created_at)).scalar()
    days = [day for day in (manila_day(first_search), manila_day(first_signup)) if day]
    return min(days) if days else None


def calendar_year(key, today):
    if not re.fullmatch(r"year-[0-9]{4}", key):
        return None
    year = int(key[5:])
    return year if 1900 <= year <= today.year else None


def valid_range(key, now=None):
    return key in RANGE_DAYS or calendar_year(key, manila_day(now or datetime.now(timezone.utc))) is not None


def year_window(year, today):
    return _utc_floor(date(year, 1, 1)), _utc_ceiling(min(date(year, 12, 31), today))


def _period(range_key, today):
    """``(days, previous_days)`` as inclusive lists of Manila dates.

    All time has no comparison baseline, so its previous period is empty - the
    response reports null for it.
    """

    year = calendar_year(range_key, today)
    if year is not None:
        return _day_span(date(year, 1, 1), min(date(year, 12, 31), today)), []
    length = RANGE_DAYS[range_key]

    if length is None:
        start = earliest_analytics_day() or today
        # A window that starts after today would be empty; one day is the floor.
        return _day_span(min(start, today), today), []

    start = today - timedelta(days=length - 1)
    previous_end = start - timedelta(days=1)
    return _day_span(start, today), _day_span(previous_end - timedelta(days=length - 1), previous_end)


def _has_text(value):
    return bool(value and value.strip())

