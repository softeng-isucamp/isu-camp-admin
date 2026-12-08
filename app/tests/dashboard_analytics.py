from datetime import datetime, timedelta, timezone

import pytest
from flask import Flask

import dashboard as dashboard_route
from dashboard import dashboard_bp
from extensions import db
from model.app_user import AppUser, UserInfo  # noqa: F401 - AppUser registers public.user
from model.building import Building
from model.building_type import BuildingType
from model.location import Location
from model.path_point import PathPoint  # noqa: F401 - registers Pathway.path_points
from model.pathway import Pathway  # noqa: F401 - the summary route imports it
from model.pathway_allowed_mode import PathwayAllowedMode  # noqa: F401 - registers Pathway.allowed_modes
from model.route_node import RouteNode  # noqa: F401 - Pathway's foreign keys target it
from model.user_history import UserHistory
from services.dashboard_analytics import MANILA, RANGE_DAYS, manila_day
from services.search_analytics import summarize_user_searches

# A fixed "now" so bucket boundaries are assertable. 2026-10-09 18:00 UTC is
# 2026-10-10 02:00 in Manila, which is the point of choosing it: the Manila day
# is already the next date, so any test that passes here would fail if the
# bucketing used UTC.
NOW = datetime(2026, 10, 9, 18, 0, tzinfo=timezone.utc)
TODAY_MANILA = NOW.astimezone(MANILA).date()


@pytest.fixture
def app(monkeypatch):
    app = Flask(__name__)
    app.config.update(
        SQLALCHEMY_DATABASE_URI="sqlite://",
        SQLALCHEMY_TRACK_MODIFICATIONS=False,
        TESTING=True,
    )
    db.init_app(app)
    app.register_blueprint(dashboard_bp)
    monkeypatch.setattr(dashboard_route, "admin_required", lambda: (object(), None))

    with app.app_context():
        db.session.execute(db.text("ATTACH DATABASE ':memory:' AS public"))
        db.metadata.create_all(db.engine)
        # The vocabulary the migration seeds. Without it every Place reads
        # as legacy, because its classification lives in type_id now.
        db.session.add_all([
            BuildingType(type_id=index, type_name=name,
                         can_contain_locations=name in ("College", "Campus Services"))
            for index, name in enumerate(
                ("College", "Campus Services", "Food", "Parking", "Facility"), start=1
            )
        ])
        db.session.commit()
        yield app
        db.session.remove()
        db.drop_all()


def manila_noon(day_offset):
    """Noon Manila, ``day_offset`` days from the fixed today, as a UTC instant."""

    day = TODAY_MANILA + timedelta(days=day_offset)
    return datetime(day.year, day.month, day.day, 12, tzinfo=MANILA).astimezone(timezone.utc)


def add_building(identifier, name, **columns):
    """Seed a Place. "Building" means legacy, so it is stored as no type."""

    classification = columns.pop("classification", "Building")
    type_row = BuildingType.query.filter_by(type_name=classification).first()
    db.session.add(Building(
        building_id=identifier,
        building_code=f"B{identifier}",
        building_name=name,
        classification=classification,
        type_id=type_row.type_id if type_row else None,
        status=columns.pop("status", "active"),
        **columns,
    ))


def add_location(identifier, name, type_id=1, **columns):
    db.session.add(Location(
        location_id=identifier,
        location_code=f"L{identifier}",
        location_name=name,
        type_id=type_id,
        status=columns.pop("status", "active"),
        created_at=columns.pop("created_at", NOW),
        updated_at=columns.pop("updated_at", NOW),
        **columns,
    ))


def add_account(identifier, created_at, user_type):
    """An app account with its registration details, as the summary counts one."""

    db.session.add(UserInfo(id=identifier, created_at=created_at, user_type=user_type))
    db.session.add(AppUser(id=identifier, username=f"user{identifier}", info_id=identifier))


def add_search(identifier, day_offset, user_id=None, building_id=None, location_id=None):
    db.session.add(UserHistory(
        id=identifier,
        user_id=user_id,
        building_id=building_id,
        location_id=location_id,
        created_at=manila_noon(day_offset),
    ))


# ==========================================
# MANILA BUCKETING
# ==========================================

def test_a_timestamp_late_in_the_utc_day_buckets_into_the_next_manila_day():
    """The whole reason bucketing is not done in UTC.

    17:00 UTC is already 01:00 the next morning in Manila, so a Search made
    then belongs to the following day's bucket.
    """

    assert manila_day(datetime(2026, 10, 9, 17, 0, tzinfo=timezone.utc)) == \
        datetime(2026, 10, 10).date()
    assert manila_day(datetime(2026, 10, 9, 15, 59, tzinfo=timezone.utc)) == \
        datetime(2026, 10, 9).date()


def test_a_naive_timestamp_is_read_as_utc():
    """Every writer in this repository stores UTC, with or without a tzinfo."""

    assert manila_day(datetime(2026, 10, 9, 17, 0)) == datetime(2026, 10, 10).date()


# ==========================================
# OVERVIEW SEARCH COUNTS
# ==========================================

@pytest.mark.parametrize("range_key, days", [("week", 7), ("month", 30)])
def test_overview_counts_searches_in_the_window(app, range_key, days):
    midnight = datetime(
        TODAY_MANILA.year, TODAY_MANILA.month, TODAY_MANILA.day, tzinfo=MANILA
    )
    with app.app_context():
        add_building(1, "Library")
        add_building(2, "Gym")
        add_building(3, "Demolished")
        add_location(1, "Room 1", building_id=1)
        db.session.flush()
        add_search(1, 0, building_id=1)
        add_search(2, 0, building_id=1, location_id=1)
        add_search(3, 0, building_id=2)
        # Exactly the window's first and the day before it.
        add_search(4, -(days - 1), building_id=2)
        add_search(5, -days, building_id=1)
        # 23:30 Manila yesterday is out of today but in the window; 00:30 today too.
        db.session.add(UserHistory(id=6, building_id=1, created_at=midnight - timedelta(minutes=30)))
        db.session.add(UserHistory(id=7, building_id=2, created_at=midnight + timedelta(minutes=30)))
        # A Search whose Building has since been deleted is counted, not ranked.
        add_search(8, 0, building_id=3)
        db.session.flush()
        db.session.delete(db.session.get(Building, 3))
        db.session.commit()

        summary = summarize_user_searches(RANGE_DAYS[range_key], now=NOW)

    assert summary["searches"] == 7
    assert [(r["name"], r["searches"]) for r in summary["topSearched"]] == [
        ("Gym", 3), ("Library", 2), ("Room 1", 1),
    ]


# ==========================================
# ROUTE
# ==========================================

def test_year_range_routes_reject_bad_and_future_years(app):
    with app.app_context():
        client = app.test_client()
        for endpoint in ('/api/dashboard',):
            for value in ('year-9999', 'year-0001', 'year-nope'):
                assert client.get(f'{endpoint}?range={value}').status_code == 400
            assert client.get(f'{endpoint}?range=year-2020').status_code == 200


def test_year_summary_counts_searches_in_manila_year(app):
    with app.app_context():
        db.session.add_all([
            UserHistory(id=111, created_at=datetime(2020, 12, 31, 15, 59, tzinfo=timezone.utc)),
            UserHistory(id=112, created_at=datetime(2020, 12, 31, 16, 0, tzinfo=timezone.utc)),
            UserHistory(id=113, created_at=datetime(2021, 12, 31, 16, 0, tzinfo=timezone.utc)),
        ])
        db.session.commit()
        client = app.test_client()
        summary = client.get('/api/dashboard?range=year-2021').get_json()['data']
    assert summary['searches'] == 1
