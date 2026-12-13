import { memo, useCallback, useMemo, useRef } from "react";
import { Marker, Tooltip } from "react-leaflet";
import type L from "leaflet";
import type { RouteNode } from "../../../types";
import { pointOnCampus, type MapPoint } from "../campusBoundary";
import type { EditorMode } from "../types";
import { createNodeIcon, tempIcon } from "../mapIcons";
import type { useRouteNodePointTool } from "./useRouteNodePointTool";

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
  const position = useMemo<[number, number]>(() => [node.lat, node.lng], [node.lat, node.lng]);
  const onCampus = useMemo(() => pointOnCampus(position, campusBoundary), [position, campusBoundary]);
  const eventHandlers = useMemo(() => ({
    click: () => onClickNode(node),
  }), [node, onClickNode]);

  return (
    <Marker
      position={position}
      icon={createNodeIcon(isSelected)}
      eventHandlers={eventHandlers}
    >
      {!isOverviewZoom && <Tooltip direction="top" offset={[0, -10]} className="map-label">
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
  pointTool: ReturnType<typeof useRouteNodePointTool>;
  mode: EditorMode;
  campusBoundary: MapPoint[];
  isOverviewZoom: boolean;
  onError: (message: string) => void;
}

/** The point tool's provisional marker while placing (draggable) or reviewing a position. */
export const RouteNodePlacementMarker = memo(function RouteNodePlacementMarker({ pointTool, mode, campusBoundary, isOverviewZoom, onError: setError }: RouteNodePlacementMarkerProps) {
  const markerRef = useRef<L.Marker | null>(null);
  return (
    <>
      {!isOverviewZoom && pointTool.position && mode !== "move" && (
        <Marker
          ref={markerRef}
          position={pointTool.position}
          icon={tempIcon}
          draggable={mode === "place"}
          eventHandlers={{
            drag: (event) => {
              // Leaflet moves the marker itself synchronously; only commit to React state on dragend
              // unless running under the jsdom mock without a real Leaflet marker ref.
              if (typeof markerRef.current?.setLatLng === "function") return;
              const next = (event.target as L.Marker).getLatLng();
              pointTool.editPosition([next.lat, next.lng]);
            },
            dragend: (event) => {
              const marker = event.target as L.Marker;
              const next = marker.getLatLng();
              const point: MapPoint = [next.lat, next.lng];
              if (pointOnCampus(point, campusBoundary)) {
                pointTool.editPosition(point);
                setError("");
              } else {
                if (pointTool.position) marker.setLatLng?.(pointTool.position);
                setError("The new position must stay inside the ISU Echague campus boundary.");
              }
            },
          }}
        />
      )}
    </>
  );
});
