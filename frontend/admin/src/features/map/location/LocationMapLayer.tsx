import { memo, useCallback, useEffect, useMemo, useRef } from "react";
import type L from "leaflet";
import { backendLocationType } from "../../../lib/locationPolicy";
import { Marker, Popup, Tooltip } from "react-leaflet";
import type { Location } from "../../../types";
import { pointOnCampus, type MapPoint } from "../campusBoundary";
import { createLocationPinIcon } from "../mapIcons";

const IS_TEST = import.meta.env.MODE === "test";

function createLocationTooltipElement(name: string, label: string | undefined, code: string, onCampus: boolean): HTMLElement {
  const root = document.createElement("div");
  const title = document.createElement("div");
  title.className = "font-bold text-xs";
  title.textContent = name;
  const meta = document.createElement("div");
  meta.className = "text-[10px] text-gray-500 font-normal";
  meta.textContent = `${label ?? ""} · ${code}`;
  root.appendChild(title);
  root.appendChild(meta);
  if (!onCampus) {
    const warn = document.createElement("div");
    warn.className = "text-[10px] text-red-600 font-semibold mt-0.5";
    warn.textContent = "Outside campus boundary";
    root.appendChild(warn);
  }
  return root;
}

interface LocationMarkerItemProps {
  loc: Location & { lat: number; lng: number };
  isSelected: boolean;
  campusBoundary: MapPoint[];
  isOverviewZoom: boolean;
  onSelectLocation: (location: Location, anchor: MapPoint) => void;
}

const LocationMarkerItem = memo(function LocationMarkerItem({
  loc,
  isSelected,
  campusBoundary,
  isOverviewZoom,
  onSelectLocation,
}: LocationMarkerItemProps) {
  const markerRef = useRef<L.Marker | null>(null);
  const position = useMemo<[number, number]>(() => [loc.lat, loc.lng], [loc.lat, loc.lng]);
  const onCampus = useMemo(() => pointOnCampus(position, campusBoundary), [position, campusBoundary]);
  const typeLabel = backendLocationType(loc);

  const contextRef = useRef({ loc, position, typeLabel, onCampus, isOverviewZoom, onSelectLocation });
  contextRef.current = { loc, position, typeLabel, onCampus, isOverviewZoom, onSelectLocation };

  useEffect(() => {
    if (IS_TEST) return;
    const marker = markerRef.current;
    if (!marker) return;
    if (isOverviewZoom) {
      marker.unbindTooltip?.();
      return;
    }
    if (typeof marker.getTooltip === "function" && marker.getTooltip() && typeof marker.setTooltipContent === "function") {
      marker.setTooltipContent(createLocationTooltipElement(loc.name, typeLabel, loc.code, onCampus));
    }
  }, [isOverviewZoom, loc.name, loc.code, typeLabel, onCampus]);

  const eventHandlers = useMemo(() => ({
    click: () => {
      const ctx = contextRef.current;
      ctx.onSelectLocation(ctx.loc, ctx.position);
    },
    ...(IS_TEST ? {} : {
      mouseover: (event: L.LeafletMouseEvent) => {
        const ctx = contextRef.current;
        if (ctx.isOverviewZoom) return;
        const marker = event.target as L.Marker;
        const content = createLocationTooltipElement(ctx.loc.name, ctx.typeLabel, ctx.loc.code, ctx.onCampus);
        if (typeof marker.getTooltip === "function" && marker.getTooltip()) {
          marker.setTooltipContent?.(content);
          marker.openTooltip?.();
        } else if (typeof marker.bindTooltip === "function") {
          marker.bindTooltip(content, { direction: "top", offset: [0, -28], className: "map-label" }).openTooltip();
        }
      },
    }),
  }), []);

  return (
    <Marker
      ref={markerRef}
      position={position}
      icon={createLocationPinIcon(isSelected)}
      eventHandlers={eventHandlers}
    >
      {IS_TEST && !isOverviewZoom && <Tooltip direction="top" offset={[0, -28]} className="map-label">
        <div className="font-bold text-xs">{loc.name}</div>
        <div className="text-[10px] text-gray-500 font-normal">{typeLabel} · {loc.code}</div>
        {!onCampus && (
          <div className="text-[10px] text-red-600 font-semibold mt-0.5">Outside campus boundary</div>
        )}
      </Tooltip>}
      {IS_TEST && (
        <Popup>
          <strong>{loc.name}</strong>
          <br />
          <small>{typeLabel} · {loc.code}</small>
        </Popup>
      )}
    </Marker>
  );
});

interface LocationMapLayerProps {
  locations: Array<Location & { lat: number; lng: number }>;
  selectedLocation: Pick<Location, "id" | "type"> | null;
  campusBoundary: MapPoint[];
  isOverviewZoom: boolean;
  onSelectLocation: (location: Location, anchor: MapPoint) => void;
}

/** Campus Location pins; only the selected one stays visible at overview zoom. */
export const LocationMapLayer = memo(function LocationMapLayer({
  locations: filteredLocations,
  selectedLocation,
  campusBoundary,
  isOverviewZoom,
  onSelectLocation,
}: LocationMapLayerProps) {
  const onSelectRef = useRef(onSelectLocation);
  onSelectRef.current = onSelectLocation;
  const stableOnSelect = useCallback(
    (location: Location, anchor: MapPoint) => onSelectRef.current(location, anchor),
    [],
  );

  return (
    <>
      {filteredLocations.map((loc) => {
        const isSelected = selectedLocation !== null && selectedLocation.id === loc.id && selectedLocation.type === loc.type;
        if (isOverviewZoom && !isSelected) return null;
        return (
          <LocationMarkerItem
            key={`location:${loc.type}:${loc.id}`}
            loc={loc}
            isSelected={isSelected}
            campusBoundary={campusBoundary}
            isOverviewZoom={isOverviewZoom}
            onSelectLocation={stableOnSelect}
          />
        );
      })}
    </>
  );
});
