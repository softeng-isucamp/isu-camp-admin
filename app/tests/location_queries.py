"""Query-level guards for the Locations update path.

The rest of this suite drives the handlers with fake sessions, which cannot show
which columns the ORM actually selects. These tests use a real session so that a
regression which reloads photo bytes, or re-reads the row after the commit,
fails here rather than only showing up as a slow request.
"""

import itertools
import re

import pytest
from flask import Flask
from sqlalchemy import event

import actions as actions_module
from actions import actions_bp
import location as location_module
from location import location_bp
from extensions import db
from model.audit_log import AuditLog  # noqa: F401  registered for create_all
from model.building import Building
from model.building_photo import BuildingPhoto
from model.floor import Floor
from model.location import Location
from model.location_photo import LocationPhoto

# Large enough that fetching it would be the dominant cost of a request.
PNG_BYTES = bytes.fromhex("89504e470d0a1a0a") + b"pixels" * 8192

# An image column in a SELECT list. Since the mirrored photo columns were
# dropped, ``content`` on one of the two gallery tables is the only one left.
PHOTO_COLUMN = re.compile(r"\.content(?![_a-zA-Z])")


class QueryLog(list):
    def selects(self, table=None):
        # Matched on a word boundary: ``public.building`` must not count the
        # ``public.building_photo`` subquery that rides along with every row.
        pattern = re.compile(rf"public\.{re.escape(table)}\b") if table else None
        return [
            sql for sql in self
            if sql.startswith("SELECT") and (pattern is None or pattern.search(sql))
        ]

    def selecting_photo_bytes(self):
        return [sql for sql in self.selects() if PHOTO_COLUMN.search(sql)]

    def after(self, prefix):
        """Statements from the first one starting with ``prefix`` onwards."""
        for index, sql in enumerate(self):
            if sql.startswith(prefix):
                return QueryLog(self[index:])
        raise AssertionError(f"no statement started with {prefix!r}: {list(self)}")


@pytest.fixture
def client(monkeypatch):
    """A real SQLite-backed app seeded with photo-carrying rows."""
    app = Flask(__name__)
    app.config["SQLALCHEMY_DATABASE_URI"] = "sqlite://"
    app.config["SQLALCHEMY_TRACK_MODIFICATIONS"] = False
    app.register_blueprint(actions_bp)
    app.register_blueprint(location_bp)
    db.init_app(app)
    monkeypatch.setattr(actions_module, "admin_required", lambda: (object(), None))
    monkeypatch.setattr(location_module, "admin_required", lambda: (object(), None))
    # public.audit_log.id is a Postgres identity column, which SQLite will not
    # fill in. Audit writes are covered elsewhere; these tests are about reads.
    monkeypatch.setattr(actions_module, "log_audit", lambda *args: None)

    counter = itertools.count(1000)

    def _assign_photo_id(mapper, connection, target):
        # photo_id is a Postgres identity column on both gallery tables, which
        # SQLite will not fill in for a BIGINT primary key.
        if target.photo_id is None:
            target.photo_id = next(counter)

    for model in (BuildingPhoto, LocationPhoto):
        event.listen(model, "before_insert", _assign_photo_id)

    log = QueryLog()
    with app.app_context():
        # public.* is a Postgres schema; SQLite reaches it as an attached database.
        db.session.execute(db.text("attach database ':memory:' as public"))
        db.create_all()
        db.session.add_all(
            Building(
                building_id=identifier,
                building_code=f"B-{identifier}",
                building_name=f"Building {identifier}",
                classification="Building",
                description="before",
            )
            for identifier in range(1, 21)
        )
        # Seeded so resolve_floor finds a Ground Floor instead of inserting one:
        # public.floor.floor_id is a Postgres identity column.
        db.session.add(Floor(floor_id=1, building_id=1, floor_number=0))
        db.session.add(
            Location(
                location_id=101,
                building_id=1,
                type_id=1,
                floor_id=1,
                location_code="ENG-101",
                location_name="Room 101",
                description="before",
            )
        )
        db.session.flush()
        # Every seeded owner carries a cover photo, so ``hasPhoto`` is true
        # across the board and a regression that reads images shows up.
        db.session.add_all(
            BuildingPhoto(
                building_id=identifier, position=0, filename="cover.png",
                mime_type="image/png", content=PNG_BYTES, is_cover=True,
            )
            for identifier in range(1, 21)
        )
        db.session.add(
            LocationPhoto(
                location_id=101, position=0, filename="cover.png",
                mime_type="image/png", content=PNG_BYTES, is_cover=True,
            )
        )
        db.session.commit()

        @event.listens_for(db.engine, "after_cursor_execute")
        def _record(conn, cursor, statement, parameters, context, executemany):
            log.append(" ".join(statement.split()))

        yield app.test_client(), log, app

    for model in (BuildingPhoto, LocationPhoto):
        event.remove(model, "before_insert", _assign_photo_id)


def _cover(app, model, column, owner_id):
    """The owner's cover row as ``(photo_id, content)``, or None."""
    with app.app_context():
        photo = (
            model.query
            .options(db.undefer(model.content))
            .filter_by(**{column: owner_id, "is_cover": True})
            .first()
        )
        return None if photo is None else (photo.photo_id, photo.content)


def _gallery_rows(app, owner_id=1):
    with app.app_context():
        return [
            (photo.photo_id, photo.position, photo.is_cover)
            for photo in BuildingPhoto.query.filter_by(building_id=owner_id)
            .order_by(BuildingPhoto.position).all()
        ]


def test_removing_the_last_photo_leaves_the_owner_with_no_cover(client):
    http, log, app = client
    photo_id = _cover(app, BuildingPhoto, "building_id", 1)[0]
    log.clear()

    response = http.put(
        "/api/actions/locations/1",
        data={
            "name": "Building 1", "code": "B-1", "type": "Building",
            "removePhotoIds": f"[{photo_id}]",
        },
        content_type="multipart/form-data",
    )

    assert response.status_code == 200, response.get_json()
    assert _gallery_rows(app) == []
    assert _cover(app, BuildingPhoto, "building_id", 1) is None
    assert response.get_json()["hasPhoto"] is False


def test_gallery_metadata_listing_does_not_read_the_images(client):
    http, log, app = client
    with app.app_context():
        BuildingPhoto.query.filter_by(building_id=1).delete()
        db.session.add_all(
            BuildingPhoto(
                photo_id=index, building_id=1, position=index - 1,
                filename=f"photo-{index}.png", mime_type="image/png",
                content=PNG_BYTES, is_cover=index == 1,
            )
            for index in (1, 2, 3)
        )
        db.session.commit()
    log.clear()

    response = http.get("/api/actions/locations/1/photos?type=Building")

    assert response.status_code == 200, response.get_json()
    assert [item["name"] for item in response.get_json()["items"]] == [
        "photo-1.png", "photo-2.png", "photo-3.png",
    ]
    assert log.selecting_photo_bytes() == []


def test_serving_one_gallery_photo_reads_only_that_photo(client):
    http, log, app = client
    wanted = bytes.fromhex("ffd8ff") + b"wanted" * 512
    with app.app_context():
        BuildingPhoto.query.filter_by(building_id=1).delete()
        db.session.add_all([
            BuildingPhoto(photo_id=1, building_id=1, position=0, filename="a.png",
                          mime_type="image/png", content=PNG_BYTES, is_cover=True),
            BuildingPhoto(photo_id=2, building_id=1, position=1, filename="b.jpg",
                          mime_type="image/jpeg", content=wanted, is_cover=False),
        ])
        db.session.commit()
    log.clear()

    response = http.get("/api/actions/locations/1/photos/2?type=Building")

    assert response.status_code == 200
    assert response.data == wanted
    # One statement carries an image, and it is the one row asked for.
    assert len(log.selecting_photo_bytes()) == 1


def test_a_buildings_photos_and_its_locations_are_addressed_separately(client):
    """The two galleries are independent tables keyed by their own owner.

    Building 1 and Location 101 both exist; before the split they shared one
    table and one id space, so the wrong owner_type could serve the wrong image.
    """
    http, _, app = client

    building = http.get("/api/actions/locations/1/photos?type=Building")
    indoor = http.get("/api/actions/locations/101/photos?type=Room")

    assert building.status_code == 200 and indoor.status_code == 200
    assert len(building.get_json()["items"]) == 1
    assert len(indoor.get_json()["items"]) == 1
    with app.app_context():
        assert BuildingPhoto.query.filter_by(building_id=101).count() == 0
        assert LocationPhoto.query.filter_by(location_id=1).count() == 0


# Room is seeded; the other three Indoor types are added per test so every
# type named in the directory contract is covered, not just the one.
INDOOR_TYPES = (("Room", 1, 101), ("Laboratory", 2, 102), ("Office", 3, 103), ("Restroom", 5, 104))


def _seed_indoor_types(app):
    with app.app_context():
        db.session.add_all(
            Location(
                location_id=location_id, building_id=1, type_id=type_id, floor_id=1,
                location_code=f"ENG-{location_id}", location_name=f"{name} {location_id}",
                description="before",
            )
            for name, type_id, location_id in INDOOR_TYPES if location_id != 101
        )
        db.session.commit()


def _retire(http, name, location_id, status):
    return http.put(f"/api/actions/locations/{location_id}", json={
        "name": f"{name} {location_id}" if location_id != 101 else "Room 101",
        "code": f"ENG-{location_id}", "type": name,
        "parentId": "1", "floor": "Ground Floor", "status": status,
    })


@pytest.mark.parametrize("name,type_id,location_id", INDOOR_TYPES)
def test_every_indoor_type_persists_inactive_and_back_to_active(client, name, type_id, location_id):
    """Room, Laboratory, Office and Restroom all keep the choice they are sent."""
    http, _, app = client
    _seed_indoor_types(app)

    retired = _retire(http, name, location_id, "Inactive")
    assert retired.status_code == 200, retired.get_json()
    assert retired.get_json()["status"] == "Inactive"
    with app.app_context():
        assert db.session.get(Location, location_id).status == "inactive"

    # A fresh read, not the mutation's own projection.
    reread = http.get("/api/locations?pageSize=100").get_json()
    assert next(item for item in reread["items"] if item["id"] == str(location_id))["status"] == "Inactive"

    revived = _retire(http, name, location_id, "Active")
    assert revived.status_code == 200, revived.get_json()
    assert revived.get_json()["status"] == "Active"
    with app.app_context():
        assert db.session.get(Location, location_id).status == "active"


def test_directory_status_filter_reflects_the_saved_indoor_status(client):
    """?status= filters Indoor Locations by what is stored, not a constant."""
    http, _, app = client
    _seed_indoor_types(app)
    _retire(http, "Laboratory", 102, "Inactive")

    inactive = http.get("/api/locations?status=Inactive&pageSize=100").get_json()
    active = http.get("/api/locations?status=Active&pageSize=100").get_json()

    assert [item["id"] for item in inactive["items"]] == ["102"]
    assert "102" not in {item["id"] for item in active["items"]}
    assert "101" in {item["id"] for item in active["items"]}
