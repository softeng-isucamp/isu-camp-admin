import type {
  ActiveToolDraft,
  SpatialDomain,
  WorkingOperation,
  WorkingOperationType,
  WorkingSessionSnapshot,
} from "./types";

export interface WorkingSessionKey {
  administratorId: string;
  projectId: string;
}

export interface StoredWorkingSession {
  schemaVersion: 1;
  snapshot: WorkingSessionSnapshot;
}

export interface WorkingSessionStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface WorkingSessionJournal {
  load(key: WorkingSessionKey): StoredWorkingSession | null;
  save(key: WorkingSessionKey, session: StoredWorkingSession): void;
}

const storageKey = ({ administratorId, projectId }: WorkingSessionKey) =>
  `isu-map-editor-working-session:v1:${encodeURIComponent(administratorId)}:${encodeURIComponent(projectId)}`;

const TOOL_TYPES: ReadonlySet<string> = new Set<ActiveToolDraft["toolType"]>(["point", "polygon", "pathway"]);

/** A draft with the right shape, whatever tool it belongs to. */
const isDraftShaped = (value: unknown): value is ActiveToolDraft => {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<ActiveToolDraft>;
  return typeof candidate.id === "string"
    && typeof candidate.toolType === "string"
    && Boolean(candidate.provisionalGeometry)
    && typeof candidate.provisionalGeometry === "object"
    && typeof candidate.isSuspended === "boolean";
};

const isRestorableDraft = (value: ActiveToolDraft) => TOOL_TYPES.has(value.toolType);

const OPERATION_TYPES: ReadonlySet<string> = new Set<WorkingOperationType>([
  "create_entity",
  "update_geometry",
  "update_properties",
  "retire_entity",
  "restore_entity",
  "compound_batch",
]);
const SPATIAL_DOMAINS: ReadonlySet<string> = new Set<SpatialDomain>(["Locations", "Walking Network"]);

const isKnownOperation = (value: unknown): value is WorkingOperation => {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<WorkingOperation>;
  return typeof candidate.id === "string"
    && typeof candidate.entityId === "string"
    && typeof candidate.type === "string"
    && OPERATION_TYPES.has(candidate.type)
    && typeof candidate.domain === "string"
    && SPATIAL_DOMAINS.has(candidate.domain);
};

/** Keeps a recorded operation only if it, and everything nested in it, is still understood. */
const isRestorableOperation = (value: unknown): boolean =>
  isKnownOperation(value)
  && (value.nestedOperations === undefined
    || (Array.isArray(value.nestedOperations) && value.nestedOperations.every(isRestorableOperation)));

const isStoredWorkingSession = (value: unknown): value is StoredWorkingSession => {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<StoredWorkingSession>;
  return candidate.schemaVersion === 1
    && candidate.snapshot?.schemaVersion === 1
    && Array.isArray(candidate.snapshot.pastOperations)
    && Array.isArray(candidate.snapshot.suspendedDrafts)
    && candidate.snapshot.suspendedDrafts.every(isDraftShaped)
    && Number.isInteger(candidate.snapshot.savedCheckpointIndex)
    && (candidate.snapshot.activeDraft === null || isDraftShaped(candidate.snapshot.activeDraft));
};

/**
 * Drops journal entries this editor no longer understands (removed operation
 * types or domains, drafts of removed tools) without a message or migration.
 */
const dropUnrestorableEntries = (session: StoredWorkingSession): StoredWorkingSession => {
  const { snapshot } = session;
  const pastOperations: WorkingOperation[] = [];
  let savedCheckpointIndex = snapshot.savedCheckpointIndex;
  snapshot.pastOperations.forEach((operation, index) => {
    if (isRestorableOperation(operation)) pastOperations.push(operation);
    else if (index < snapshot.savedCheckpointIndex) savedCheckpointIndex -= 1;
  });
  return {
    schemaVersion: 1,
    snapshot: {
      schemaVersion: 1,
      pastOperations,
      activeDraft: snapshot.activeDraft && isRestorableDraft(snapshot.activeDraft) ? snapshot.activeDraft : null,
      suspendedDrafts: snapshot.suspendedDrafts.filter(isRestorableDraft),
      savedCheckpointIndex: Math.max(0, savedCheckpointIndex),
    },
  };
};

export function createWorkingSessionJournal(storage: WorkingSessionStorage): WorkingSessionJournal {
  // Invariant: WorkingSessionManager only appends to or replaces `pastOperations`
  // (never mutates middle elements in place), so reference + length + boundary
  // identity checks are sufficient to invalidate this cached JSON fragment.
  let cachedPastOps: {
    opsRef: WorkingOperation[];
    length: number;
    firstOp: WorkingOperation | undefined;
    firstId: string | undefined;
    lastOp: WorkingOperation | undefined;
    lastId: string | undefined;
    lastTimestamp: number | undefined;
    json: string;
  } | null = null;

  const serializePastOperations = (pastOperations: WorkingOperation[]): string => {
    const length = pastOperations.length;
    const firstOp = length > 0 ? pastOperations[0] : undefined;
    const lastOp = length > 0 ? pastOperations[length - 1] : undefined;
    const firstId = firstOp?.id;
    const lastId = lastOp?.id;
    const lastTimestamp = lastOp?.timestamp;

    if (
      cachedPastOps !== null
      && cachedPastOps.opsRef === pastOperations
      && cachedPastOps.length === length
      && cachedPastOps.firstOp === firstOp
      && cachedPastOps.firstId === firstId
      && cachedPastOps.lastOp === lastOp
      && cachedPastOps.lastId === lastId
      && cachedPastOps.lastTimestamp === lastTimestamp
    ) {
      return cachedPastOps.json;
    }

    const json = JSON.stringify(pastOperations);
    cachedPastOps = { opsRef: pastOperations, length, firstOp, firstId, lastOp, lastId, lastTimestamp, json };
    return json;
  };

  const serializeSession = (session: StoredWorkingSession): string => {
    const { snapshot } = session;
    const pastOperationsJson = serializePastOperations(snapshot.pastOperations);
    const activeDraftJson = JSON.stringify(snapshot.activeDraft);
    const suspendedDraftsJson = JSON.stringify(snapshot.suspendedDrafts);
    const savedCheckpointIndexJson = JSON.stringify(snapshot.savedCheckpointIndex);
    return `{"schemaVersion":${JSON.stringify(session.schemaVersion)},"snapshot":{"schemaVersion":${JSON.stringify(snapshot.schemaVersion)},"pastOperations":${pastOperationsJson},"activeDraft":${activeDraftJson},"suspendedDrafts":${suspendedDraftsJson},"savedCheckpointIndex":${savedCheckpointIndexJson}}}`;
  };

  let quotaWarned = false;
  const warnQuotaOnce = (err: unknown) => {
    if (quotaWarned) return;
    quotaWarned = true;
    console.warn("Map Editor working session could not be persisted (storage quota exceeded).", err);
  };

  return {
    load(key) {
      const raw = storage.getItem(storageKey(key));
      if (!raw) return null;
      try {
        const parsed: unknown = JSON.parse(raw);
        return isStoredWorkingSession(parsed) ? dropUnrestorableEntries(parsed) : null;
      } catch {
        return null;
      }
    },
    save(key, session) {
      try {
        storage.setItem(storageKey(key), serializeSession(session));
      } catch (err) {
        if (err instanceof DOMException && (err.name === "QuotaExceededError" || err.code === 22)) {
          warnQuotaOnce(err);
          return;
        }
        if (err && typeof err === "object" && "name" in err && (err as { name?: unknown }).name === "QuotaExceededError") {
          warnQuotaOnce(err);
          return;
        }
        throw err;
      }
    },
  };
}
