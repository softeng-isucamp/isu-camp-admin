import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  WorkingSessionManager
} from "./WorkingSessionManager";
import type { ActiveToolDraft, WorkingOperation } from "./types";

const createEntityOperation = (domain: WorkingOperation["domain"], entityId: string, after: Record<string, unknown>): WorkingOperation => ({
  id: `create-${entityId}`,
  type: "create_entity",
  domain,
  entityId,
  before: null,
  after,
  description: `Create ${domain} entity ${entityId}`,
  timestamp: Date.now(),
});

describe("WorkingSessionManager", () => {
  let manager: WorkingSessionManager;

  beforeEach(() => {
    manager = new WorkingSessionManager();
  });

  it("exports and hydrates recoverable Working Session state", () => {
    manager = new WorkingSessionManager([new WorkingSessionManager().executeOperation({
      type: "update_properties",
      domain: "Walking Network",
      entityId: "node-1",
      before: { name: "North Entrance" },
      after: { name: "Library Entrance" },
    })]);
    manager.startDraft({
      toolType: "point",
      label: "Route Node draft",
      provisionalGeometry: { points: [{ x: 121.7, y: 16.9 }] },
    });
    manager.handleInterruption("keep_draft");

    const snapshot = manager.exportSnapshot();
    const restored = new WorkingSessionManager();
    restored.hydrate(snapshot);

    expect(restored.exportSnapshot()).toEqual(snapshot);
    expect(restored.getSuspendedDrafts()).toHaveLength(1);
    expect(restored.getIsDirty()).toBe(false);
  });

  describe("Operation Log", () => {
    it("executes an operation, appending it to the log", () => {
      const op = manager.executeOperation({
        type: "create_entity",
        domain: "Locations",
        entityId: "loc-1",
        before: null,
        after: { name: "Administration Building", code: "ADM" },
      });

      expect(op.id).toBeDefined();
      expect(manager.getPastOperations()).toHaveLength(1);
      expect(manager.getPastOperations()[0].entityId).toBe("loc-1");
      expect(manager.getIsDirty()).toBe(true);
      expect(manager.getUncommittedCount()).toBe(1);
    });

  });
  describe("Active Tool Draft & Interruption State Machine", () => {
    it("starts, updates, and discards active tool drafts", () => {
      expect(manager.hasActiveDraft()).toBe(false);

      const draft = manager.startDraft({
        toolType: "polygon",
        label: "Building Footprint",
        provisionalGeometry: { points: [{ x: 10, y: 10 }] },
      });

      expect(draft.id).toBeDefined();
      expect(draft.isSuspended).toBe(false);
      expect(manager.hasActiveDraft()).toBe(true);
      expect(manager.getActiveDraft()?.toolType).toBe("polygon");

      manager.updateDraft({
        provisionalGeometry: { points: [{ x: 10, y: 10 }, { x: 20, y: 20 }] },
      });
      expect(manager.getActiveDraft()?.provisionalGeometry.points).toHaveLength(2);

      manager.discardActiveDraft();
      expect(manager.hasActiveDraft()).toBe(false);
    });

    it("handles interruption with keep_draft: suspends into shelf and clears active", () => {
      manager.startDraft({
        id: "draft-polygon-1",
        toolType: "polygon",
        label: "Draft Footprint",
        provisionalGeometry: { points: [{ x: 5, y: 5 }, { x: 15, y: 5 }] },
      });

      const result = manager.handleInterruption("keep_draft");
      expect(result.actionTaken).toBe("keep_draft");
      expect(result.suspendedDraft?.id).toBe("draft-polygon-1");
      expect(result.suspendedDraft?.isSuspended).toBe(true);
      expect(manager.hasActiveDraft()).toBe(false);

      const shelf = manager.getSuspendedDrafts();
      expect(shelf).toHaveLength(1);
      expect(shelf[0].id).toBe("draft-polygon-1");
      expect(shelf[0].isSuspended).toBe(true);
    });
    it("handles interruption with discard_geometry: cleans up without leaving orphan records", () => {
      manager.startDraft({
        id: "draft-point-1",
        toolType: "point",
        label: "Outdoor Pin",
        provisionalGeometry: { points: [{ lat: 16.74, lng: 121.55, x: 100, y: 100 }] },
        nestedRecords: { tempName: "Orphaned Loc" },
      });

      const result = manager.handleInterruption("discard_geometry");
      expect(result.actionTaken).toBe("discard_geometry");
      expect(manager.hasActiveDraft()).toBe(false);
      expect(manager.getSuspendedDrafts()).toHaveLength(0);
      expect(manager.getPastOperations()).toHaveLength(0);
    });
  });

  describe("Suspended Drafts Shelf", () => {
    it("adds, removes, lists, and resumes suspended drafts", () => {
      const draftA: ActiveToolDraft = {
        id: "shelf-a",
        toolType: "polygon",
        isSuspended: false,
        provisionalGeometry: { points: [{ x: 1, y: 1 }] },
      };
      const draftB: ActiveToolDraft = {
        id: "shelf-b",
        toolType: "pathway",
        isSuspended: false,
        provisionalGeometry: { startNodeId: "n1" },
      };

      manager.addSuspendedDraft(draftA);
      manager.addSuspendedDraft(draftB);

      expect(manager.getSuspendedDrafts()).toHaveLength(2);
      expect(manager.getSuspendedDrafts()[0].isSuspended).toBe(true);

      // Resume draft A
      const resumed = manager.resumeSuspendedDraft("shelf-a");
      expect(resumed?.id).toBe("shelf-a");
      expect(resumed?.isSuspended).toBe(false);
      expect(manager.getActiveDraft()?.id).toBe("shelf-a");
      expect(manager.getSuspendedDrafts()).toHaveLength(1);
      expect(manager.getSuspendedDrafts()[0].id).toBe("shelf-b");

      expect(manager.resumeSuspendedDraft("non-existent")).toBeNull();
    });
  });

  describe("Subscriptions", () => {
    it("notifies listeners on mutations and unsubscribes properly", () => {
      const listener = vi.fn();
      const unsubscribe = manager.subscribe(listener);

      manager.executeOperation(createEntityOperation("Locations", "l1", { name: "L1" }));
      expect(listener).toHaveBeenCalledTimes(1);
      expect(listener.mock.calls[0][0].pastOperations).toHaveLength(1);

      unsubscribe();
      manager.executeOperation(createEntityOperation("Locations", "l2", { name: "L2" }));
      expect(listener).toHaveBeenCalledTimes(1);
    });
  });
});
