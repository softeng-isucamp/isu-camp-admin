import { backendLocationType } from "../../../lib/locationPolicy";
import { useMemo, useRef, useState } from "react";
import type { Building, Location, Pathway, RouteNode } from "../../../types";
import { geometryOnCampus, pointOnCampus, type MapPoint } from "../campusBoundary";
import { isPositionedLocation } from "../indoorLocation/indoorLocations";
import { polygonFeatureAnchor } from "../mapEditing";
import type { PathwayCrossing } from "../pathway/pathwayTopology";
import { buildingIdentifier } from "../building/buildingIdentifier";
import { locationSelection, type MapSelection } from "../selection/useMapSelection";
import type { EditorMode } from "../types";

export type MapIssueKind = "pathway-crossing" | "no-entrance" | "outside-boundary";

/** The tray's groups, in display order: alerts first, then informational notes. */
export const MAP_ISSUE_GROUPS: readonly {
  kind: MapIssueKind;
  severity: "alert" | "info";
  label: string;
  /** One short line shown once under the group header instead of on every row. */
  note: string;
}[] = [
  { kind: "pathway-crossing", severity: "alert", label: "Crossing without junction", note: "Routes cannot turn here until a Junction is created." },
  { kind: "no-entrance", severity: "alert", label: "No entrance", note: "Routes cannot reach these buildings." },
  { kind: "outside-boundary", severity: "info", label: "Outside campus boundary", note: "Legacy data is kept; move it inside the boundary before saving changes." },
];

export interface MapIssueAction {
  /** Accessible name of the fix button. */
  label: string;
  /** Compact visible text for the one-line row; defaults to `label`. */
  shortLabel?: string;
  onClick: () => void;
}

/**
 * One affected map object (or crossing point). Focusing it never changes data. Only a crossing
 * has an action, because it has no inspector; an object's fixes live in its inspector.
 */
export interface MapIssue {
  id: string;
  kind: MapIssueKind;
  /** The affected object, e.g. "CAS Building" or "Main Road × Gym Walkway". */
  title: string;
  /** What tells same-named objects apart: a code, or the OSM source when there is no code. */
  identifier?: string | null;
  /** A few words adding a fact the group header does not, e.g. "0 entrance nodes". */
  detail: string;
  /** Where the map flies to. */
  point: MapPoint;
  /** The object to select on focus; a crossing has none. */
  selection: MapSelection | null;
  action?: MapIssueAction;
}

export interface MapIssueSources {
  buildings: Building[];
  locations: Location[];
  nodes: RouteNode[];
  pathways: Pathway[];
  pathwayCrossings: PathwayCrossing[];
}

const pathwayOutsidePoint = (
  source: RouteNode | undefined,
  pathPoints: MapPoint[],
  destination: RouteNode | undefined,
  boundary: MapPoint[],
): MapPoint | null => {
  const sourcePoint: MapPoint | null = source ? [source.lat, source.lng] : null;
  const destPoint: MapPoint | null = destination ? [destination.lat, destination.lng] : null;
  const firstPoint = sourcePoint ?? pathPoints[0] ?? destPoint;
  if (!firstPoint) return null;

  if (sourcePoint && !pointOnCampus(sourcePoint, boundary)) return sourcePoint;

  if (pathPoints.length === 0) {
    if (destPoint && !pointOnCampus(destPoint, boundary)) return destPoint;
    if (sourcePoint && destPoint && !geometryOnCampus([sourcePoint, destPoint], boundary)) {
      return firstPoint;
    }
    return null;
  }

  if (!geometryOnCampus(pathPoints, boundary)) {
    for (let i = 0; i < pathPoints.length; i += 1) {
      if (!pointOnCampus(pathPoints[i], boundary)) return pathPoints[i];
    }
    if (destPoint && !pointOnCampus(destPoint, boundary)) return destPoint;
    return firstPoint;
  }

  if (destPoint && !pointOnCampus(destPoint, boundary)) return destPoint;
  if (sourcePoint && !geometryOnCampus([sourcePoint, pathPoints[0]], boundary)) return firstPoint;
  if (destPoint && !geometryOnCampus([pathPoints[pathPoints.length - 1], destPoint], boundary)) return firstPoint;

  return null;
};

const buildOutsideIssue = (
  id: string,
  title: string,
  detail: string,
  point: MapPoint,
  selection: MapSelection,
  identifier?: string | null,
): MapIssue => ({
  id: `outside-boundary:${id}`,
  kind: "outside-boundary",
  title,
  identifier,
  detail,
  point,
  selection,
});

const buildPathwayById = (pathways: Pathway[]) => {
  const pathwayById = new Map<string, Pathway>();
  for (const item of pathways) pathwayById.set(item.id, item);
  return pathwayById;
};

const buildNodeById = (nodes: RouteNode[]) => {
  const nodeById = new Map<string, RouteNode>();
  for (const node of nodes) nodeById.set(node.id, node);
  return nodeById;
};

const buildActiveEntrancePlaceIds = (nodes: RouteNode[]) => {
  const activeEntrancePlaceIds = new Set<string>();
  for (const node of nodes) {
    if (node.nodeType === "Entrance" && node.status !== "Inactive" && node.associatedPlaceId) {
      activeEntrancePlaceIds.add(node.associatedPlaceId);
    }
  }
  return activeEntrancePlaceIds;
};

const buildPlaceIndexes = (locations: Location[]) => {
  const placeById = new Map<string, Location>();
  const placeByName = new Map<string, Location>();
  for (const loc of locations) {
    if (loc.type === "Place") {
      if (!placeById.has(loc.id)) placeById.set(loc.id, loc);
      if (!placeByName.has(loc.name)) placeByName.set(loc.name, loc);
    }
  }
  return { placeById, placeByName };
};

const deriveCrossingIssues = (
  pathwayCrossings: PathwayCrossing[],
  pathwayById: Map<string, Pathway>,
  fixCrossing: (crossing: PathwayCrossing) => void,
): MapIssue[] => {
  const issues: MapIssue[] = [];
  const pathwayName = (id: string) => {
    const found = pathwayById.get(id);
    return found?.name || found?.id || id;
  };
  for (const crossing of pathwayCrossings) {
    const { latitude, longitude } = crossing.point;
    const title = `${pathwayName(crossing.pathwayAId)} × ${pathwayName(crossing.pathwayBId)}`;
    issues.push({
      id: `crossing:${crossing.pathwayAId}:${crossing.pathwayBId}:${latitude.toFixed(7)},${longitude.toFixed(7)}`,
      kind: "pathway-crossing",
      title,
      detail: "Not routable",
      point: [latitude, longitude],
      selection: null,
      action: {
        label: `Create Junction & Split Pathway: ${title}`,
        shortLabel: "Create Junction",
        onClick: () => fixCrossing(crossing),
      },
    });
  }
  return issues;
};

const deriveNoEntranceIssues = (
  buildings: Building[],
  placeById: Map<string, Location>,
  placeByName: Map<string, Location>,
  activeEntrancePlaceIds: Set<string>,
): MapIssue[] => {
  const issues: MapIssue[] = [];
  for (const building of buildings) {
    if (building.status === "Inactive" || building.points.length < 3) continue;
    if (activeEntrancePlaceIds.has(building.id)) continue;
    const place = placeById.get(building.id) ?? placeByName.get(building.name);
    if (place && activeEntrancePlaceIds.has(place.id)) continue;
    issues.push({
      id: `no-entrance:${building.id}`,
      kind: "no-entrance",
      title: building.name,
      identifier: buildingIdentifier(building),
      detail: "0 entrance nodes",
      point: polygonFeatureAnchor(building.points),
      selection: { type: "building", id: building.id },
    });
  }
  return issues;
};

const deriveOutsideLocationIssues = (locations: Location[], campusBoundary: MapPoint[]): MapIssue[] => {
  const issues: MapIssue[] = [];
  for (const item of locations) {
    if (!isPositionedLocation(item)) continue;
    const point: MapPoint = [item.lat, item.lng];
    if (pointOnCampus(point, campusBoundary)) continue;
    issues.push(buildOutsideIssue(
      `location:${item.type}:${item.id}`,
      item.name,
      backendLocationType(item) ?? "Unclassified",
      point,
      locationSelection(item),
      buildingIdentifier(item),
    ));
  }
  return issues;
};

const deriveOutsideNodeIssues = (nodes: RouteNode[], campusBoundary: MapPoint[]): MapIssue[] => {
  const issues: MapIssue[] = [];
  for (const item of nodes) {
    const point: MapPoint = [item.lat, item.lng];
    if (pointOnCampus(point, campusBoundary)) continue;
    issues.push(buildOutsideIssue(
      `node:${item.id}`,
      item.name,
      "Route Node",
      point,
      { type: "node", id: item.id },
    ));
  }
  return issues;
};

const deriveOutsidePathwayIssues = (
  pathways: Pathway[],
  nodeById: Map<string, RouteNode>,
  campusBoundary: MapPoint[],
): MapIssue[] => {
  const issues: MapIssue[] = [];
  for (const item of pathways) {
    const point = pathwayOutsidePoint(
      nodeById.get(item.sourceNodeId),
      item.pathPoints,
      nodeById.get(item.destinationNodeId),
      campusBoundary,
    );
    if (!point) continue;
    issues.push(buildOutsideIssue(
      `pathway:${item.id}`,
      item.name || item.id,
      "Pathway",
      point,
      { type: "pathway", id: item.id },
    ));
  }
  return issues;
};

const deriveOutsideBuildingIssues = (buildings: Building[], campusBoundary: MapPoint[]): MapIssue[] => {
  const issues: MapIssue[] = [];
  for (const item of buildings) {
    if (item.points.length === 0 || geometryOnCampus(item.points, campusBoundary)) continue;
    issues.push(buildOutsideIssue(
      `building:${item.id}`,
      item.name,
      "Building",
      polygonFeatureAnchor(item.points),
      { type: "building", id: item.id },
      buildingIdentifier(item),
    ));
  }
  return issues;
};

/**
 * Every pathway crossing, every Building without an active Entrance, and every
 * object outside the campus boundary, from the current (session-overlaid) data.
 * Alerts come first, then by group, keeping data order within a group.
 */
export function deriveMapIssues(
  { buildings, locations, nodes, pathways, pathwayCrossings }: MapIssueSources,
  campusBoundary: MapPoint[],
  fixCrossing: (crossing: PathwayCrossing) => void,
): MapIssue[] {
  const pathwayById = buildPathwayById(pathways);
  const nodeById = buildNodeById(nodes);
  const activeEntrancePlaceIds = buildActiveEntrancePlaceIds(nodes);
  const { placeById, placeByName } = buildPlaceIndexes(locations);

  return [
    ...deriveCrossingIssues(pathwayCrossings, pathwayById, fixCrossing),
    ...deriveNoEntranceIssues(buildings, placeById, placeByName, activeEntrancePlaceIds),
    ...deriveOutsideLocationIssues(locations, campusBoundary),
    ...deriveOutsideNodeIssues(nodes, campusBoundary),
    ...deriveOutsidePathwayIssues(pathways, nodeById, campusBoundary),
    ...deriveOutsideBuildingIssues(buildings, campusBoundary),
  ];
}

export interface MapIssueFocus {
  mode: EditorMode;
  /** An in-progress tool draft: focusing only flies, so the draft is never disturbed. */
  hasActiveDraft: boolean;
  setMode: (mode: EditorMode) => void;
  selectObject: (selection: MapSelection) => void;
  flyTo: (point: MapPoint, zoom?: number) => void;
  /** Reveals the inspector before selecting, e.g. by closing the Walking Network browser. */
  showInspector: () => void;
}

/** The derived issues plus focusing one: fly to it and, when it has an object, select it. */
export function useMapIssues(
  sources: MapIssueSources,
  campusBoundary: MapPoint[],
  fixCrossing: (crossing: PathwayCrossing) => void,
  focus: MapIssueFocus,
) {
  const { buildings, locations, nodes, pathways, pathwayCrossings } = sources;
  // The editor recreates its handler every render; the ref keeps the derived issues memoized.
  const latestFixCrossing = useRef(fixCrossing);
  latestFixCrossing.current = fixCrossing;

  const pathwayById = useMemo(() => buildPathwayById(pathways), [pathways]);
  const nodeById = useMemo(() => buildNodeById(nodes), [nodes]);
  const activeEntrancePlaceIds = useMemo(() => buildActiveEntrancePlaceIds(nodes), [nodes]);
  const { placeById, placeByName } = useMemo(() => buildPlaceIndexes(locations), [locations]);

  const crossings = useMemo(
    () => deriveCrossingIssues(pathwayCrossings, pathwayById, (crossing) => latestFixCrossing.current(crossing)),
    [pathwayCrossings, pathwayById],
  );
  const noEntrance = useMemo(
    () => deriveNoEntranceIssues(buildings, placeById, placeByName, activeEntrancePlaceIds),
    [buildings, placeById, placeByName, activeEntrancePlaceIds],
  );
  const outsideLocations = useMemo(
    () => deriveOutsideLocationIssues(locations, campusBoundary),
    [locations, campusBoundary],
  );
  const outsideNodes = useMemo(
    () => deriveOutsideNodeIssues(nodes, campusBoundary),
    [nodes, campusBoundary],
  );
  const outsidePathways = useMemo(
    () => deriveOutsidePathwayIssues(pathways, nodeById, campusBoundary),
    [pathways, nodeById, campusBoundary],
  );
  const outsideBuildings = useMemo(
    () => deriveOutsideBuildingIssues(buildings, campusBoundary),
    [buildings, campusBoundary],
  );

  const issues = useMemo(
    () => [
      ...crossings,
      ...noEntrance,
      ...outsideLocations,
      ...outsideNodes,
      ...outsidePathways,
      ...outsideBuildings,
    ],
    [crossings, noEntrance, outsideLocations, outsideNodes, outsidePathways, outsideBuildings],
  );
  const [activeIssueId, setActiveIssueId] = useState<string | null>(null);

  const focusIssue = (issue: MapIssue) => {
    if (issue.selection && !focus.hasActiveDraft) {
      focus.showInspector();
      if (focus.mode !== "select") focus.setMode("select");
      focus.selectObject(issue.selection);
    }
    // A fresh array each time so focusing the same issue again still flies.
    focus.flyTo([issue.point[0], issue.point[1]], 20);
    setActiveIssueId(issue.id);
  };

  return { issues, activeIssueId, focusIssue };
}
