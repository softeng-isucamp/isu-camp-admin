import { memo, useCallback, useMemo, useRef } from "react";
import { backendLocationType } from "../../../lib/locationPolicy";
import { Marker, Popup, Tooltip } from "react-leaflet";
import type { Location } from "../../../types";
import { pointOnCampus, type MapPoint } from "../campusBoundary";
import { createLocationPinIcon } from "../mapIcons";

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
  const position = useMemo<[number, number]>(() => [loc.lat, loc.lng], [loc.lat, loc.lng]);
  const onCampus = useMemo(() => pointOnCampus(position, campusBoundary), [position, campusBoundary]);
  const eventHandlers = useMemo(() => ({
    click: () => onSelectLocation(loc, position),
  }), [loc, onSelectLocation, position]);

  return (
    <Marker
      position={position}
      icon={createLocationPinIcon(isSelected)}
      eventHandlers={eventHandlers}
    >
      {!isOverviewZoom && <Tooltip direction="top" offset={[0, -28]} className="map-label">
        <div className="font-bold text-xs">{loc.name}</div>
        <div className="text-[10px] text-gray-500 font-normal">{backendLocationType(loc)} · {loc.code}</div>
        {!onCampus && (
          <div className="text-[10px] text-red-600 font-semibold mt-0.5">Outside campus boundary</div>
        )}
      </Tooltip>}
      <Popup>
        <strong>{loc.name}</strong>
        <br />
        <small>{backendLocationType(loc)} · {loc.code}</small>
      </Popup>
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
