import { useMemo } from "react";
import type L from "leaflet";
import type { Building, Pathway, RouteNode } from "../../../types";
import type { MapPoint } from "../campusBoundary";
import type { EditorMode } from "../types";
import type { PointSnapTarget } from "../pointInteractions";

const EMPTY_SNAP_TARGETS: PointSnapTarget[] = [];
const SNAP_BOUNDS_MARGIN = 0.001;

const pointNearBounds = (lat: number, lng: number, bounds: L.LatLngBounds | null) => {
  if (!bounds || typeof bounds.getSouth !== "function") return true;
  return lat >= bounds.getSouth() - SNAP_BOUNDS_MARGIN
    && lat <= bounds.getNorth() + SNAP_BOUNDS_MARGIN
    && lng >= bounds.getWest() - SNAP_BOUNDS_MARGIN
    && lng <= bounds.getEast() + SNAP_BOUNDS_MARGIN;
};

const polygonNearBounds = (points: readonly MapPoint[], bounds: L.LatLngBounds | null) => {
  if (!bounds || typeof bounds.getSouth !== "function" || points.length === 0) return true;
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
  return north >= bounds.getSouth() - SNAP_BOUNDS_MARGIN
    && south <= bounds.getNorth() + SNAP_BOUNDS_MARGIN
    && east >= bounds.getWest() - SNAP_BOUNDS_MARGIN
    && west <= bounds.getEast() + SNAP_BOUNDS_MARGIN;
};

/** Building perimeter segments and Pathway vertices a moved or placed point snaps to. */
export function usePointSnapTargets(
  { buildings, nodes, pathways }: { buildings: Building[]; nodes: RouteNode[]; pathways: Pathway[] },
  moving: { mode: EditorMode; movingId: string | null | undefined; mapBounds?: L.LatLngBounds | null },
) {
  const { mode, movingId, mapBounds = null } = moving;
  return useMemo<PointSnapTarget[]>(() => {
    if (mode !== "move") return EMPTY_SNAP_TARGETS;
    const nodeById = new Map<string, RouteNode>();
    for (const node of nodes) nodeById.set(node.id, node);
    const targets: PointSnapTarget[] = [];
    for (const building of buildings) {
      if (!polygonNearBounds(building.points, mapBounds)) continue;
      const pts = building.points;
      for (let index = 0; index < pts.length; index += 1) {
        targets.push({
          kind: "building_perimeter",
          start: pts[index],
          end: pts[(index + 1) % pts.length],
        });
      }
    }
    for (const pathway of pathways) {
      const source = nodeById.get(pathway.sourceNodeId);
      const destination = nodeById.get(pathway.destinationNodeId);
      if (source && source.id !== movingId && pointNearBounds(source.lat, source.lng, mapBounds)) {
        targets.push({ kind: "pathway_vertex", point: [source.lat, source.lng] });
      }
      for (const point of pathway.pathPoints) {
        if (pointNearBounds(point[0], point[1], mapBounds)) {
          targets.push({ kind: "pathway_vertex", point });
        }
      }
      if (destination && destination.id !== movingId && pointNearBounds(destination.lat, destination.lng, mapBounds)) {
        targets.push({ kind: "pathway_vertex", point: [destination.lat, destination.lng] });
      }
    }
    return targets;
  }, [buildings, nodes, pathways, mode, movingId, mapBounds]);
}
