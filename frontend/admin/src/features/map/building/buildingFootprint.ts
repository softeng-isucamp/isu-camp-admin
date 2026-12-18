import { PLACE_CLASSIFICATIONS } from "../../../types";
import type { Building, Location, PlaceClassification, RecordStatus } from "../../../types";
import type { WorkingOperation } from "../types";
import {
  geometryOnCampus,
  pointInPolygon,
  type MapPoint,
} from "../campusBoundary";
import {
  polygonIsNonDegenerate,
  polygonSelfIntersects,
} from "../mapEditing";

export interface BuildingIdentityInput {
  name: string;
  code: string;
  classification?: PlaceClassification;
  function?: string;
  keywords?: string;
  status?: RecordStatus;
}

export type BuildingValidationField = "geometry" | "classification" | "name" | "code" | "function" | "status";

export interface BuildingValidationIssue {
  field: BuildingValidationField;
  message: string;
}

export interface BuildingOverlapWarning {
  overlappingBuildingId: string;
  message: string;
  advisory: true;
}

type PolygonBounds = [number, number, number, number];

const orientation = (
  aLat: number,
  aLng: number,
  bLat: number,
  bLng: number,
  cLat: number,
  cLng: number,
): number => {
  const val = (bLat - aLat) * (cLng - aLng) - (bLng - aLng) * (cLat - aLat);
  return Math.abs(val) < Number.EPSILON ? 0 : val > 0 ? 1 : 2;
};

const onSegment = (
  aLat: number,
  aLng: number,
  bLat: number,
  bLng: number,
  cLat: number,
  cLng: number,
): boolean =>
  (aLat < cLat ? aLat : cLat) <= bLat
  && bLat <= (aLat > cLat ? aLat : cLat)
  && (aLng < cLng ? aLng : cLng) <= bLng
  && bLng <= (aLng > cLng ? aLng : cLng);

/** Check if two line segments (p1-p2 and p3-p4) intersect. */
function segmentsIntersect(
  p1: MapPoint,
  p2: MapPoint,
  p3: MapPoint,
  p4: MapPoint,
): boolean {
  const p1Lat = p1[0];
  const p1Lng = p1[1];
  const p2Lat = p2[0];
  const p2Lng = p2[1];
  const p3Lat = p3[0];
  const p3Lng = p3[1];
  const p4Lat = p4[0];
  const p4Lng = p4[1];

  const o1 = orientation(p1Lat, p1Lng, p2Lat, p2Lng, p3Lat, p3Lng);
  const o2 = orientation(p1Lat, p1Lng, p2Lat, p2Lng, p4Lat, p4Lng);
  const o3 = orientation(p3Lat, p3Lng, p4Lat, p4Lng, p1Lat, p1Lng);
  const o4 = orientation(p3Lat, p3Lng, p4Lat, p4Lng, p2Lat, p2Lng);

  if (o1 !== o2 && o3 !== o4) return true;
  if (o1 === 0 && onSegment(p1Lat, p1Lng, p3Lat, p3Lng, p2Lat, p2Lng)) return true;
  if (o2 === 0 && onSegment(p1Lat, p1Lng, p4Lat, p4Lng, p2Lat, p2Lng)) return true;
  if (o3 === 0 && onSegment(p3Lat, p3Lng, p1Lat, p1Lng, p4Lat, p4Lng)) return true;
  if (o4 === 0 && onSegment(p3Lat, p3Lng, p2Lat, p2Lng, p4Lat, p4Lng)) return true;
  return false;
}

const polygonBoundsCache = new WeakMap<readonly MapPoint[], PolygonBounds>();

/** Compute axis-aligned bounding box [minLat, maxLat, minLng, maxLng] of a polygon. */
function polygonBounds(points: readonly MapPoint[]): PolygonBounds {
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;
  for (let i = 0; i < points.length; i += 1) {
    const lat = points[i][0];
    const lng = points[i][1];
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
  }
  return [minLat, maxLat, minLng, maxLng];
}

function cachedPolygonBounds(points: readonly MapPoint[]): PolygonBounds {
  const cached = polygonBoundsCache.get(points);
  if (cached) return cached;
  const bounds = polygonBounds(points);
  polygonBoundsCache.set(points, bounds);
  return bounds;
}

function boundsOverlap(a: PolygonBounds, b: PolygonBounds): boolean {
  return a[0] <= b[1] && a[1] >= b[0] && a[2] <= b[3] && a[3] >= b[2];
}

function polygonsOverlapWithBounds(
  polyA: MapPoint[],
  boundsA: PolygonBounds,
  polyB: MapPoint[],
  boundsB: PolygonBounds,
): boolean {
  if (!boundsOverlap(boundsA, boundsB)) return false;

  // 1. Check if any edge of A intersects any edge of B
  for (let i = 0; i < polyA.length; i += 1) {
    const a1 = polyA[i];
    const a2 = polyA[(i + 1) % polyA.length];
    const aMinLat = a1[0] < a2[0] ? a1[0] : a2[0];
    const aMaxLat = a1[0] > a2[0] ? a1[0] : a2[0];
    const aMinLng = a1[1] < a2[1] ? a1[1] : a2[1];
    const aMaxLng = a1[1] > a2[1] ? a1[1] : a2[1];
    for (let j = 0; j < polyB.length; j += 1) {
      const b1 = polyB[j];
      const b2 = polyB[(j + 1) % polyB.length];
      if (
        (b1[0] < aMinLat && b2[0] < aMinLat)
        || (b1[0] > aMaxLat && b2[0] > aMaxLat)
        || (b1[1] < aMinLng && b2[1] < aMinLng)
        || (b1[1] > aMaxLng && b2[1] > aMaxLng)
      ) {
        continue;
      }
      if (segmentsIntersect(a1, a2, b1, b2)) return true;
    }
  }

  // 2. With no intersecting or touching edges, containment holds iff one vertex of either lies inside the other.
  return pointInPolygon(polyA[0], polyB) || pointInPolygon(polyB[0], polyA);
}

/** Returns true if two simple polygons overlap in 2D space. */
export function polygonsOverlap(polyA: MapPoint[], polyB: MapPoint[]): boolean {
  if (polyA.length < 3 || polyB.length < 3) return false;
  return polygonsOverlapWithBounds(polyA, polygonBounds(polyA), polyB, polygonBounds(polyB));
}

export function validateBuildingFootprintGeometry(
  points: MapPoint[],
  campusBoundary?: MapPoint[],
): BuildingValidationIssue[] {
  const issues: BuildingValidationIssue[] = [];

  const hasInvalidCoords = points.some(
    ([lat, lng]) => !Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180,
  );
  if (hasInvalidCoords) {
    issues.push({ field: "geometry", message: "Building footprint contains invalid or non-finite coordinates." });
    return issues;
  }

  if (points.length < 3 || !polygonIsNonDegenerate(points)) {
    issues.push({ field: "geometry", message: "Building footprint requires at least 3 distinct non-collinear vertices." });
  }

  if (polygonSelfIntersects(points)) {
    issues.push({ field: "geometry", message: "Building footprint contains self-intersecting edges." });
  }

  if (campusBoundary && !geometryOnCampus(points, campusBoundary)) {
    issues.push({ field: "geometry", message: "The building footprint must stay inside the ISU Echague campus boundary." });
  }

  return issues;
}

export function findFirstOverlappingBuilding(
  points: MapPoint[],
  candidates: readonly Building[],
  excludeBuildingId?: string | null,
): Building | null {
  if (points.length < 3) return null;
  const targetBounds = polygonBounds(points);

  for (let i = 0; i < candidates.length; i += 1) {
    const building = candidates[i];
    if (excludeBuildingId && building.id === excludeBuildingId) continue;
    if (!building.points || building.points.length < 3) continue;

    if (polygonsOverlapWithBounds(points, targetBounds, building.points, cachedPolygonBounds(building.points))) {
      return building;
    }
  }

  return null;
}

export function detectBuildingFootprintOverlap(
  points: MapPoint[],
  existingBuildings: readonly Building[],
  excludeBuildingId?: string | null,
): BuildingOverlapWarning | null {
  const overlapping = findFirstOverlappingBuilding(points, existingBuildings, excludeBuildingId);
  if (!overlapping) return null;

  return {
    overlappingBuildingId: overlapping.id,
    message: `Advisory: Footprint overlaps with ${overlapping.name}. Please review alignment.`,
    advisory: true,
  };
}

export function validateBuildingIdentityDetails(
  input: BuildingIdentityInput,
  existingLocations: readonly Location[],
  editingBuildingId?: string | null,
): BuildingValidationIssue[] {
  const issues: BuildingValidationIssue[] = [];

  // A new Place has no default Classification: the admin must choose one.
  if (!input.classification || !(PLACE_CLASSIFICATIONS as readonly string[]).includes(input.classification)) {
    issues.push({ field: "classification", message: "Choose a Classification." });
  }
  if (!input.name.trim()) {
    issues.push({ field: "name", message: "Building name is required." });
  }
  if (!input.code.trim()) {
    issues.push({ field: "code", message: "Building code is required." });
  }
  if (!String(input.function ?? "").trim()) {
    issues.push({ field: "function", message: "Building description is required." });
  }

  const trimmedCode = input.code.trim().toLowerCase();
  if (trimmedCode) {
    const duplicate = existingLocations.some(
      (loc) => loc.id !== editingBuildingId && loc.code.trim().toLowerCase() === trimmedCode,
    );
    if (duplicate) {
      issues.push({ field: "code", message: "Building code must be unique." });
    }
  }

  return issues;
}

/** The Working Session record of a new Building saved together with its footprint polygon. */
export function buildCreateBuildingOperation(
  input: BuildingIdentityInput,
  footprintPoints: MapPoint[],
  buildingId: string,
): WorkingOperation {
  // The Building Campus Location record stores NO copied outdoor coordinate.
  // Its spatial anchor is derived from the footprint polygon.
  const buildingLocationRecord: Location = {
    id: buildingId,
    name: input.name.trim(),
    code: input.code.trim(),
    type: "Place",
    classification: input.classification,
    parentId: null,
    status: input.status ?? "Active",
    lat: null,
    lng: null,
    positioned: false,
    spatialRole: "building_footprint_owner",
    function: input.function?.trim() || undefined,
    keywords: input.keywords?.trim() || undefined,
    polygonCoordinates: [...footprintPoints],
  };

  return {
    id: `create-${buildingId}`,
    type: "create_entity",
    domain: "Locations",
    entityId: buildingId,
    before: null,
    after: buildingLocationRecord as unknown as Record<string, unknown>,
    description: `Create ${buildingLocationRecord.name} with footprint`,
  };
}

/** The Working Session record of a Building's polygon changing (a reshape of its existing footprint). */
export function buildBuildingFootprintOperation(
  building: Building,
  footprintPoints: MapPoint[],
): WorkingOperation {
  return {
    id: `footprint-${building.id}-${Date.now()}`,
    type: "update_geometry",
    domain: "Locations",
    entityId: building.id,
    before: { points: [...(building.points ?? [])] },
    after: { points: [...footprintPoints] },
    description: `Reshape footprint for ${building.name}`,
  };
}
