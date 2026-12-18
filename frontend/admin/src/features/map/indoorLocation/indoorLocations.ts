import { isLocationContainer } from "../../../lib/locationPolicy";
import type { Building, Location } from "../../../types";

export const isIndoorLocation = (location: Location) =>
  location.type === "Room" || location.type === "Office" || location.type === "Laboratory" || location.type === "Restroom";

export const belongsToBuilding = (location: Location, building: Building) =>
  location.parentId === building.id || location.building === building.name;

export const isPositionedLocation = (location: Location): location is Location & { lat: number; lng: number } =>
  location.positioned && location.lat !== null && location.lng !== null;

/** The Building a Location sits in: its parent by ID, else the Building its record names. Places have none. */
export const parentBuildingOf = (location: Location, buildings: Building[]): Building | undefined => {
  if (location.type === "Place") return undefined;
  let nameMatch: Building | undefined;
  for (let i = 0; i < buildings.length; i += 1) {
    const building = buildings[i];
    if (building.id === location.parentId) return building;
    if (!nameMatch && location.building === building.name) nameMatch = building;
  }
  return nameMatch;
};

const footprintBoundsCache = new WeakMap<[number, number][], [[number, number], [number, number]]>();

/** The bounds that frame a Building's footprint, or null when it has too few points to be an area. */
export const footprintBounds = (points: [number, number][]): [[number, number], [number, number]] | null => {
  if (points.length < 3) return null;
  const cached = footprintBoundsCache.get(points);
  if (cached) return cached;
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
  const bounds: [[number, number], [number, number]] = [
    [minLat, minLng],
    [maxLat, maxLng],
  ];
  footprintBoundsCache.set(points, bounds);
  return bounds;
};

/** The parent Building Location an indoor Location is added under, derived from the Building when it has no Location record. */
export const indoorLocationParent = (building: Building, locations: Location[]): Location =>
  locations.find((location) => location.id === building.id && isLocationContainer(location)) ?? {
    id: building.id,
    name: building.name,
    code: building.code,
    type: "Place" as const,
    classification: building.classification,
    parentId: null,
    status: building.status ?? "Active",
    lat: null,
    lng: null,
    positioned: false,
  };
