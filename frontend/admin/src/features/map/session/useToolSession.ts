import { usePermissions } from "../../auth/usePermissions";
import { draftPermission } from "./draftPermissions";
import { useEffect, useMemo, useRef, useState } from "react";
import type { AdminPermissionAction, Pathway } from "../../../types";
import type { useBuildingFootprintEditing } from "../building/useBuildingFootprintEditing";
import type { usePathwayEditing } from "../pathway/usePathwayEditing";
import type { useRouteNodePointTool } from "../routeNode/useRouteNodePointTool";
import type { ActiveToolDraft, ToolType, WorkingSessionState } from "../types";
import type { WorkingSessionJournal, WorkingSessionKey } from "../WorkingSessionJournal";
import type { WorkingSessionManager } from "../WorkingSessionManager";

export interface PendingToolRequest {
  toolType: ToolType;
  resumeDraftId?: string;
  openNetworkBrowser?: boolean;
}

/** The tools whose drafts the Working Session persists. */
export interface SessionTools {
  point: ReturnType<typeof useRouteNodePointTool>;
  polygon: ReturnType<typeof useBuildingFootprintEditing>;
  pathway: ReturnType<typeof usePathwayEditing>;
}

interface UseToolSessionOptions {
  manager: WorkingSessionManager;
  journal: WorkingSessionJournal;
  /** Null until an administrator is signed in; nothing is recovered or journaled without it. */
  key: WorkingSessionKey | null;
  activeTool: ToolType;
  activeAction: AdminPermissionAction | null;
  tools: SessionTools;
  /** The tool was activated with a fresh draft; the caller moves to its editor mode. */
  onToolActivated: (toolType: ToolType, openedPathway: Pathway | null) => void;
  /** A suspended or recovered Tool Draft was restored into its tool; the caller moves to its editor mode. */
  onDraftRestored: (toolType: ActiveToolDraft["toolType"], records: Record<string, unknown>) => void;
  onOpenNetworkBrowser: () => void;
}

/**
 * The Working Session's tool lifecycle: recovering the journaled session,
 * persisting the active Tool Draft, and switching, suspending or resuming
 * drafts through the Tool Interruption flow. The caller owns editor mode and
 * selection and reacts to activations and restores.
 */
export function useToolSession({
  manager,
  journal,
  key,
  activeTool,
  activeAction,
  tools,
  onToolActivated,
  onDraftRestored,
  onOpenNetworkBrowser,
}: UseToolSessionOptions) {
  const { can } = usePermissions();
  const { point, polygon, pathway } = tools;
  const [permissionNotice, setPermissionNotice] = useState("");
  const canUseTool = (tool: ToolType) => tool === "select" || (tool === "pathway" ? can("add") || can("edit") : can("add"));
  const canResume = (draft: ActiveToolDraft) => can(draftPermission(draft));
  const [, setRevision] = useState(0);
  const [pendingToolRequest, setPendingToolRequest] = useState<PendingToolRequest | null>(null);

  const uiSummarySignature = (state: WorkingSessionState) => {
    const active = state.activeDraft;
    return [
      active ? `${active.id}:${active.toolType}:${active.label}:${active.isSuspended ? 1 : 0}` : "none",
      state.suspendedDrafts.map((draft) => draft.id).join(","),
      state.pastOperations.length,
      state.isDirty ? 1 : 0,
      state.uncommittedCount,
    ].join("|");
  };
  const lastSummaryRef = useRef<string | null>(null);
  if (lastSummaryRef.current === null) {
    lastSummaryRef.current = uiSummarySignature(manager.getState());
  }

  useEffect(
    () => manager.subscribe((state) => {
      const nextSummary = uiSummarySignature(state);
      if (nextSummary !== lastSummaryRef.current) {
        lastSummaryRef.current = nextSummary;
        setRevision((revision) => revision + 1);
      }
    }),
    [manager],
  );

  useEffect(() => {
    if (!key) return undefined;
    const stored = journal.load(key);
    if (stored) {
      manager.hydrate(stored.snapshot);
      const recoveredDraft = manager.getActiveDraft();
      if (recoveredDraft) restoreDraft(recoveredDraft);
    }

    let timer: ReturnType<typeof setTimeout> | null = null;
    let dirty = false;
    const writeNow = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      dirty = false;
      journal.save(key, {
        schemaVersion: 1,
        snapshot: manager.getSnapshotForSerialization(),
      });
    };
    const scheduleSave = () => {
      dirty = true;
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(writeNow, 300);
    };
    const flushIfDirty = () => {
      if (dirty) writeNow();
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") flushIfDirty();
    };

    writeNow();
    const unsubscribe = manager.subscribe(scheduleSave);
    window.addEventListener("pagehide", flushIfDirty);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      unsubscribe();
      window.removeEventListener("pagehide", flushIfDirty);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      flushIfDirty();
    };
  }, [journal, key, manager]);

  const draftSnapshot = useMemo<Omit<ActiveToolDraft, "id" | "isSuspended"> | null>(() => {
    type DraftSnapshot = Omit<ActiveToolDraft, "id" | "isSuspended">;
    const snapshotBuilders: Record<ToolType, () => DraftSnapshot | null> = {
      select: () => null,
      point: () => point.draftSnapshot,
      polygon: () => polygon.draftSnapshot,
      pathway: () => pathway.draftSnapshot,
    };
    return snapshotBuilders[activeTool]();
  }, [
    activeTool,
    point.draftSnapshot,
    polygon.draftSnapshot,
    pathway.draftSnapshot,
  ]);

  useEffect(() => {
    const activeDraft = manager.getActiveDraft();
    if (!draftSnapshot) {
      if (activeDraft && (activeDraft.toolType === activeTool || activeTool === "select")) {
        manager.discardActiveDraft();
      }
      return;
    }
    if (!activeDraft) {
      manager.startDraft(draftSnapshot);
    } else if (activeDraft.toolType === draftSnapshot.toolType) {
      manager.updateDraft(draftSnapshot);
    }
  }, [activeTool, draftSnapshot, manager]);

  const clearDraftGeometry = (toolType: Exclude<ToolType, "select">) => {
    const clearHandlers: Record<Exclude<ToolType, "select">, () => void> = {
      point: () => point.reset(),
      polygon: () => polygon.clearToolDraft(),
      pathway: () => pathway.clearToolDraft(),
    };
    clearHandlers[toolType]();
  };

  const activateTool = (toolType: ToolType) => {
    if (!canUseTool(toolType)) return;
    const activationHandlers: Record<ToolType, () => Pathway | null> = {
      select: () => {
        point.reset();
        return null;
      },
      point: () => {
        point.activatePlacement();
        return null;
      },
      polygon: () => {
        polygon.activate();
        return null;
      },
      pathway: () => pathway.activate(),
    };
    onToolActivated(toolType, activationHandlers[toolType]());
  };

  function restoreDraft(draft: ActiveToolDraft) {
    if (!canResume(draft)) {
      manager.discardActiveDraft();
      onToolActivated("select", null);
      setPermissionNotice("Draft discarded because its action is no longer permitted.");
      return;
    }
    const restoredPoints = (draft.provisionalGeometry.points ?? []).map((draftPoint) => [
      draftPoint.lat ?? draftPoint.y,
      draftPoint.lng ?? draftPoint.x,
    ] as [number, number]);
    const records = draft.nestedRecords ?? {};

    const restoreHandlers: Record<ActiveToolDraft["toolType"], () => void> = {
      point: () => point.restoreDraft(restoredPoints[0] ?? null, records),
      polygon: () => polygon.restoreDraft(restoredPoints, records),
      pathway: () => pathway.restoreDraft(restoredPoints, draft.provisionalGeometry.startNodeId, records),
    };
    restoreHandlers[draft.toolType]();
    onDraftRestored(draft.toolType, records);
  }

  const restoreSuspendedDraft = (draftId: string) => {
    const suspended = manager.getSuspendedDrafts().find((draft) => draft.id === draftId);
    if (!suspended || !canResume(suspended)) return;
    const draft = manager.resumeSuspendedDraft(draftId);
    if (draft) restoreDraft(draft);
  };

  /** Runs the request now, or asks the administrator first when a Tool Draft is active. */
  const requestTool = (request: PendingToolRequest) => {
    if (request.resumeDraftId) {
      const draft = manager.getSuspendedDrafts().find((item) => item.id === request.resumeDraftId);
      if (!draft || !canResume(draft)) return;
    } else if (!canUseTool(request.toolType)) return;
    if (manager.hasActiveDraft()) {
      setPendingToolRequest(request);
      return;
    }
    if (request.resumeDraftId) restoreSuspendedDraft(request.resumeDraftId);
    else activateTool(request.toolType);
    if (request.openNetworkBrowser) onOpenNetworkBrowser();
  };

  const requestDraftResume = (draftId: string) => {
    const draft = manager.getSuspendedDrafts().find((item) => item.id === draftId);
    if (!draft || !canResume(draft)) return;
    requestTool({ toolType: draft.toolType, resumeDraftId: draftId });
  };

  const finishInterruption = (action: "keep_draft" | "discard_geometry") => {
    if (!pendingToolRequest) return;
    const currentDraft = manager.getActiveDraft();
    if (!currentDraft) return;
    manager.handleInterruption(action);
    clearDraftGeometry(currentDraft.toolType);
    const request = pendingToolRequest;
    setPendingToolRequest(null);
    if (request.resumeDraftId) restoreSuspendedDraft(request.resumeDraftId);
    else activateTool(request.toolType);
    if (request.openNetworkBrowser) onOpenNetworkBrowser();
  };

  useEffect(() => {
    const activeDraft = manager.getActiveDraft();
    const snapshot = draftSnapshot ?? activeDraft;
    const allowed = snapshot ? can(draftPermission(snapshot)) : activeAction === null || can(activeAction);
    if (allowed) return;
    if (activeTool !== "select") clearDraftGeometry(activeTool);
    manager.discardActiveDraft();
    setPendingToolRequest(null);
    onToolActivated("select", null);
    setPermissionNotice("Draft discarded because its action is no longer permitted.");
  }, [can("add"), can("edit"), activeTool, activeAction, draftSnapshot, manager]);

  return {
    permissionNotice,
    state: manager.getState(),
    pendingToolRequest,
    activateTool,
    requestTool,
    requestDraftResume,
    finishInterruption,
    cancelInterruption: () => setPendingToolRequest(null),
  };
}
