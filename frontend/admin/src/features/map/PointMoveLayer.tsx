import { memo, useEffect, useMemo, useRef, useState } from "react";
import { Marker, Polyline, Tooltip, useMap } from "react-leaflet";
import L from "leaflet";
import { pointOnCampus, type MapPoint } from "./campusBoundary";
import { ghostPointIcon, movingPointIcon } from "./mapIcons";
import { MAP_DANGER } from "./mapColors";
import {
  distanceInMeters,
  findPointSnap,
  findPreprojectedPointSnap,
  preprojectSnapTargets,
  type PointSnapTarget,
  type ProjectedSnapTarget,
} from "./pointInteractions";

interface PointMoveLayerProps {
  origin: MapPoint;
  position: MapPoint;
  snapTargets: PointSnapTarget[];
  campusBoundary: MapPoint[];
  outsideBoundary: boolean;
  distanceMeters: number;
  snapped: boolean;
  onPositionChange: (point: MapPoint, snapped: boolean) => void;
  onDropRejected: () => void;
  onDraggingChange: (dragging: boolean) => void;
}

export const PointMoveLayer = memo(function PointMoveLayer({
  origin,
  position,
  snapTargets,
  campusBoundary,
  outsideBoundary,
  distanceMeters,
  snapped,
  onPositionChange,
  onDropRejected,
  onDraggingChange,
}: PointMoveLayerProps) {
  const map = useMap();
  const movingMarkerRef = useRef<L.Marker>(null);
  const tetherRef = useRef<L.Polyline>(null);
  const badgeRef = useRef<HTMLSpanElement>(null);
  const projectedTargetsRef = useRef<ProjectedSnapTarget[] | null>(null);
  const lastOutsideRef = useRef(outsideBoundary);
  lastOutsideRef.current = outsideBoundary;

  const badgeText = `Δ ${distanceMeters.toFixed(1)}m${snapped ? " (Snapped)" : ""}`;
  const setBadgeText = (text: string) => {
    const el = badgeRef.current;
    if (!el) return;
    // Mutate the existing TextNode's nodeValue instead of replacing children with
    // textContent so React's fiber reference to the text node stays valid.
    const first = el.firstChild;
    if (first && first.nodeType === Node.TEXT_NODE) {
      first.nodeValue = text;
    } else {
      el.textContent = text;
    }
  };

  const setOutsideClass = (isOutside: boolean) => {
    const element = movingMarkerRef.current?.getElement?.();
    element?.classList.toggle("outside-boundary", isOutside);
    element?.querySelector(".point-moving-marker")?.classList.toggle("outside-boundary", isOutside);
  };

  useEffect(() => {
    const marker = movingMarkerRef.current;
    const applyOutsideBoundary = () => setOutsideClass(outsideBoundary);
    applyOutsideBoundary();
    marker?.on?.("add", applyOutsideBoundary);
    return () => {
      marker?.off?.("add", applyOutsideBoundary);
    };
  }, [outsideBoundary]);
  useEffect(() => {
    setBadgeText(badgeText);
  }, [badgeText]);
  useEffect(() => () => {
    document.body.classList.remove("map-actively-dragging");
  }, []);

  const projectPoint = ([lat, lng]: MapPoint) => {
    const projected = map.latLngToContainerPoint(L.latLng(lat, lng));
    return { x: projected.x, y: projected.y };
  };
  const unprojectPoint = ({ x, y }: { x: number; y: number }): MapPoint => {
    const latLng = map.containerPointToLatLng(L.point(x, y));
    return [latLng.lat, latLng.lng];
  };

  const resolvePosition = (event: L.LeafletEvent) => {
    const candidateLatLng = (event.target as L.Marker).getLatLng();
    const candidate: MapPoint = [candidateLatLng.lat, candidateLatLng.lng];
    const snap = projectedTargetsRef.current
      ? findPreprojectedPointSnap(candidate, projectedTargetsRef.current, projectPoint, unprojectPoint)
      : findPointSnap(candidate, snapTargets, projectPoint, unprojectPoint);
    return { point: snap?.point ?? candidate, snapped: Boolean(snap) };
  };

  const tetherPositions = useMemo<[MapPoint, MapPoint]>(() => [origin, position], [origin, position]);
  const tetherPathOptions = useMemo(() => ({
    className: "point-move-tether",
    color: outsideBoundary ? MAP_DANGER : "#005931",
    dashArray: "6 6",
    weight: 2,
  }), [outsideBoundary]);

  const handlersContextRef = useRef({
    origin,
    position,
    snapTargets,
    campusBoundary,
    outsideBoundary,
    badgeText,
    onPositionChange,
    onDropRejected,
    onDraggingChange,
    projectPoint,
    resolvePosition,
    setOutsideClass,
    setBadgeText,
  });
  handlersContextRef.current = {
    origin,
    position,
    snapTargets,
    campusBoundary,
    outsideBoundary,
    badgeText,
    onPositionChange,
    onDropRejected,
    onDraggingChange,
    projectPoint,
    resolvePosition,
    setOutsideClass,
    setBadgeText,
  };

  const markerEventHandlers = useMemo(() => ({
    dragstart: () => {
      const ctx = handlersContextRef.current;
      document.body.classList.add("map-actively-dragging");
      projectedTargetsRef.current = preprojectSnapTargets(ctx.snapTargets, ctx.projectPoint);
      ctx.onDraggingChange(true);
    },
    drag: (event: L.LeafletEvent) => {
      const ctx = handlersContextRef.current;
      const resolved = ctx.resolvePosition(event);
      const tether = tetherRef.current;
      if (tether && typeof tether.setLatLngs === "function") {
        if (resolved.snapped) {
          (event.target as L.Marker).setLatLng?.(resolved.point);
        }
        tether.setLatLngs([ctx.origin, resolved.point]);
        const isOutside = !pointOnCampus(resolved.point, ctx.campusBoundary);
        if (isOutside !== lastOutsideRef.current) {
          lastOutsideRef.current = isOutside;
          tether.setStyle?.({ color: isOutside ? MAP_DANGER : "#005931" });
          ctx.setOutsideClass(isOutside);
        }
        if (badgeRef.current) {
          const dist = distanceInMeters(ctx.origin, resolved.point);
          ctx.setBadgeText(`Δ ${dist.toFixed(1)}m${resolved.snapped ? " (Snapped)" : ""}`);
        }
      } else {
        ctx.onPositionChange(resolved.point, resolved.snapped);
      }
    },
    dragend: (event: L.LeafletEvent) => {
      const ctx = handlersContextRef.current;
      document.body.classList.remove("map-actively-dragging");
      const resolved = ctx.resolvePosition(event);
      projectedTargetsRef.current = null;
      if (pointOnCampus(resolved.point, ctx.campusBoundary)) {
        ctx.onPositionChange(resolved.point, resolved.snapped);
      } else {
        tetherRef.current?.setLatLngs?.([ctx.origin, ctx.position]);
        movingMarkerRef.current?.setLatLng?.(ctx.position);
        lastOutsideRef.current = ctx.outsideBoundary;
        tetherRef.current?.setStyle?.({ color: ctx.outsideBoundary ? MAP_DANGER : "#005931" });
        ctx.setOutsideClass(ctx.outsideBoundary);
        ctx.setBadgeText(ctx.badgeText);
        ctx.onDropRejected();
      }
      ctx.onDraggingChange(false);
    },
  }), []);

  return (
    <>
      <Marker position={origin} icon={ghostPointIcon} />
      <Polyline
        ref={tetherRef}
        positions={tetherPositions}
        pathOptions={tetherPathOptions}
      >
        <Tooltip permanent direction="center" className="point-move-tether-badge">
          <span ref={badgeRef} data-testid="point-move-tether-badge">
            {badgeText}
          </span>
        </Tooltip>
      </Polyline>
      <Marker
        ref={movingMarkerRef}
        position={position}
        icon={movingPointIcon}
        draggable
        eventHandlers={markerEventHandlers}
      />
    </>
  );
});

interface PointCoordinateInputsProps {
  position: MapPoint;
  onChange: (point: MapPoint) => void;
}

export function PointCoordinateInputs({ position, onChange }: PointCoordinateInputsProps) {
  const [latitudeText, setLatitudeText] = useState(position[0].toFixed(6));
  const [longitudeText, setLongitudeText] = useState(position[1].toFixed(6));
  const [editing, setEditing] = useState<"latitude" | "longitude" | null>(null);

  useEffect(() => {
    if (editing !== "latitude") setLatitudeText(position[0].toFixed(6));
    if (editing !== "longitude") setLongitudeText(position[1].toFixed(6));
  }, [editing, position]);

  const updateLatitude = (value: string) => {
    setLatitudeText(value);
    const latitude = Number(value);
    if (value.trim() && Number.isFinite(latitude) && latitude >= -90 && latitude <= 90) {
      onChange([latitude, position[1]]);
    }
  };
  const updateLongitude = (value: string) => {
    setLongitudeText(value);
    const longitude = Number(value);
    if (value.trim() && Number.isFinite(longitude) && longitude >= -180 && longitude <= 180) {
      onChange([position[0], longitude]);
    }
  };

  return (
    <div className="point-move-coordinate-grid">
      <label>Lat
        <input
          aria-label="Move latitude"
          type="number"
          step="0.000001"
          value={latitudeText}
          onFocus={() => setEditing("latitude")}
          onBlur={() => {
            setEditing(null);
            setLatitudeText(position[0].toFixed(6));
          }}
          onChange={(event) => updateLatitude(event.target.value)}
        />
      </label>
      <label>Lng
        <input
          aria-label="Move longitude"
          type="number"
          step="0.000001"
          value={longitudeText}
          onFocus={() => setEditing("longitude")}
          onBlur={() => {
            setEditing(null);
            setLongitudeText(position[1].toFixed(6));
          }}
          onChange={(event) => updateLongitude(event.target.value)}
        />
      </label>
    </div>
  );
}
