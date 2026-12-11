import logging

from flask import Blueprint, jsonify, request

from auth import admin_required, permission_error
from extensions import db
from model.audit_log import AuditLog
from model.building import (
    PARENT_MUST_HOLD_LOCATIONS,
    PLACE_CLASSIFICATIONS,
    UNSUPPORTED_CLASSIFICATION,
    Building,
)
from model.floor import Floor
from model.location import LOCATION_TYPE_IDS, Location
from model.record_status import normalized_status as _normalized_status
from services.audit import log_audit
from services.place_classification import resolve_place_type as _resolve_place_type
from services.floor_lookup import floor_number_from_label as _floor_number_from_label
from services.floor_lookup import resolve_floor as _resolve_floor
from services.geometry import polygon_feature_anchor as _polygon_feature_anchor
from services.geometry import polygon_error as _polygon_error
from services.location_listing import list_location_page
from services.location_validation import (
    CREATABLE_TYPES,
    INDOOR_TYPES,
    location_dto as _location_dto,
    photo_change as _photo_change,
    request_payload as _request_payload,
    validation_error as _validation_error,
)
from services.location_photos import apply_gallery

location_bp = Blueprint("location", __name__, url_prefix="/api/locations")

TYPE_IDS = LOCATION_TYPE_IDS
logger = logging.getLogger(__name__)


def _all_locations():
    try:
        return Location.query.order_by(Location.location_id.asc()).all()
    except Exception:
        logger.exception("Failed to load locations")
        raise


def _all_buildings():
    try:
        return Building.query.order_by(Building.building_id.asc()).all()
    except Exception:
        logger.exception("Failed to load buildings")
        raise


def _all_floors():
    try:
        return Floor.query.order_by(Floor.floor_id.asc()).all()
    except Exception:
        logger.exception("Failed to load floors")
        raise


def _validate(data, records, buildings):
    fields, relationships = {}, {}

    name = str(data.get("name", "")).strip()
    code = str(data.get("code", "")).strip()

    location_type = data.get("type")
    parent_id = data.get("parentId")

    floor_level = str(
        data.get("floor", "") or ""
    ).strip()

    floor_number = _floor_number_from_label(floor_level)

    # Basic validation
    if not name:
        fields["name"] = "Location name is required."

    if not code:
        fields["code"] = "Location code is required."

    if location_type not in CREATABLE_TYPES:
        fields["type"] = UNSUPPORTED_CLASSIFICATION

    building = None

    # Place: everything outdoors on the map, whatever it is classified as.
    if location_type in PLACE_CLASSIFICATIONS:
        building = None

        # A Place stands on the map in its own right. Checked here rather
        # than in the trailing branch below, which this one now shadows, so
        # the rule covers every classification instead of only the ones that
        # used to fall through.
        if parent_id not in (None, ""):
            fields["parentId"] = (
                "Only Indoor Locations can belong to a Building."
            )

    # Indoor Location
    elif location_type in INDOOR_TYPES:

        if parent_id in (None, ""):
            fields["parentId"] = (
                "A Building is required for an Indoor Location."
            )

        else:
            try:
                building = next(
                    (
                        item
                        for item in buildings
                        if item.building_id == int(parent_id)
                    ),
                    None,
                )

            except (TypeError, ValueError):
                building = None

            if building is None:
                relationships["parentId"] = (
                    "The selected Building does not exist."
                )
            elif not building.can_contain_locations:
                # Food, Parking and Facility are places you go to, not places
                # with rooms in them. Legacy Places still accept Locations
                # until Phase 3.
                relationships["parentId"] = PARENT_MUST_HOLD_LOCATIONS

        if not floor_level or floor_level == "Unspecified Floor":
            fields["floor"] = (
                "A specific Floor Level is required for a new Indoor Location."
            )
        elif floor_number is None:
            fields["floor"] = "Select a valid Floor Level."

    elif parent_id not in (None, ""):
        fields["parentId"] = (
            "Only Indoor Locations can belong to a Building."
        )

    if location_type in PLACE_CLASSIFICATIONS and floor_level:
        fields["floor"] = (
            "Building classifications cannot have a Floor Level."
        )

    # Both tables carry the column now, so every type persists its own
    # status. A caller that omits the field gets the default a new row would
    # have had anyway.
    # A Place's classification travels as a name and is stored as an id.
    # There is no current Place on a create, so "Building" is always refused
    # here: legacy is something only existing rows may be.
    place_type_id = None
    if location_type in PLACE_CLASSIFICATIONS and "type" not in fields:
        place_type_id, classification_error = _resolve_place_type(location_type)
        if classification_error:
            fields["type"] = classification_error

    status = _normalized_status(data.get("status"))

    if status is None:
        fields["status"] = "Select either Active or Inactive."

    # Duplicate code validation
    duplicate = next(
        (
            item
            for item in records
            if item.location_code.lower() == code.lower()
        ),
        None,
    )

    if duplicate is None:
        duplicate = next(
            (
                item
                for item in buildings
                if item.building_code.lower() == code.lower()
            ),
            None,
        )

    if duplicate:
        return (
            None,
            (
                jsonify(
                    {
                        "success": False,
                        "message": "Location code already exists.",
                        "fields": {
                            "code": "Location code must be unique."
                        },
                    }
                ),
                409,
            ),
        )

    polygon_coordinates = data.get("polygonCoordinates")
    if polygon_coordinates is not None:
        polygon_error = _polygon_error(polygon_coordinates)
        if polygon_error:
            fields["polygonCoordinates"] = polygon_error

    if fields or relationships:
        return None, _validation_error(
            fields,
            relationships
        )

    return {
        "name": name,
        "code": code,
        "type": location_type,
        "type_id": TYPE_IDS.get(location_type),
        "building_id": (
            building.building_id
            if building
            else None
        ),
        "floor_number": floor_number,
        "description": data.get(
            "function",
            data.get("description")
        ),
        "keywords": data.get("keywords"),
        "status": status,

        # Resolved from the classification name above.
        "building_type_id": place_type_id,

        # NEW:
        "polygon_coordinates": polygon_coordinates,
    }, None


@location_bp.route("", methods=["GET"])
def list_locations():

    _, error = admin_required()

    if error:
        return error

    try:
        records = _all_locations()
        buildings = _all_buildings()
        floors = _all_floors()
        return jsonify(
            list_location_page(
                records,
                buildings,
                floors,
                request.args,
                _location_dto,
                lambda building: building.to_location_dto(),
            )
        ), 200

    except ValueError as error:

        # The detail - which row, which unknown type id - is for whoever fixes
        # the data, not for the response: it names storage the administrator
        # cannot act on, and the browser is not the only thing that reads it.
        logger.warning(
            "Invalid persisted location data: %s",
            error
        )

        return jsonify(
            {
                "success": False,
                "message": "Failed to list locations."
            }
        ), 500

    except Exception:

        logger.exception(
            "Failed to list locations"
        )

        return jsonify(
            {
                "success": False,
                "message": "Failed to list locations."
            }
        ), 500


@location_bp.route("/<int:location_id>/history", methods=["GET"])
def location_history(location_id):
    """Return only the audit history belonging to one Campus Location."""
    _, error = admin_required()
    if error:
        return error

    try:
        location = Location.query.filter_by(location_id=location_id).first()
        building = Building.query.filter_by(building_id=location_id).first()
        requested_type = request.args.get("type")
        if requested_type in INDOOR_TYPES:
            building = None
        elif requested_type in PLACE_CLASSIFICATIONS:
            location = None
        elif location is not None:
            building = None
        if location is None and building is None:
            return jsonify({"success": False, "message": "Location not found."}), 404

        target = "Building" if building is not None else "Location"
        records = AuditLog.query.filter_by(target_id=str(location_id), target=target).order_by(
            AuditLog.created_at.desc()
        ).all()
        return jsonify({
            "items": [record.to_dict() for record in records],
            "total": len(records),
            "page": 1,
            "pageSize": max(len(records), 20),
        }), 200
    except Exception:
        logger.exception("Failed to get location history")
        return jsonify({"success": False, "message": "Failed to get location history."}), 500


@location_bp.route("", methods=["POST"])
def create_location():

    admin, error = admin_required()

    if error:
        return error

    # Creating a record is the "add" permission wherever it happens, so this
    # answers the same 403 as every other create in the portal.
    if denied := permission_error(admin, "add"):
        return denied

    try:

        records = _all_locations()
        buildings = _all_buildings()

    except Exception:

        return jsonify(
            {
                "success": False,
                "message": "Failed to create location."
            }
        ), 500

    # Get request data
    data = _request_payload()
    if not isinstance(data, dict):
        return _validation_error({
            "request": "Location updates must be an object.",
        })

    values, error = _validate(
        data,
        records,
        buildings
    )

    if error:
        return error

    gallery_change, cover_last_upload, error = _photo_change()

    if error:
        return error

    try:

        # ==================================================
        # BUILDING CREATION
        # ==================================================

        if values.get("type") in PLACE_CLASSIFICATIONS:

            latitude = longitude = None
            if values["polygon_coordinates"] is not None:
                latitude, longitude = _polygon_feature_anchor(
                    values["polygon_coordinates"]
                )

            building = Building(
                building_code=values["code"],
                building_name=values["name"],
                description=values["description"],
                keywords=values["keywords"],
                classification=values["type"],
                type_id=values["building_type_id"],
                status=values["status"],
                latitude=latitude,
                longitude=longitude,

                # NEW:
                # Save polygon coordinates
                polygon_coordinates=values[
                    "polygon_coordinates"
                ],
            )

            db.session.add(building)

            db.session.flush()
            gallery_error = apply_gallery(building, gallery_change, cover_last_upload)
            if gallery_error:
                db.session.rollback()
                return _validation_error({"photo": gallery_error})
            log_audit("Admin", None, "create", "Building", building.building_id, building.building_name)

            db.session.commit()

            return jsonify(
                building.to_location_dto()
            ), 201

        # ==================================================
        # NORMAL LOCATION CREATION
        # ==================================================

        floor_id = (
            _resolve_floor(Floor, db.session, values["building_id"], values["floor_number"]).floor_id
            if values["floor_number"] is not None
            else None
        )

        location = Location(
            building_id=values["building_id"],
            floor_id=floor_id,
            type_id=values["type_id"],
            location_code=values["code"],
            location_name=values["name"],
            description=values["description"],
            keywords=values["keywords"],
            status=values["status"],
        )

        db.session.add(location)

        db.session.flush()
        gallery_error = apply_gallery(location, gallery_change, cover_last_upload)
        if gallery_error:
            db.session.rollback()
            return _validation_error({"photo": gallery_error})
        log_audit("Admin", None, "create", "Location", location.location_id, location.location_name)

        db.session.commit()

        return jsonify(
            _location_dto(
                location,
                buildings,
                _all_floors()
            )
        ), 201

    except Exception:

        logger.exception(
            "Failed to create location"
        )

        db.session.rollback()

        return jsonify(
            {
                "success": False,
                "message": "Failed to create location."
            }
        ), 500
