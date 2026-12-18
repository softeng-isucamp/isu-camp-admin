import { memo, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import type { Building, Pathway, RouteNode } from "../../types";

export type NetworkBrowserSelection = { type: "pathway" | "node"; id: string } | null;

type NetworkBrowserProps = {
  pathways: readonly Pathway[];
  nodes: readonly RouteNode[];
  buildings: readonly Building[];
  selected: NetworkBrowserSelection;
  onSelect: (selection: NonNullable<NetworkBrowserSelection>) => void;
  onDismiss: () => void;
  className?: string;
};

const pathwayFilterOptions = {
  status: ["Active", "Closed"],
  type: ["Walkway", "Road"],
  direction: ["Two-way", "One-way"],
  shade: ["Fully Shaded", "Mostly Shaded", "Partial Shade", "Unshaded", "Unknown"],
} as const;
const nodeStatus = (node: RouteNode) => node.status ?? "Active";

const ROW_HEIGHT = 62;
const ROW_GAP = 6;
const ROW_STRIDE = ROW_HEIGHT + ROW_GAP;
const OVERSCAN = 6;
const FALLBACK_WINDOW = 50;

export const NetworkBrowser = memo(function NetworkBrowser({ pathways, nodes, buildings, selected, onSelect, onDismiss, className = "" }: NetworkBrowserProps) {
  const [tab, setTab] = useState<"pathways" | "nodes">("pathways");
  const [query, setQuery] = useState("");
  const [pathStatus, setPathStatus] = useState("all");
  const [pathType, setPathType] = useState("all");
  const [pathDirection, setPathDirection] = useState("all");
  const [pathShade, setPathShade] = useState("all");
  const [nodeStatusFilter, setNodeStatusFilter] = useState("all");
  const [nodeType, setNodeType] = useState("all");
  const [buildingId, setBuildingId] = useState("all");
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);

  useEffect(() => {
    if (selected?.type === "pathway") setTab("pathways");
    if (selected?.type === "node") setTab("nodes");
  }, [selected]);

  useEffect(() => {
    const dismissOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") onDismiss();
    };
    window.addEventListener("keydown", dismissOnEscape);
    return () => window.removeEventListener("keydown", dismissOnEscape);
  }, [onDismiss]);

  useEffect(() => {
    const element = scrollContainerRef.current;
    if (!element) return;
    const updateHeight = () => setViewportHeight(element.clientHeight);
    updateHeight();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(updateHeight);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const nodeById = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);
  const buildingById = useMemo(() => new Map(buildings.map((building) => [building.id, building])), [buildings]);

  const pathwayOptions = useMemo(() => {
    const status = new Set<string>(pathwayFilterOptions.status);
    const type = new Set<string>(pathwayFilterOptions.type);
    const direction = new Set<string>(pathwayFilterOptions.direction);
    const shade = new Set<string>(pathwayFilterOptions.shade);
    for (const pathway of pathways) {
      if (pathway.status) status.add(pathway.status);
      if (pathway.type) type.add(pathway.type);
      if (pathway.direction) direction.add(pathway.direction);
      if (pathway.shade) shade.add(pathway.shade);
    }
    return {
      status: [...status].sort(),
      type: [...type].sort(),
      direction: [...direction].sort(),
      shade: [...shade].sort(),
    };
  }, [pathways]);

  const nodeOptions = useMemo(() => {
    const status = new Set<string>();
    const type = new Set<string>();
    const buildingIds = new Set<string>(["unassociated"]);
    const buildingNames: Record<string, string> = {};
    for (const building of buildings) {
      if (building.id) buildingIds.add(building.id);
      buildingNames[building.id] = `${building.name}${building.code ? ` (${building.code})` : ""}`;
    }
    for (const node of nodes) {
      const resolvedStatus = nodeStatus(node);
      if (resolvedStatus) status.add(resolvedStatus);
      if (node.nodeType) type.add(node.nodeType);
      if (node.associatedPlaceId) {
        buildingIds.add(node.associatedPlaceId);
        if (!buildingById.has(node.associatedPlaceId)) {
          buildingNames[node.associatedPlaceId] = `Building ${node.associatedPlaceId}`;
        }
      }
    }
    return {
      status: [...status].sort(),
      type: [...type].sort(),
      buildingIds: [...buildingIds].sort(),
      buildingNames,
    };
  }, [buildingById, buildings, nodes]);

  const indexedPathways = useMemo(() => pathways.map((pathway) => {
    const sourceName = nodeById.get(pathway.sourceNodeId)?.name;
    const destName = nodeById.get(pathway.destinationNodeId)?.name;
    const endpoints = sourceName && destName ? `${sourceName} ${destName}` : sourceName ?? destName ?? "";
    return {
      pathway,
      haystack: `${pathway.id} ${pathway.name} ${endpoints}`.toLowerCase(),
    };
  }), [nodeById, pathways]);

  const indexedNodes = useMemo(() => nodes.map((node) => {
    const building = node.associatedPlaceId ? buildingById.get(node.associatedPlaceId) : undefined;
    return {
      node,
      status: nodeStatus(node),
      association: node.associatedPlaceId ?? "unassociated",
      buildingLabel: node.associatedPlaceId ? building?.name ?? "Building association" : "No Building association",
      haystack: `${node.id} ${node.name} ${node.nodeType} ${building?.name ?? ""} ${building?.code ?? ""}`.toLowerCase(),
    };
  }), [buildingById, nodes]);

  const deferredQuery = useDeferredValue(query);
  const normalizedQuery = deferredQuery.trim().toLowerCase();

  useEffect(() => {
    setScrollTop(0);
    if (scrollContainerRef.current) scrollContainerRef.current.scrollTop = 0;
  }, [tab, normalizedQuery, pathStatus, pathType, pathDirection, pathShade, nodeStatusFilter, nodeType, buildingId]);

  const filteredPathways = useMemo(() => indexedPathways.filter(({ pathway, haystack }) =>
    (!normalizedQuery || haystack.includes(normalizedQuery))
    && (pathStatus === "all" || pathway.status === pathStatus)
    && (pathType === "all" || pathway.type === pathType)
    && (pathDirection === "all" || pathway.direction === pathDirection)
    && (pathShade === "all" || pathway.shade === pathShade)
  ), [indexedPathways, normalizedQuery, pathDirection, pathShade, pathStatus, pathType]);

  const filteredNodes = useMemo(() => indexedNodes.filter(({ node, status, association, haystack }) =>
    (!normalizedQuery || haystack.includes(normalizedQuery))
    && (nodeStatusFilter === "all" || status === nodeStatusFilter)
    && (nodeType === "all" || node.nodeType === nodeType)
    && (buildingId === "all" || association === buildingId)
  ), [buildingId, indexedNodes, nodeStatusFilter, nodeType, normalizedQuery]);

  const totalCount = tab === "pathways" ? filteredPathways.length : filteredNodes.length;
  const startIndex = viewportHeight > 0
    ? Math.min(totalCount, Math.max(0, Math.floor(scrollTop / ROW_STRIDE) - OVERSCAN))
    : 0;
  const endIndex = viewportHeight > 0
    ? Math.min(totalCount, Math.ceil((scrollTop + viewportHeight) / ROW_STRIDE) + OVERSCAN)
    : Math.min(totalCount, FALLBACK_WINDOW);
  const topSpacer = startIndex * ROW_STRIDE;
  const bottomSpacer = Math.max(0, totalCount - endIndex) * ROW_STRIDE;
  const visiblePathways = tab === "pathways" ? filteredPathways.slice(startIndex, endIndex) : [];
  const visibleNodes = tab === "nodes" ? filteredNodes.slice(startIndex, endIndex) : [];

  return <aside className={`map-glass-panel absolute bottom-4 left-4 top-4 z-[1000] flex w-[min(22rem,calc(100%-2rem))] flex-col overflow-hidden rounded-[22px] ${className}`} aria-label="Walking Network browser">
    <div className="flex items-start justify-between border-b border-[#dbe6df] px-4 pb-3 pt-4">
      <div><p className="text-[10px] font-extrabold tracking-[0.14em] text-[#426257]">WALKING NETWORK</p><h2 className="text-sm font-extrabold text-[#191c1d]">Browse walking network</h2></div>
      <button type="button" onClick={onDismiss} aria-label="Dismiss Walking Network browser" className="rounded-lg px-2 py-1 text-lg leading-none text-[#365047] outline-none hover:bg-[#edf3ef] focus-visible:ring-2 focus-visible:ring-[#005931] press">×</button>
    </div>
    <div role="tablist" aria-label="Walking Network entities" className="m-3 grid grid-cols-2 rounded-xl bg-[#edf3ef] p-1">
      <button type="button" role="tab" aria-selected={tab === "pathways"} onClick={() => setTab("pathways")} className={`rounded-lg px-2 py-2 text-xs font-bold outline-none focus-visible:ring-2 focus-visible:ring-[#005931] ${tab === "pathways" ? "bg-white text-[#005931] shadow-sm" : "text-[#52655c]"}`}>Pathways</button>
      <button type="button" role="tab" aria-selected={tab === "nodes"} onClick={() => setTab("nodes")} className={`rounded-lg px-2 py-2 text-xs font-bold outline-none focus-visible:ring-2 focus-visible:ring-[#005931] ${tab === "nodes" ? "bg-white text-[#005931] shadow-sm" : "text-[#52655c]"}`}>Route Nodes</button>
    </div>
    <div className="space-y-2 border-b border-[#dbe6df] px-3 pb-3">
      <label className="sr-only" htmlFor="network-browser-search">Search {tab === "pathways" ? "Pathways" : "Route Nodes"}</label>
      <input id="network-browser-search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={tab === "pathways" ? "Search Pathways" : "Search Route Nodes"} className="w-full rounded-xl border border-[#cbd9d1] bg-white/90 px-3 py-2 text-xs outline-none focus:ring-2 focus:ring-[#005931]" />
      {tab === "pathways" ? <div className="grid grid-cols-2 gap-2">
        <Filter label="Status" value={pathStatus} onChange={setPathStatus} values={pathwayOptions.status} />
        <Filter label="Type" value={pathType} onChange={setPathType} values={pathwayOptions.type} />
        <Filter label="Direction" value={pathDirection} onChange={setPathDirection} values={pathwayOptions.direction} />
        <Filter label="Shade" value={pathShade} onChange={setPathShade} values={pathwayOptions.shade} />
      </div> : <div className="grid grid-cols-2 gap-2">
        <Filter label="Filter Route Nodes by lifecycle status" value={nodeStatusFilter} onChange={setNodeStatusFilter} values={nodeOptions.status} />
        <Filter label="Filter Route Nodes by type" value={nodeType} onChange={setNodeType} values={nodeOptions.type} />
        <Filter label="Filter Route Nodes by Building" value={buildingId} onChange={setBuildingId} values={nodeOptions.buildingIds} names={nodeOptions.buildingNames} />
      </div>}
    </div>
    <div className="px-3 pb-2 pt-3">
      <p role="status" aria-label={`${tab === "pathways" ? "Pathway" : "Route Node"} results`} className="text-[11px] font-bold text-[#52655c]">{tab === "pathways" ? `${filteredPathways.length} Pathway${filteredPathways.length === 1 ? "" : "s"}` : `${filteredNodes.length} Route Node${filteredNodes.length === 1 ? "" : "s"}`}</p>
    </div>
    <div ref={scrollContainerRef} onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)} className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
      <div className="flex flex-col gap-1.5" style={topSpacer || bottomSpacer ? { paddingTop: topSpacer, paddingBottom: bottomSpacer } : undefined}>
        {tab === "pathways" ? visiblePathways.map(({ pathway }) => <button key={pathway.id} type="button" aria-pressed={selected?.type === "pathway" && selected.id === pathway.id} onClick={() => onSelect({ type: "pathway", id: pathway.id })} className="flex h-[62px] w-full flex-col justify-center overflow-hidden rounded-xl border border-transparent bg-white/75 p-3 text-left outline-none hover:border-[#9fc7b1] hover:bg-white focus-visible:ring-2 focus-visible:ring-[#005931] aria-pressed:border-[#005931] aria-pressed:bg-[#e7f3eb]"><strong className="block truncate text-xs text-[#191c1d]">{pathway.name}</strong><span className="mt-1 block truncate text-[11px] text-[#52655c]">{pathway.status} · {pathway.type} · {pathway.direction} · {pathway.shade}</span></button>) : visibleNodes.map(({ node, status, buildingLabel }) => <button key={node.id} type="button" aria-pressed={selected?.type === "node" && selected.id === node.id} onClick={() => onSelect({ type: "node", id: node.id })} className="flex h-[62px] w-full flex-col justify-center overflow-hidden rounded-xl border border-transparent bg-white/75 p-3 text-left outline-none hover:border-[#9fc7b1] hover:bg-white focus-visible:ring-2 focus-visible:ring-[#005931] aria-pressed:border-[#005931] aria-pressed:bg-[#e7f3eb]"><strong className="block truncate text-xs text-[#191c1d]">{node.name}</strong><span className="mt-1 block truncate text-[11px] text-[#52655c]">{status} · {node.nodeType} · {buildingLabel}</span></button>)}
      </div>
    </div>
  </aside>;
});

function Filter({ label, value, onChange, values, names = {} }: { label: string; value: string; onChange: (value: string) => void; values: readonly string[]; names?: Record<string, string> }) {
  return <label className="grid min-w-0 gap-1 text-[10px] font-bold text-[#52655c]">{label}<select aria-label={label} value={value} onChange={(event) => onChange(event.target.value)} className="w-full rounded-lg border border-[#cbd9d1] bg-white px-2 py-1.5 text-[11px] font-normal text-[#191c1d] outline-none focus:ring-2 focus:ring-[#005931]"><option value="all">All</option>{values.map((item) => <option key={item} value={item}>{names[item] ?? item}</option>)}</select></label>;
}
