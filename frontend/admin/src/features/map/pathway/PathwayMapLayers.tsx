import { memo, useCallback, useEffect, useMemo, useRef, type MutableRefObject } from "react";
import { Marker, Polyline, Tooltip } from "react-leaflet";
import type L from "leaflet";
import { normalizePathwayWayType, type Pathway, type RouteNode } from "../../../types";
import { geometryOnCampus, pointOnCampus, type MapPoint } from "../campusBoundary";
import type { EditorMode } from "../types";
import { createPointIcon, splitIcon } from "../mapIcons";
import type { usePathwayEditing } from "./usePathwayEditing";
import { segmentMidpoints } from "./pathwayTopology";
import { pathwayStroke } from "./pathwayStyle";

interface PathwayPolylineItemProps {
  path: Pathway;
  source: RouteNode;
  destination: RouteNode;
  currentPoints: [number, number][];
  wayType: "Road" | "Walkway";
  isSelected: boolean;
  mode: EditorMode;
  campusBoundary: MapPoint[];
  isOverviewZoom: boolean;
  onSelectPathway: (pathwayId: string, anchor: MapPoint) => void;
  polylineRegistryRef?: MutableRefObject<Map<string, L.Polyline>>;
}

const PathwayPolylineItem = memo(function PathwayPolylineItem({
  path,
  source,
  destination,
  currentPoints,
  wayType,
  isSelected,
  mode,
  campusBoundary,
  isOverviewZoom,
  onSelectPathway,
  polylineRegistryRef,
}: PathwayPolylineItemProps) {
  const positions = useMemo<[number, number][]>(() => [
    [source.lat, source.lng],
    ...currentPoints,
    [destination.lat, destination.lng],
  ], [source.lat, source.lng, currentPoints, destination.lat, destination.lng]);

  const outsideBoundary = useMemo(
    () => !geometryOnCampus(positions, campusBoundary),
    [positions, campusBoundary],
  );

  const pathOpacity =
    mode === "place" || mode === "area"
      ? 0.25
      : isSelected
        ? 0.95
        : 0.8;

  const pathOptions = useMemo(() => ({
    className: "map-pathway",
    ...pathwayStroke({ type: wayType, selected: isSelected, outsideBoundary, isOverviewZoom, pathTool: mode === "path" }),
    opacity: pathOpacity,
  }), [wayType, isSelected, outsideBoundary, isOverviewZoom, mode, pathOpacity]);

  const eventHandlers = useMemo(() => ({
    click: (event: L.LeafletMouseEvent) => {
      onSelectPathway(
        path.id,
        event.latlng ? [event.latlng.lat, event.latlng.lng] : [source.lat, source.lng],
      );
    },
  }), [onSelectPathway, path.id, source.lat, source.lng]);

  const setPolylineRef = useCallback((polyline: L.Polyline | null) => {
    if (!polylineRegistryRef) return;
    if (polyline) polylineRegistryRef.current.set(path.id, polyline);
    else polylineRegistryRef.current.delete(path.id);
  }, [path.id, polylineRegistryRef]);

  return (
    <Polyline
      ref={setPolylineRef}
      bubblingMouseEvents={false}
      positions={positions}
      pathOptions={pathOptions}
      eventHandlers={eventHandlers}
    >
      {!isOverviewZoom && <Tooltip sticky direction="top" className="map-label">
        <div className="font-bold text-xs">{path.name || "Campus Pathway"}</div>
        <div className="text-[10px] text-gray-500 font-normal">{wayType} · Shade: {path.shade} · {path.direction}</div>
        {outsideBoundary && (
          <div className="text-[10px] text-red-600 font-semibold mt-0.5">Outside campus boundary</div>
        )}
      </Tooltip>}
    </Polyline>
  );
});

interface PathwaysLayerProps {
  pathway: ReturnType<typeof usePathwayEditing>;
  pathways: Pathway[];
  nodes: RouteNode[];
  mode: EditorMode;
  selectedPathId: string | null;
  campusBoundary: MapPoint[];
  isOverviewZoom: boolean;
  onSelectPathway: (pathwayId: string, anchor: MapPoint) => void;
  polylineRegistryRef?: MutableRefObject<Map<string, L.Polyline>>;
}

/** The committed Pathways; the one being reshaped follows its draft points and drag preview. */
export const PathwaysLayer = memo(function PathwaysLayer({
  pathway,
  pathways: filteredPathways,
  nodes: currentNodes,
  mode,
  selectedPathId,
  campusBoundary,
  isOverviewZoom,
  onSelectPathway,
  polylineRegistryRef,
}: PathwaysLayerProps) {
  const { editingPathId, pathPoints, pathPointDragPreview, pathwayDraft } = pathway;
  const onSelectRef = useRef(onSelectPathway);
  onSelectRef.current = onSelectPathway;
  const stableOnSelect = useCallback(
    (pathwayId: string, anchor: MapPoint) => onSelectRef.current(pathwayId, anchor),
    [],
  );

  const nodeById = useMemo(() => {
    const map = new Map<string, RouteNode>();
    for (const node of currentNodes) map.set(node.id, node);
    return map;
  }, [currentNodes]);

  const editedPoints = useMemo(() => {
    if (!pathPointDragPreview) return pathPoints;
    return pathPoints.map((point, index) =>
      index === pathPointDragPreview.index ? pathPointDragPreview.point : point,
    );
  }, [pathPoints, pathPointDragPreview]);

  return (
    <>
      {filteredPathways.map((path) => {
        const source = nodeById.get(path.sourceNodeId);
        const destination = nodeById.get(path.destinationNodeId);
        if (!source || !destination) return null;
        const isEditingThisPath = editingPathId === path.id && mode === "path";
        const currentPoints = isEditingThisPath ? editedPoints : path.pathPoints;
        const isSelected = selectedPathId === path.id || isEditingThisPath;
        // An unsaved Way type shows at once, whether it was changed in the pathway tool or the inspector.
        const draftType = pathwayDraft?.id === path.id ? pathwayDraft.type : path.type;
        const wayType = normalizePathwayWayType(draftType) === "Road" ? "Road" : "Walkway";

        return (
          <PathwayPolylineItem
            key={path.id}
            path={path}
            source={source}
            destination={destination}
            currentPoints={currentPoints}
            wayType={wayType}
            isSelected={isSelected}
            mode={mode}
            campusBoundary={campusBoundary}
            isOverviewZoom={isOverviewZoom}
            onSelectPathway={stableOnSelect}
            polylineRegistryRef={polylineRegistryRef}
          />
        );
      })}
    </>
  );
});

interface PathwayDraftLayerProps {
  pathway: ReturnType<typeof usePathwayEditing>;
  nodes: RouteNode[];
  mode: EditorMode;
  campusBoundary: MapPoint[];
  isOverviewZoom: boolean;
  onSelect: (selection: { type: "path_point"; id: string }) => void;
  onError: (message: string) => void;
  polylineRegistryRef?: MutableRefObject<Map<string, L.Polyline>>;
}

/** Leaflet stacks markers by latitude plus this offset; points take 1000 so they outrank split handles (offset 0). */
export const POINT_MARKER_Z_OFFSET = 1000;

/**
 * Gives a marker a button name and Space/Enter activation. Leaflet already turns Enter on a focused marker
 * into a click, so only Space (which it ignores) and the accessible name are added here.
 */
export function makeMarkerKeyboardOperable(marker: L.Marker, label: string, activate: () => void) {
  const element = marker.getElement?.();
  if (!element) return;
  element.setAttribute("role", "button");
  element.setAttribute("aria-label", label);
  element.addEventListener("keydown", (event: KeyboardEvent) => {
    if (event.key !== " ") return;
    event.preventDefault();
    activate();
  });
}

/** The pathway tool's Path Point markers and, for the active Pathway, its midpoint split handles. */
export const PathwayDraftLayer = memo(function PathwayDraftLayer({
  pathway,
  nodes: currentNodes,
  mode,
  campusBoundary,
  isOverviewZoom,
  onSelect: setSelected,
  onError: setError,
  polylineRegistryRef,
}: PathwayDraftLayerProps) {
  const {
    activePathway,
    editingPathId,
    pathPoints,
    setPathPoints,
    selectedPathPointIndex,
    setSelectedPathPointIndex,
    setPathDraftDirty,
    setPathPointDragPreview,
    insertPathPoint,
  } = pathway;

  const splitMarkerRefs = useRef<Map<number, L.Marker>>(new Map());
  const livePointsRef = useRef<[number, number][]>(pathPoints);
  useEffect(() => {
    livePointsRef.current = pathPoints;
  }, [pathPoints]);
  useEffect(() => () => {
    document.body.classList.remove("map-actively-dragging");
  }, []);

  const endpoints = useMemo(() => {
    if (!activePathway) return null;
    const source = currentNodes.find((node) => node.id === activePathway.sourceNodeId);
    const destination = currentNodes.find((node) => node.id === activePathway.destinationNodeId);
    return source && destination ? { source, destination } : null;
  }, [activePathway, currentNodes]);

  const syncImperativePathway = (nextPoints: [number, number][], draggedIndex: number): boolean => {
    if (!editingPathId || !endpoints) return false;
    const polyline = polylineRegistryRef?.current.get(editingPathId);
    if (!polyline || typeof polyline.setLatLngs !== "function") return false;
    const fullCoords: [number, number][] = [
      [endpoints.source.lat, endpoints.source.lng],
      ...nextPoints,
      [endpoints.destination.lat, endpoints.destination.lng],
    ];
    polyline.setLatLngs(fullCoords);
    // Update the two split handles adjacent to the dragged path point (segment index and index + 1).
    for (const segIdx of [draggedIndex, draggedIndex + 1]) {
      const a = fullCoords[segIdx];
      const b = fullCoords[segIdx + 1];
      if (a && b) {
        splitMarkerRefs.current.get(segIdx)?.setLatLng([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
      }
    }
    return true;
  };

  const midpoints = useMemo(() => {
    if (isOverviewZoom || mode !== "path" || !pathway.canModify || !endpoints) return [];
    const coordinates: [number, number][] = [
      [endpoints.source.lat, endpoints.source.lng],
      ...pathPoints,
      [endpoints.destination.lat, endpoints.destination.lng],
    ];
    return segmentMidpoints(coordinates.map(([latitude, longitude]) => ({ latitude, longitude })));
  }, [endpoints, isOverviewZoom, mode, pathPoints, pathway.canModify]);

  return (
    <>
      {!isOverviewZoom && (mode === "path" || (mode === "select" && activePathway)) &&
        pathPoints.map((point, index) => (
          <Marker
            key={`path-point-${index}`}
            position={point}
            icon={createPointIcon(true)}
            title={`Path point ${index + 1}`}
            // Above every split handle, so a point that sits on a segment midpoint is still the thing that gets clicked.
            zIndexOffset={POINT_MARKER_Z_OFFSET}
            draggable={pathway.canModify && selectedPathPointIndex === index}
            eventHandlers={{
              add: (event) => makeMarkerKeyboardOperable(event.target as L.Marker, `Path point ${index + 1}`, () => {
                setSelectedPathPointIndex(index);
                setSelected({ type: "path_point", id: `${editingPathId ?? "pathway"}:point:${index}` });
              }),
              click: () => {
                setSelectedPathPointIndex(index);
                setSelected({ type: "path_point", id: `${editingPathId ?? "pathway"}:point:${index}` });
              },
              dragstart: () => {
                if (!pathway.canModify) return;
                document.body.classList.add("map-actively-dragging");
              },
              drag: (event) => {
                if (!pathway.canModify) return;
                const marker = event.target as L.Marker;
                const next = marker.getLatLng();
                const nextPoint: [number, number] = [next.lat, next.lng];
                const nextPoints = livePointsRef.current.slice();
                nextPoints[index] = nextPoint;
                livePointsRef.current = nextPoints;
                if (!syncImperativePathway(nextPoints, index)) {
                  setPathPointDragPreview({ index, point: nextPoint });
                  setSelectedPathPointIndex(index);
                }
              },
              dragend: (event) => {
                document.body.classList.remove("map-actively-dragging");
                if (!pathway.canModify) return;
                const marker = event.target as L.Marker;
                const next = marker.getLatLng();
                setPathPointDragPreview(null);
                if (!pointOnCampus([next.lat, next.lng], campusBoundary)) {
                  livePointsRef.current = pathPoints;
                  marker.setLatLng?.(pathPoints[index]);
                  syncImperativePathway(pathPoints, index);
                  setError("The path point must stay inside the ISU Echague campus boundary.");
                  return;
                }
                setError("");
                setPathPoints((current) =>
                  current.map((item, i) =>
                    i === index ? [next.lat, next.lng] : item,
                  ),
                );
                setSelectedPathPointIndex(index);
                setPathDraftDirty(true);
              },
            }}
          />
        ))}

      {midpoints.map((midpoint, segmentIndex) => (
        <Marker
          key={`path-split-handle-${segmentIndex}`}
          ref={(marker) => {
            if (marker) splitMarkerRefs.current.set(segmentIndex, marker);
            else splitMarkerRefs.current.delete(segmentIndex);
          }}
          position={[midpoint.latitude, midpoint.longitude]}
          icon={splitIcon}
          title={`Add a path point on segment ${segmentIndex + 1}`}
          zIndexOffset={0}
          eventHandlers={{
            add: (event) => makeMarkerKeyboardOperable(event.target as L.Marker, `Add a path point on segment ${segmentIndex + 1}`, () => insertPathPoint(segmentIndex)),
            click: () => insertPathPoint(segmentIndex),
          }}
        />
      ))}
    </>
  );
});
