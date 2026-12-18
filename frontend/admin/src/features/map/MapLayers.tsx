import { memo, useCallback, useMemo, useRef, type Dispatch, type SetStateAction } from "react";
import type L from "leaflet";
import type { Building, Location, Pathway, RouteNode } from "../../types";
import { BuildingDraftLayer, BuildingFootprintLayer } from "./building/BuildingMapLayers";
import type { MapPoint } from "./campusBoundary";
import { IndoorLocationMapLayers } from "./indoorLocation/IndoorLocationMapLayers";
import { LocationMapLayer } from "./location/LocationMapLayer";
import { PathwayDraftLayer, PathwaysLayer } from "./pathway/PathwayMapLayers";
import { RouteNodeMarkersLayer, RouteNodePlacementMarker } from "./routeNode/RouteNodeMapLayers";
import type { MapSelection } from "./selection/useMapSelection";
import type { useVisibleMapObjects } from "./selection/useVisibleMapObjects";
import { PointMoveLayer } from "./PointMoveLayer";
import type { PointSnapTarget } from "./pointInteractions";
import type { EditorMode } from "./types";

export interface MapLayersPathwayState {
  editingPathId: string | null;
  activePathway: Pick<Pathway, "id" | "sourceNodeId" | "destinationNodeId"> | null;
  pathPoints: [number, number][];
  pathPointDragPreview: { index: number; point: [number, number] } | null;
  pathwayDraftId: string | null;
  pathwayDraftType: string | undefined;
  selectedPathPointIndex: number | null;
  canModify: boolean;
  setPathPoints: Dispatch<SetStateAction<[number, number][]>>;
  setSelectedPathPointIndex: (index: number | null) => void;
  setPathDraftDirty: (dirty: boolean) => void;
  setPathPointDragPreview: (preview: { index: number; point: [number, number] } | null) => void;
  insertPathPoint: (segmentIndex: number) => void;
}

export interface MapLayersBuildingState {
  editingBuildingId: string | null;
  points: MapPoint[];
  polygonInvalid: boolean;
  polygonInteraction: "draw" | "reshape" | "move";
  updatePolygonVertex: (index: number, point: MapPoint) => void;
  insertPolygonVertex: (index: number) => void;
  movePolygon: (point: MapPoint) => void;
}

export interface MapLayersPointToolState {
  movingId: string | null;
  moveOrigin: MapPoint | null;
  position: MapPoint | null;
  snapped: boolean;
  editPosition: (point: MapPoint) => void;
  updateMovePosition: (point: MapPoint, snapped: boolean) => void;
  rejectDrop: () => void;
  setDragging: (dragging: boolean) => void;
}

export interface MapLayersIndoorState {
  placementLocationId: string | null;
  placementPosition: MapPoint | null;
}

interface MapLayersProps {
  view: {
    mode: EditorMode;
    /** The mode the background layers draw for; may trail `mode` by a render (see MapEditor). */
    layerMode?: EditorMode;
    selected: MapSelection | null;
    isOverviewZoom: boolean;
    campusBoundary: MapPoint[];
    mapBounds?: L.LatLngBounds | null;
  };
  visible: ReturnType<typeof useVisibleMapObjects>;
  current: {
    buildings: Building[];
    nodes: RouteNode[];
    contentLocations: Location[];
    visibleIndoorLocations: Location[];
  };
  pathway: MapLayersPathwayState;
  buildingEditor: MapLayersBuildingState;
  pointTool: MapLayersPointToolState;
  indoor: MapLayersIndoorState;
  /** How the moved Route Node sits relative to the campus and its origin. */
  move: {
    snapTargets: PointSnapTarget[];
    outsideBoundary: boolean;
    distanceMeters: number;
  };
  actions: {
    onSelectCanvasObject: (selection: MapSelection, anchor: MapPoint) => void;
    onSelectObject: (selection: MapSelection) => void;
    onSelectIndoorLocation: (location: Location) => void;
    onClickNode: (node: RouteNode) => void;
    onSelect: (selection: MapSelection | null) => void;
    onError: (message: string) => void;
  };
}

/** The editable map layers drawn inside the map container. */
export const MapLayers = memo(function MapLayers({
  view,
  visible,
  current,
  pathway,
  buildingEditor,
  pointTool,
  indoor,
  move,
  actions,
}: MapLayersProps) {
  const { mode, layerMode = mode, selected, isOverviewZoom, campusBoundary, mapBounds = null } = view;
  const polylineRegistryRef = useRef<Map<string, L.Polyline>>(new Map());
  const actionsRef = useRef(actions);
  actionsRef.current = actions;

  const selectedLocationId = selected?.type === "location" ? selected.id : null;
  const selectedLocationType = selected?.type === "location" ? selected.locationType : null;
  const selectedLocation = useMemo(
    () => (selectedLocationId && selectedLocationType ? { id: selectedLocationId, type: selectedLocationType } : null),
    [selectedLocationId, selectedLocationType],
  );

  const handleSelectBuilding = useCallback(
    (buildingId: string, anchor: MapPoint) => actionsRef.current.onSelectCanvasObject({ type: "building", id: buildingId }, anchor),
    [],
  );
  const handleSelectPathway = useCallback(
    (pathwayId: string, anchor: MapPoint) => actionsRef.current.onSelectCanvasObject({ type: "pathway", id: pathwayId }, anchor),
    [],
  );
  const handleSelectLocation = useCallback(
    (location: Location, anchor: MapPoint) => actionsRef.current.onSelectCanvasObject({ type: "location", id: location.id, locationType: location.type }, anchor),
    [],
  );
  const handleSelectIndoorLocation = useCallback(
    (location: Location) => actionsRef.current.onSelectIndoorLocation(location),
    [],
  );
  const handleClickNode = useCallback(
    (node: RouteNode) => actionsRef.current.onClickNode(node),
    [],
  );
  const handleSelect = useCallback(
    (next: MapSelection | null) => actionsRef.current.onSelect(next),
    [],
  );
  const handleError = useCallback(
    (message: string) => actionsRef.current.onError(message),
    [],
  );

  return (
    <>
      <BuildingFootprintLayer
        buildings={visible.buildings}
        selectedBuildingId={selected?.type === "building" ? selected.id : null}
        mode={layerMode}
        editingBuildingId={buildingEditor.editingBuildingId}
        campusBoundary={campusBoundary}
        isOverviewZoom={isOverviewZoom}
        mapBounds={mapBounds}
        onSelectBuilding={handleSelectBuilding}
      />

      <PathwaysLayer
        editingPathId={pathway.editingPathId}
        pathPoints={pathway.pathPoints}
        pathPointDragPreview={pathway.pathPointDragPreview}
        pathwayDraftId={pathway.pathwayDraftId}
        pathwayDraftType={pathway.pathwayDraftType}
        pathways={visible.pathways}
        nodes={current.nodes}
        mode={layerMode}
        selectedPathId={selected?.type === "pathway" ? selected.id : null}
        campusBoundary={campusBoundary}
        isOverviewZoom={isOverviewZoom}
        onSelectPathway={handleSelectPathway}
        polylineRegistryRef={polylineRegistryRef}
      />

      <LocationMapLayer
        locations={visible.locations}
        selectedLocation={selectedLocation}
        campusBoundary={campusBoundary}
        isOverviewZoom={isOverviewZoom}
        onSelectLocation={handleSelectLocation}
      />

      <IndoorLocationMapLayers
        placementLocationId={indoor.placementLocationId}
        placementPosition={indoor.placementPosition}
        visibleLocations={current.visibleIndoorLocations}
        contentLocations={current.contentLocations}
        buildings={current.buildings}
        selectedLocation={selectedLocation}
        onSelectLocation={handleSelectIndoorLocation}
      />

      <RouteNodeMarkersLayer
        nodes={visible.nodes}
        mode={layerMode}
        movingId={pointTool.movingId}
        selectedNodeId={selected?.type === "node" ? selected.id : null}
        campusBoundary={campusBoundary}
        isOverviewZoom={isOverviewZoom}
        onClickNode={handleClickNode}
      />

      <PathwayDraftLayer
        activePathway={pathway.activePathway}
        editingPathId={pathway.editingPathId}
        pathPoints={pathway.pathPoints}
        selectedPathPointIndex={pathway.selectedPathPointIndex}
        canModify={pathway.canModify}
        setPathPoints={pathway.setPathPoints}
        setSelectedPathPointIndex={pathway.setSelectedPathPointIndex}
        setPathDraftDirty={pathway.setPathDraftDirty}
        setPathPointDragPreview={pathway.setPathPointDragPreview}
        insertPathPoint={pathway.insertPathPoint}
        nodes={current.nodes}
        mode={mode}
        campusBoundary={campusBoundary}
        isOverviewZoom={isOverviewZoom}
        onSelect={handleSelect}
        onError={handleError}
        polylineRegistryRef={polylineRegistryRef}
      />

      <BuildingDraftLayer
        points={buildingEditor.points}
        polygonInvalid={buildingEditor.polygonInvalid}
        polygonInteraction={buildingEditor.polygonInteraction}
        updatePolygonVertex={buildingEditor.updatePolygonVertex}
        insertPolygonVertex={buildingEditor.insertPolygonVertex}
        movePolygon={buildingEditor.movePolygon}
        mode={mode}
        campusBoundary={campusBoundary}
        isOverviewZoom={isOverviewZoom}
        onError={handleError}
      />

      {!isOverviewZoom && mode === "move" && pointTool.moveOrigin && pointTool.position && (
        <PointMoveLayer
          origin={pointTool.moveOrigin}
          position={pointTool.position}
          snapTargets={move.snapTargets}
          campusBoundary={campusBoundary}
          outsideBoundary={move.outsideBoundary}
          distanceMeters={move.distanceMeters}
          snapped={pointTool.snapped}
          onPositionChange={pointTool.updateMovePosition}
          onDropRejected={pointTool.rejectDrop}
          onDraggingChange={pointTool.setDragging}
        />
      )}

      <RouteNodePlacementMarker
        position={pointTool.position}
        editPosition={pointTool.editPosition}
        mode={mode}
        campusBoundary={campusBoundary}
        isOverviewZoom={isOverviewZoom}
        onError={handleError}
      />
    </>
  );
});
