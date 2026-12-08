"""Place classifications: the vocabulary, and resolving a name to a type.

Everything outdoors on the campus map is a Place, and its classification is
what the User App filters on. ``classification`` used to say only "Building"
or "Facility", which separates nothing; ``building.type_id`` is now the
source of truth and NULL means legacy.

The route and model rules live here; the two route modules' own behaviour is
covered in tests/location.py and tests/actions.py.
"""

import pytest

from model.building import (
    LEGACY_CLASSIFICATION,
    PLACE_CLASSIFICATIONS,
    UNSUPPORTED_CLASSIFICATION,
    Building,
)
from services import place_classification


ASSIGNABLE = ("College", "Campus Services", "Food", "Parking", "Facility")
HOLDS_LOCATIONS = {"College", "Campus Services"}


class FakeType:
    def __init__(self, type_id, type_name, can_contain_locations=False, description=None):
        self.type_id = type_id
        self.type_name = type_name
        self.can_contain_locations = can_contain_locations
        self.description = description


VOCABULARY = {
    name: FakeType(index, name, name in HOLDS_LOCATIONS, f"{name} description")
    for index, name in enumerate(ASSIGNABLE, start=1)
}


@pytest.fixture
def vocabulary(monkeypatch):
    """The seeded types, without a database."""

    monkeypatch.setattr(place_classification, "find_type", VOCABULARY.get)
    monkeypatch.setattr(
        place_classification, "find_type_by_id",
        lambda type_id: next(
            (row for row in VOCABULARY.values() if row.type_id == type_id), None
        ),
    )
    return VOCABULARY


# ==========================================
# THE CONSTANTS
# ==========================================

def test_every_classification_is_named_once_and_includes_legacy():
    assert PLACE_CLASSIFICATIONS == set(ASSIGNABLE) | {"Building"}


def test_campus_services_keeps_its_space():
    """The User App filters on the exact string."""

    assert "Campus Services" in PLACE_CLASSIFICATIONS
    assert "CampusServices" not in PLACE_CLASSIFICATIONS


# ==========================================
# RESOLVING A NAME TO A TYPE
# ==========================================

def test_the_wrong_case_is_refused_rather_than_guessed(vocabulary):
    """Two spellings of one classification must not both reach the directory."""

    _, error = place_classification.resolve_place_type("campus services")

    assert error == UNSUPPORTED_CLASSIFICATION


# ==========================================
# LEGACY
# ==========================================

class FakePlace:
    def __init__(self, type_id=None, building_id=1):
        self.type_id = type_id
        self.building_id = building_id


def test_a_new_place_may_not_be_created_as_legacy(vocabulary):
    """type_id IS NULL is what Phase 2 exists to clear; no new ones."""

    type_id, error = place_classification.resolve_place_type(LEGACY_CLASSIFICATION)

    assert type_id is None
    assert error == UNSUPPORTED_CLASSIFICATION


# ==========================================
# RECLASSIFICATION GUARD
# ==========================================

def test_an_empty_place_may_become_anything(vocabulary):
    assert place_classification.reclassification_error(
        FakePlace(type_id=1), vocabulary["Parking"].type_id, has_indoor_locations=False
    ) is None


# ==========================================
# THE DTO
# ==========================================

def _place(type_row):
    building = Building(
        building_id=1, building_code="B-1", building_name="CAS Canteen",
        classification="Food", status="active",
    )
    building.building_type = type_row
    return building


def test_a_legacy_place_reports_building():
    """type_id IS NULL is the only legitimate source of "Building"."""

    assert _place(None).to_location_dto()["type"] == LEGACY_CLASSIFICATION

