import { useCallback, useDeferredValue, useMemo, useRef, useState } from "react";
import { MapContainer } from "react-leaflet";
import L from "leaflet";
import { useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "react-router-dom";
import { FeedbackStack, useFeedback } from "../../components/Feedback";
import { services } from "../../services/api";
import { useAuth } from "../auth/AuthContext";
import { usePermissions } from "../auth/usePermissions";
import { campusCenter } from "../../lib/campusCenter";
import type { Building, Location, Pathway, RouteNode } from "../../types";
import { polygonFeatureAnchor } from "./mapEditing";
import type { PathwayCrossing } from "./pathway/pathwayTopology";
import { ToolInterruptionDialog, ToolRailDock } from "./ToolRailDock";
import { WorkingSessionManager } from "./WorkingSessionManager";
import { InspectorCardHUD } from "./InspectorCardHUD";
import { mapInspectorModel } from "./inspector/mapInspectorModel";
import { useEntranceLinking } from "./building/useEntranceLinking";
import { selectedBuildingViewFor } from "./building/selectedBuilding";
import { RouteNodeMovePanel } from "./routeNode/RouteNodeMovePanel";
import { NetworkBrowser, type NetworkBrowserSelection } from "./NetworkBrowser";
import { MapLegend } from "./MapLegend";
import { MapIssuesTray } from "./MapIssuesTray";
import { MapLoadingOverlay } from "./MapLoadingOverlay";
import type { EditorMode, ToolType } from "./types";
import { paddedCampusBounds, pointOnCampus } from "./campusBoundary";
import { createRouteNodeWorkflow } from "./routeNode/RouteNodeWorkflow";
import { useRouteNodePointTool } from "./routeNode/useRouteNodePointTool";
import { useRouteNodeFrame } from "./routeNode/useRouteNodeFrame";
import { usePathwayEditing } from "./pathway/usePathwayEditing";
import { useBuildingFootprintEditing } from "./building/useBuildingFootprintEditing";
import { usePointSnapTargets } from "./session/mapDerivedData";
import { useMapIssues } from "./session/mapIssues";
import { useMapRouteIntents, type MapRouteIntent } from "./session/useMapRouteIntents";
import { useMapData } from "./session/useMapData";
import { useMapOverlay } from "./session/useMapOverlay";
import { useSessionMapData } from "./session/useSessionMapData";
import { useSavingAction } from "./session/useSavingAction";
import { useToolSession } from "./session/useToolSession";
import { createWorkingSessionJournal, type WorkingSessionKey } from "./WorkingSessionJournal";
import { locationSelection, useMapSelection, type MapSelection, type MapSelectionType } from "./selection/useMapSelection";
import { useMapSearch } from "./selection/useMapSearch";
import { useVisibleMapObjects } from "./selection/useVisibleMapObjects";
import { MapSearchBox } from "./selection/MapSearchBox";
import { SelectionPopover } from "./selection/SelectionPopover";
import { BasemapTileLayer, BasemapToggle, MapPageHeader, OverviewZoomNotice } from "./MapChrome";
import { useVisibleIndoorLocations } from "./indoorLocation/useVisibleIndoorLocations";
import { networkSelectionFocus } from "./selection/networkSelectionFocus";
import { selectedMapObjects } from "./selection/selectedMapObjects";
import { MapModals, type OwnerModal } from "./MapModals";
import { MapLayers } from "./MapLayers";
import { ToolPanel } from "./ToolPanel";
import { MapController } from "./MapController";
import { footprintBounds, indoorLocationParent, isPositionedLocation } from "./indoorLocation/indoorLocations";
import { useIndoorLocationPlacement } from "./indoorLocation/useIndoorLocationPlacement";
import { IndoorLocationPlacementPanel } from "./indoorLocation/IndoorLocationPlacementPanel";
import { useLocationDetailsSave } from "./location/useLocationDetailsSave";
import { activeToolForMode, enterToolMode, restoreToolMode } from "./session/toolModeTransitions";
import { useDeleteConfirmation } from "./session/useDeleteConfirmation";
import { useEscapeShortcut, usePointMoveKeys } from "./session/useMapKeyboard";
import { findNearestRouteNode, findSelectionCandidates } from "./selectionCandidates";

const MAP_EDITOR_PROJECT_ID = "proj-echague";
const BATCHED_CANVAS_THRESHOLD = 150;
const SUPPORTS_BATCHED_CANVAS = import.meta.env.MODE !== "test" && typeof HTMLCanvasElement !== "undefined";
const pixelToleranceDegrees = (zoom: number, px = 10) => (px * 360) / (256 * Math.pow(2, zoom));

export function MapEditor() {
  const { session } = useAuth();
  const { can } = usePermissions();
  const canEdit = can("edit");
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const routeLocation = useLocation();
  const [workingSessionManager] = useState(() => new WorkingSessionManager());
  const [workingSessionJournal] = useState(() => createWorkingSessionJournal(window.localStorage));
  const workingSessionKey = useMemo<WorkingSessionKey | null>(() => session ? ({
    administratorId: session.id,
    projectId: MAP_EDITOR_PROJECT_ID,
  }) : null, [session?.id]);
  const routeNodeWorkflow = useMemo(() => createRouteNodeWorkflow({
    adapter: services.map,
    workingSession: workingSessionManager,
  }), [workingSessionManager]);

  const {
    data,
    locationDirectory,
    directoryLocations,
    directoryNodes,
    directoryPathways,
    campusBoundary,
    load,
  } = useMapData();

  const overlay = useMapOverlay(data?.buildings);
  const [ownerModal, setOwnerModal] = useState<OwnerModal>(null);

  const [mode, setMode] = useState<EditorMode>("select");
  const [selected, setSelected] = useState<MapSelection | null>(null);

  const [networkBrowserOpen, setNetworkBrowserOpen] = useState(false);
  const [flyTarget, setFlyTarget] = useState<[number, number] | null>(null);
  const [flyTargetZoom, setFlyTargetZoom] = useState(19);
  const flyTo = (point: [number, number], zoom = 19) => {
    setFlyTargetZoom(zoom);
    setFlyTarget(point);
  };
  const [frameBounds, setFrameBounds] = useState<[[number, number], [number, number]] | null>(null);
  const saving = useSavingAction();
  const { savingAction } = saving;

  const [error, setError] = useState("");
  const feedback = useFeedback();
  const [basemap, setBasemap] = useState<"street" | "satellite">("street");
  const [currentMapBounds, setCurrentMapBounds] = useState<L.LatLngBounds | null>(null);
  const [currentMapZoom, setCurrentMapZoom] = useState(18);
  const isOverviewZoom = currentMapZoom < 18;

  const invalidateDerivedViews = useCallback((refetchType: "active" | "none") => {
    void queryClient.invalidateQueries({ queryKey: ["dashboard"], refetchType });
    void queryClient.invalidateQueries({ queryKey: ["dashboard-map-preview"], refetchType });
    void queryClient.invalidateQueries({ queryKey: ["dashboard-analytics"], refetchType });
    void queryClient.invalidateQueries({ queryKey: ["decision-analytics"], refetchType });
    void queryClient.invalidateQueries({ queryKey: ["logs"], refetchType });
  }, [queryClient]);

  const refreshMapData = useCallback(async () => {
    invalidateDerivedViews("none");
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["map"] }),
      queryClient.invalidateQueries({ queryKey: ["locations"] }),
    ]);
  }, [queryClient, invalidateDerivedViews]);
  const refreshMapOnly = useCallback(async () => {
    invalidateDerivedViews("none");
    await queryClient.invalidateQueries({ queryKey: ["map"] });
  }, [queryClient, invalidateDerivedViews]);
  /**
   * After a footprint reshape the server changed only that Building's geometry: write it into the
   * cached map data and mark the map and directory stale for their next mount, instead of
   * refetching them all while the administrator is still on the map.
   */
  const patchCachedBuilding = useCallback((building: Building) => {
    void queryClient.cancelQueries({ queryKey: ["map"] });
    queryClient.setQueryData<{ buildings: Building[] }>(["map"], (current) => current && {
      ...current,
      buildings: current.buildings.map((item) => (item.id === building.id ? building : item)),
    });
    void queryClient.invalidateQueries({ queryKey: ["map"], refetchType: "none" });
    void queryClient.invalidateQueries({ queryKey: ["locations"], refetchType: "none" });
    invalidateDerivedViews("none");
  }, [queryClient, invalidateDerivedViews]);
  const patchCachedNode = useCallback((node: RouteNode) => {
    void queryClient.cancelQueries({ queryKey: ["map"] });
    queryClient.setQueryData<{ nodes: RouteNode[] }>(["map"], (current) => {
      if (!current) return current;
      const exists = current.nodes.some((item) => item.id === node.id);
      return {
        ...current,
        nodes: exists
          ? current.nodes.map((item) => (item.id === node.id ? node : item))
          : [...current.nodes, node],
      };
    });
    void queryClient.invalidateQueries({ queryKey: ["map"], refetchType: "none" });
    invalidateDerivedViews("none");
  }, [queryClient, invalidateDerivedViews]);
  const patchCachedPathways = useCallback((puts: Pathway[], replacing: readonly string[] = []) => {
    void queryClient.cancelQueries({ queryKey: ["map"] });
    queryClient.setQueryData<{ pathways: Pathway[] }>(["map"], (current) => {
      if (!current) return current;
      const putIds = new Set(puts.map((item) => item.id));
      const replaceIds = new Set(replacing);
      return {
        ...current,
        pathways: [
          ...current.pathways.filter((item) => !replaceIds.has(item.id) && !putIds.has(item.id)),
          ...puts,
        ],
      };
    });
    void queryClient.invalidateQueries({ queryKey: ["map"], refetchType: "none" });
    invalidateDerivedViews("none");
  }, [queryClient, invalidateDerivedViews]);

  const completeToolDraft = (toolType: Exclude<ToolType, "select">) => {
    const completionHandlers: Record<Exclude<ToolType, "select">, () => void> = {
      point: () => pointTool.setDraftDirty(false),
      polygon: () => undefined,
      pathway: () => {
        setPathDraftDirty(false);
        setProvisionalPathwayId(null);
      },
    };
    completionHandlers[toolType]();
    workingSessionManager.discardActiveDraft();
  };
  const handleViewportChange = useCallback((bounds: L.LatLngBounds | null, zoom: number) => {
    setCurrentMapBounds(bounds);
    setCurrentMapZoom(zoom);
  }, []);

  const {
    currentLocations,
    buildingContentLocations,
    currentNodes,
    sessionBuildings,
    allSessionBuildings,
    buildingAssociationOptions,
  } = useSessionMapData(data, locationDirectory, overlay);
  const pathway = usePathwayEditing({
    workingSession: workingSessionManager,
    overlay,
    saving,
    network: { directoryPathways, directoryNodes, nodes: currentNodes, campusBoundary },
    selectedPathId: selected?.type === "pathway" ? selected.id : null,
    refreshMapData: refreshMapOnly,
    onPathwaysPersisted: patchCachedPathways,
    onNodePersisted: patchCachedNode,
    onError: setError,
  });
  const {
    currentPathways,
    pathwayCrossings,
    selectedPath,
    editingPathId,
    setProvisionalPathwayId,
    setPathPoints,
    setPathDraftDirty,
  } = pathway;
  const buildingEditor = useBuildingFootprintEditing({
    workingSession: workingSessionManager,
    overlay,
    saving,
    context: {
      sessionBuildings,
      locations: currentLocations,
      campusBoundary,
    },
    drawing: mode === "area",
    refreshMapData,
    onError: setError,
    onFinished: (outcome) => {
      setMode("select");
      if (outcome.kind !== "cancelled") setSelected({ type: "building", id: outcome.buildingId });
      if (outcome.kind === "placed") pointTool.setPlacingAssociatedBuildingId(outcome.buildingId);
      if (outcome.kind === "placed") feedback.reportSuccess("Building was added successfully.");
      if (outcome.kind === "reshaped") {
        patchCachedBuilding(outcome.building);
        feedback.reportSuccess("Building footprint was updated successfully.");
      }
      completeToolDraft("polygon");
    },
  });
  const {
    points,
    setPoints,
    polygonInteraction,
    polygonClosed,
    currentBuildings,
  } = buildingEditor;
  const pointTool = useRouteNodePointTool({
    workflow: routeNodeWorkflow,
    overlay,
    saving,
    context: { buildings: currentBuildings, locations: currentLocations, nodes: currentNodes, campusBoundary },
    refreshMapData: refreshMapOnly,
    onNodePersisted: patchCachedNode,
    onError: setError,
    editorContext: { mode, selected },
  });
  const activeTool = activeToolForMode(mode);
  const activeAction = mode === "select" ? null
    : mode === "move" || (mode === "area" && buildingEditor.editingBuildingId)
      || (mode === "path" && editingPathId && editingPathId !== pathway.provisionalPathwayId) ? "edit" : "add";
  const editorState = { setMode, setSelected, setNetworkBrowserOpen };
  const toolSession = useToolSession({
    manager: workingSessionManager,
    journal: workingSessionJournal,
    key: workingSessionKey,
    activeTool,
    activeAction,
    tools: { point: pointTool, polygon: buildingEditor, pathway },
    onToolActivated: (toolType, openedPathway) => enterToolMode(toolType, openedPathway, editorState),
    onDraftRestored: (toolType, records) => restoreToolMode(toolType, records, editorState),
    onOpenNetworkBrowser: () => setNetworkBrowserOpen(true),
  });
  const pointSnapTargets = usePointSnapTargets(
    { buildings: currentBuildings, nodes: currentNodes, pathways: currentPathways },
    { mode, movingId: pointTool.movingId, mapBounds: currentMapBounds },
  );

  const displaysOsmOverlays = useMemo(
    () => currentBuildings.some((item) => item.source?.provider === "OpenStreetMap")
      || currentLocations.some((item) => item.source?.provider === "OpenStreetMap")
      || currentNodes.some((item) => item.source?.provider === "OpenStreetMap")
      || currentPathways.some((item) => item.source?.provider === "OpenStreetMap"),
    [currentBuildings, currentLocations, currentNodes, currentPathways],
  );
  const navigationBounds = useMemo(() => {
    const bounds = paddedCampusBounds(campusBoundary);
    return [[bounds.south, bounds.west], [bounds.north, bounds.east]] as [[number, number], [number, number]];
  }, [campusBoundary]);

  // Leaving a tool brings back every hidden pin, node and pathway at once. Deferring the layers'
  // view of the mode lets the save confirmation paint first and the background follow a frame later.
  const layerMode = useDeferredValue(mode);
  const visible = useVisibleMapObjects(
    { buildings: currentBuildings, locations: currentLocations, nodes: currentNodes, pathways: currentPathways },
    layerMode,
    selected,
    currentMapBounds,
    editingPathId,
  );

  const indoor = useIndoorLocationPlacement(
    overlay,
    { buildings: currentBuildings, locations: buildingContentLocations, zoom: currentMapZoom },
    setError,
  );
  const indoorPlacement = indoor.placement;
  const visibleIndoorLocations = useVisibleIndoorLocations(
    buildingContentLocations,
    currentBuildings,
    currentMapZoom,
    currentMapBounds,
    selected?.type === "location" ? selected.id : null,
    selected?.type === "location" ? selected.locationType : null,
    indoorPlacement?.locationId ?? null,
  );

  const {
    location: selectedLocation,
    node: selectedNode,
    building: selectedBuilding,
  } = useMemo(() => selectedMapObjects(selected, {
    contentLocations: buildingContentLocations,
    nodes: currentNodes,
    buildings: currentBuildings,
  }), [selected, buildingContentLocations, currentNodes, currentBuildings]);
  const nodeFrame = useRouteNodeFrame(selectedNode, {
    workflow: routeNodeWorkflow,
    saving,
    context: { buildings: currentBuildings, locations: currentLocations, campusBoundary },
    onNodeSaved: overlay.putNode,
    refreshMapData: refreshMapOnly,
    onNodePersisted: patchCachedNode,
    onError: setError,
  });
  const { moveDistanceMeters, movingOutsideBoundary } = pointTool;
  const movingObjectName = selectedNode?.name ?? "Route Node";
  const selectedBuildingView = useMemo(
    () => selectedBuildingViewFor(selectedBuilding, currentLocations, currentNodes),
    [selectedBuilding, currentLocations, currentNodes],
  );
  const selectedBuildingLocation = selectedBuildingView?.location;

  const applyRouteIntent = (intent: MapRouteIntent) => {
    switch (intent.type) {
      case "open-building-tool":
        // Drawing a footprint creates a Building, so a link into the tool needs Add like the rail does.
        if (can("add")) toolSession.activateTool("polygon");
        break;
      case "locate-indoor-location": {
        const { location, parentBuilding, place } = intent;
        setMode("select");
        setFrameBounds(null);
        setError("");
        if (isPositionedLocation(location) && !place) {
          indoor.setPlacement(null);
          setSelected(locationSelection(location));
          flyTo([location.lat, location.lng], 20);
        } else {
          setSelected(locationSelection(location));
          indoor.startPlacement(parentBuilding, location);
          flyTo(polygonFeatureAnchor(parentBuilding.points), 20);
        }
        break;
      }
      case "locate-building": {
        const { building } = intent;
        // Locations may locate an existing record, but it must never hand off
        // into a standalone point-placement workflow. Footprint geometry stays
        // owned by Map Editor's Building Polygon tool.
        setMode("select");
        setSelected({ type: "building", id: building.id });
        const bounds = footprintBounds(building.points);
        if (bounds) setFrameBounds(bounds);
        break;
      }
      case "locate-location": {
        const { location } = intent;
        setMode("select");
        setSelected(locationSelection(location));
        if (isPositionedLocation(location)) {
          setFrameBounds(null);
          flyTo([location.lat, location.lng]);
        }
        break;
      }
      case "open-pathway": {
        const { pathway: requested, sourceNode } = intent;
        setSelected({ type: "pathway", id: requested.id });
        // Opening a Pathway for reshaping makes its points draggable, which is an edit.
        if (can("edit")) {
          pathway.loadForEditing(requested);
          setMode("path");
        } else {
          setMode("select");
        }
        setError("");
        if (sourceNode) flyTo([sourceNode.lat, sourceNode.lng]);
        break;
      }
    }
  };

  useMapRouteIntents({
    route: { pathname: routeLocation.pathname, search: routeLocation.search, navigate },
    data: { map: data, directoryLocations, directoryPathways, overlayPathways: overlay.pathways },
    current: { buildings: currentBuildings, locations: buildingContentLocations, nodes: currentNodes },
    onIntent: applyRouteIntent,
    setError,
  });

  const applySelectionRef = useRef({
    loadForSelection: pathway.loadForSelection,
    loadNodeFrame: nodeFrame.load,
    setPointPosition: pointTool.setPosition,
  });
  applySelectionRef.current = {
    loadForSelection: pathway.loadForSelection,
    loadNodeFrame: nodeFrame.load,
    setPointPosition: pointTool.setPosition,
  };

  const applySelection = useCallback((type: MapSelectionType, id: string) => {
    if (type === "pathway") {
      const outcome = applySelectionRef.current.loadForSelection(id);
      // Path mode makes the Pathway's points draggable, so selecting one only enters it for an admin who may edit.
      if (outcome) setMode(outcome === "edit" && canEdit ? "path" : "select");
    }
    if (type === "node") {
      const node = currentNodes.find((candidate) => candidate.id === id);
      if (node) {
        applySelectionRef.current.loadNodeFrame(node);
      }
    }
    applySelectionRef.current.setPointPosition(null);
  }, [currentNodes, currentPathways, canEdit]);
  const { popover: selectionPopover, clearPopover: clearSelectionPopover, selectObject, selectCanvasObject, selectCandidate } = useMapSelection(
    mode,
    setSelected,
    { locations: currentLocations, nodes: currentNodes, pathways: currentPathways, buildings: currentBuildings },
    applySelection,
  );

  const { search, setSearch, results, selectResult: handleSearchResultClick } = useMapSearch(
    {
      directoryLocations,
      directoryNodes,
      overlayLocations: overlay.locations,
      overlayNodes: overlay.nodes,
      pathways: currentPathways,
      buildings: currentBuildings,
    },
    selectObject,
    { flyTo, frameBounds: setFrameBounds, reportInfo: feedback.reportInfo },
  );

  const handleNetworkBrowserSelection = (networkSelection: NonNullable<NetworkBrowserSelection>) => {
    selectObject(networkSelection);
    const focus = networkSelectionFocus(networkSelection, currentNodes, currentPathways);
    if (focus?.kind === "fly") {
      setFrameBounds(null);
      flyTo(focus.point);
    } else if (focus?.kind === "frame") {
      setFrameBounds(focus.bounds);
    }
  };
  const networkBrowserSelection: NetworkBrowserSelection = selected && (selected.type === "node" || selected.type === "pathway")
    ? { type: selected.type, id: selected.id }
    : null;

  const onMapClick = async (point: [number, number]) => {
    if (indoor.handleMapClick(point)) return;
    const nodesBatched = SUPPORTS_BATCHED_CANVAS && !isOverviewZoom && visible.nodes.length > BATCHED_CANVAS_THRESHOLD;
    const pathwaysBatched = SUPPORTS_BATCHED_CANVAS && visible.pathways.length > BATCHED_CANVAS_THRESHOLD;
    if (nodesBatched || pathwaysBatched) {
      const hitRadius = pixelToleranceDegrees(currentMapZoom, 10);
      if (nodesBatched) {
        const hitNode = findNearestRouteNode(point, visible.nodes, hitRadius);
        if (hitNode) {
          if (mode === "path") {
            handleRouteNodeClick(hitNode);
          } else {
            selectCanvasObject({ type: "node", id: hitNode.id }, point);
          }
          return;
        }
      }
      if (pathwaysBatched) {
        const candidates = findSelectionCandidates(
          point,
          { locations: [], nodes: currentNodes, pathways: visible.pathways, buildings: [] },
          hitRadius,
        );
        const pathwayHit = candidates.find((candidate) => candidate.type === "pathway");
        if (pathwayHit) {
          selectCanvasObject({ type: "pathway", id: pathwayHit.id }, point);
          return;
        }
      }
    }
    if (mode === "select") {
      setSelected(null);
      clearSelectionPopover();
      return;
    }
    if (activeAction && !can(activeAction)) return;
    if (isOverviewZoom) {
      setError("Zoom in to edit map geometry.");
      return;
    }
    if (mode !== "move" && !pointOnCampus(point, campusBoundary)) {
      setError("New or modified geometry must stay inside the ISU Echague campus boundary.");
      return;
    }
    setError("");
    if (mode === "area") {
      if (polygonInteraction !== "draw" || polygonClosed) return;
      const nextPoints = [...points, point];
      setPoints(nextPoints);
    } else if (mode === "place" || mode === "move") {
      pointTool.placeAt(point);
    } else if (mode === "path" && editingPathId) {
      setPathPoints((current) => [...current, point]);
      setPathDraftDirty(true);
    }
  };

  const handleStartMoveNode = () => {
    if (!can("edit") || !selectedNode) return;
    pointTool.startMove(selectedNode);
    setMode("move");
  };

  const handleCancelMove = () => {
    pointTool.cancelMove();
    setMode("select");
    workingSessionManager.discardActiveDraft();
  };

  const handleSavePosition = async () => {
    const movedId = await pointTool.savePosition();
    if (!movedId) return;
    feedback.reportSuccess(`${movingObjectName || "Route Node"} position was saved successfully.`);
    setMode("select");
    setSelected({ type: "node", id: movedId });
    completeToolDraft("point");
  };

  const handleSavePlacedNode = async () => {
    const placed = await pointTool.savePlacedNode();
    if (!placed) return;
    feedback.reportSuccess(`${placed.node.name || "Route Node"} was added successfully.`);
    setMode("select");
    nodeFrame.load(placed.node);
    setSelected({ type: "node", id: placed.node.id });
    completeToolDraft("point");
  };

  const beginIndoorLocationPlacement = (building: Building, location: Location) => {
    if (!indoor.begin(building, location)) return;
    setSelected(locationSelection(location));
    flyTo(polygonFeatureAnchor(building.points), 20);
  };

  const saveIndoorLocationPosition = async () => {
    const positioned = await indoor.save();
    if (!positioned) return;
    feedback.reportSuccess(`${positioned.name} indoor position was saved successfully.`);
    setSelected(locationSelection(positioned));
    flyTo([positioned.lat!, positioned.lng!], 20);
  };

  const openIndoorLocationHandoff = (building: Building) => {
    navigate(`/locations?add=indoor&parentId=${encodeURIComponent(building.id)}`, {
      state: { indoorLocationParent: indoorLocationParent(building, currentLocations) },
    });
  };

  const entranceLinking = useEntranceLinking({
    workflow: routeNodeWorkflow,
    context: { buildings: currentBuildings, locations: currentLocations, campusBoundary },
    onNodeSaved: overlay.putNode,
    refreshMapData,
    onError: setError,
    onLinked: (buildingId) => setSelected({ type: "building", id: buildingId }),
  });

  const finishPathwayTool = () => {
    setMode("select");
    completeToolDraft("pathway");
  };

  const handleSavePathShape = async () => {
    const creating = pathway.provisionalPathwayId !== null && pathway.provisionalPathwayId === pathway.editingPathId;
    if (!await pathway.saveShape()) return;
    feedback.reportSuccess(creating ? "Pathway was created successfully." : `${pathway.activePathway?.name ?? "Pathway"} was saved successfully.`);
    finishPathwayTool();
  };

  const startNewPathway = () => {
    if (!can("add")) return;
    pathway.startNew();
    setSelected(null);
    setMode("path");
  };

  const createJunctionAtCrossing = (crossing: PathwayCrossing) => pathway.createJunctionAtCrossing((junction) => {
    feedback.reportSuccess(`${junction.name || "Junction"} was added successfully and the Pathway was split.`);
    nodeFrame.load(junction);
    setSelected({ type: "node", id: junction.id });
    finishPathwayTool();
  }, crossing);

  const reshapePathway = (path: Pathway) => {
    if (!can("edit")) return;
    pathway.loadForEditing(path);
    setMode("path");
  };

  const startPathPointConversion = () => pathway.startConversion(currentBuildings);

  const savePathPointConversion = () => pathway.saveConversion((nodeId) => {
    feedback.reportSuccess("Path Point was converted to a Route Node successfully.");
    setMode("select");
    setSelected({ type: "node", id: nodeId });
  });

  const applyPathwayFrame = async () => {
    // A provisional Pathway is saved for the first time here; only a saved one is updated.
    const creating = pathway.provisionalPathwayId !== null && pathway.pathwayFrame?.id === pathway.provisionalPathwayId;
    const outcome = await pathway.applyFrame();
    if (!outcome) return;
    if (outcome === "updated") {
      // An existing Pathway stays open for further edits; the toast confirms the save.
      feedback.reportSuccess("Pathway details were updated successfully.");
      return;
    }
    feedback.reportSuccess(creating ? "Pathway was created successfully." : "Pathway details were updated successfully.");
    finishPathwayTool();
  };

  const cancelPathwayFrame = () => {
    const outcome = pathway.cancelFrame();
    if (outcome.discarded) {
      setSelected(null);
      finishPathwayTool();
    } else {
      setSelected({ type: "pathway", id: outcome.pathwayId });
    }
  };

  const handleSaveBuilding = () => buildingEditor.saveBuilding();

  const initializeBuildingFootprintEdit = (
    building: Building,
    interaction: "draw" | "reshape" | "move" = "draw",
  ) => {
    buildingEditor.initializeFootprintEdit(building, interaction);
    setMode("area");
  };

  const selectTool = (toolType: ToolType) => {
    // Pathway can edit existing records as well as create new ones.
    if (toolType !== "select" && !(toolType === "pathway" ? can("add") || can("edit") : can("add"))) return;
    if (toolType === activeTool) {
      if (toolType === "pathway") setNetworkBrowserOpen(false);
      return;
    }
    toolSession.requestTool({ toolType });
  };

  const browseWalkingNetwork = () => toolSession.requestTool({ toolType: "select", openNetworkBrowser: true });

  usePointMoveKeys({
    mode,
    pointTool,
    campusBoundary,
    onCancel: handleCancelMove,
    onSave: handleSavePosition,
  });
  useEscapeShortcut({
    mode,
    activeTool,
    toolSession,
    workingSession: workingSessionManager,
    onClearSelection: () => setSelected(null),
  });

  const workingSessionState = toolSession.state;
  const {
    deleteConfirmation,
    setDeleteConfirmation,
    confirmDelete,
    deleting,
    passwordConfirmation: deletePasswordConfirmation,
    closeConfirmation: closeDeleteConfirmation,
  } = useDeleteConfirmation({
    overlay,
    refreshMapData,
    onError: setError,
    onDeleted: (deleted) => {
      feedback.reportSuccess(`${deleted.name} was deleted successfully.`);
      setSelected(null);
    },
  });

  const locationDetails = useLocationDetailsSave({
    workingSession: workingSessionManager,
    overlay,
    refreshMapData,
  });

  const startSelectedBuildingGeometryEdit = () => {
    if (!selectedBuilding) return;
    initializeBuildingFootprintEdit(selectedBuilding, "reshape");
  };

  const handleRouteNodeClick = (node: RouteNode) => {
    if (mode === "path" && !editingPathId) {
      const nextSelection = pathway.handleNodeClick(node, isOverviewZoom);
      if (nextSelection) setSelected(nextSelection);
      return;
    }
    selectCanvasObject({ type: "node", id: node.id }, [node.lat, node.lng]);
  };

  const canShowInspector = Boolean(selected) && !networkBrowserOpen
    && (mode === "select" || selected?.type === "path_point" || selected?.type === "pathway");

  const inspectorActionsRef = useRef({
    startSelectedBuildingGeometryEdit,
    openIndoorLocationHandoff,
    setOwnerModal,
    setError,
    indoorSetChooserOpen: indoor.setChooserOpen,
    pointToolBeginEntrancePlacement: pointTool.beginEntrancePlacement,
    setMode,
    entranceSetLinking: entranceLinking.setLinking,
    entranceLinkExistingEntrance: entranceLinking.linkExistingEntrance,
    setDeleteConfirmation,
    putNode: overlay.putNode,
    handleStartMoveNode,
    setSelected,
    applyPathwayFrame,
    cancelPathwayFrame,
    reshapePathway,
    startPathPointConversion,
  });
  inspectorActionsRef.current = {
    startSelectedBuildingGeometryEdit,
    openIndoorLocationHandoff,
    setOwnerModal,
    setError,
    indoorSetChooserOpen: indoor.setChooserOpen,
    pointToolBeginEntrancePlacement: pointTool.beginEntrancePlacement,
    setMode,
    entranceSetLinking: entranceLinking.setLinking,
    entranceLinkExistingEntrance: entranceLinking.linkExistingEntrance,
    setDeleteConfirmation,
    putNode: overlay.putNode,
    handleStartMoveNode,
    setSelected,
    applyPathwayFrame,
    cancelPathwayFrame,
    reshapePathway,
    startPathPointConversion,
  };

  const stableInspectorActions = useMemo(() => ({
    building: (view: NonNullable<typeof selectedBuildingView>) => ({
      onReshape: () => inspectorActionsRef.current.startSelectedBuildingGeometryEdit(),
      onEditDetails: () => inspectorActionsRef.current.setOwnerModal("location"),
      onAddIndoorLocation: () => inspectorActionsRef.current.openIndoorLocationHandoff(view.building),
      onMarkIndoorLocation: () => {
        inspectorActionsRef.current.setError("");
        inspectorActionsRef.current.indoorSetChooserOpen(true);
      },
      onAddEntrance: () => {
        inspectorActionsRef.current.pointToolBeginEntrancePlacement(`${view.building.name} Entrance`, view.associationId);
        inspectorActionsRef.current.setMode("place");
      },
      onToggleLinkEntrance: () => inspectorActionsRef.current.entranceSetLinking((open) => !open),
      onLinkEntrance: (node: RouteNode) => inspectorActionsRef.current.entranceLinkExistingEntrance(view, node),
      onDelete: () => inspectorActionsRef.current.setDeleteConfirmation({ kind: "building", id: view.building.id, name: view.building.name }),
    }),
    onEditLocationDetails: () => inspectorActionsRef.current.setOwnerModal("location"),
    onError: (message: string) => inspectorActionsRef.current.setError(message),
    onNodeUpdated: (node: RouteNode) => inspectorActionsRef.current.putNode(node),
    onMoveNode: () => inspectorActionsRef.current.handleStartMoveNode(),
    onSelect: (next: MapSelection | null) => inspectorActionsRef.current.setSelected(next),
    onDelete: (confirmation: Parameters<typeof setDeleteConfirmation>[0]) => inspectorActionsRef.current.setDeleteConfirmation(confirmation),
    onApplyPathway: () => inspectorActionsRef.current.applyPathwayFrame(),
    onCancelPathway: () => inspectorActionsRef.current.cancelPathwayFrame(),
    onReshapePathway: (path: Pathway) => inspectorActionsRef.current.reshapePathway(path),
    onStartPathPointConversion: () => inspectorActionsRef.current.startPathPointConversion(),
  }), []);

  const inspectorModel = useMemo(() => {
    if (!canShowInspector) return null;
    return mapInspectorModel({
      selected,
      selection: {
        building: selectedBuildingView,
        location: selectedLocation,
        node: selectedNode,
        path: selectedPath,
      },
      current: {
        buildings: currentBuildings,
        locations: currentLocations,
        nodes: currentNodes,
        pathways: currentPathways,
        contentLocations: buildingContentLocations,
      },
      editors: { pathway, nodeFrame, routeNodeWorkflow },
      campusBoundary,
      buildingAssociationOptions,
      savingAction,
      linkingEntrance: entranceLinking.linking,
      can,
      actions: stableInspectorActions,
    });
  }, [
    canShowInspector,
    selected,
    selectedBuildingView,
    selectedLocation,
    selectedNode,
    selectedPath,
    currentBuildings,
    currentLocations,
    currentNodes,
    currentPathways,
    buildingContentLocations,
    pathway,
    nodeFrame,
    routeNodeWorkflow,
    campusBoundary,
    buildingAssociationOptions,
    savingAction,
    entranceLinking.linking,
    can,
    stableInspectorActions,
  ]);
  // While the inspector is open, the legend and issues tray give way to it (their state returns when it closes).
  const inspectorOpen = Boolean(inspectorModel) && canShowInspector;

  const handleSelectIndoorLocation = useCallback((location: Location) => {
    clearSelectionPopover();
    setSelected(locationSelection(location));
  }, [clearSelectionPopover]);

  const handleDismissNetworkBrowser = useCallback(() => {
    setNetworkBrowserOpen(false);
  }, []);

  const layerCallbacksRef = useRef({
    setPathPoints: pathway.setPathPoints,
    setSelectedPathPointIndex: pathway.setSelectedPathPointIndex,
    setPathDraftDirty: pathway.setPathDraftDirty,
    setPathPointDragPreview: pathway.setPathPointDragPreview,
    insertPathPoint: pathway.insertPathPoint,
    updatePolygonVertex: buildingEditor.updatePolygonVertex,
    insertPolygonVertex: buildingEditor.insertPolygonVertex,
    movePolygon: buildingEditor.movePolygon,
    editPosition: pointTool.editPosition,
    updateMovePosition: pointTool.updateMovePosition,
    rejectDrop: pointTool.rejectDrop,
    setDragging: pointTool.setDragging,
    selectCanvasObject,
    selectObject,
    handleSelectIndoorLocation,
    handleRouteNodeClick,
  });
  layerCallbacksRef.current = {
    setPathPoints: pathway.setPathPoints,
    setSelectedPathPointIndex: pathway.setSelectedPathPointIndex,
    setPathDraftDirty: pathway.setPathDraftDirty,
    setPathPointDragPreview: pathway.setPathPointDragPreview,
    insertPathPoint: pathway.insertPathPoint,
    updatePolygonVertex: buildingEditor.updatePolygonVertex,
    insertPolygonVertex: buildingEditor.insertPolygonVertex,
    movePolygon: buildingEditor.movePolygon,
    editPosition: pointTool.editPosition,
    updateMovePosition: pointTool.updateMovePosition,
    rejectDrop: pointTool.rejectDrop,
    setDragging: pointTool.setDragging,
    selectCanvasObject,
    selectObject,
    handleSelectIndoorLocation,
    handleRouteNodeClick,
  };

  const stableLayerCallbacks = useMemo(() => ({
    setPathPoints: ((value) => layerCallbacksRef.current.setPathPoints(value)) as typeof pathway.setPathPoints,
    setSelectedPathPointIndex: (index: number | null) => layerCallbacksRef.current.setSelectedPathPointIndex(index),
    setPathDraftDirty: (dirty: boolean) => layerCallbacksRef.current.setPathDraftDirty(dirty),
    setPathPointDragPreview: (preview: { index: number; point: [number, number] } | null) => layerCallbacksRef.current.setPathPointDragPreview(preview),
    insertPathPoint: (segmentIndex: number) => layerCallbacksRef.current.insertPathPoint(segmentIndex),
    updatePolygonVertex: (index: number, point: [number, number]) => layerCallbacksRef.current.updatePolygonVertex(index, point),
    insertPolygonVertex: (index: number) => layerCallbacksRef.current.insertPolygonVertex(index),
    movePolygon: (point: [number, number]) => layerCallbacksRef.current.movePolygon(point),
    editPosition: (point: [number, number]) => layerCallbacksRef.current.editPosition(point),
    updateMovePosition: (point: [number, number], snapped: boolean) => layerCallbacksRef.current.updateMovePosition(point, snapped),
    rejectDrop: () => layerCallbacksRef.current.rejectDrop(),
    setDragging: (dragging: boolean) => layerCallbacksRef.current.setDragging(dragging),
  }), []);

  const mapLayerView = useMemo(
    () => ({ mode, layerMode, selected, isOverviewZoom, campusBoundary, mapBounds: currentMapBounds }),
    [mode, layerMode, selected, isOverviewZoom, campusBoundary, currentMapBounds],
  );
  const mapLayerCurrent = useMemo(
    () => ({
      buildings: currentBuildings,
      nodes: currentNodes,
      contentLocations: buildingContentLocations,
      visibleIndoorLocations,
    }),
    [currentBuildings, currentNodes, buildingContentLocations, visibleIndoorLocations],
  );
  const pathwayDraftId = pathway.pathwayDraft?.id ?? null;
  const pathwayDraftType = pathway.pathwayDraft?.type;
  const mapLayerPathway = useMemo(
    () => ({
      editingPathId,
      activePathway: pathway.activePathway ?? null,
      pathPoints: pathway.pathPoints,
      pathPointDragPreview: pathway.pathPointDragPreview,
      pathwayDraftId,
      pathwayDraftType,
      selectedPathPointIndex: pathway.selectedPathPointIndex,
      canModify: pathway.canModify,
      setPathPoints: stableLayerCallbacks.setPathPoints,
      setSelectedPathPointIndex: stableLayerCallbacks.setSelectedPathPointIndex,
      setPathDraftDirty: stableLayerCallbacks.setPathDraftDirty,
      setPathPointDragPreview: stableLayerCallbacks.setPathPointDragPreview,
      insertPathPoint: stableLayerCallbacks.insertPathPoint,
    }),
    [
      editingPathId,
      pathway.activePathway,
      pathway.pathPoints,
      pathway.pathPointDragPreview,
      pathwayDraftId,
      pathwayDraftType,
      pathway.selectedPathPointIndex,
      pathway.canModify,
      stableLayerCallbacks,
    ],
  );
  const mapLayerBuildingEditor = useMemo(
    () => ({
      editingBuildingId: buildingEditor.editingBuildingId,
      points,
      polygonInvalid: buildingEditor.polygonInvalid,
      polygonInteraction,
      updatePolygonVertex: stableLayerCallbacks.updatePolygonVertex,
      insertPolygonVertex: stableLayerCallbacks.insertPolygonVertex,
      movePolygon: stableLayerCallbacks.movePolygon,
    }),
    [
      buildingEditor.editingBuildingId,
      points,
      buildingEditor.polygonInvalid,
      polygonInteraction,
      stableLayerCallbacks,
    ],
  );
  const mapLayerPointTool = useMemo(
    () => ({
      movingId: pointTool.movingId,
      moveOrigin: pointTool.moveOrigin,
      position: pointTool.position,
      snapped: pointTool.snapped,
      editPosition: stableLayerCallbacks.editPosition,
      updateMovePosition: stableLayerCallbacks.updateMovePosition,
      rejectDrop: stableLayerCallbacks.rejectDrop,
      setDragging: stableLayerCallbacks.setDragging,
    }),
    [
      pointTool.movingId,
      pointTool.moveOrigin,
      pointTool.position,
      pointTool.snapped,
      stableLayerCallbacks,
    ],
  );
  const indoorPlacementLocationId = indoorPlacement?.locationId ?? null;
  const indoorPlacementPosition = indoorPlacement?.position ?? null;
  const mapLayerIndoor = useMemo(
    () => ({
      placementLocationId: indoorPlacementLocationId,
      placementPosition: indoorPlacementPosition,
    }),
    [indoorPlacementLocationId, indoorPlacementPosition],
  );
  const mapLayerMove = useMemo(
    () => ({
      snapTargets: pointSnapTargets,
      outsideBoundary: movingOutsideBoundary,
      distanceMeters: moveDistanceMeters,
    }),
    [pointSnapTargets, movingOutsideBoundary, moveDistanceMeters],
  );
  const mapLayerActions = useMemo(
    () => ({
      onSelectCanvasObject: (selection: MapSelection, anchor: [number, number]) => layerCallbacksRef.current.selectCanvasObject(selection, anchor),
      onSelectObject: (selection: MapSelection) => layerCallbacksRef.current.selectObject(selection),
      onSelectIndoorLocation: (location: Location) => layerCallbacksRef.current.handleSelectIndoorLocation(location),
      onClickNode: (node: RouteNode) => layerCallbacksRef.current.handleRouteNodeClick(node),
      onSelect: setSelected,
      onError: setError,
    }),
    [],
  );

  // A Pathway being created is edited and saved in its inspector, so the tool panel steps aside rather than lie beneath it.
  const newPathwayInspectorOpen = inspectorOpen && mode === "path" && selected?.type === "pathway"
    && selected.id === pathway.provisionalPathwayId;

  const mapIssues = useMapIssues(
    { buildings: currentBuildings, locations: currentLocations, nodes: currentNodes, pathways: currentPathways, pathwayCrossings },
    campusBoundary,
    createJunctionAtCrossing,
    {
      mode,
      hasActiveDraft: Boolean(workingSessionState.activeDraft),
      setMode,
      selectObject,
      flyTo,
      showInspector: () => setNetworkBrowserOpen(false),
    },
  );

  return (
    <div className="flex flex-col gap-4 h-[calc(100vh-76px)] min-h-[580px] px-6 pt-8 pb-2">
      <MapPageHeader />

      {toolSession.permissionNotice && <p role="status" className="text-sm text-amber-900">{toolSession.permissionNotice}</p>}
      <FeedbackStack messages={feedback.messages} onDismiss={feedback.dismiss} />

      <div className="relative flex-1 rounded-[28px] overflow-hidden border border-[#e1e3e4] shadow-sm bg-[#dce8e2] min-h-[500px]">
        {/* The overlay blocks the pointer; inert keeps the chrome out of keyboard reach until the data is in. */}
        <div className="contents" inert={!load.loaded}>
          <MapContainer
            center={campusCenter}
            zoom={18}
            minZoom={15}
            maxZoom={22}
            maxBounds={navigationBounds}
            maxBoundsViscosity={0.7}
            zoomControl={false}
            className="w-full h-full"
          >
            <BasemapTileLayer basemap={basemap} displaysOsmOverlays={displaysOsmOverlays} />
            <MapController
              onMapClick={onMapClick}
              flyTarget={flyTarget}
              flyTargetZoom={flyTargetZoom}
              frameBounds={frameBounds}
              navigationBounds={navigationBounds}
              onViewportChange={handleViewportChange}
            />

            <MapLayers
              view={mapLayerView}
              visible={visible}
              current={mapLayerCurrent}
              pathway={mapLayerPathway}
              buildingEditor={mapLayerBuildingEditor}
              pointTool={mapLayerPointTool}
              indoor={mapLayerIndoor}
              move={mapLayerMove}
              actions={mapLayerActions}
            />
          </MapContainer>

          {indoorPlacement && (
            <IndoorLocationPlacementPanel
              indoor={indoor}
              contentLocations={buildingContentLocations}
              buildings={currentBuildings}
              zoom={currentMapZoom}
              error={error}
              onSave={() => { void saveIndoorLocationPosition(); }}
            />
          )}

          {isOverviewZoom && mode !== "select" && <OverviewZoomNotice />}

          {networkBrowserOpen && (
            <NetworkBrowser
              pathways={currentPathways}
              nodes={currentNodes}
              buildings={allSessionBuildings}
              selected={networkBrowserSelection}
              onSelect={handleNetworkBrowserSelection}
              onDismiss={handleDismissNetworkBrowser}
              className=""
            />
          )}

          {selectionPopover && (
            <SelectionPopover popover={selectionPopover} navigationBounds={navigationBounds} viewportBounds={currentMapBounds} onSelect={selectCandidate} />
          )}

          <BasemapToggle basemap={basemap} onChange={setBasemap} />

          <ToolRailDock
            activeTool={activeTool}
            onSelectTool={selectTool}
            onBrowseWalkingNetwork={browseWalkingNetwork}
            suspendedDrafts={workingSessionState.suspendedDrafts}
            onResumeDraft={toolSession.requestDraftResume}
          />

          {toolSession.pendingToolRequest && workingSessionState.activeDraft && (
            <ToolInterruptionDialog
              currentTool={workingSessionState.activeDraft.toolType}
              requestedTool={toolSession.pendingToolRequest.toolType}
              onSuspend={() => toolSession.finishInterruption("keep_draft")}
              onContinue={toolSession.cancelInterruption}
              onDiscard={() => toolSession.finishInterruption("discard_geometry")}
            />
          )}

          <MapSearchBox search={search} results={results} onSearchChange={setSearch} onSelectResult={handleSearchResultClick} />

          <RouteNodeMovePanel
            pointTool={pointTool}
            mode={mode}
            movingObjectName={movingObjectName}
            movingOutsideBoundary={movingOutsideBoundary}
            moveDistanceMeters={moveDistanceMeters}
            savingAction={savingAction}
            onCancel={handleCancelMove}
            onSave={handleSavePosition}
          />

          {mode !== "select" && mode !== "move" && selected?.type !== "path_point"
            && !newPathwayInspectorOpen && !networkBrowserOpen && (
            <ToolPanel
              mode={mode}
              error={error}
              savingAction={savingAction}
              editors={{ buildingEditor, pointTool, pathway }}
              data={{
                nodes: currentNodes,
                buildingAssociationOptions,
                directoryPathways,
                overlayPathways: overlay.pathways,
              }}
              actions={{
                onSaveBuilding: handleSaveBuilding,
                onOpenBuildingDetails: (buildingId) => {
                  setSelected({ type: "building", id: buildingId });
                  setOwnerModal("location");
                },
                onSavePlacedNode: handleSavePlacedNode,
                onCancelTool: () => selectTool("select"),
                onNewPathway: startNewPathway,
                onBrowseNetwork: () => { setMode("select"); setNetworkBrowserOpen(true); },
                onSavePathShape: handleSavePathShape,
              }}
            />
          )}

          {inspectorModel && inspectorOpen && (
            <>
              {error && <div className="absolute right-4 top-4 z-[904] max-w-sm rounded-xl border border-red-200 bg-red-50 p-2 text-xs text-red-700 shadow" role="alert">{error}</div>}
              <InspectorCardHUD object={inspectorModel} onClose={() => setSelected(null)} />
            </>
          )}

          {/* Left edge, below the tool rail: the issues tray fills the height above the legend and pill row. */}
          <div className="pointer-events-none absolute bottom-4 left-4 top-36 z-[900] grid w-[22rem] grid-cols-[auto_auto_1fr] grid-rows-[minmax(0,1fr)_auto] gap-x-2 gap-y-2">
            <div className="col-start-1 row-start-2 self-end">
              <MapLegend yieldToInspector={inspectorOpen} />
            </div>
            <MapIssuesTray yieldToInspector={inspectorOpen} issues={mapIssues.issues} activeIssueId={mapIssues.activeIssueId} onFocusIssue={mapIssues.focusIssue} />
          </div>
        </div>

        <MapLoadingOverlay load={load} />
      </div>

      <MapModals
        ownerModal={ownerModal}
        error={error}
        savingAction={savingAction}
        selection={{
          building: selectedBuilding,
          buildingLocation: selectedBuildingLocation,
          location: selectedLocation,
        }}
        editors={{ buildingEditor, pathway, indoor }}
        data={{
          locations: currentLocations,
          contentLocations: buildingContentLocations,
          nodes: currentNodes,
          buildingAssociationOptions,
        }}
        deletion={{
          confirmation: deleteConfirmation,
          deleting,
          passwordConfirmation: deletePasswordConfirmation,
          onConfirm: confirmDelete,
          onClose: closeDeleteConfirmation,
        }}
        actions={{
          onCloseOwnerModal: () => setOwnerModal(null),
          onSubmitLocationDetails: async (updated, photos) => {
            const saved = await locationDetails.save(
              { building: selectedBuilding, buildingLocation: selectedBuildingLocation, location: selectedLocation },
              updated,
              photos,
            );
            if (!saved) return;
            feedback.reportSuccess(`${updated.name} was updated successfully.`);
            setOwnerModal(null);
          },
          onPickIndoorLocationOnMap: (location) => {
            if (!can(isPositionedLocation(location) ? "edit" : "add")) return;
            const parent = currentBuildings.find((item) => item.id === location.parentId || item.name === location.building);
            setOwnerModal(null);
            if (parent) beginIndoorLocationPlacement(parent, location);
            else setError("The parent Building footprint could not be found.");
          },
          onBeginIndoorPlacement: beginIndoorLocationPlacement,
          onSavePathPointConversion: savePathPointConversion,
        }}
      />
    </div>
  );
}
