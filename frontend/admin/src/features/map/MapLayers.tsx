import { memo, useCallback, useMemo, useRef } from "react";
import type L from "leaflet";
import type { Building, Location, RouteNode } from "../../types";
import { BuildingDraftLayer, BuildingFootprintLayer } from "./building/BuildingMapLayers";
import type { useBuildingFootprintEditing } from "./building/useBuildingFootprintEditing";
import type { MapPoint } from "./campusBoundary";
import { IndoorLocationMapLayers } from "./indoorLocation/IndoorLocationMapLayers";
import type { useIndoorLocationPlacement } from "./indoorLocation/useIndoorLocationPlacement";
import { LocationMapLayer } from "./location/LocationMapLayer";
import { PathwayDraftLayer, PathwaysLayer } from "./pathway/PathwayMapLayers";
import type { usePathwayEditing } from "./pathway/usePathwayEditing";
import { RouteNodeMarkersLayer, RouteNodePlacementMarker } from "./routeNode/RouteNodeMapLayers";
import type { useRouteNodePointTool } from "./routeNode/useRouteNodePointTool";
import type { MapSelection } from "./selection/useMapSelection";
import type { useVisibleMapObjects } from "./selection/useVisibleMapObjects";
import { PointMoveLayer } from "./PointMoveLayer";
import type { PointSnapTarget } from "./pointInteractions";
import type { EditorMode } from "./types";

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
  editors: {
    pathway: ReturnType<typeof usePathwayEditing>;
    buildingEditor: ReturnType<typeof useBuildingFootprintEditing>;
    pointTool: ReturnType<typeof useRouteNodePointTool>;
    indoor: ReturnType<typeof useIndoorLocationPlacement>;
  };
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
export const MapLayers = memo(function MapLayers({ view, visible, current, editors, move, actions }: MapLayersProps) {
  const { mode, layerMode = mode, selected, isOverviewZoom, campusBoundary, mapBounds = null } = view;
  const { pathway, buildingEditor, pointTool, indoor } = editors;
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
        pathway={pathway}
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
        indoor={indoor}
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
        pathway={pathway}
        nodes={current.nodes}
        mode={mode}
        campusBoundary={campusBoundary}
        isOverviewZoom={isOverviewZoom}
        onSelect={handleSelect}
        onError={handleError}
        polylineRegistryRef={polylineRegistryRef}
      />

      <BuildingDraftLayer
        editor={buildingEditor}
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
        pointTool={pointTool}
        mode={mode}
        campusBoundary={campusBoundary}
        isOverviewZoom={isOverviewZoom}
        onError={handleError}
      />
    </>
  );
});
