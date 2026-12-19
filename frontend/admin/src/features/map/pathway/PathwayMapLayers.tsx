import { memo, useCallback, useEffect, useMemo, useRef, type Dispatch, type MutableRefObject, type ReactElement, type SetStateAction } from "react";
import { Marker, Polyline, Tooltip, useMap } from "react-leaflet";
import L from "leaflet";
import { normalizePathwayWayType, type Pathway, type RouteNode } from "../../../types";
import { geometryOnCampus, pathwayOnCampus, pointOnCampus, type MapPoint } from "../campusBoundary";
import type { EditorMode } from "../types";
import { createPointIcon, splitIcon } from "../mapIcons";
import type { usePathwayEditing } from "./usePathwayEditing";
import { segmentMidpoints } from "./pathwayTopology";
import { pathwayStroke, type PathwayStrokeStyle } from "./pathwayStyle";

const IS_TEST = import.meta.env.MODE === "test";
const BATCHED_CANVAS_THRESHOLD = 150;
const SUPPORTS_CANVAS = !IS_TEST && typeof HTMLCanvasElement !== "undefined";
const PATH_OPTIONS_CACHE = new WeakMap<PathwayStrokeStyle, Map<number, L.PathOptions>>();

interface PreparedBatchedPolyline {
  id: string;
  positions: MapPoint[];
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
}

interface PreparedPathwayGeometry extends PreparedBatchedPolyline {
  outsideBoundary: boolean;
  defaultType: string;
}

interface BatchedPathwayBatch {
  color: string;
  weight: number;
  dash: number[];
  opacity: number;
  polylines: PreparedBatchedPolyline[];
}

function parseDashArray(dashArray: string | undefined): number[] {
  if (!dashArray) return [];
  return dashArray
    .split(/\s+/)
    .map(Number)
    .filter((value) => Number.isFinite(value) && value > 0);
}

function createBatchedPathwaysLayer(
  initialBatches: BatchedPathwayBatch[],
  initialExcludedSelectedId: string | null,
  initialExcludedEditingId: string | null,
) {
  class BatchedPathwaysLeafletLayer extends L.Layer {
    private canvas: HTMLCanvasElement | null = null;
    private mapInstance: L.Map | null = null;
    private batches: BatchedPathwayBatch[] = initialBatches;
    private excludedSelectedId: string | null = initialExcludedSelectedId;
    private excludedEditingId: string | null = initialExcludedEditingId;
    private viewCenter: L.LatLng | null = null;
    private viewZoom: number | null = null;
    private canvasOriginLayer: L.Point | null = null;
    private canvasPadX = 0;
    private canvasPadY = 0;
    private rafId: number | null = null;

    update(
      nextBatches: BatchedPathwayBatch[],
      nextExcludedSelectedId: string | null,
      nextExcludedEditingId: string | null,
    ) {
      if (
        this.batches === nextBatches
        && this.excludedSelectedId === nextExcludedSelectedId
        && this.excludedEditingId === nextExcludedEditingId
      ) {
        return;
      }
      this.batches = nextBatches;
      this.excludedSelectedId = nextExcludedSelectedId;
      this.excludedEditingId = nextExcludedEditingId;
      this.scheduleRedraw();
    }

    override onAdd(map: L.Map): this {
      this.mapInstance = map;
      const canvas = L.DomUtil.create("canvas", "leaflet-zoom-animated");
      canvas.style.pointerEvents = "none";
      canvas.style.position = "absolute";
      canvas.style.top = "0";
      canvas.style.left = "0";
      canvas.style.transformOrigin = "0 0";
      this.canvas = canvas;

      const pane = map.getPanes().overlayPane;
      pane.appendChild(canvas);

      map.on("viewreset moveend zoomend resize", this.scheduleRedraw, this);
      map.on("zoom", this.handleZoom, this);
      map.on("zoomanim", this.handleZoomAnim, this);
      this.redraw();
      return this;
    }

    override onRemove(map: L.Map): this {
      if (this.rafId !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
      map.off("viewreset moveend zoomend resize", this.scheduleRedraw, this);
      map.off("zoom", this.handleZoom, this);
      map.off("zoomanim", this.handleZoomAnim, this);
      this.canvas?.remove();
      this.canvas = null;
      this.mapInstance = null;
      this.viewCenter = null;
      this.viewZoom = null;
      this.canvasOriginLayer = null;
      return this;
    }

    private scheduleRedraw = () => {
      if (typeof requestAnimationFrame !== "function") {
        this.redraw();
        return;
      }
      if (this.rafId !== null) return;
      this.rafId = requestAnimationFrame(() => {
        this.rafId = null;
        this.redraw();
      });
    };

    private applyZoomTransform(center: L.LatLng, zoom: number) {
      const map = this.mapInstance;
      const canvas = this.canvas;
      if (!map || !canvas || this.viewZoom === null || !this.viewCenter || !this.canvasOriginLayer) return;
      const scale = map.getZoomScale(zoom, this.viewZoom);
      const viewHalf = map.getSize().multiplyBy(0.5);
      const currentCenterPoint = map.project(this.viewCenter, zoom);
      const destCenterPoint = map.project(center, zoom);
      const centerOffset = destCenterPoint.subtract(currentCenterPoint);
      const centerInCanvasX = viewHalf.x + this.canvasPadX;
      const centerInCanvasY = viewHalf.y + this.canvasPadY;
      const topLeftOffset = L.point(
        this.canvasOriginLayer.x + (1 - scale) * centerInCanvasX - centerOffset.x,
        this.canvasOriginLayer.y + (1 - scale) * centerInCanvasY - centerOffset.y,
      );
      L.DomUtil.setTransform(canvas, topLeftOffset, scale);
    }

    private handleZoom = () => {
      const map = this.mapInstance;
      if (!map) return;
      this.applyZoomTransform(map.getCenter(), map.getZoom());
    };

    private handleZoomAnim = (event: L.ZoomAnimEvent) => {
      this.applyZoomTransform(event.center, event.zoom);
    };

    private redraw = () => {
      const map = this.mapInstance;
      const canvas = this.canvas;
      if (!map || !canvas) return;
      const size = map.getSize();
      if (size.x <= 0 || size.y <= 0) return;

      const padX = Math.round(size.x * 0.25);
      const padY = Math.round(size.y * 0.25);
      const canvasWidth = size.x + padX * 2;
      const canvasHeight = size.y + padY * 2;
      this.canvasPadX = padX;
      this.canvasPadY = padY;

      const topLeftLayer = map.containerPointToLayerPoint([-padX, -padY]);
      this.canvasOriginLayer = topLeftLayer;
      L.DomUtil.setPosition(canvas, topLeftLayer);

      const dpr = typeof window !== "undefined" ? (window.devicePixelRatio || 1) : 1;
      const pixelWidth = Math.max(1, Math.round(canvasWidth * dpr));
      const pixelHeight = Math.max(1, Math.round(canvasHeight * dpr));
      if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
      }
      canvas.style.width = `${canvasWidth}px`;
      canvas.style.height = `${canvasHeight}px`;

      const zoom = map.getZoom();
      this.viewCenter = map.getCenter();
      this.viewZoom = zoom;

      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, canvasWidth, canvasHeight);

      const origin = map.project(map.containerPointToLatLng([-padX, -padY]), zoom);
      const originX = origin.x;
      const originY = origin.y;

      const bounds = map.getBounds();
      const padLat = Math.max(0.0005, (bounds.getNorth() - bounds.getSouth()) * 0.3);
      const padLng = Math.max(0.0005, (bounds.getEast() - bounds.getWest()) * 0.3);
      const south = bounds.getSouth() - padLat;
      const north = bounds.getNorth() + padLat;
      const west = bounds.getWest() - padLng;
      const east = bounds.getEast() + padLng;

      ctx.lineCap = "round";
      ctx.lineJoin = "round";

      const excludedSelectedId = this.excludedSelectedId;
      const excludedEditingId = this.excludedEditingId;

      for (let b = 0; b < this.batches.length; b += 1) {
        const batch = this.batches[b];
        if (batch.polylines.length === 0) continue;
        ctx.beginPath();
        let drewAny = false;
        for (let p = 0; p < batch.polylines.length; p += 1) {
          const poly = batch.polylines[p];
          if (
            (excludedSelectedId !== null && poly.id === excludedSelectedId)
            || (excludedEditingId !== null && poly.id === excludedEditingId)
          ) {
            continue;
          }
          if (poly.maxLat < south || poly.minLat > north || poly.maxLng < west || poly.minLng > east) {
            continue;
          }
          const positions = poly.positions;
          if (positions.length < 2) continue;
          const start = map.project(positions[0], zoom);
          ctx.moveTo(start.x - originX, start.y - originY);
          for (let i = 1; i < positions.length; i += 1) {
            const pt = map.project(positions[i], zoom);
            ctx.lineTo(pt.x - originX, pt.y - originY);
          }
          drewAny = true;
        }
        if (!drewAny) continue;
        ctx.globalAlpha = batch.opacity;
        ctx.strokeStyle = batch.color;
        ctx.lineWidth = batch.weight;
        ctx.setLineDash(batch.dash);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      ctx.setLineDash([]);
    };
  }

  return new BatchedPathwaysLeafletLayer();
}

interface BatchedPathwaysCanvasLayerProps {
  batches: BatchedPathwayBatch[];
  excludedSelectedId: string | null;
  excludedEditingId: string | null;
}

const BatchedPathwaysCanvasLayer = memo(function BatchedPathwaysCanvasLayer({
  batches,
  excludedSelectedId,
  excludedEditingId,
}: BatchedPathwaysCanvasLayerProps) {
  const map = useMap();
  const layerRef = useRef<ReturnType<typeof createBatchedPathwaysLayer> | null>(null);
  const initialStateRef = useRef({ batches, excludedSelectedId, excludedEditingId });
  initialStateRef.current = { batches, excludedSelectedId, excludedEditingId };

  useEffect(() => {
    const initial = initialStateRef.current;
    const layer = createBatchedPathwaysLayer(
      initial.batches,
      initial.excludedSelectedId,
      initial.excludedEditingId,
    );
    layerRef.current = layer;
    layer.addTo(map);
    return () => {
      map.removeLayer(layer);
      layerRef.current = null;
    };
  }, [map]);

  useEffect(() => {
    layerRef.current?.update(batches, excludedSelectedId, excludedEditingId);
  }, [batches, excludedSelectedId, excludedEditingId]);

  return null;
});

function getCachedPathOptions(stroke: PathwayStrokeStyle, opacity: number): L.PathOptions {
  let byOpacity = PATH_OPTIONS_CACHE.get(stroke);
  if (!byOpacity) {
    byOpacity = new Map();
    PATH_OPTIONS_CACHE.set(stroke, byOpacity);
  }
  let cached = byOpacity.get(opacity);
  if (!cached) {
    cached = Object.freeze({
      className: "map-pathway",
      ...stroke,
      opacity,
    });
    byOpacity.set(opacity, cached);
  }
  return cached;
}

function createPathwayTooltipElement(
  name: string,
  wayType: "Road" | "Walkway",
  shade: string,
  direction: string,
  outsideBoundary: boolean,
): HTMLElement {
  const root = document.createElement("div");
  const title = document.createElement("div");
  title.className = "font-bold text-xs";
  title.textContent = name || "Campus Pathway";
  const meta = document.createElement("div");
  meta.className = "text-[10px] text-gray-500 font-normal";
  meta.textContent = `${wayType} · Shade: ${shade} · ${direction}`;
  root.appendChild(title);
  root.appendChild(meta);
  if (outsideBoundary) {
    const warn = document.createElement("div");
    warn.className = "text-[10px] text-red-600 font-semibold mt-0.5";
    warn.textContent = "Outside campus boundary";
    root.appendChild(warn);
  }
  return root;
}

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
  const localPolylineRef = useRef<L.Polyline | null>(null);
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

  const pathOptions = useMemo(() => {
    const stroke = pathwayStroke({ type: wayType, selected: isSelected, outsideBoundary, isOverviewZoom, pathTool: mode === "path" });
    return getCachedPathOptions(stroke, pathOpacity);
  }, [wayType, isSelected, outsideBoundary, isOverviewZoom, mode, pathOpacity]);

  const contextRef = useRef({
    pathId: path.id,
    name: path.name,
    wayType,
    shade: path.shade,
    direction: path.direction,
    outsideBoundary,
    isOverviewZoom,
    fallbackAnchor: [source.lat, source.lng] as MapPoint,
    onSelectPathway,
  });
  contextRef.current = {
    pathId: path.id,
    name: path.name,
    wayType,
    shade: path.shade,
    direction: path.direction,
    outsideBoundary,
    isOverviewZoom,
    fallbackAnchor: [source.lat, source.lng],
    onSelectPathway,
  };

  useEffect(() => {
    if (IS_TEST) return;
    const layer = localPolylineRef.current;
    if (!layer) return;
    if (isOverviewZoom) {
      layer.unbindTooltip?.();
      return;
    }
    if (typeof layer.getTooltip === "function" && layer.getTooltip() && typeof layer.setTooltipContent === "function") {
      layer.setTooltipContent(createPathwayTooltipElement(path.name, wayType, path.shade, path.direction, outsideBoundary));
    }
  }, [isOverviewZoom, path.name, wayType, path.shade, path.direction, outsideBoundary]);

  const eventHandlers = useMemo(() => ({
    click: (event: L.LeafletMouseEvent) => {
      const ctx = contextRef.current;
      ctx.onSelectPathway(
        ctx.pathId,
        event.latlng ? [event.latlng.lat, event.latlng.lng] : ctx.fallbackAnchor,
      );
    },
    ...(IS_TEST ? {} : {
      mouseover: (event: L.LeafletMouseEvent) => {
        const ctx = contextRef.current;
        if (ctx.isOverviewZoom) return;
        const layer = event.target as L.Polyline;
        const content = createPathwayTooltipElement(ctx.name, ctx.wayType, ctx.shade, ctx.direction, ctx.outsideBoundary);
        if (typeof layer.getTooltip === "function" && layer.getTooltip()) {
          layer.setTooltipContent?.(content);
          layer.openTooltip?.(event.latlng);
        } else if (typeof layer.bindTooltip === "function") {
          layer.bindTooltip(content, { sticky: true, direction: "top", className: "map-label" }).openTooltip(event.latlng);
        }
      },
    }),
  }), []);

  const setPolylineRef = useCallback((polyline: L.Polyline | null) => {
    localPolylineRef.current = polyline;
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
      {IS_TEST && !isOverviewZoom && <Tooltip sticky direction="top" className="map-label">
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
  editingPathId?: string | null;
  pathPoints?: [number, number][];
  pathPointDragPreview?: { index: number; point: [number, number] } | null;
  pathwayDraftId?: string | null;
  pathwayDraftType?: string;
  /** Legacy compatibility wrapper; MapLayers passes the narrowed fields above. */
  pathway?: ReturnType<typeof usePathwayEditing>;
  pathways: Pathway[];
  nodes: RouteNode[];
  mode: EditorMode;
  selectedPathId: string | null;
  campusBoundary: MapPoint[];
  isOverviewZoom: boolean;
  onSelectPathway: (pathwayId: string, anchor: MapPoint) => void;
  polylineRegistryRef?: MutableRefObject<Map<string, L.Polyline>>;
}

const EMPTY_POINTS: [number, number][] = [];

/** The committed Pathways; the one being reshaped follows its draft points and drag preview. */
export const PathwaysLayer = memo(function PathwaysLayer({
  editingPathId: editingPathIdProp,
  pathPoints: pathPointsProp,
  pathPointDragPreview: pathPointDragPreviewProp,
  pathwayDraftId: pathwayDraftIdProp,
  pathwayDraftType: pathwayDraftTypeProp,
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
  const editingPathId = editingPathIdProp !== undefined ? editingPathIdProp : (pathway?.editingPathId ?? null);
  const pathPoints = pathPointsProp ?? pathway?.pathPoints ?? EMPTY_POINTS;
  const pathPointDragPreview = pathPointDragPreviewProp !== undefined ? pathPointDragPreviewProp : (pathway?.pathPointDragPreview ?? null);
  const pathwayDraftId = pathwayDraftIdProp !== undefined ? pathwayDraftIdProp : (pathway?.pathwayDraft?.id ?? null);
  const pathwayDraftType = pathwayDraftTypeProp !== undefined ? pathwayDraftTypeProp : pathway?.pathwayDraft?.type;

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

  const useBatchedCanvas = SUPPORTS_CANVAS && filteredPathways.length > BATCHED_CANVAS_THRESHOLD;
  const excludedEditingId = mode === "path" ? editingPathId : null;

  const preparedPathways = useMemo<PreparedPathwayGeometry[]>(() => {
    if (!useBatchedCanvas) return [];
    const prepared: PreparedPathwayGeometry[] = [];
    for (let i = 0; i < filteredPathways.length; i += 1) {
      const path = filteredPathways[i];
      const source = nodeById.get(path.sourceNodeId);
      const destination = nodeById.get(path.destinationNodeId);
      if (!source || !destination) continue;

      const sourcePoint: MapPoint = [source.lat, source.lng];
      const destinationPoint: MapPoint = [destination.lat, destination.lng];
      const positions: MapPoint[] = [
        sourcePoint,
        ...path.pathPoints,
        destinationPoint,
      ];
      let minLat = Infinity;
      let maxLat = -Infinity;
      let minLng = Infinity;
      let maxLng = -Infinity;
      for (let j = 0; j < positions.length; j += 1) {
        const lat = positions[j][0];
        const lng = positions[j][1];
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
        if (lng < minLng) minLng = lng;
        if (lng > maxLng) maxLng = lng;
      }

      const outsideBoundary = !pathwayOnCampus(sourcePoint, path.pathPoints, destinationPoint, campusBoundary);
      prepared.push({
        id: path.id,
        positions,
        minLat,
        maxLat,
        minLng,
        maxLng,
        outsideBoundary,
        defaultType: path.type,
      });
    }
    return prepared;
  }, [useBatchedCanvas, filteredPathways, nodeById, campusBoundary]);

  const batchedPathways = useMemo(() => {
    if (preparedPathways.length === 0) return [];
    const byKey = new Map<string, BatchedPathwayBatch>();
    const opacity = mode === "place" || mode === "area" ? 0.25 : 0.8;
    const pathTool = mode === "path";

    for (let i = 0; i < preparedPathways.length; i += 1) {
      const entry = preparedPathways[i];
      const draftType = pathwayDraftId === entry.id ? pathwayDraftType : entry.defaultType;
      const wayType = normalizePathwayWayType(draftType) === "Road" ? "Road" : "Walkway";
      const stroke = pathwayStroke({
        type: wayType,
        selected: false,
        outsideBoundary: entry.outsideBoundary,
        isOverviewZoom,
        pathTool,
      });
      const key = `${stroke.color}|${stroke.weight}|${stroke.dashArray ?? ""}|${opacity}`;
      let batch = byKey.get(key);
      if (!batch) {
        batch = {
          color: stroke.color,
          weight: stroke.weight,
          dash: parseDashArray(stroke.dashArray),
          opacity,
          polylines: [],
        };
        byKey.set(key, batch);
      }
      batch.polylines.push(entry);
    }

    return Array.from(byKey.values());
  }, [preparedPathways, mode, pathwayDraftId, pathwayDraftType, isOverviewZoom]);

  if (useBatchedCanvas) {
    const activeItems: ReactElement[] = [];
    if (selectedPathId || excludedEditingId) {
      for (const path of filteredPathways) {
        const isEditingThisPath = excludedEditingId === path.id;
        const isSelected = selectedPathId === path.id || isEditingThisPath;
        if (!isSelected) continue;
        const source = nodeById.get(path.sourceNodeId);
        const destination = nodeById.get(path.destinationNodeId);
        if (!source || !destination) continue;
        const currentPoints = isEditingThisPath ? editedPoints : path.pathPoints;
        const draftType = pathwayDraftId === path.id ? pathwayDraftType : path.type;
        const wayType = normalizePathwayWayType(draftType) === "Road" ? "Road" : "Walkway";
        activeItems.push(
          <PathwayPolylineItem
            key={path.id}
            path={path}
            source={source}
            destination={destination}
            currentPoints={currentPoints}
            wayType={wayType}
            isSelected
            mode={mode}
            campusBoundary={campusBoundary}
            isOverviewZoom={isOverviewZoom}
            onSelectPathway={stableOnSelect}
            polylineRegistryRef={polylineRegistryRef}
          />,
        );
      }
    }

    return (
      <>
        <BatchedPathwaysCanvasLayer
          batches={batchedPathways}
          excludedSelectedId={selectedPathId}
          excludedEditingId={excludedEditingId}
        />
        {activeItems}
      </>
    );
  }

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
        const draftType = pathwayDraftId === path.id ? pathwayDraftType : path.type;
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

interface PathPointMarkerItemProps {
  index: number;
  point: [number, number];
  icon: L.DivIcon;
  draggable: boolean;
  onActivate: (index: number) => void;
  onDragStart: () => void;
  onDrag: (index: number, marker: L.Marker) => void;
  onDragEnd: (index: number, marker: L.Marker) => void;
}

const PathPointMarkerItem = memo(function PathPointMarkerItem({
  index,
  point,
  icon,
  draggable,
  onActivate,
  onDragStart,
  onDrag,
  onDragEnd,
}: PathPointMarkerItemProps) {
  const ctxRef = useRef({ index, onActivate, onDragStart, onDrag, onDragEnd });
  ctxRef.current = { index, onActivate, onDragStart, onDrag, onDragEnd };

  const eventHandlers = useMemo(() => ({
    add: (event: L.LeafletEvent) => {
      const idx = ctxRef.current.index;
      makeMarkerKeyboardOperable(event.target as L.Marker, `Path point ${idx + 1}`, () => {
        ctxRef.current.onActivate(ctxRef.current.index);
      });
    },
    click: () => {
      ctxRef.current.onActivate(ctxRef.current.index);
    },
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
      position={point}
      icon={icon}
      title={`Path point ${index + 1}`}
      // Above every split handle, so a point that sits on a segment midpoint is still the thing that gets clicked.
      zIndexOffset={POINT_MARKER_Z_OFFSET}
      draggable={draggable}
      eventHandlers={eventHandlers}
    />
  );
});

interface PathSplitHandleItemProps {
  segmentIndex: number;
  position: [number, number];
  onInsert: (segmentIndex: number) => void;
  registerRef: (segmentIndex: number, marker: L.Marker | null) => void;
}

const PathSplitHandleItem = memo(function PathSplitHandleItem({
  segmentIndex,
  position,
  onInsert,
  registerRef,
}: PathSplitHandleItemProps) {
  const ctxRef = useRef({ segmentIndex, onInsert });
  ctxRef.current = { segmentIndex, onInsert };

  const setRef = useCallback(
    (marker: L.Marker | null) => registerRef(segmentIndex, marker),
    [registerRef, segmentIndex],
  );

  const eventHandlers = useMemo(() => ({
    add: (event: L.LeafletEvent) => {
      const idx = ctxRef.current.segmentIndex;
      makeMarkerKeyboardOperable(event.target as L.Marker, `Add a path point on segment ${idx + 1}`, () => {
        ctxRef.current.onInsert(ctxRef.current.segmentIndex);
      });
    },
    click: () => {
      ctxRef.current.onInsert(ctxRef.current.segmentIndex);
    },
  }), []);

  return (
    <Marker
      ref={setRef}
      position={position}
      icon={splitIcon}
      title={`Add a path point on segment ${segmentIndex + 1}`}
      zIndexOffset={0}
      eventHandlers={eventHandlers}
    />
  );
});

interface PathwayDraftLayerProps {
  activePathway?: Pick<Pathway, "id" | "sourceNodeId" | "destinationNodeId"> | null;
  editingPathId?: string | null;
  pathPoints?: [number, number][];
  selectedPathPointIndex?: number | null;
  canModify?: boolean;
  setPathPoints?: Dispatch<SetStateAction<[number, number][]>>;
  setSelectedPathPointIndex?: (index: number | null) => void;
  setPathDraftDirty?: (dirty: boolean) => void;
  setPathPointDragPreview?: (preview: { index: number; point: [number, number] } | null) => void;
  insertPathPoint?: (segmentIndex: number) => void;
  /** Legacy compatibility wrapper used by unit tests; MapLayers passes the narrowed props above. */
  pathway?: ReturnType<typeof usePathwayEditing>;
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

const NOOP = () => undefined;

/** The pathway tool's Path Point markers and, for the active Pathway, its midpoint split handles. */
export const PathwayDraftLayer = memo(function PathwayDraftLayer({
  activePathway: activePathwayProp,
  editingPathId: editingPathIdProp,
  pathPoints: pathPointsProp,
  selectedPathPointIndex: selectedPathPointIndexProp,
  canModify: canModifyProp,
  setPathPoints: setPathPointsProp,
  setSelectedPathPointIndex: setSelectedPathPointIndexProp,
  setPathDraftDirty: setPathDraftDirtyProp,
  setPathPointDragPreview: setPathPointDragPreviewProp,
  insertPathPoint: insertPathPointProp,
  pathway,
  nodes: currentNodes,
  mode,
  campusBoundary,
  isOverviewZoom,
  onSelect: setSelected,
  onError: setError,
  polylineRegistryRef,
}: PathwayDraftLayerProps) {
  const activePathway = activePathwayProp !== undefined ? activePathwayProp : (pathway?.activePathway ?? null);
  const editingPathId = editingPathIdProp !== undefined ? editingPathIdProp : (pathway?.editingPathId ?? null);
  const pathPoints = pathPointsProp ?? pathway?.pathPoints ?? EMPTY_POINTS;
  const selectedPathPointIndex = selectedPathPointIndexProp !== undefined ? selectedPathPointIndexProp : (pathway?.selectedPathPointIndex ?? null);
  const canModify = canModifyProp !== undefined ? canModifyProp : Boolean(pathway?.canModify);
  const setPathPoints = setPathPointsProp ?? pathway?.setPathPoints ?? NOOP;
  const setSelectedPathPointIndex = setSelectedPathPointIndexProp ?? pathway?.setSelectedPathPointIndex ?? NOOP;
  const setPathDraftDirty = setPathDraftDirtyProp ?? pathway?.setPathDraftDirty ?? NOOP;
  const setPathPointDragPreview = setPathPointDragPreviewProp ?? pathway?.setPathPointDragPreview ?? NOOP;
  const insertPathPoint = insertPathPointProp ?? pathway?.insertPathPoint ?? NOOP;

  const pointIcon = useMemo(() => createPointIcon(true), []);
  const splitMarkerRefs = useRef<Map<number, L.Marker>>(new Map());
  const livePointsRef = useRef<[number, number][]>(pathPoints);
  useEffect(() => {
    livePointsRef.current = pathPoints;
  }, [pathPoints]);
  useEffect(() => () => {
    document.body.classList.remove("map-actively-dragging");
  }, []);

  const nodeById = useMemo(() => {
    const map = new Map<string, RouteNode>();
    for (const node of currentNodes) map.set(node.id, node);
    return map;
  }, [currentNodes]);

  const endpoints = useMemo(() => {
    if (!activePathway) return null;
    const source = nodeById.get(activePathway.sourceNodeId);
    const destination = nodeById.get(activePathway.destinationNodeId);
    return source && destination ? { source, destination } : null;
  }, [activePathway, nodeById]);

  const syncImperativePathway = useCallback((nextPoints: [number, number][], draggedIndex: number): boolean => {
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
  }, [editingPathId, endpoints, polylineRegistryRef]);

  const midpoints = useMemo(() => {
    if (isOverviewZoom || mode !== "path" || !canModify || !endpoints) return [];
    const coordinates: [number, number][] = [
      [endpoints.source.lat, endpoints.source.lng],
      ...pathPoints,
      [endpoints.destination.lat, endpoints.destination.lng],
    ];
    return segmentMidpoints(coordinates.map(([latitude, longitude]) => ({ latitude, longitude })));
  }, [endpoints, isOverviewZoom, mode, pathPoints, canModify]);

  const actionRef = useRef({
    canModify,
    editingPathId,
    pathPoints,
    campusBoundary,
    setPathPoints,
    setSelectedPathPointIndex,
    setPathDraftDirty,
    setPathPointDragPreview,
    setSelected,
    setError,
    insertPathPoint,
    syncImperativePathway,
  });
  actionRef.current = {
    canModify,
    editingPathId,
    pathPoints,
    campusBoundary,
    setPathPoints,
    setSelectedPathPointIndex,
    setPathDraftDirty,
    setPathPointDragPreview,
    setSelected,
    setError,
    insertPathPoint,
    syncImperativePathway,
  };

  const handleActivatePoint = useCallback((index: number) => {
    const ctx = actionRef.current;
    ctx.setSelectedPathPointIndex(index);
    ctx.setSelected({ type: "path_point", id: `${ctx.editingPathId ?? "pathway"}:point:${index}` });
  }, []);

  const handleDragStartPoint = useCallback(() => {
    if (!actionRef.current.canModify) return;
    document.body.classList.add("map-actively-dragging");
  }, []);

  const handleDragPoint = useCallback((index: number, marker: L.Marker) => {
    const ctx = actionRef.current;
    if (!ctx.canModify) return;
    const next = marker.getLatLng();
    const nextPoint: [number, number] = [next.lat, next.lng];
    const nextPoints = livePointsRef.current.slice();
    nextPoints[index] = nextPoint;
    livePointsRef.current = nextPoints;
    if (!ctx.syncImperativePathway(nextPoints, index)) {
      ctx.setPathPointDragPreview({ index, point: nextPoint });
      ctx.setSelectedPathPointIndex(index);
    }
  }, []);

  const handleDragEndPoint = useCallback((index: number, marker: L.Marker) => {
    const ctx = actionRef.current;
    document.body.classList.remove("map-actively-dragging");
    if (!ctx.canModify) return;
    const next = marker.getLatLng();
    ctx.setPathPointDragPreview(null);
    if (!pointOnCampus([next.lat, next.lng], ctx.campusBoundary)) {
      livePointsRef.current = ctx.pathPoints;
      marker.setLatLng?.(ctx.pathPoints[index]);
      ctx.syncImperativePathway(ctx.pathPoints, index);
      ctx.setError("The path point must stay inside the ISU Echague campus boundary.");
      return;
    }
    ctx.setError("");
    ctx.setPathPoints((current) =>
      current.map((item, i) =>
        i === index ? [next.lat, next.lng] : item,
      ),
    );
    ctx.setSelectedPathPointIndex(index);
    ctx.setPathDraftDirty(true);
  }, []);

  const handleInsertSplit = useCallback((segmentIndex: number) => {
    actionRef.current.insertPathPoint(segmentIndex);
  }, []);

  const registerSplitRef = useCallback((segmentIndex: number, marker: L.Marker | null) => {
    if (marker) splitMarkerRefs.current.set(segmentIndex, marker);
    else splitMarkerRefs.current.delete(segmentIndex);
  }, []);

  return (
    <>
      {!isOverviewZoom && (mode === "path" || (mode === "select" && activePathway)) &&
        pathPoints.map((point, index) => (
          <PathPointMarkerItem
            key={`path-point-${index}`}
            index={index}
            point={point}
            icon={pointIcon}
            draggable={canModify && selectedPathPointIndex === index}
            onActivate={handleActivatePoint}
            onDragStart={handleDragStartPoint}
            onDrag={handleDragPoint}
            onDragEnd={handleDragEndPoint}
          />
        ))}

      {midpoints.map((midpoint, segmentIndex) => (
        <PathSplitHandleItem
          key={`path-split-handle-${segmentIndex}`}
          segmentIndex={segmentIndex}
          position={[midpoint.latitude, midpoint.longitude]}
          onInsert={handleInsertSplit}
          registerRef={registerSplitRef}
        />
      ))}
    </>
  );
});
