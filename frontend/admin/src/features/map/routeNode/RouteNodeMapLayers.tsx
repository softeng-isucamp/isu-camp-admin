import { memo, useCallback, useEffect, useMemo, useRef, type ReactElement } from "react";
import { Marker, Tooltip, useMap } from "react-leaflet";
import L from "leaflet";
import type { RouteNode } from "../../../types";
import { pointOnCampus, type MapPoint } from "../campusBoundary";
import type { EditorMode } from "../types";
import { createNodeIcon, tempIcon } from "../mapIcons";

const IS_TEST = import.meta.env.MODE === "test";
const BATCHED_CANVAS_THRESHOLD = 150;
const SUPPORTS_CANVAS = !IS_TEST && typeof HTMLCanvasElement !== "undefined";

// Match styles.css (.route-node-icon) and MapLegend.tsx (all Route Nodes blue with darker blue ring).
const ROUTE_NODE_FILL = "#2563eb";
const ROUTE_NODE_STROKE = "#1d4ed8";

interface BatchedRouteNodePoint {
  id: string;
  lat: number;
  lng: number;
}

function createBatchedRouteNodesLayer(
  initialPoints: readonly BatchedRouteNodePoint[],
  initialExcludedSelectedId: string | null,
  initialExcludedMovingId: string | null,
) {
  class BatchedRouteNodesLeafletLayer extends L.Layer {
    private canvas: HTMLCanvasElement | null = null;
    private mapInstance: L.Map | null = null;
    private points: readonly BatchedRouteNodePoint[] = initialPoints;
    private excludedSelectedId: string | null = initialExcludedSelectedId;
    private excludedMovingId: string | null = initialExcludedMovingId;
    private viewCenter: L.LatLng | null = null;
    private viewZoom: number | null = null;
    private canvasOriginLayer: L.Point | null = null;
    private canvasPadX = 0;
    private canvasPadY = 0;
    private rafId: number | null = null;

    update(
      nextPoints: readonly BatchedRouteNodePoint[],
      nextExcludedSelectedId: string | null,
      nextExcludedMovingId: string | null,
    ) {
      if (
        this.points === nextPoints
        && this.excludedSelectedId === nextExcludedSelectedId
        && this.excludedMovingId === nextExcludedMovingId
      ) {
        return;
      }
      this.points = nextPoints;
      this.excludedSelectedId = nextExcludedSelectedId;
      this.excludedMovingId = nextExcludedMovingId;
      this.scheduleRedraw();
    }

    override onAdd(map: L.Map): this {
      this.mapInstance = map;
      const canvas = L.DomUtil.create("canvas", "leaflet-zoom-animated");
      canvas.style.pointerEvents = "none";
      canvas.style.position = "absolute";
      canvas.style.top = "0";
      canvas.style.left = "0";
      canvas.style.zIndex = "0";
      canvas.style.transformOrigin = "0 0";
      this.canvas = canvas;

      const pane = map.getPanes().markerPane;
      pane.insertBefore(canvas, pane.firstChild);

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
      const padLat = Math.max(0.0002, (bounds.getNorth() - bounds.getSouth()) * 0.3);
      const padLng = Math.max(0.0002, (bounds.getEast() - bounds.getWest()) * 0.3);
      const south = bounds.getSouth() - padLat;
      const north = bounds.getNorth() + padLat;
      const west = bounds.getWest() - padLng;
      const east = bounds.getEast() + padLng;

      const radius = 7.5;
      const excludedSelectedId = this.excludedSelectedId;
      const excludedMovingId = this.excludedMovingId;
      const points = this.points;

      ctx.beginPath();
      let drewAny = false;
      for (let i = 0; i < points.length; i += 1) {
        const point = points[i];
        if (
          (excludedSelectedId !== null && point.id === excludedSelectedId)
          || (excludedMovingId !== null && point.id === excludedMovingId)
        ) {
          continue;
        }
        if (point.lat < south || point.lat > north || point.lng < west || point.lng > east) {
          continue;
        }
        const projected = map.project([point.lat, point.lng], zoom);
        const x = projected.x - originX;
        const y = projected.y - originY;
        ctx.moveTo(x + radius, y);
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        drewAny = true;
      }
      if (!drewAny) return;
      ctx.fillStyle = ROUTE_NODE_FILL;
      ctx.fill();
      ctx.strokeStyle = ROUTE_NODE_STROKE;
      ctx.lineWidth = 2.5;
      ctx.stroke();
    };
  }

  return new BatchedRouteNodesLeafletLayer();
}

interface BatchedRouteNodesCanvasLayerProps {
  points: readonly BatchedRouteNodePoint[];
  excludedSelectedId: string | null;
  excludedMovingId: string | null;
}

const BatchedRouteNodesCanvasLayer = memo(function BatchedRouteNodesCanvasLayer({
  points,
  excludedSelectedId,
  excludedMovingId,
}: BatchedRouteNodesCanvasLayerProps) {
  const map = useMap();
  const layerRef = useRef<ReturnType<typeof createBatchedRouteNodesLayer> | null>(null);
  const initialStateRef = useRef({ points, excludedSelectedId, excludedMovingId });
  initialStateRef.current = { points, excludedSelectedId, excludedMovingId };

  useEffect(() => {
    const initial = initialStateRef.current;
    const layer = createBatchedRouteNodesLayer(
      initial.points,
      initial.excludedSelectedId,
      initial.excludedMovingId,
    );
    layerRef.current = layer;
    layer.addTo(map);
    return () => {
      map.removeLayer(layer);
      layerRef.current = null;
    };
  }, [map]);

  useEffect(() => {
    layerRef.current?.update(points, excludedSelectedId, excludedMovingId);
  }, [points, excludedSelectedId, excludedMovingId]);

  return null;
});

function createRouteNodeTooltipElement(name: string, nodeType: string, onCampus: boolean): HTMLElement {
  const root = document.createElement("div");
  const title = document.createElement("div");
  title.className = "font-bold text-xs";
  title.textContent = name;
  const meta = document.createElement("div");
  meta.className = "text-[10px] text-gray-500 font-normal";
  meta.textContent = `Route Node (${nodeType})`;
  root.appendChild(title);
  root.appendChild(meta);
  if (!onCampus) {
    const warn = document.createElement("div");
    warn.className = "text-[10px] text-red-600 font-semibold mt-0.5";
    warn.textContent = "Outside campus boundary";
    root.appendChild(warn);
  }
  return root;
}

interface RouteNodeMarkerItemProps {
  node: RouteNode;
  isSelected: boolean;
  campusBoundary: MapPoint[];
  isOverviewZoom: boolean;
  onClickNode: (node: RouteNode) => void;
}

const RouteNodeMarkerItem = memo(function RouteNodeMarkerItem({
  node,
  isSelected,
  campusBoundary,
  isOverviewZoom,
  onClickNode,
}: RouteNodeMarkerItemProps) {
  const markerRef = useRef<L.Marker | null>(null);
  const position = useMemo<[number, number]>(() => [node.lat, node.lng], [node.lat, node.lng]);
  const onCampus = useMemo(() => pointOnCampus(position, campusBoundary), [position, campusBoundary]);

  const contextRef = useRef({ node, onCampus, isOverviewZoom, onClickNode });
  contextRef.current = { node, onCampus, isOverviewZoom, onClickNode };

  useEffect(() => {
    if (IS_TEST) return;
    const marker = markerRef.current;
    if (!marker) return;
    if (isOverviewZoom) {
      marker.unbindTooltip?.();
      return;
    }
    if (typeof marker.getTooltip === "function" && marker.getTooltip() && typeof marker.setTooltipContent === "function") {
      marker.setTooltipContent(createRouteNodeTooltipElement(node.name, node.nodeType, onCampus));
    }
  }, [isOverviewZoom, node.name, node.nodeType, onCampus]);

  const eventHandlers = useMemo(() => ({
    click: () => {
      const ctx = contextRef.current;
      ctx.onClickNode(ctx.node);
    },
    ...(IS_TEST ? {} : {
      mouseover: (event: L.LeafletMouseEvent) => {
        const ctx = contextRef.current;
        if (ctx.isOverviewZoom) return;
        const marker = event.target as L.Marker;
        const content = createRouteNodeTooltipElement(ctx.node.name, ctx.node.nodeType, ctx.onCampus);
        if (typeof marker.getTooltip === "function" && marker.getTooltip()) {
          marker.setTooltipContent?.(content);
          marker.openTooltip?.();
        } else if (typeof marker.bindTooltip === "function") {
          marker.bindTooltip(content, { direction: "top", offset: [0, -10], className: "map-label" }).openTooltip();
        }
      },
    }),
  }), []);

  return (
    <Marker
      ref={markerRef}
      position={position}
      icon={createNodeIcon(isSelected)}
      eventHandlers={eventHandlers}
    >
      {IS_TEST && !isOverviewZoom && <Tooltip direction="top" offset={[0, -10]} className="map-label">
        <div className="font-bold text-xs">{node.name}</div>
        <div className="text-[10px] text-gray-500 font-normal">Route Node ({node.nodeType})</div>
        {!onCampus && (
          <div className="text-[10px] text-red-600 font-semibold mt-0.5">Outside campus boundary</div>
        )}
      </Tooltip>}
    </Marker>
  );
});

interface RouteNodeMarkersLayerProps {
  nodes: RouteNode[];
  mode: EditorMode;
  movingId: string | null;
  selectedNodeId: string | null;
  campusBoundary: MapPoint[];
  isOverviewZoom: boolean;
  onClickNode: (node: RouteNode) => void;
}

/** The committed Route Nodes; the node being moved is hidden while its move preview shows. */
export const RouteNodeMarkersLayer = memo(function RouteNodeMarkersLayer({
  nodes: filteredNodes,
  mode,
  movingId,
  selectedNodeId,
  campusBoundary,
  isOverviewZoom,
  onClickNode,
}: RouteNodeMarkersLayerProps) {
  const onClickRef = useRef(onClickNode);
  onClickRef.current = onClickNode;
  const stableOnClick = useCallback((node: RouteNode) => onClickRef.current(node), []);

  const useBatchedCanvas = SUPPORTS_CANVAS && filteredNodes.length > BATCHED_CANVAS_THRESHOLD;
  const excludedMovingId = mode === "move" ? movingId : null;

  const batchedPoints = useMemo<BatchedRouteNodePoint[]>(() => {
    if (!useBatchedCanvas) return [];
    const pts = new Array<BatchedRouteNodePoint>(filteredNodes.length);
    for (let i = 0; i < filteredNodes.length; i += 1) {
      const node = filteredNodes[i];
      pts[i] = { id: node.id, lat: node.lat, lng: node.lng };
    }
    return pts;
  }, [useBatchedCanvas, filteredNodes]);

  if (useBatchedCanvas) {
    let selectedItem: ReactElement | null = null;
    if (selectedNodeId) {
      const selectedNode = filteredNodes.find(
        (node) => node.id === selectedNodeId && excludedMovingId !== node.id,
      );
      if (selectedNode) {
        selectedItem = (
          <RouteNodeMarkerItem
            key={selectedNode.id}
            node={selectedNode}
            isSelected
            campusBoundary={campusBoundary}
            isOverviewZoom={isOverviewZoom}
            onClickNode={stableOnClick}
          />
        );
      }
    }

    return (
      <>
        {!isOverviewZoom && (
          <BatchedRouteNodesCanvasLayer
            points={batchedPoints}
            excludedSelectedId={selectedNodeId}
            excludedMovingId={excludedMovingId}
          />
        )}
        {selectedItem}
      </>
    );
  }

  return (
    <>
      {filteredNodes.map((node) => {
        if (mode === "move" && movingId === node.id) return null;
        const isSelected = selectedNodeId === node.id;
        if (isOverviewZoom && !isSelected) return null;
        return (
          <RouteNodeMarkerItem
            key={node.id}
            node={node}
            isSelected={isSelected}
            campusBoundary={campusBoundary}
            isOverviewZoom={isOverviewZoom}
            onClickNode={stableOnClick}
          />
        );
      })}
    </>
  );
});

interface RouteNodePlacementMarkerProps {
  position: MapPoint | null;
  editPosition: (point: MapPoint) => void;
  mode: EditorMode;
  campusBoundary: MapPoint[];
  isOverviewZoom: boolean;
  onError: (message: string) => void;
}

/** The point tool's provisional marker while placing (draggable) or reviewing a position. */
export const RouteNodePlacementMarker = memo(function RouteNodePlacementMarker({
  position,
  editPosition,
  mode,
  campusBoundary,
  isOverviewZoom,
  onError: setError,
}: RouteNodePlacementMarkerProps) {
  const markerRef = useRef<L.Marker | null>(null);
  const contextRef = useRef({ position, editPosition, campusBoundary, setError });
  contextRef.current = { position, editPosition, campusBoundary, setError };

  const eventHandlers = useMemo(() => ({
    drag: (event: L.LeafletEvent) => {
      // Leaflet moves the marker itself synchronously; only commit to React state on dragend
      // unless running under the jsdom mock without a real Leaflet marker ref.
      if (typeof markerRef.current?.setLatLng === "function") return;
      const next = (event.target as L.Marker).getLatLng();
      contextRef.current.editPosition([next.lat, next.lng]);
    },
    dragend: (event: L.LeafletEvent) => {
      const ctx = contextRef.current;
      const marker = event.target as L.Marker;
      const next = marker.getLatLng();
      const point: MapPoint = [next.lat, next.lng];
      if (pointOnCampus(point, ctx.campusBoundary)) {
        ctx.editPosition(point);
        ctx.setError("");
      } else {
        if (ctx.position) marker.setLatLng?.(ctx.position);
        ctx.setError("The new position must stay inside the ISU Echague campus boundary.");
      }
    },
  }), []);

  return (
    <>
      {!isOverviewZoom && position && mode !== "move" && (
        <Marker
          ref={markerRef}
          position={position}
          icon={tempIcon}
          draggable={mode === "place"}
          eventHandlers={eventHandlers}
        />
      )}
    </>
  );
});
