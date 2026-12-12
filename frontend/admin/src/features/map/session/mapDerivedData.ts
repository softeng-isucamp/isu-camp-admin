import { useMemo } from "react";
import type { Building, Pathway, RouteNode } from "../../../types";
import type { MapPoint } from "../campusBoundary";
import type { EditorMode } from "../types";
import type { PointSnapTarget } from "../pointInteractions";

const EMPTY_SNAP_TARGETS: PointSnapTarget[] = [];

/** Building perimeter segments and Pathway vertices a moved or placed point snaps to. */
export function usePointSnapTargets(
  { buildings, nodes, pathways }: { buildings: Building[]; nodes: RouteNode[]; pathways: Pathway[] },
  moving: { mode: EditorMode; movingId: string | null | undefined },
) {
  const { mode, movingId } = moving;
  return useMemo<PointSnapTarget[]>(() => {
    if (mode !== "move") return EMPTY_SNAP_TARGETS;
    const nodeById = new Map<string, RouteNode>();
    for (const node of nodes) nodeById.set(node.id, node);
    return [
      ...buildings.flatMap((building) => building.points.map((point, index) => ({
        kind: "building_perimeter" as const,
        start: point,
        end: building.points[(index + 1) % building.points.length],
      }))),
      ...pathways.flatMap((pathway) => {
        const source = nodeById.get(pathway.sourceNodeId);
        const destination = nodeById.get(pathway.destinationNodeId);
        return [
          ...(source && source.id !== movingId
            ? [[source.lat, source.lng] as MapPoint]
            : []),
          ...pathway.pathPoints,
          ...(destination && destination.id !== movingId
            ? [[destination.lat, destination.lng] as MapPoint]
            : []),
        ].map((point) => ({ kind: "pathway_vertex" as const, point }));
      }),
    ];
  }, [buildings, nodes, pathways, mode, movingId]);
}
