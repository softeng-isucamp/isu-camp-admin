import { Fragment, memo, useCallback, useEffect, useMemo, useRef } from "react";
import { Marker, Polygon, Tooltip } from "react-leaflet";
import type { Building } from "../../../types";
import { geometryOnCampus, pointOnCampus, type MapPoint } from "../campusBoundary";
import type { EditorMode } from "../types";
import type L from "leaflet";
import { createLocationPinIcon, createVertexIcon, splitIcon } from "../mapIcons";
import { polygonCentroid, polygonFeatureAnchor, polygonIsNonDegenerate, polygonSelfIntersects, translatePolygon } from "../mapEditing";
import { MAP_DANGER } from "../mapColors";

const PIN_BOUNDS_MARGIN = 0.0006;

const segmentsProperlyIntersect = (a: MapPoint, b: MapPoint, c: MapPoint, d: MapPoint) => {
  const cross = (o: MapPoint, p: MapPoint, q: MapPoint) =>
    (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);
  const d1 = cross(a, b, c);
  const d2 = cross(a, b, d);
  const d3 = cross(c, d, a);
  const d4 = cross(c, d, b);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
};

/** O(n) self-intersection check for the two edges incident to a single moved vertex. */
const movedVertexSelfIntersects = (points: readonly MapPoint[], vertexIndex: number) => {
  const n = points.length;
  if (n < 4) return false;
  const incidentEdges = [(vertexIndex - 1 + n) % n, vertexIndex];
  for (const edgeIdx of incidentEdges) {
    const a1 = points[edgeIdx];
    const a2 = points[(edgeIdx + 1) % n];
    for (let other = 0; other < n; other += 1) {
      if (other === edgeIdx || other === (edgeIdx + 1) % n || (other + 1) % n === edgeIdx) continue;
      if (segmentsProperlyIntersect(a1, a2, points[other], points[(other + 1) % n])) return true;
    }
  }
  return false;
};

/** Whether a footprint's bounding box reaches the viewport (with the same margin as other culled layers). */
const footprintNearBounds = (building: Building, bounds: L.LatLngBounds | null) => {
  if (!bounds || typeof bounds.getSouth !== "function" || building.points.length === 0) return true;
  let south = Infinity;
  let north = -Infinity;
  let west = Infinity;
  let east = -Infinity;
  for (const [lat, lng] of building.points) {
    if (lat < south) south = lat;
    if (lat > north) north = lat;
    if (lng < west) west = lng;
    if (lng > east) east = lng;
  }
  return north >= bounds.getSouth() - PIN_BOUNDS_MARGIN
    && south <= bounds.getNorth() + PIN_BOUNDS_MARGIN
    && east >= bounds.getWest() - PIN_BOUNDS_MARGIN
    && west <= bounds.getEast() + PIN_BOUNDS_MARGIN;
};

interface BuildingFootprintItemProps {
  building: Building;
  isSelected: boolean;
  mode: EditorMode;
  showPin: boolean;
  campusBoundary: MapPoint[];
  isOverviewZoom: boolean;
  onSelectBuilding: (buildingId: string, anchor: MapPoint) => void;
}

const BuildingFootprintItem = memo(function BuildingFootprintItem({
  building,
  isSelected,
  mode,
  showPin,
  campusBoundary,
  isOverviewZoom,
  onSelectBuilding,
}: BuildingFootprintItemProps) {
  const onCampus = useMemo(
    () => geometryOnCampus(building.points, campusBoundary),
    [building.points, campusBoundary],
  );
  const anchor = useMemo(
    () => polygonFeatureAnchor(building.points),
    [building.points],
  );
  const buildingFillOpacity = mode === "path" ? 0.08 : isSelected ? 0.35 : 0.22;
  const pathOptions = useMemo(() => ({
    color: !onCampus ? MAP_DANGER : isSelected ? "#e67e22" : "#278b70",
    fillColor: isSelected ? "#f97316" : "#8fd1bd",
    fillOpacity: buildingFillOpacity,
    weight: isSelected ? 3 : 2,
    opacity: 1,
  }), [onCampus, isSelected, buildingFillOpacity]);

  const polygonEventHandlers = useMemo(() => ({
    click: (event: L.LeafletMouseEvent) => {
      onSelectBuilding(
        building.id,
        event.latlng ? [event.latlng.lat, event.latlng.lng] : anchor,
      );
    },
  }), [anchor, building.id, onSelectBuilding]);

  const markerEventHandlers = useMemo(() => ({
    click: () => onSelectBuilding(building.id, anchor),
  }), [anchor, building.id, onSelectBuilding]);

  return (
    <Fragment>
      <Polygon
        positions={building.points}
        pathOptions={pathOptions}
        eventHandlers={polygonEventHandlers}
      >
        {!isOverviewZoom && <Tooltip sticky direction="top" className="map-label">
          <div className="font-bold text-xs">{building.name}</div>
          {building.code && <div className="text-[10px] text-gray-500 font-normal">{building.code}</div>}
          {!onCampus && (
            <div className="text-[10px] text-red-600 font-semibold mt-0.5">Outside campus boundary</div>
          )}
        </Tooltip>}
      </Polygon>
      {showPin && (
        <Marker
          position={anchor}
          icon={createLocationPinIcon(isSelected)}
          eventHandlers={markerEventHandlers}
        />
      )}
    </Fragment>
  );
});

interface BuildingFootprintLayerProps {
  buildings: Building[];
  selectedBuildingId: string | null;
  mode: EditorMode;
  editingBuildingId: string | null;
  campusBoundary: MapPoint[];
  isOverviewZoom: boolean;
  /** Pins are mounted only for footprints near the viewport; null means no culling. */
  mapBounds?: L.LatLngBounds | null;
  onSelectBuilding: (buildingId: string, anchor: MapPoint) => void;
}

/** The committed Building footprints (with their pins), one Polygon per Building. */
export const BuildingFootprintLayer = memo(function BuildingFootprintLayer({
  buildings: filteredBuildings,
  selectedBuildingId,
  mode,
  editingBuildingId,
  campusBoundary,
  isOverviewZoom,
  mapBounds = null,
  onSelectBuilding,
}: BuildingFootprintLayerProps) {
  const onSelectRef = useRef(onSelectBuilding);
  onSelectRef.current = onSelectBuilding;
  const stableOnSelect = useCallback(
    (buildingId: string, anchor: MapPoint) => onSelectRef.current(buildingId, anchor),
    [],
  );

  return (
    <>
      {filteredBuildings.map((building) => {
        const isSelected = selectedBuildingId === building.id;
        const showPin = mode === "select"
          && editingBuildingId === null
          && (!isOverviewZoom || isSelected)
          && (isSelected || footprintNearBounds(building, mapBounds));
        return (
          <BuildingFootprintItem
            key={`building:${building.id}`}
            building={building}
            isSelected={isSelected}
            mode={mode}
            showPin={showPin}
            campusBoundary={campusBoundary}
            isOverviewZoom={isOverviewZoom}
            onSelectBuilding={stableOnSelect}
          />
        );
      })}
    </>
  );
});

interface BuildingDraftVertexItemProps {
  index: number;
  point: MapPoint;
  icon: L.DivIcon;
  draggable: boolean;
  registerRef: (index: number, marker: L.Marker | null) => void;
  onDragStart: () => void;
  onDrag: (index: number, marker: L.Marker) => void;
  onDragEnd: (index: number, marker: L.Marker) => void;
}

const BuildingDraftVertexItem = memo(function BuildingDraftVertexItem({
  index,
  point,
  icon,
  draggable,
  registerRef,
  onDragStart,
  onDrag,
  onDragEnd,
}: BuildingDraftVertexItemProps) {
  const ctxRef = useRef({ index, onDragStart, onDrag, onDragEnd });
  ctxRef.current = { index, onDragStart, onDrag, onDragEnd };

  const setRef = useCallback(
    (marker: L.Marker | null) => registerRef(index, marker),
    [registerRef, index],
  );

  const eventHandlers = useMemo(() => ({
    dragstart: () => {
      ctxRef.current.onDragStart();
    },
    drag: (event: L.LeafletEvent) => {
      ctxRef.current.onDrag(ctxRef.current.index, event.target as L.Marker);
    },
    dragend: (event: L.LeafletEvent) => {
      ctxRef.current.onDragEnd(ctxRef.current.index, event.target as L.Marker);
    },
  }), []);

  return (
    <Marker
      ref={setRef}
      position={point}
      icon={icon}
      draggable={draggable}
      eventHandlers={eventHandlers}
    />
  );
});

interface BuildingDraftSplitItemProps {
  index: number;
  position: MapPoint;
  registerRef: (index: number, marker: L.Marker | null) => void;
  onInsert: (index: number) => void;
}

const BuildingDraftSplitItem = memo(function BuildingDraftSplitItem({
  index,
  position,
  registerRef,
  onInsert,
}: BuildingDraftSplitItemProps) {
  const ctxRef = useRef({ index, onInsert });
  ctxRef.current = { index, onInsert };

  const setRef = useCallback(
    (marker: L.Marker | null) => registerRef(index, marker),
    [registerRef, index],
  );

  const eventHandlers = useMemo(() => ({
    click: () => ctxRef.current.onInsert(ctxRef.current.index),
  }), []);

  return (
    <Marker
      ref={setRef}
      position={position}
      icon={splitIcon}
      eventHandlers={eventHandlers}
    />
  );
});

interface BuildingDraftLayerProps {
  points: MapPoint[];
  polygonInvalid: boolean;
  polygonInteraction: "draw" | "reshape" | "move";
  updatePolygonVertex: (index: number, point: MapPoint) => void;
  insertPolygonVertex: (index: number) => void;
  movePolygon: (point: MapPoint) => void;
  mode: EditorMode;
  campusBoundary: MapPoint[];
  isOverviewZoom: boolean;
  onError: (message: string) => void;
}

/** The polygon tool's in-progress footprint: outline, anchor pin, vertex handles, and reshape/move handles. */
export const BuildingDraftLayer = memo(function BuildingDraftLayer({
  points,
  polygonInvalid,
  polygonInteraction,
  updatePolygonVertex,
  insertPolygonVertex,
  movePolygon,
  mode,
  campusBoundary,
  isOverviewZoom,
  onError: setError,
}: BuildingDraftLayerProps) {
  const draftPolygonRef = useRef<L.Polygon | null>(null);
  const anchorMarkerRef = useRef<L.Marker | null>(null);
  const vertexMarkerRefs = useRef<Map<number, L.Marker>>(new Map());
  const splitMarkerRefs = useRef<Map<number, L.Marker>>(new Map());
  const livePointsRef = useRef<[number, number][]>(points);
  const moveStartPointsRef = useRef<[number, number][] | null>(null);
  const moveStartAnchorRef = useRef<MapPoint | null>(null);
  const lastInvalidRef = useRef<boolean>(polygonInvalid);
  lastInvalidRef.current = polygonInvalid;

  useEffect(() => {
    livePointsRef.current = points;
  }, [points]);
  useEffect(() => () => {
    document.body.classList.remove("map-actively-dragging");
  }, []);

  const anchor = useMemo(
    () => (points.length >= 3 ? polygonFeatureAnchor(points) : null),
    [points],
  );

  const draftPathOptions = useMemo(() => ({
    color: polygonInvalid ? MAP_DANGER : "#005931",
    fillColor: "#8fd1bd",
    fillOpacity: 0.25,
    weight: 2,
  }), [polygonInvalid]);

  const vertexIcons = useMemo(
    () => points.map((_, i) => createVertexIcon(i)),
    [points.length],
  );

  const syncImperativePolygon = useCallback((nextPoints: [number, number][], movedVertexIndex?: number) => {
    const poly = draftPolygonRef.current;
    if (!poly || typeof poly.setLatLngs !== "function") return false;
    poly.setLatLngs(nextPoints);
    if (typeof poly.setStyle === "function") {
      const invalid = (movedVertexIndex !== undefined
        ? movedVertexSelfIntersects(nextPoints, movedVertexIndex)
        : polygonSelfIntersects(nextPoints)) || !polygonIsNonDegenerate(nextPoints);
      if (invalid !== lastInvalidRef.current) {
        lastInvalidRef.current = invalid;
        poly.setStyle({ color: invalid ? MAP_DANGER : "#005931" });
      }
    }
    if (nextPoints.length >= 3) {
      // Fast O(n) centroid during live drag frames; area-weighted anchor recomputes on commit.
      anchorMarkerRef.current?.setLatLng(polygonCentroid(nextPoints));
    }
    return true;
  }, []);

  const syncAdjacentSplits = useCallback((nextPoints: [number, number][], vertexIndex: number) => {
    const n = nextPoints.length;
    if (n < 3) return;
    const prevIdx = (vertexIndex - 1 + n) % n;
    for (const idx of [prevIdx, vertexIndex]) {
      const a = nextPoints[idx];
      const b = nextPoints[(idx + 1) % n];
      splitMarkerRefs.current.get(idx)?.setLatLng([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
    }
  }, []);

  const actionRef = useRef({
    points,
    anchor,
    campusBoundary,
    updatePolygonVertex,
    insertPolygonVertex,
    movePolygon,
    setError,
    syncImperativePolygon,
    syncAdjacentSplits,
  });
  actionRef.current = {
    points,
    anchor,
    campusBoundary,
    updatePolygonVertex,
    insertPolygonVertex,
    movePolygon,
    setError,
    syncImperativePolygon,
    syncAdjacentSplits,
  };

  const registerVertexRef = useCallback((index: number, marker: L.Marker | null) => {
    if (marker) vertexMarkerRefs.current.set(index, marker);
    else vertexMarkerRefs.current.delete(index);
  }, []);

  const registerSplitRef = useCallback((index: number, marker: L.Marker | null) => {
    if (marker) splitMarkerRefs.current.set(index, marker);
    else splitMarkerRefs.current.delete(index);
  }, []);

  const handleVertexDragStart = useCallback(() => {
    document.body.classList.add("map-actively-dragging");
  }, []);

  const handleVertexDrag = useCallback((index: number, marker: L.Marker) => {
    const ctx = actionRef.current;
    const next = marker.getLatLng();
    const nextPoint: [number, number] = [next.lat, next.lng];
    const nextPoints = livePointsRef.current.slice();
    nextPoints[index] = nextPoint;
    livePointsRef.current = nextPoints;
    if (ctx.syncImperativePolygon(nextPoints, index)) {
      ctx.syncAdjacentSplits(nextPoints, index);
    } else {
      ctx.updatePolygonVertex(index, nextPoint);
    }
  }, []);

  const handleVertexDragEnd = useCallback((index: number, marker: L.Marker) => {
    const ctx = actionRef.current;
    document.body.classList.remove("map-actively-dragging");
    const next = marker.getLatLng();
    const nextPoint: [number, number] = [next.lat, next.lng];
    const candidatePoints = ctx.points.slice();
    candidatePoints[index] = nextPoint;
    if (geometryOnCampus(candidatePoints, ctx.campusBoundary)) {
      ctx.updatePolygonVertex(index, nextPoint);
      ctx.setError("");
    } else {
      livePointsRef.current = ctx.points;
      marker.setLatLng?.(ctx.points[index]);
      ctx.syncImperativePolygon(ctx.points, index);
      ctx.syncAdjacentSplits(ctx.points, index);
      ctx.setError("The building footprint must stay inside the ISU Echague campus boundary.");
    }
  }, []);

  const handleInsertSplit = useCallback((index: number) => {
    actionRef.current.insertPolygonVertex(index);
  }, []);

  const moveMarkerEventHandlers = useMemo(() => ({
    dragstart: () => {
      const ctx = actionRef.current;
      document.body.classList.add("map-actively-dragging");
      moveStartPointsRef.current = ctx.points;
      moveStartAnchorRef.current = ctx.anchor;
    },
    drag: (event: L.LeafletEvent) => {
      const ctx = actionRef.current;
      const next = (event.target as L.Marker).getLatLng();
      const basePoints = moveStartPointsRef.current ?? ctx.points;
      const baseAnchor = moveStartAnchorRef.current ?? ctx.anchor;
      if (!baseAnchor) return;
      const delta: [number, number] = [next.lat - baseAnchor[0], next.lng - baseAnchor[1]];
      const translated = translatePolygon(basePoints, delta);
      livePointsRef.current = translated;
      if (ctx.syncImperativePolygon(translated)) {
        for (let idx = 0; idx < translated.length; idx += 1) {
          vertexMarkerRefs.current.get(idx)?.setLatLng(translated[idx]);
        }
      } else {
        ctx.movePolygon([next.lat, next.lng]);
      }
    },
    dragend: (event: L.LeafletEvent) => {
      const ctx = actionRef.current;
      document.body.classList.remove("map-actively-dragging");
      const marker = event.target as L.Marker;
      const next = marker.getLatLng();
      const basePoints = moveStartPointsRef.current ?? ctx.points;
      const baseAnchor = moveStartAnchorRef.current ?? ctx.anchor;
      if (!baseAnchor) return;
      const delta: [number, number] = [next.lat - baseAnchor[0], next.lng - baseAnchor[1]];
      const translated = translatePolygon(basePoints, delta);
      moveStartPointsRef.current = null;
      moveStartAnchorRef.current = null;
      if (!geometryOnCampus(translated, ctx.campusBoundary)) {
        livePointsRef.current = ctx.points;
        marker.setLatLng?.(baseAnchor);
        ctx.syncImperativePolygon(ctx.points);
        for (let idx = 0; idx < ctx.points.length; idx += 1) {
          vertexMarkerRefs.current.get(idx)?.setLatLng(ctx.points[idx]);
        }
      }
      ctx.movePolygon([next.lat, next.lng]);
    },
  }), []);

  return (
    <>
      {points.length > 1 && (
        <Polygon
          ref={draftPolygonRef}
          positions={points}
          pathOptions={draftPathOptions}
        />
      )}

      {/* Center marker for the polygon currently being drawn/reshaped, so it's visible
          before the building is committed (fixes #32 — previously only rendered post-commit
          when mode === "select", so nothing showed while mode === "area"). */}
      {!isOverviewZoom && mode === "area" && anchor && (
        <Marker
          ref={anchorMarkerRef}
          position={anchor}
          icon={createLocationPinIcon(false)}
        />
      )}

      {!isOverviewZoom && mode === "area" &&
        points.map((pt, i) => (
          <BuildingDraftVertexItem
            key={`area-pt-${i}`}
            index={i}
            point={pt}
            icon={vertexIcons[i]}
            draggable={polygonInteraction === "reshape"}
            registerRef={registerVertexRef}
            onDragStart={handleVertexDragStart}
            onDrag={handleVertexDrag}
            onDragEnd={handleVertexDragEnd}
          />
        ))}

      {!isOverviewZoom && mode === "area" && polygonInteraction === "reshape" && points.length >= 3 && points.map((point, index) => {
        const next = points[(index + 1) % points.length];
        return (
          <BuildingDraftSplitItem
            key={`split-${index}`}
            index={index}
            position={[(point[0] + next[0]) / 2, (point[1] + next[1]) / 2]}
            registerRef={registerSplitRef}
            onInsert={handleInsertSplit}
          />
        );
      })}

      {!isOverviewZoom && mode === "area" && polygonInteraction === "move" && anchor && (
        <Marker
          position={anchor}
          icon={createLocationPinIcon(true)}
          draggable
          eventHandlers={moveMarkerEventHandlers}
        />
      )}
    </>
  );
});
