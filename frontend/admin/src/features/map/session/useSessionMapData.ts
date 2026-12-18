import { useMemo } from "react";
import type { Building, Location, Pathway, RouteNode } from "../../../types";
import { canContainLocations, isLocationContainer, isPlace, locationIdentityKey, placeClassificationOf } from "../../../lib/locationPolicy";
import { overlayChanges } from "../mapEditing";
import type { MapOverlay } from "./useMapOverlay";

const EMPTY_LOCATIONS: Location[] = [];
const EMPTY_NODES: RouteNode[] = [];
const EMPTY_BUILDINGS: Building[] = [];
const nameCollator = new Intl.Collator();

interface SessionMapDataSource {
  buildings: Building[];
  locations: Location[];
  nodes: RouteNode[];
  pathways: Pathway[];
}

/**
 * The directory data with this session's overlay changes applied: current
 * Locations and Route Nodes, Building content Locations, and the Building
 * lists used for the Network Browser and Location association pickers.
 */
export function useSessionMapData(
  data: SessionMapDataSource | undefined,
  locationDirectory: Location[] | undefined,
  overlay: MapOverlay,
) {
  const directoryLocations = data?.locations ?? EMPTY_LOCATIONS;
  const directoryNodes = data?.nodes ?? EMPTY_NODES;
  const directoryBuildings = data?.buildings ?? EMPTY_BUILDINGS;
  const currentLocations = useMemo(
    () => overlayChanges(directoryLocations, overlay.locations, locationIdentityKey),
    [directoryLocations, overlay.locations],
  );
  const buildingContentLocations = useMemo(() => {
    if (
      locationDirectory === undefined
      || (locationDirectory === directoryLocations && overlay.locations.length === 0)
    ) {
      return currentLocations;
    }
    const locationsById = new Map<string, Location>();
    for (const location of locationDirectory) locationsById.set(locationIdentityKey(location), location);
    for (const location of currentLocations) locationsById.set(locationIdentityKey(location), location);
    return Array.from(locationsById.values());
  }, [currentLocations, directoryLocations, locationDirectory, overlay.locations.length]);
  const currentNodes = useMemo(() => overlayChanges(directoryNodes, overlay.nodes), [directoryNodes, overlay.nodes]);
  const sessionBuildings = useMemo(() => {
    return overlayChanges(directoryBuildings, overlay.buildings);
  }, [directoryBuildings, overlay.buildings]);
  const allSessionBuildings = useMemo(() => {
    const buildingMap = new Map<string, Building>();
    for (const loc of currentLocations) {
      if (isPlace(loc)) {
        buildingMap.set(loc.id, {
          id: loc.id,
          name: loc.name,
          code: loc.code,
          classification: placeClassificationOf(loc),
          status: loc.status ?? "Active",
          points: [],
        });
      }
    }
    for (const bld of sessionBuildings) {
      const existing = buildingMap.get(bld.id);
      buildingMap.set(bld.id, {
        ...existing,
        ...bld,
      });
    }
    return Array.from(buildingMap.values());
  }, [currentLocations, sessionBuildings]);
  const buildingAssociationOptions = useMemo(() => {
    const buildingMap = new Map<string, Building>();
    if (locationDirectory) {
      for (const location of locationDirectory) {
        if (!isLocationContainer(location)) continue;
        buildingMap.set(location.id, {
          id: location.id,
          name: location.name,
          code: location.code,
          classification: placeClassificationOf(location),
          status: location.status,
          source: location.source,
          points: [],
        });
      }
    }
    for (const building of allSessionBuildings) {
      if (!canContainLocations(placeClassificationOf(building))) continue;
      const existing = buildingMap.get(building.id);
      buildingMap.set(building.id, { ...existing, ...building, classification: placeClassificationOf(building) });
    }
    return Array.from(buildingMap.values()).sort((left, right) => nameCollator.compare(left.name, right.name));
  }, [allSessionBuildings, locationDirectory]);

  return {
    currentLocations,
    buildingContentLocations,
    currentNodes,
    sessionBuildings,
    allSessionBuildings,
    buildingAssociationOptions,
  };
}
