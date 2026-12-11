from datetime import datetime, timedelta, timezone

import pytest
from flask import Flask

import dashboard as dashboard_module
from dashboard import dashboard_bp
from extensions import db
from model.audit_log import AuditLog
from model.app_user import AppUser, UserInfo
from model.building import Building
from model.building_type import BuildingType
from model.location import Location
from model.path_point import PathPoint  # noqa: F401 - registers Pathway.path_points relationship
from model.pathway import Pathway
from model.pathway_allowed_mode import PathwayAllowedMode  # noqa: F401 - registers Pathway.allowed_modes relationship
from model.route_node import RouteNode
from model.user_history import UserHistory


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
    monkeypatch.setattr(dashboard_module, "admin_required", lambda: (object(), None))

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


def test_dashboard_summarizes_counts_and_recent_activity(app):
    now = datetime.now(timezone.utc)
    with app.app_context():
        db.session.add_all([
            Building(building_id=1, building_code="ENG", building_name="Engineering Hall", classification="Building"),
            Building(building_id=2, building_code="LIB", building_name="Library", classification="Building"),
            AppUser(id=1, username="student01"),
            Location(location_id=1, building_id=1, type_id=3, location_code="ENG-201", location_name="Dean's Office"),
            Location(location_id=2, building_id=1, type_id=1, location_code="ENG-202", location_name="Room 202"),
            RouteNode(node_id=1, building_id=1, latitude=1.0, longitude=1.0, node_type="entrance"),
            RouteNode(node_id=2, building_id=2, latitude=2.0, longitude=2.0, node_type="entrance"),
            Pathway(pathway_id=1, source_node_id=1, destination_node_id=2, path_type="Walkway", status="active"),
            Pathway(pathway_id=2, source_node_id=2, destination_node_id=1, path_type="Walkway", status="closed"),
            AuditLog(id=1, created_at=now - timedelta(days=1), category="Admin", actor="admin01", action="create", target="Building", target_id="1"),
            AuditLog(id=2, created_at=now - timedelta(days=40), category="Admin", actor="admin01", action="create", target="Building", target_id="2"),
            AuditLog(id=3, created_at=now - timedelta(hours=1), category="Admin", actor="admin01", action="update", target="Room 202"),
        ])
        db.session.commit()

    response = app.test_client().get("/api/dashboard?range=week")

    assert response.status_code == 200
    data = response.json["data"]
    assert data["buildings"] == 2
    assert data["indoorLocations"] == 2
    assert data["users"] == 1
    assert data["usersByType"] == {"student": 0, "teacher": 0, "visitor": 0}
    assert data["locations"] == 4
    assert data["pathways"] == 1
    assert data["buildingChange"] == 1
    assert data["searches"] == 0
    assert data["topSearched"] == []
    assert [entry["id"] for entry in data["recent"]] == ["3", "1", "2"]


def test_dashboard_ranks_selected_indoor_locations_without_double_counting_their_building(app):
    now = datetime.now(timezone.utc)
    with app.app_context():
        db.session.add_all([
            AppUser(id=1, username="student01"),
            Building(building_id=1, building_code="ENG", building_name="Engineering Hall", classification="Building"),
            Building(building_id=2, building_code="LIB", building_name="Library", classification="Building"),
            Location(location_id=1, building_id=2, type_id=1, location_code="ENG-201", location_name="Room 201"),
            UserHistory(id=1, user_id=1, building_id=1, location_id=1, created_at=now - timedelta(hours=2)),
            UserHistory(id=2, user_id=1, building_id=1, location_id=1, created_at=now - timedelta(hours=1)),
            UserHistory(id=3, user_id=1, building_id=2, created_at=now - timedelta(minutes=30)),
            UserHistory(id=4, user_id=1, building_id=1, created_at=now - timedelta(minutes=15)),
        ])
        db.session.commit()

    response = app.test_client().get("/api/dashboard?range=week")

    assert response.status_code == 200
    assert response.json["data"]["searches"] == 4
    assert response.json["data"]["topSearched"] == [
        {
            "rank": "1",
            "locationId": "Room:1",
            "name": "Room 201",
            "context": "Engineering Hall",
            "searches": 2,
        },
        {
            "rank": "2",
            "locationId": "Building:1",
            "name": "Engineering Hall",
            "context": "Building",
            "searches": 1,
        },
        {
            "rank": "3",
            "locationId": "Building:2",
            "name": "Library",
            "context": "Building",
            "searches": 1,
        },
    ]


def test_dashboard_counts_account_types_independently_of_the_selected_range(app):
    with app.app_context():
        db.session.add_all([
            UserInfo(id=1, created_at=datetime.now(timezone.utc) - timedelta(days=400), user_type="Visitor"),
            AppUser(id=1, username="long-standing-visitor", info_id=1),
        ])
        db.session.commit()

    client = app.test_client()
    split = {"student": 0, "teacher": 0, "visitor": 1}

    assert client.get("/api/dashboard?range=week").json["data"]["usersByType"] == split
    assert client.get("/api/dashboard?range=month").json["data"]["usersByType"] == split
    assert client.get("/api/dashboard?range=all").json["data"]["usersByType"] == split


def test_dashboard_rejects_invalid_range(app):
    response = app.test_client().get("/api/dashboard?range=year")

    assert response.status_code == 400
    assert response.json["success"] is False

