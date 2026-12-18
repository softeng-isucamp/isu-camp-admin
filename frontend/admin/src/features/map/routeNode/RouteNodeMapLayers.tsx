import { memo, useCallback, useEffect, useMemo, useRef, type ReactElement } from "react";
import { Marker, Tooltip, useMap } from "react-leaflet";
import L from "leaflet";
import type { RouteNode } from "../../../types";
import { pointOnCampus, type MapPoint } from "../campusBoundary";
import { MAP_DANGER } from "../mapColors";
import type { EditorMode } from "../types";
import { createNodeIcon, tempIcon } from "../mapIcons";

const IS_TEST = import.meta.env.MODE === "test";
const BATCHED_CANVAS_THRESHOLD = 150;
const SUPPORTS_CANVAS = !IS_TEST && typeof HTMLCanvasElement !== "undefined";

const ROUTE_NODE_COLORS = {
  Entrance: "#005931",
  Junction: "#2563eb",
  "Access Point": "#d97706",
  outsideBoundary: MAP_DANGER,
} as const;

type RouteNodeBucketColor = (typeof ROUTE_NODE_COLORS)[keyof typeof ROUTE_NODE_COLORS];

const ROUTE_NODE_BUCKET_ORDER: readonly RouteNodeBucketColor[] = [
  ROUTE_NODE_COLORS.Entrance,
  ROUTE_NODE_COLORS.Junction,
  ROUTE_NODE_COLORS["Access Point"],
  ROUTE_NODE_COLORS.outsideBoundary,
];

interface BatchedRouteNodePoint {
  id: string;
  lat: number;
  lng: number;
}

type BatchedRouteNodeBuckets = Map<RouteNodeBucketColor, BatchedRouteNodePoint[]>;

function createBatchedRouteNodesLayer(
  initialBuckets: BatchedRouteNodeBuckets,
  initialExcludedSelectedId: string | null,
  initialExcludedMovingId: string | null,
) {
  class BatchedRouteNodesLeafletLayer extends L.Layer {
    private canvas: HTMLCanvasElement | null = null;
    private mapInstance: L.Map | null = null;
    private buckets: BatchedRouteNodeBuckets = initialBuckets;
    private excludedSelectedId: string | null = initialExcludedSelectedId;
    private excludedMovingId: string | null = initialExcludedMovingId;
    private viewCenter: L.LatLng | null = null;
    private viewZoom: number | null = null;

    update(
      nextBuckets: BatchedRouteNodeBuckets,
      nextExcludedSelectedId: string | null,
      nextExcludedMovingId: string | null,
    ) {
      if (
        this.buckets === nextBuckets
        && this.excludedSelectedId === nextExcludedSelectedId
        && this.excludedMovingId === nextExcludedMovingId
      ) {
        return;
      }
      this.buckets = nextBuckets;
      this.excludedSelectedId = nextExcludedSelectedId;
      this.excludedMovingId = nextExcludedMovingId;
      this.redraw();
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

      map.on("viewreset moveend zoomend resize", this.redraw, this);
      map.on("zoomanim", this.handleZoomAnim, this);
      this.redraw();
      return this;
    }

    override onRemove(map: L.Map): this {
      map.off("viewreset moveend zoomend resize", this.redraw, this);
      map.off("zoomanim", this.handleZoomAnim, this);
      this.canvas?.remove();
      this.canvas = null;
      this.mapInstance = null;
      this.viewCenter = null;
      this.viewZoom = null;
      return this;
    }

    private handleZoomAnim = (event: L.ZoomAnimEvent) => {
      const map = this.mapInstance;
      const canvas = this.canvas;
      if (!map || !canvas || this.viewZoom === null || !this.viewCenter) return;
      const scale = map.getZoomScale(event.zoom, this.viewZoom);
      const position = L.DomUtil.getPosition(canvas);
      const viewHalf = map.getSize().multiplyBy(0.5);
      const currentCenterPoint = map.project(this.viewCenter, event.zoom);
      const destCenterPoint = map.project(event.center, event.zoom);
      const centerOffset = destCenterPoint.subtract(currentCenterPoint);
      const topLeftOffset = viewHalf
        .multiplyBy(-scale)
        .add(position)
        .add(viewHalf)
        .subtract(centerOffset);
      L.DomUtil.setTransform(canvas, topLeftOffset, scale);
    };

    private redraw = () => {
      const map = this.mapInstance;
      const canvas = this.canvas;
      if (!map || !canvas) return;
      const size = map.getSize();
      if (size.x <= 0 || size.y <= 0) return;

      const topLeftLayer = map.containerPointToLayerPoint([0, 0]);
      L.DomUtil.setPosition(canvas, topLeftLayer);

      const dpr = typeof window !== "undefined" ? (window.devicePixelRatio || 1) : 1;
      const pixelWidth = Math.max(1, Math.round(size.x * dpr));
      const pixelHeight = Math.max(1, Math.round(size.y * dpr));
      if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
      }
      canvas.style.width = `${size.x}px`;
      canvas.style.height = `${size.y}px`;

      const zoom = map.getZoom();
      this.viewCenter = map.getCenter();
      this.viewZoom = zoom;

      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, size.x, size.y);

      const origin = map.project(map.containerPointToLatLng([0, 0]), zoom);
      const originX = origin.x;
      const originY = origin.y;

      const bounds = map.getBounds();
      const padLat = Math.max(0.0002, (bounds.getNorth() - bounds.getSouth()) * 0.05);
      const padLng = Math.max(0.0002, (bounds.getEast() - bounds.getWest()) * 0.05);
      const south = bounds.getSouth() - padLat;
      const north = bounds.getNorth() + padLat;
      const west = bounds.getWest() - padLng;
      const east = bounds.getEast() + padLng;

      const radius = 7.5;
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 3;

      const excludedSelectedId = this.excludedSelectedId;
      const excludedMovingId = this.excludedMovingId;

      for (let c = 0; c < ROUTE_NODE_BUCKET_ORDER.length; c += 1) {
        const color = ROUTE_NODE_BUCKET_ORDER[c];
        const points = this.buckets.get(color);
        if (!points || points.length === 0) continue;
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
        if (!drewAny) continue;
        ctx.fillStyle = color;
        ctx.fill();
        ctx.stroke();
      }
    };
  }

  return new BatchedRouteNodesLeafletLayer();
}

interface BatchedRouteNodesCanvasLayerProps {
  buckets: BatchedRouteNodeBuckets;
  excludedSelectedId: string | null;
  excludedMovingId: string | null;
}

const BatchedRouteNodesCanvasLayer = memo(function BatchedRouteNodesCanvasLayer({
  buckets,
  excludedSelectedId,
  excludedMovingId,
}: BatchedRouteNodesCanvasLayerProps) {
  const map = useMap();
  const layerRef = useRef<ReturnType<typeof createBatchedRouteNodesLayer> | null>(null);
  const initialStateRef = useRef({ buckets, excludedSelectedId, excludedMovingId });
  initialStateRef.current = { buckets, excludedSelectedId, excludedMovingId };

  useEffect(() => {
    const initial = initialStateRef.current;
    const layer = createBatchedRouteNodesLayer(
      initial.buckets,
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
    layerRef.current?.update(buckets, excludedSelectedId, excludedMovingId);
  }, [buckets, excludedSelectedId, excludedMovingId]);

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

  const batchedBuckets = useMemo<BatchedRouteNodeBuckets>(() => {
    const buckets: BatchedRouteNodeBuckets = new Map();
    if (!useBatchedCanvas) return buckets;
    for (let i = 0; i < filteredNodes.length; i += 1) {
      const node = filteredNodes[i];
      const onCampus = pointOnCampus([node.lat, node.lng], campusBoundary);
      const color: RouteNodeBucketColor = !onCampus
        ? ROUTE_NODE_COLORS.outsideBoundary
        : ROUTE_NODE_COLORS[node.nodeType] ?? ROUTE_NODE_COLORS.Junction;
      let list = buckets.get(color);
      if (!list) {
        list = [];
        buckets.set(color, list);
      }
      list.push({ id: node.id, lat: node.lat, lng: node.lng });
    }
    return buckets;
  }, [useBatchedCanvas, filteredNodes, campusBoundary]);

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
            buckets={batchedBuckets}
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
