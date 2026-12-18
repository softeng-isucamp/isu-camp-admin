import { usePermissions } from "../../auth/usePermissions";
import { isPlaceClassification } from "../../../lib/locationPolicy";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { services } from "../../../services/api";
import type { Building, Location, PlaceClassification } from "../../../types";
import { geometryOnCampus, type MapPoint } from "../campusBoundary";
import { polygonFeatureAnchor, polygonIsNonDegenerate, polygonSelfIntersects, translatePolygon } from "../mapEditing";
import type { MapOverlay } from "../session/useMapOverlay";
import type { SavingAction } from "../session/useSavingAction";
import type { ActiveToolDraft } from "../types";
import type { WorkingSessionManager } from "../WorkingSessionManager";
import {
  detectBuildingFootprintOverlap,
  validateBuildingFootprintGeometry,
  validateBuildingIdentityDetails,
  type BuildingIdentityInput,
} from "./buildingFootprint";
import { createBuildingFootprintWorkflow } from "./BuildingFootprintWorkflow";
import { reportError } from "../../../services/errors";

const blankBuildingForm = (): BuildingIdentityInput => ({
  name: "",
  code: `BLDG-${Date.now().toString().slice(-4)}`,
  function: "",
  keywords: "",
  status: "Active",
});

export interface BuildingEditingContext {
  sessionBuildings: Building[];
  locations: Location[];
  campusBoundary: MapPoint[];
}

/** How the polygon tool finished: the caller returns to selection accordingly. */
export type BuildingEditingOutcome =
  | { kind: "cancelled" }
  | { kind: "reshaped"; buildingId: string; building: Building }
  | { kind: "placed"; buildingId: string };

interface UseBuildingFootprintEditingOptions {
  workingSession: WorkingSessionManager;
  overlay: MapOverlay;
  saving: SavingAction;
  context: BuildingEditingContext;
  drawing: boolean;
  refreshMapData: () => Promise<void>;
  onError: (message: string) => void;
  onFinished: (outcome: BuildingEditingOutcome) => void;
}

/**
 * The polygon tool: drawing, reshaping, and moving a Building footprint, then
 * creating a new Building or saving the reshape.
 */
export function useBuildingFootprintEditing({
  workingSession,
  overlay,
  saving,
  context,
  drawing,
  refreshMapData,
  onError,
  onFinished,
}: UseBuildingFootprintEditingOptions) {
  const { can } = usePermissions();
  const {
    sessionBuildings,
    locations: currentLocations,
    campusBoundary,
  } = context;
  const { beginSaving, endSaving } = saving;
  const setError = onError;

  const buildingFootprintWorkflow = useMemo(() => createBuildingFootprintWorkflow({
    adapter: {
      createBuilding: async (draft) => {
        if (typeof services.locations.save === "function") return services.locations.save(draft);
        return { ...draft, id: draft.id ?? `building-${Date.now()}` } as Location;
      },
      saveFootprint: async (building, footprintPoints) => {
        await services.map.save({ buildings: [{ ...building, points: [...footprintPoints] }] });
      },
    },
    workingSession,
  }), [workingSession]);

  const [points, setPoints] = useState<[number, number][]>([]);
  const [polygonInteraction, setPolygonInteraction] = useState<"draw" | "reshape" | "move">("draw");
  const [polygonClosed, setPolygonClosed] = useState(false);
  const [buildingDetailsModalOpen, setBuildingDetailsModalOpen] = useState(false);
  const [buildingClassification, setBuildingClassification] = useState<PlaceClassification | "">("");
  const [buildingForm, setBuildingForm] = useState<BuildingIdentityInput>(blankBuildingForm);
  const buildingName = buildingForm.name;
  const buildingCode = buildingForm.code;
  const buildingFunction = buildingForm.function ?? "";
  const buildingKeywords = buildingForm.keywords ?? "";
  const buildingStatus = buildingForm.status ?? "Active";
  const [classificationError, setClassificationError] = useState("");
  const resetBuildingForm = () => {
    setBuildingForm(blankBuildingForm());
    setBuildingClassification("");
    setClassificationError("");
  };
  const [editingBuildingId, setEditingBuildingId] = useState<string | null>(null);
  const canModify = can(editingBuildingId ? "edit" : "add");
  const polygonInvalid = useMemo(
    () => polygonSelfIntersects(points) || !polygonIsNonDegenerate(points),
    [points],
  );

  const currentBuildings = useMemo(() => {
    const validMerged = sessionBuildings.filter((building) => building.points.length >= 3);
    if (!drawing || points.length === 0) return validMerged;
    const pending: Building = { id: editingBuildingId ?? "pending-building", name: buildingName, code: buildingCode, points };
    return editingBuildingId && validMerged.some((building) => building.id === editingBuildingId)
      ? validMerged.map((building) => building.id === editingBuildingId ? pending : building)
      : [...validMerged, pending];
  }, [buildingCode, buildingName, editingBuildingId, drawing, points, sessionBuildings]);
  const footprintGeometryIssues = useMemo(
    () => drawing ? validateBuildingFootprintGeometry(points, campusBoundary) : [],
    [campusBoundary, drawing, points],
  );
  const footprintOverlapWarning = useMemo(
    () => drawing
      ? detectBuildingFootprintOverlap(points, currentBuildings, editingBuildingId ?? "pending-building")
      : null,
    [currentBuildings, editingBuildingId, drawing, points],
  );
  const buildingIdentityIssues = useMemo(
    () => drawing && (polygonClosed || points.length >= 3)
      ? validateBuildingIdentityDetails(
          { name: buildingName, code: buildingCode, classification: buildingClassification || undefined, function: buildingFunction, keywords: buildingKeywords, status: buildingStatus },
          currentLocations,
          editingBuildingId,
        )
      : [],
    [buildingClassification, buildingCode, buildingFunction, buildingKeywords, buildingName, buildingStatus, currentLocations, editingBuildingId, drawing, points.length, polygonClosed],
  );
  const canFinishFootprint = points.length >= 3 && footprintGeometryIssues.length === 0;
  const canSaveBuilding = canFinishFootprint && buildingIdentityIssues.length === 0 && Boolean(buildingName.trim()) && Boolean(buildingCode.trim());

  const closePolygon = useCallback(() => {
    if (!canModify || !drawing || points.length < 3) return;
    const geometryIssues = validateBuildingFootprintGeometry(points, campusBoundary);
    if (geometryIssues.length > 0) {
      setError(geometryIssues[0].message);
      return;
    }
    setPolygonClosed(true);
    setPolygonInteraction("draw");
    setBuildingDetailsModalOpen(true);
    setError("");
  }, [campusBoundary, drawing, points, canModify]);

  const closePolygonRef = useRef(closePolygon);
  closePolygonRef.current = closePolygon;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Enter") closePolygonRef.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const updatePolygonVertex = (index: number, point: [number, number]) => {
    if (!canModify) return;
    const next = points.map((candidate, candidateIndex) => candidateIndex === index ? point : candidate);
    if (!geometryOnCampus(next, campusBoundary)) {
      setError("The building footprint must stay inside the ISU Echague campus boundary.");
      return;
    }
    setError("");
    setPoints(next);
  };

  const insertPolygonVertex = (index: number) => {
    if (!canModify) return;
    setPoints((current) => {
      const next = current[(index + 1) % current.length];
      const point: [number, number] = [(current[index][0] + next[0]) / 2, (current[index][1] + next[1]) / 2];
      return [...current.slice(0, index + 1), point, ...current.slice(index + 1)];
    });
  };

  const deletePolygonVertex = (index: number) => {
    if (!canModify) return;
    if (points.length <= 3) return;
    setPoints((current) => current.filter((_, candidateIndex) => candidateIndex !== index));
  };

  const movePolygon = (point: [number, number]) => {
    if (!canModify) return;
    if (!points.length) return;
    const anchor = polygonFeatureAnchor(points);
    const delta: [number, number] = [point[0] - anchor[0], point[1] - anchor[1]];
    const translated = translatePolygon(points, delta);
    if (geometryOnCampus(translated, campusBoundary)) setPoints(translated);
    else setError("The building footprint must stay inside the ISU Echague campus boundary.");
  };

  const clearDraft = () => {
    setPoints([]);
    resetBuildingForm();
    setEditingBuildingId(null);
    setPolygonClosed(false);
    setPolygonInteraction("draw");
    setError("");
    setBuildingDetailsModalOpen(false);
  };

  const cancelDraft = () => {
    clearDraft();
    onFinished({ kind: "cancelled" });
  };

  const closeDetailsModal = () => {
    setBuildingDetailsModalOpen(false);
    setError("");
  };

  const saveBuilding = async () => {
    if (!canModify) return;
    if (editingBuildingId) {
      if (!canFinishFootprint) return;
      if (!beginSaving("building")) return;
      const buildingForSave = currentBuildings.find((building) => building.id === editingBuildingId);
      if (!buildingForSave) {
        setError("This Building is no longer available. Reload the map and retry the footprint update.");
        endSaving();
        return;
      }
      const result = await buildingFootprintWorkflow.finalize({
        kind: "reshape",
        building: buildingForSave,
        points: [...points],
        context: { locations: currentLocations, campusBoundary },
      });
      if (!result.ok) {
        setError(result.message);
        endSaving();
        return;
      }
      // The overlay already holds the saved geometry; the caller patches the cached map data
      // instead of refetching every map and directory query.
      overlay.putBuilding(result.building);
      clearDraft();
      onFinished({ kind: "reshaped", buildingId: editingBuildingId, building: result.building });
      endSaving();
    } else {
      if (!canSaveBuilding) return;
      createBuilding();
    }
  };

  const completeBuildingWorkflow = (
    result: Extract<Awaited<ReturnType<typeof buildingFootprintWorkflow.finalize>>, { ok: true }>,
  ) => {
    if (result.location) {
      overlay.putLocation(result.location!);
    }
    overlay.putBuilding(result.building);
    setPoints([]);
    resetBuildingForm();
    setPolygonClosed(false);
    setPolygonInteraction("draw");
    onFinished({ kind: "placed", buildingId: result.building.id });
  };

  const createBuilding = async () => {
    if (!can("add")) return;
    if (!canSaveBuilding) {
      setError(buildingIdentityIssues[0]?.message ?? "Complete the required Building details.");
      setClassificationError(buildingIdentityIssues.find((issue) => issue.field === "classification")?.message ?? "");
      return;
    }
    if (!beginSaving("building")) return;
    const result = await buildingFootprintWorkflow.finalize({
      kind: "create",
      identity: {
        name: buildingName,
        code: buildingCode,
        classification: buildingClassification || undefined,
        function: buildingFunction,
        keywords: buildingKeywords,
        status: buildingStatus,
      },
      points: [...points],
      context: { locations: currentLocations, campusBoundary },
    });
    if (!result.ok) {
      setError(result.message);
      setClassificationError(result.fieldErrors?.type ?? "");
      endSaving();
      return;
    }
    setError("");
    setBuildingDetailsModalOpen(false);
    completeBuildingWorkflow(result);
    endSaving();
    void refreshMapData().catch((cause) => {
      reportError(cause);
      setError("The building was saved, but the map could not refresh. Reload the map to see it.");
    });
  };

  const initializeFootprintEdit = (
    building: Building,
    interaction: "draw" | "reshape" | "move" = "draw",
  ) => {
    if (!can("edit")) return;
    setEditingBuildingId(building.id);
    setBuildingForm({
      name: building.name,
      code: building.code,
      function: "",
      keywords: "",
      status: building.status ?? "Active",
    });
    setPoints([...building.points]);
    setPolygonInteraction(interaction);
    setPolygonClosed(true);
  };

  /** The polygon tool's draft, as persisted in the Working Session. */
  const draftSnapshot = useMemo<Omit<ActiveToolDraft, "id" | "isSuspended"> | null>(() => {
    return points.length > 0 ? ({
      toolType: "polygon",
      label: "Building Polygon draft",
      provisionalGeometry: {
        points: points.map(([lat, lng]) => ({ x: lng, y: lat, lat, lng })),
        isClosed: polygonClosed,
      },
      nestedRecords: {
        buildingForm,
        buildingName,
        buildingCode,
        buildingFunction,
        buildingKeywords,
        buildingClassification,
        editingBuildingId,
        polygonClosed,
        buildingDetailsModalOpen,
        polygonInteraction,
      },
    }) : null;
  }, [
    buildingDetailsModalOpen,
    buildingForm,
    editingBuildingId,
    points,
    polygonClosed,
    polygonInteraction,
  ]);

  /** Discards the polygon tool's draft geometry and form. */
  const clearToolDraft = () => {
    setPoints([]);
    setPolygonClosed(false);
    setBuildingDetailsModalOpen(false);
    resetBuildingForm();
    setEditingBuildingId(null);
  };

  /** Starts the polygon tool in drawing mode. */
  const activate = () => {
    setPolygonInteraction("draw");
    setPolygonClosed(false);
  };

  /** Restores a suspended or recovered polygon-tool draft. */
  const restoreDraft = (restoredPoints: MapPoint[], records: Record<string, unknown>) => {
    setPoints(restoredPoints);
    if (records.buildingForm && typeof records.buildingForm === "object") {
      const form = records.buildingForm as Record<string, unknown>;
      setBuildingForm({
        name: typeof form.name === "string" ? form.name : "",
        code: typeof form.code === "string" ? form.code : "",
        function: typeof form.function === "string" ? form.function : "",
        keywords: typeof form.keywords === "string" ? form.keywords : "",
        status: form.status === "Inactive" ? "Inactive" : "Active",
      });
    } else {
      setBuildingForm({
        name: typeof records.buildingName === "string" ? records.buildingName : "",
        code: typeof records.buildingCode === "string" ? records.buildingCode : "",
        function: typeof records.buildingFunction === "string" ? records.buildingFunction : "",
        keywords: typeof records.buildingKeywords === "string" ? records.buildingKeywords : "",
        status: "Active",
      });
    }
    setBuildingClassification(isPlaceClassification(records.buildingClassification) ? records.buildingClassification : "");
    setEditingBuildingId(typeof records.editingBuildingId === "string" ? records.editingBuildingId : null);
    setPolygonClosed(records.polygonClosed === true);
    setBuildingDetailsModalOpen(records.buildingDetailsModalOpen === true);
    if (records.polygonInteraction === "draw" || records.polygonInteraction === "reshape" || records.polygonInteraction === "move") {
      setPolygonInteraction(records.polygonInteraction);
    } else {
      setPolygonInteraction("draw");
    }
  };

  return {
    points,
    setPoints,
    polygonInteraction,
    setPolygonInteraction,
    polygonClosed,
    setPolygonClosed,
    polygonInvalid,
    buildingDetailsModalOpen,
    setBuildingDetailsModalOpen,
    buildingClassification,
    setBuildingClassification,
    classificationError,
    setClassificationError,
    buildingForm,
    setBuildingForm,
    buildingName,
    buildingCode,
    buildingFunction,
    buildingKeywords,
    resetBuildingForm,
    editingBuildingId,
    setEditingBuildingId,
    currentBuildings,
    footprintGeometryIssues,
    footprintOverlapWarning,
    buildingIdentityIssues,
    canFinishFootprint,
    canSaveBuilding,
    closePolygon,
    updatePolygonVertex,
    insertPolygonVertex,
    deletePolygonVertex,
    movePolygon,
    clearDraft,
    cancelDraft,
    closeDetailsModal,
    saveBuilding,
    createBuilding,
    initializeFootprintEdit,
    draftSnapshot,
    clearToolDraft,
    activate,
    restoreDraft,
  };
}
