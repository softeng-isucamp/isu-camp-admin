"""DTO, payload and validation-error helpers shared by the location routes."""

from flask import jsonify, request

from model.building import PLACE_CLASSIFICATIONS
from model.location import LOCATION_TYPE_IDS, LOCATION_TYPE_NAMES
from services.floor_lookup import floor_label
from services.location_photos import read_photo_change

INDOOR_TYPES = {"Room", "Office", "Laboratory", "Restroom"}
# Facility is a Building classification, never a public.location type.  It
# remains accepted here so the API can create a classified Building record.
CREATABLE_TYPES = set(LOCATION_TYPE_IDS) | PLACE_CLASSIFICATIONS


def location_floor(record, floors):
    if record.floor_id is None:
        return None
    floor = next((item for item in floors if item.floor_id == record.floor_id), None)
    if floor is None or floor.building_id != record.building_id:
        raise ValueError(f"Location {record.location_id} references an invalid Floor relationship.")
    return floor


def location_dto(record, buildings, floors):
    if record.type_id not in LOCATION_TYPE_NAMES:
        raise ValueError(f"Location {record.location_id} references an unknown location type.")
    by_id = {item.building_id: item for item in buildings}
    building = by_id.get(record.building_id)
    floor = location_floor(record, floors)
    return record.to_location_dto(building=building.building_name if building else None, floor=floor_label(floor) if floor else None)


def request_payload():
    return (request.get_json(silent=True) or {}) if request.is_json else request.form.to_dict()


def validation_error(fields=None, relationships=None):
    return jsonify({"success": False, "message": "Location validation failed.", "fields": fields or {}, "relationships": relationships or {}}), 400


def photo_change():
    """The gallery edit this request asks for, or a 400 to return as-is.

    Both upload fields land in the owner's gallery now, so there is one reader
    for them instead of a photo column written beside it.
    """
    change, cover_last_upload, error = read_photo_change(request)
    if error is not None:
        return None, False, validation_error({"photo": error})
    return change, cover_last_upload, None
