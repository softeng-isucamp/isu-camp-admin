import { useMemo } from "react";
import type L from "leaflet";
import type { Building, Location } from "../../../types";
import { isIndoorLocation } from "./indoorLocations";

const DEFAULT_BOUNDS_MARGIN = 0.002;
const EMPTY_LOCATIONS: Location[] = [];

/** Positioned indoor Locations inside a current Building, shown only when zoomed in far enough. */
export function useVisibleIndoorLocations(
  contentLocations: Location[],
  buildings: Building[],
  zoom: number,
  mapBounds: L.LatLngBounds | null = null,
  selectedLocationId: string | null = null,
  selectedLocationType: Location["type"] | null = null,
  placementLocationId: string | null = null,
) {
  const hasBounds = Boolean(mapBounds && typeof mapBounds.getSouth === "function");
  const south = hasBounds ? mapBounds!.getSouth() - DEFAULT_BOUNDS_MARGIN : -Infinity;
  const north = hasBounds ? mapBounds!.getNorth() + DEFAULT_BOUNDS_MARGIN : Infinity;
  const west = hasBounds ? mapBounds!.getWest() - DEFAULT_BOUNDS_MARGIN : -Infinity;
  const east = hasBounds ? mapBounds!.getEast() + DEFAULT_BOUNDS_MARGIN : Infinity;

  const { buildingIds, buildingNames } = useMemo(() => {
    const ids = new Set<string>();
    const names = new Set<string>();
    for (let i = 0; i < buildings.length; i += 1) {
      const building = buildings[i];
      ids.add(building.id);
      if (building.name) names.add(building.name);
    }
    return { buildingIds: ids, buildingNames: names };
  }, [buildings]);

  return useMemo(() => {
    if (zoom < 20) return EMPTY_LOCATIONS;
    const result: Location[] = [];
    for (let i = 0; i < contentLocations.length; i += 1) {
      const location = contentLocations[i];
      if (!isIndoorLocation(location)) continue;
      if (location.lat === null || location.lng === null) continue;
      const inBuilding = (location.parentId != null && buildingIds.has(location.parentId))
        || (location.building != null && buildingNames.has(location.building));
      if (!inBuilding) continue;
      const keepVisible = location.id === placementLocationId
        || (location.id === selectedLocationId && location.type === selectedLocationType);
      if (keepVisible || !hasBounds || (location.lat >= south && location.lat <= north && location.lng >= west && location.lng <= east)) {
        result.push(location);
      }
    }
    return result;
  }, [contentLocations, buildingIds, buildingNames, zoom, hasBounds, south, north, west, east, selectedLocationId, selectedLocationType, placementLocationId]);
}
