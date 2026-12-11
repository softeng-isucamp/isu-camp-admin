import { draftPermission } from "./session/draftPermissions";
import { useState } from "react";
import { usePermissions } from "../auth/usePermissions";
import type { ActiveToolDraft, ToolType } from "./types";

type ToolDefinition = {
  id: ToolType;
  label: string;
  icon: string;
  instruction: string;
  detail: string;
};

const toolDefinitions: ToolDefinition[] = [
  {
    id: "select",
    label: "Select",
    icon: "↖",
    instruction: "Select an object to inspect",
    detail: "Click a Campus Location, Route Node, Pathway, or Building.",
  },
  {
    id: "point",
    label: "Route Node",
    icon: "●",
    instruction: "Place a Route Node on the campus map",
    detail: "Choose the node type and required metadata, then apply the draft.",
  },
  {
    id: "polygon",
    label: "Building Polygon",
    icon: "▱",
    instruction: "Draw the Building footprint corner by corner",
    detail: "Plot at least three distinct points, then confirm the footprint.",
  },
  {
    id: "pathway",
    label: "Pathway",
    icon: "⌁",
    instruction: "Connect two distinct Route Nodes",
    detail: "Choose the endpoints and add intermediate Path Points where needed.",
  },
];

export function getToolDefinition(toolType: ToolType): ToolDefinition {
  return toolDefinitions.find((tool) => tool.id === toolType) ?? toolDefinitions[0];
}

type ToolRailDockProps = {
  activeTool: ToolType;
  onSelectTool: (toolType: ToolType) => void;
  onBrowseWalkingNetwork: () => void;
  suspendedDrafts: ActiveToolDraft[];
  onResumeDraft: (draftId: string) => void;
};

export function ToolRailDock({ activeTool, onSelectTool, onBrowseWalkingNetwork, suspendedDrafts, onResumeDraft }: ToolRailDockProps) {
  const [minimized, setMinimized] = useState(false);
  const [shelfOpen, setShelfOpen] = useState(false);
  const [pathwayOptionsOpen, setPathwayOptionsOpen] = useState(false);
  const { can } = usePermissions();
  const canAdd = can("add");
  // Pathway supports both creation and editing; its browser remains available to everyone.
  const canUsePathway = canAdd || can("edit");
  const visibleTools = toolDefinitions.filter((tool) => canAdd || tool.id === "select" || tool.id === "pathway");
  const activeDefinition = getToolDefinition(activeTool);

  return (
    <>
      <div className="absolute left-4 top-20 z-[902] max-w-[calc(100%-2rem)]">
        {minimized ? (
          <button
            type="button"
            aria-label="Expand map command dock"
            aria-expanded="false"
            onClick={() => setMinimized(false)}
            className="map-glass-panel flex items-center gap-2 rounded-full p-1.5 pr-3 text-[#3f4941]"
          >
            <span className={`grid h-8 w-8 place-items-center rounded-full text-base ${activeTool === "select" ? "bg-[#edf3ef] text-[#005931]" : "bg-[#005931] text-white"}`} aria-hidden="true">
              {activeDefinition.icon}
            </span>
            <span className="text-xs font-extrabold">{activeDefinition.label}</span>
            <span aria-hidden="true">›</span>
          </button>
        ) : (
          <div role="toolbar" aria-label="Map command dock" className="map-glass-panel flex items-center gap-1 overflow-x-auto rounded-full p-1.5">
            {visibleTools.map((tool) => {
              const active = activeTool === tool.id;
              return (
                <button
                  key={tool.id}
                  type="button"
                  aria-pressed={active}
                  aria-expanded={tool.id === "pathway" ? pathwayOptionsOpen : undefined}
                  aria-haspopup={tool.id === "pathway" ? "menu" : undefined}
                  onClick={() => {
                    if (tool.id === "pathway") {
                      setPathwayOptionsOpen((open) => !open);
                      return;
                    }
                    setPathwayOptionsOpen(false);
                    onSelectTool(tool.id);
                  }}
                  className={`flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-bold transition ${active ? "bg-[#005931] text-white shadow-sm" : "text-[#3f4941] hover:bg-emerald-50"}`}
                >
                  <span aria-hidden="true">{tool.icon}</span>
                  <span>{tool.id === "pathway" && !canUsePathway ? "Walking Network" : tool.label}</span>
                </button>
              );
            })}
            <span className="mx-1 h-5 w-px shrink-0 bg-[#e1e3e4]" aria-hidden="true" />
            <button
              type="button"
              aria-label="Minimize map command dock"
              aria-expanded="true"
              title="Minimize tools"
              onClick={() => { setMinimized(true); setPathwayOptionsOpen(false); }}
              className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-lg font-bold text-[#3f4941] hover:bg-[#edf3ef] press"
            >
              ⚊
            </button>
          </div>
        )}

        {!minimized && pathwayOptionsOpen && (
          <div role="menu" aria-label="Pathway options" className="map-glass-panel absolute right-12 top-full mt-2 grid w-56 gap-1 rounded-2xl p-2">
            <button
              type="button"
              role="menuitem"
              onClick={() => { onBrowseWalkingNetwork(); setPathwayOptionsOpen(false); }}
              className="rounded-xl px-3 py-2 text-left text-xs font-bold text-[#264d3b] hover:bg-emerald-50"
            >
              Browse Walking Network
            </button>
            {canUsePathway && (
              <button
                type="button"
                role="menuitem"
                onClick={() => { onSelectTool("pathway"); setPathwayOptionsOpen(false); }}
                className="rounded-xl px-3 py-2 text-left text-xs font-bold text-[#264d3b] hover:bg-emerald-50"
              >
                {canAdd && can("edit") ? "Create or edit Pathway" : canAdd ? "Create Pathway" : "Edit Pathway"}
              </button>
            )}
          </div>
        )}
      </div>

      {/* Bottom centre: the bottom-left corner belongs to the Map Legend and the issues pill. */}
      {suspendedDrafts.length > 0 && (
        <button
          type="button"
          aria-expanded={shelfOpen}
          onClick={() => setShelfOpen((open) => !open)}
          className="absolute bottom-5 left-1/2 z-[902] -translate-x-1/2 rounded-full border border-amber-300 bg-amber-50/95 px-4 py-2 text-xs font-extrabold text-amber-900 shadow-lg"
        >
          Suspended Drafts ({suspendedDrafts.length})
        </button>
      )}

      {shelfOpen && suspendedDrafts.length > 0 && (
        <aside role="dialog" aria-label="Suspended Drafts" className="absolute bottom-16 left-1/2 z-[903] w-72 -translate-x-1/2 rounded-2xl border border-amber-200 bg-white p-4 shadow-2xl">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-sm font-extrabold text-[#191c1d]">Suspended Drafts</h2>
            <button type="button" aria-label="Close Suspended Drafts" onClick={() => setShelfOpen(false)} className="text-lg text-[#526158]">×</button>
          </div>
          <div className="mt-3 space-y-2">
            {suspendedDrafts.map((draft) => {
              const definition = getToolDefinition(draft.toolType);
              return (
                <div key={draft.id} className="rounded-xl border border-amber-100 bg-amber-50 p-3">
                  <strong className="block text-xs text-amber-950">{definition.label} draft</strong>
                  <span className="mt-1 block text-[10px] text-amber-800">{draft.provisionalGeometry.points?.length ?? 0} provisional point{draft.provisionalGeometry.points?.length === 1 ? "" : "s"}</span>
                  {can(draftPermission(draft)) ? <button type="button" aria-label={`Resume ${definition.label} draft`} onClick={() => { onResumeDraft(draft.id); setShelfOpen(false); }} className="mt-2 text-xs font-extrabold text-[#005931]">
                    Resume
                  </button> : <p className="mt-2 text-xs text-amber-900">This draft’s action is no longer permitted.</p>}
                </div>
              );
            })}
          </div>
        </aside>
      )}
    </>
  );
}

type ToolInterruptionDialogProps = {
  currentTool: Exclude<ToolType, "select">;
  requestedTool: ToolType;
  onSuspend: () => void;
  onContinue: () => void;
  onDiscard: () => void;
};

export function ToolInterruptionDialog({ currentTool, requestedTool, onSuspend, onContinue, onDiscard }: ToolInterruptionDialogProps) {
  const current = getToolDefinition(currentTool);
  const requested = getToolDefinition(requestedTool);

  return (
    <div className="dialog-overlay absolute inset-0 z-[1100] grid place-items-center bg-[#14231b]/40 p-4 backdrop-blur-[2px]" role="dialog" aria-modal="true" aria-labelledby="tool-interruption-title">
      <div className="dialog-card w-full max-w-md rounded-[24px] border border-white/40 bg-white p-6 shadow-2xl">
        <p className="text-[11px] font-extrabold uppercase tracking-[0.16em] text-amber-700">Incomplete {current.label} draft</p>
        <h2 id="tool-interruption-title" className="mt-1 text-xl font-extrabold text-[#17231d]">Switch to {requested.label}?</h2>
        <p className="mt-2 text-sm leading-6 text-[#526158]">Keep this provisional geometry to resume later, continue editing it now, or discard it before switching tools.</p>
        <div className="mt-5 flex flex-col gap-2">
          <button type="button" onClick={onSuspend} className="w-full rounded-xl bg-[#005931] px-4 py-3 text-sm font-extrabold text-white press">Keep Draft for Later (Suspend)</button>
          <button type="button" onClick={onContinue} className="w-full rounded-xl border border-[#cad5ce] px-4 py-3 text-sm font-extrabold text-[#263b30] press">Continue Editing</button>
          <button type="button" onClick={onDiscard} className="w-full rounded-xl px-4 py-2.5 text-sm font-bold text-red-700 press">Discard Geometry</button>
        </div>
      </div>
    </div>
  );
}
