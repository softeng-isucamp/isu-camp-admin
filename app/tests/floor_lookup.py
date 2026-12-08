"""Ground Floor and 1st Floor are one storey, stored as 1.

The directory used to offer both and they named the same place. These pin
the merge, including the part that matters during a deployment: rows written
before the migration still hold 0, and must not read as a floor of their own.
"""

import pytest

from services.floor_lookup import floor_label, floor_number_from_label


class FakeFloor:
    def __init__(self, floor_number, building_id=1, floor_id=None):
        self.floor_number = floor_number
        self.building_id = building_id
        self.floor_id = floor_id


class FakeQuery:
    def __init__(self, rows):
        self.rows = rows
        self.terms = {}

    def filter_by(self, **terms):
        self.terms = terms
        return self

    def first(self):
        return next(
            (row for row in self.rows
             if all(getattr(row, key) == value for key, value in self.terms.items())),
            None,
        )


class FakeSession:
    def __init__(self):
        self.added = []

    def add(self, record):
        self.added.append(record)

    def flush(self):
        pass


# ==========================================
# LABELS
# ==========================================

@pytest.mark.parametrize("number, label", (
    (-1, "Basement"), (2, "2nd Floor"), (3, "3rd Floor"), (4, "4th Floor"), (11, "11th Floor"),
))
def test_every_other_floor_is_unchanged(number, label):
    assert floor_label(FakeFloor(number)) == label


def test_a_client_still_sending_the_old_first_floor_lands_on_the_ground_floor():
    """An older copy of the vocabulary must not open a second storey."""

    assert floor_number_from_label("1st Floor") == floor_number_from_label("Ground Floor")


# ==========================================
# RESOLVING THE ROW
# ==========================================
