import { useMemo } from "react";
import type L from "leaflet";
import type { Building, Location, Pathway, RouteNode } from "../../../types";
import { isIndoorLocation, isPositionedLocation } from "../indoorLocation/indoorLocations";
import type { EditorMode } from "../types";
import { isLocationContainer, isPlace } from "../../../lib/locationPolicy";
import type { MapSelection } from "./useMapSelection";

export interface CurrentMapObjects {
  buildings: Building[];
  locations: Location[];
  nodes: RouteNode[];
  pathways: Pathway[];
}

interface CachedPathwayAabb {
  pathPoints: Pathway["pathPoints"];
  srcLat: number;
  srcLng: number;
  dstLat: number;
  dstLng: number;
  south: number;
  north: number;
  west: number;
  east: number;
}

const DEFAULT_BOUNDS_MARGIN = 0.002;
const pathwayAabbCache = new WeakMap<Pathway, CachedPathwayAabb>();
const EMPTY_LOCATIONS: Array<Location & { lat: number; lng: number }> = [];
const EMPTY_NODES: RouteNode[] = [];
const EMPTY_PATHWAYS: Pathway[] = [];

function getPathwayAabb(path: Pathway, source: RouteNode, destination: RouteNode): CachedPathwayAabb {
  const cached = pathwayAabbCache.get(path);
  if (
    cached
    && cached.pathPoints === path.pathPoints
    && cached.srcLat === source.lat
    && cached.srcLng === source.lng
    && cached.dstLat === destination.lat
    && cached.dstLng === destination.lng
  ) {
    return cached;
  }

  let south = Math.min(source.lat, destination.lat);
  let north = Math.max(source.lat, destination.lat);
  let west = Math.min(source.lng, destination.lng);
  let east = Math.max(source.lng, destination.lng);

  const pts = path.pathPoints;
  for (let i = 0; i < pts.length; i += 1) {
    const lat = pts[i][0];
    const lng = pts[i][1];
    if (lat < south) south = lat;
    if (lat > north) north = lat;
    if (lng < west) west = lng;
    if (lng > east) east = lng;
  }

  const entry: CachedPathwayAabb = {
    pathPoints: pts,
    srcLat: source.lat,
    srcLng: source.lng,
    dstLat: destination.lat,
    dstLng: destination.lng,
    south,
    north,
    west,
    east,
  };
  pathwayAabbCache.set(path, entry);
  return entry;
}

/**
 * Mode-driven dynamic filtering and viewport culling for fast, lag-free
 * rendering. The selected object (and actively edited pathway) is always kept rendered.
 */
export function useVisibleMapObjects(
  current: CurrentMapObjects,
  mode: EditorMode,
  selected: MapSelection | null,
  mapBounds: L.LatLngBounds | null,
  editingPathId: string | null = null,
) {
  const { buildings, locations, nodes, pathways } = current;
  const selectedType = selected?.type ?? null;
  const selectedId = selected?.id ?? null;
  const selectedLocationType = selected?.type === "location" ? selected.locationType : null;

  const hasBounds = Boolean(mapBounds && typeof mapBounds.getSouth === "function");
  const south = hasBounds ? mapBounds!.getSouth() - DEFAULT_BOUNDS_MARGIN : -Infinity;
  const north = hasBounds ? mapBounds!.getNorth() + DEFAULT_BOUNDS_MARGIN : Infinity;
  const west = hasBounds ? mapBounds!.getWest() - DEFAULT_BOUNDS_MARGIN : -Infinity;
  const east = hasBounds ? mapBounds!.getEast() + DEFAULT_BOUNDS_MARGIN : Infinity;

  const buildingIdSet = useMemo(() => {
    const ids = new Set<string>();
    for (let i = 0; i < buildings.length; i += 1) {
      ids.add(buildings[i].id);
    }
    return ids;
  }, [buildings]);

  const nodeById = useMemo(() => {
    const map = new Map<string, RouteNode>();
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      map.set(node.id, node);
    }
    return map;
  }, [nodes]);

  const visibleLocations = useMemo(() => {
    if (mode === "area") return EMPTY_LOCATIONS;
    const result: Array<Location & { lat: number; lng: number }> = [];
    for (let i = 0; i < locations.length; i += 1) {
      const loc = locations[i];
      if (!isPositionedLocation(loc)) continue;
      if (isIndoorLocation(loc) || isLocationContainer(loc)) continue;
      if (isPlace(loc) && buildingIdSet.has(loc.id)) continue;
      const isSelected = selectedType === "location" && selectedId === loc.id && selectedLocationType === loc.type;
      if (isSelected || !hasBounds || (loc.lat >= south && loc.lat <= north && loc.lng >= west && loc.lng <= east)) {
        result.push(loc);
      }
    }
    return result;
  }, [buildingIdSet, locations, mode, selectedId, selectedLocationType, selectedType, hasBounds, south, north, west, east]);

  const visibleNodes = useMemo(() => {
    if (mode === "place" || mode === "area") return EMPTY_NODES;
    if (!hasBounds) return nodes;
    const result: RouteNode[] = [];
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      const isSelected = selectedType === "node" && selectedId === node.id;
      if (isSelected || (node.lat >= south && node.lat <= north && node.lng >= west && node.lng <= east)) {
        result.push(node);
      }
    }
    return result;
  }, [nodes, mode, selectedId, selectedType, hasBounds, south, north, west, east]);

  const visiblePathways = useMemo(() => {
    if (mode === "area") return EMPTY_PATHWAYS;
    if (!hasBounds) return pathways;
    const selectedPathId = selectedType === "pathway" ? selectedId : null;
    const result: Pathway[] = [];
    for (let i = 0; i < pathways.length; i += 1) {
      const path = pathways[i];
      if (path.id === selectedPathId || path.id === editingPathId) {
        result.push(path);
        continue;
      }
      const source = nodeById.get(path.sourceNodeId);
      const destination = nodeById.get(path.destinationNodeId);
      if (!source || !destination) continue;
      const aabb = getPathwayAabb(path, source, destination);
      if (aabb.north >= south && aabb.south <= north && aabb.east >= west && aabb.west <= east) {
        result.push(path);
      }
    }
    return result;
  }, [pathways, nodeById, mode, selectedType, selectedId, editingPathId, hasBounds, south, north, west, east]);

  return useMemo(
    () => ({ buildings, locations: visibleLocations, nodes: visibleNodes, pathways: visiblePathways }),
    [buildings, visibleLocations, visibleNodes, visiblePathways],
  );
}
