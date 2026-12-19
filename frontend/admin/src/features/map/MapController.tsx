import { useEffect, useMemo, useRef } from "react";
import { useMap, useMapEvents } from "react-leaflet";
import type L from "leaflet";

interface MapControllerProps {
  onMapClick: (latlng: [number, number]) => void;
  flyTarget: [number, number] | null;
  frameBounds: [[number, number], [number, number]] | null;
  navigationBounds: [[number, number], [number, number]];
  onViewportChange?: (bounds: L.LatLngBounds | null, zoom: number) => void;
  flyTargetZoom?: number;
}

export function MapController({
  onMapClick,
  flyTarget,
  frameBounds,
  navigationBounds,
  onViewportChange,
  flyTargetZoom = 19,
}: MapControllerProps) {
  const map = useMap();
  const onMapClickRef = useRef(onMapClick);
  onMapClickRef.current = onMapClick;
  const onViewportChangeRef = useRef(onViewportChange);
  onViewportChangeRef.current = onViewportChange;
  const lastViewportKeyRef = useRef<string | null>(null);
  const initialFitDoneRef = useRef(false);

  const emitViewportChange = useMemo(() => () => {
    if (typeof map.getBounds !== "function" || typeof map.getZoom !== "function") return;
    const bounds = map.getBounds();
    const zoom = map.getZoom();
    const key = bounds && typeof bounds.getSouth === "function"
      ? `${bounds.getSouth()},${bounds.getNorth()},${bounds.getWest()},${bounds.getEast()},${zoom}`
      : `null,${zoom}`;
    if (key === lastViewportKeyRef.current) return;
    lastViewportKeyRef.current = key;
    onViewportChangeRef.current?.(bounds, zoom);
  }, [map]);

  const mapEvents = useMemo(() => ({
    click: (e: L.LeafletMouseEvent) => {
      onMapClickRef.current([e.latlng.lat, e.latlng.lng]);
    },
    moveend: emitViewportChange,
    zoomend: emitViewportChange,
  }), [emitViewportChange]);

  useMapEvents(mapEvents);

  useEffect(() => {
    emitViewportChange();
  }, [emitViewportChange]);

  useEffect(() => {
    if (flyTarget) {
      map.flyTo(flyTarget, flyTargetZoom, { duration: 0.8 });
    }
  }, [flyTarget, flyTargetZoom, map]);

  useEffect(() => {
    if (frameBounds && typeof map.fitBounds === "function") {
      map.fitBounds(frameBounds, { padding: [48, 48], maxZoom: 19 });
    }
  }, [frameBounds, map]);

  useEffect(() => {
    if (typeof map.getBoundsZoom !== "function" || typeof map.setMinZoom !== "function") return;
    const minimumZoom = map.getBoundsZoom(navigationBounds, false);
    map.setMinZoom(minimumZoom);
    if (!initialFitDoneRef.current && map.getZoom() < minimumZoom && typeof map.fitBounds === "function") {
      initialFitDoneRef.current = true;
      map.fitBounds(navigationBounds, { animate: false });
    }
  }, [map, navigationBounds]);

  return null;
}
