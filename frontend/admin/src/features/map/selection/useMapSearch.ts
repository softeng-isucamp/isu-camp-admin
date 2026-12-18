import { useMemo, useState } from "react";
import type { Building, Location, Pathway, RouteNode } from "../../../types";
import { footprintBounds, isPositionedLocation, parentBuildingOf } from "../indoorLocation/indoorLocations";
import { locationSelection, type MapSelection } from "./useMapSelection";

export type MapSearchResult =
  | (Location & { kind: "Location" })
  | (RouteNode & { kind: "Route Node" })
  | (Pathway & { kind: "Pathway" });

export interface SearchableMapData {
  directoryLocations: Location[];
  directoryNodes: RouteNode[];
  overlayLocations: Location[];
  overlayNodes: RouteNode[];
  pathways: Pathway[];
  buildings: Building[];
}

export interface MapSearchFocus {
  flyTo: (point: [number, number]) => void;
  frameBounds: (bounds: [[number, number], [number, number]]) => void;
  reportInfo: (text: string) => void;
}

const MAX_SEARCH_RESULTS = 8;
const EMPTY_RESULTS: MapSearchResult[] = [];

interface IndexedEntry<T> {
  item: T;
  nameLower: string;
  subLower: string;
}

/** Campus place search: query state, matching results, and picking a result. */
export function useMapSearch(
  data: SearchableMapData,
  selectObject: (selection: MapSelection) => void,
  focus: MapSearchFocus,
) {
  const { directoryLocations, directoryNodes, overlayLocations, overlayNodes, pathways, buildings } = data;
  const { flyTo } = focus;

  /** A Location with no marker is shown by framing the Building it sits in, if that Building has a footprint. */
  const focusUnpositionedLocation = (location: Location) => {
    const building = parentBuildingOf(location, buildings);
    const bounds = building ? footprintBounds(building.points) : null;
    if (building && bounds) {
      focus.frameBounds(bounds);
      focus.reportInfo(`${location.name} has no map marker yet. Showing its building, ${building.name}.`);
    } else if (location.type !== "Place") {
      focus.reportInfo(`${location.name} has no map marker and no mapped building.`);
    }
  };
  const [search, setSearch] = useState("");

  const allLocs = directoryLocations.length ? directoryLocations : overlayLocations;
  const allNodes = directoryNodes.length ? directoryNodes : overlayNodes;

  const indexedLocs = useMemo<IndexedEntry<Location>[]>(
    () => allLocs.map((item) => ({ item, nameLower: item.name.toLowerCase(), subLower: item.type.toLowerCase() })),
    [allLocs],
  );
  const indexedNodes = useMemo<IndexedEntry<RouteNode>[]>(
    () => allNodes.map((item) => ({ item, nameLower: item.name.toLowerCase(), subLower: item.nodeType.toLowerCase() })),
    [allNodes],
  );
  const indexedPaths = useMemo<IndexedEntry<Pathway>[]>(
    () => pathways.map((item) => ({ item, nameLower: item.name.toLowerCase(), subLower: item.shade.toLowerCase() })),
    [pathways],
  );

  const buildingsById = useMemo(() => {
    const map = new Map<string, Building>();
    for (const building of buildings) {
      if (!map.has(building.id)) map.set(building.id, building);
    }
    return map;
  }, [buildings]);

  const pathwaysById = useMemo(() => {
    const map = new Map<string, Pathway>();
    for (const path of pathways) {
      if (!map.has(path.id)) map.set(path.id, path);
    }
    return map;
  }, [pathways]);

  const directoryNodesById = useMemo(() => {
    const map = new Map<string, RouteNode>();
    for (const node of directoryNodes) {
      if (!map.has(node.id)) map.set(node.id, node);
    }
    return map;
  }, [directoryNodes]);

  const overlayNodesById = useMemo(() => {
    const map = new Map<string, RouteNode>();
    for (const node of overlayNodes) {
      if (!map.has(node.id)) map.set(node.id, node);
    }
    return map;
  }, [overlayNodes]);

  const results = useMemo(() => {
    const trimmed = search.trim();
    if (!trimmed) return EMPTY_RESULTS;
    const q = trimmed.toLowerCase();
    const matches: MapSearchResult[] = [];
    for (let i = 0; i < indexedLocs.length && matches.length < MAX_SEARCH_RESULTS; i += 1) {
      const entry = indexedLocs[i];
      if (entry.nameLower.includes(q) || entry.subLower.includes(q)) {
        matches.push({ ...entry.item, kind: "Location" });
      }
    }
    for (let i = 0; i < indexedNodes.length && matches.length < MAX_SEARCH_RESULTS; i += 1) {
      const entry = indexedNodes[i];
      if (entry.nameLower.includes(q) || entry.subLower.includes(q)) {
        matches.push({ ...entry.item, kind: "Route Node" });
      }
    }
    for (let i = 0; i < indexedPaths.length && matches.length < MAX_SEARCH_RESULTS; i += 1) {
      const entry = indexedPaths[i];
      if (entry.nameLower.includes(q) || entry.subLower.includes(q)) {
        matches.push({ ...entry.item, kind: "Pathway" });
      }
    }
    return matches;
  }, [indexedLocs, indexedNodes, indexedPaths, search]);

  const selectResult = (item: MapSearchResult) => {
    const placeBuilding = item.kind === "Location" && item.type === "Place"
      ? buildingsById.get(item.id)
      : undefined;
    if (item.kind === "Location" && placeBuilding) {
      // A Place with a footprint opens the same Building inspector as its pin on the map, with all its actions.
      selectObject({ type: "building", id: placeBuilding.id });
      const bounds = footprintBounds(placeBuilding.points);
      if (isPositionedLocation(item)) flyTo([item.lat, item.lng]);
      else if (bounds) focus.frameBounds(bounds);
    } else if (item.kind === "Location") {
      selectObject(locationSelection(item));
      if (isPositionedLocation(item)) flyTo([item.lat, item.lng]);
      else focusUnpositionedLocation(item);
    } else if (item.kind === "Route Node") {
      selectObject({ type: "node", id: item.id });
      flyTo([item.lat, item.lng]);
    } else if (item.kind === "Pathway") {
      selectObject({ type: "pathway", id: item.id });
      const p = pathwaysById.get(item.id);
      if (p) {
        const src = directoryNodesById.get(p.sourceNodeId) ?? overlayNodesById.get(p.sourceNodeId);
        if (src) flyTo([src.lat, src.lng]);
      }
    }
    setSearch("");
  };

  return { search, setSearch, results, selectResult };
}
