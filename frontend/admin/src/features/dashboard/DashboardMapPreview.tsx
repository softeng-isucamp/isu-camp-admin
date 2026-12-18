import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { MapContainer, Polygon, Polyline, TileLayer, ZoomControl } from "react-leaflet";
import { Spinner } from "../../components/UI";
import { campusCenter } from "../../lib/campusCenter";
import { services } from "../../services/api";
import type { Building, Pathway, RouteNode } from "../../types";
import "leaflet/dist/leaflet.css";

type DashboardMapData = {
  buildings: Building[];
  pathways: Pathway[];
  nodes: RouteNode[];
};

const mapBounds: [[number, number], [number, number]] = [
  [16.712, 121.679],
  [16.732, 121.704],
];

const SUPPORTS_CANVAS =
  import.meta.env.MODE !== "test" &&
  typeof document !== "undefined" &&
  (() => {
    try {
      return Boolean(document.createElement("canvas").getContext?.("2d"));
    } catch {
      return false;
    }
  })();

const BUILDING_PATH_OPTIONS = {
  color: "#278b70",
  fillColor: "#8fd1bd",
  fillOpacity: 0.42,
  weight: 1.5,
} as const;

const PATHWAY_PATH_OPTIONS = {
  color: "#005931",
  weight: 3,
  opacity: 0.8,
} as const;

async function loadDashboardMap(): Promise<DashboardMapData> {
  const [buildings, pathways, nodes] = await Promise.all([
    services.map.buildings(),
    services.map.pathways(),
    services.map.nodes(),
  ]);
  return { buildings, pathways, nodes };
}

export function DashboardMapPreview() {
  const queryClient = useQueryClient();
  const [basemap, setBasemap] = useState<"map" | "satellite">("satellite");
  const { data, error, isLoading } = useQuery({
    queryKey: ["dashboard-map-preview"],
    queryFn: loadDashboardMap,
    staleTime: 30_000,
    initialData: () => {
      const cachedMap = queryClient.getQueryData<DashboardMapData>(["map"]);
      return cachedMap ? { buildings: cachedMap.buildings, pathways: cachedMap.pathways, nodes: cachedMap.nodes } : undefined;
    },
    initialDataUpdatedAt: () => queryClient.getQueryState(["map"])?.dataUpdatedAt,
  });

  const validBuildings = useMemo(
    () => (data ? data.buildings.filter((building) => building.points.length >= 3) : []),
    [data],
  );

  const pathwaySegments = useMemo(() => {
    if (!data) return [];
    const nodesById = new Map<string, RouteNode>();
    for (const node of data.nodes) nodesById.set(node.id, node);
    const segments: Array<{ id: string; positions: [number, number][] }> = [];
    for (const pathway of data.pathways) {
      const source = nodesById.get(pathway.sourceNodeId);
      const destination = nodesById.get(pathway.destinationNodeId);
      if (!source || !destination) continue;
      segments.push({
        id: pathway.id,
        positions: [
          [source.lat, source.lng],
          ...pathway.pathPoints,
          [destination.lat, destination.lng],
        ],
      });
    }
    return segments;
  }, [data]);

  return (
    <div className="map-preview dashboard-map-preview">
      {isLoading ? (
        <div className="dashboard-map-state" role="status"><Spinner size={18} /> Loading campus map…</div>
      ) : error || !data ? (
        <div className="dashboard-map-state" role="status">Campus map preview is unavailable.</div>
      ) : (
        <MapContainer
          center={campusCenter}
          zoom={16}
          minZoom={15}
          maxZoom={19}
          maxBounds={mapBounds}
          maxBoundsViscosity={0.7}
          scrollWheelZoom={false}
          zoomControl={false}
          preferCanvas={SUPPORTS_CANVAS}
          className="dashboard-leaflet-map"
        >
          {basemap === "satellite" ? (
            <TileLayer
              key="satellite"
              attribution="© Esri"
              maxNativeZoom={18}
              maxZoom={19}
              url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
            />
          ) : (
            <TileLayer
              key="map"
              attribution="© OpenStreetMap contributors"
              maxNativeZoom={19}
              maxZoom={19}
              url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
            />
          )}
          <ZoomControl position="topright" />
          {validBuildings.map((building) => (
            <Polygon
              key={building.id}
              positions={building.points}
              pathOptions={BUILDING_PATH_OPTIONS}
            />
          ))}
          {pathwaySegments.map((segment) => (
            <Polyline
              key={segment.id}
              positions={segment.positions}
              pathOptions={PATHWAY_PATH_OPTIONS}
            />
          ))}
        </MapContainer>
      )}
      <div className="dashboard-basemap-toggle" role="group" aria-label="Basemap">
        <button type="button" className={basemap === "map" ? "active" : ""} aria-pressed={basemap === "map"} onClick={() => setBasemap("map")}>Map</button>
        <button type="button" className={basemap === "satellite" ? "active" : ""} aria-pressed={basemap === "satellite"} onClick={() => setBasemap("satellite")}>Satellite</button>
      </div>
      <div className="legend">
        <b>MAP LAYERS</b>
        <span><i className="dot green" />Buildings</span>
        <span><i className="dot blue" />Indoor Locations</span>
        <span><i className="dot orange" />Walking Network</span>
      </div>
    </div>
  );
}
