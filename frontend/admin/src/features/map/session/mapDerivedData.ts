import { useMemo } from "react";
import type L from "leaflet";
import type { Building, Pathway, RouteNode } from "../../../types";
import type { MapPoint } from "../campusBoundary";
import type { EditorMode } from "../types";
import type { PointSnapTarget } from "../pointInteractions";

const EMPTY_SNAP_TARGETS: PointSnapTarget[] = [];
const SNAP_BOUNDS_MARGIN = 0.001;

interface BBox {
  south: number;
  north: number;
  west: number;
  east: number;
}

const polygonBBoxCache = new WeakMap<readonly MapPoint[], BBox | null>();

const getPointsBBox = (points: readonly MapPoint[]): BBox | null => {
  if (points.length === 0) return null;
  const cached = polygonBBoxCache.get(points);
  if (cached !== undefined) return cached;
  let south = Infinity;
  let north = -Infinity;
  let west = Infinity;
  let east = -Infinity;
  for (let i = 0; i < points.length; i += 1) {
    const [lat, lng] = points[i];
    if (lat < south) south = lat;
    if (lat > north) north = lat;
    if (lng < west) west = lng;
    if (lng > east) east = lng;
  }
  const bbox: BBox = { south, north, west, east };
  polygonBBoxCache.set(points, bbox);
  return bbox;
};

const bboxIntersects = (bbox: BBox, south: number, north: number, west: number, east: number) =>
  bbox.north >= south && bbox.south <= north && bbox.east >= west && bbox.west <= east;

const pathwayIntersectsBounds = (
  pathway: Pathway,
  source: RouteNode | undefined,
  destination: RouteNode | undefined,
  boundsSouth: number,
  boundsNorth: number,
  boundsWest: number,
  boundsEast: number,
) => {
  const midBBox = getPointsBBox(pathway.pathPoints);
  let south = midBBox ? midBBox.south : Infinity;
  let north = midBBox ? midBBox.north : -Infinity;
  let west = midBBox ? midBBox.west : Infinity;
  let east = midBBox ? midBBox.east : -Infinity;
  if (source) {
    if (source.lat < south) south = source.lat;
    if (source.lat > north) north = source.lat;
    if (source.lng < west) west = source.lng;
    if (source.lng > east) east = source.lng;
  }
  if (destination) {
    if (destination.lat < south) south = destination.lat;
    if (destination.lat > north) north = destination.lat;
    if (destination.lng < west) west = destination.lng;
    if (destination.lng > east) east = destination.lng;
  }
  if (south === Infinity) return false;
  return north >= boundsSouth && south <= boundsNorth && east >= boundsWest && west <= boundsEast;
};

/** Building perimeter segments and Pathway vertices a moved or placed point snaps to. */
export function usePointSnapTargets(
  { buildings, nodes, pathways }: { buildings: Building[]; nodes: RouteNode[]; pathways: Pathway[] },
  moving: { mode: EditorMode; movingId: string | null | undefined; mapBounds?: L.LatLngBounds | null },
) {
  const { mode, movingId, mapBounds = null } = moving;
  return useMemo<PointSnapTarget[]>(() => {
    if (mode !== "move") return EMPTY_SNAP_TARGETS;
    const hasBounds = Boolean(mapBounds && typeof mapBounds.getSouth === "function");
    const boundsSouth = hasBounds ? mapBounds!.getSouth() - SNAP_BOUNDS_MARGIN : -Infinity;
    const boundsNorth = hasBounds ? mapBounds!.getNorth() + SNAP_BOUNDS_MARGIN : Infinity;
    const boundsWest = hasBounds ? mapBounds!.getWest() - SNAP_BOUNDS_MARGIN : -Infinity;
    const boundsEast = hasBounds ? mapBounds!.getEast() + SNAP_BOUNDS_MARGIN : Infinity;

    const nodeById = new Map<string, RouteNode>();
    for (const node of nodes) nodeById.set(node.id, node);

    const targets: PointSnapTarget[] = [];
    for (const building of buildings) {
      const bbox = getPointsBBox(building.points);
      if (!bbox) continue;
      if (hasBounds && !bboxIntersects(bbox, boundsSouth, boundsNorth, boundsWest, boundsEast)) continue;
      const pts = building.points;
      for (let index = 0; index < pts.length; index += 1) {
        targets.push({
          kind: "building_perimeter",
          start: pts[index],
          end: pts[(index + 1) % pts.length],
        });
      }
    }

    const seenNodeIds = new Set<string>();
    for (const pathway of pathways) {
      const source = nodeById.get(pathway.sourceNodeId);
      const destination = nodeById.get(pathway.destinationNodeId);
      if (
        hasBounds
        && !pathwayIntersectsBounds(pathway, source, destination, boundsSouth, boundsNorth, boundsWest, boundsEast)
      ) {
        continue;
      }
      if (source && source.id !== movingId && !seenNodeIds.has(source.id)) {
        seenNodeIds.add(source.id);
        if (
          !hasBounds
          || (source.lat >= boundsSouth && source.lat <= boundsNorth && source.lng >= boundsWest && source.lng <= boundsEast)
        ) {
          targets.push({ kind: "pathway_vertex", point: [source.lat, source.lng] });
        }
      }
      for (const point of pathway.pathPoints) {
        if (
          !hasBounds
          || (point[0] >= boundsSouth && point[0] <= boundsNorth && point[1] >= boundsWest && point[1] <= boundsEast)
        ) {
          targets.push({ kind: "pathway_vertex", point });
        }
      }
      if (destination && destination.id !== movingId && !seenNodeIds.has(destination.id)) {
        seenNodeIds.add(destination.id);
        if (
          !hasBounds
          || (destination.lat >= boundsSouth && destination.lat <= boundsNorth && destination.lng >= boundsWest && destination.lng <= boundsEast)
        ) {
          targets.push({ kind: "pathway_vertex", point: [destination.lat, destination.lng] });
        }
      }
    }
    return targets;
  }, [buildings, nodes, pathways, mode, movingId, mapBounds]);
}
