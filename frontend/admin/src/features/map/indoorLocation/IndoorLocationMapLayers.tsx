import { memo, useCallback, useMemo, useRef } from "react";
import { Marker, Tooltip } from "react-leaflet";
import type { Building, Location } from "../../../types";
import { createIndoorLocationIcon } from "../mapIcons";
import { belongsToBuilding } from "./indoorLocations";
import type { useIndoorLocationPlacement } from "./useIndoorLocationPlacement";

interface IndoorLocationMarkerItemProps {
  location: Location;
  buildingName: string | undefined;
  isSelected: boolean;
  onSelectLocation: (location: Location) => void;
}

const IndoorLocationMarkerItem = memo(function IndoorLocationMarkerItem({
  location,
  buildingName,
  isSelected,
  onSelectLocation,
}: IndoorLocationMarkerItemProps) {
  const position = useMemo<[number, number]>(() => [location.lat!, location.lng!], [location.lat, location.lng]);
  const eventHandlers = useMemo(() => ({
    click: () => onSelectLocation(location),
  }), [location, onSelectLocation]);

  return (
    <Marker
      position={position}
      icon={createIndoorLocationIcon(location.type, isSelected)}
      eventHandlers={eventHandlers}
    >
      <Tooltip direction="top" offset={[0, -12]} className="map-label">
        <div className="font-bold text-xs">{location.name}</div>
        <div className="text-[10px] text-gray-500 font-normal">{buildingName ?? location.building} · {location.type}</div>
      </Tooltip>
    </Marker>
  );
});

interface IndoorLocationMapLayersProps {
  indoor: ReturnType<typeof useIndoorLocationPlacement>;
  visibleLocations: Location[];
  contentLocations: Location[];
  buildings: Building[];
  selectedLocation: Pick<Location, "id" | "type"> | null;
  onSelectLocation: (location: Location) => void;
}

/** Indoor Location markers, plus the preview marker for the Location being positioned. */
export const IndoorLocationMapLayers = memo(function IndoorLocationMapLayers({
  indoor,
  visibleLocations: visibleIndoorLocations,
  contentLocations: buildingContentLocations,
  buildings: currentBuildings,
  selectedLocation,
  onSelectLocation,
}: IndoorLocationMapLayersProps) {
  const indoorPlacement = indoor.placement;
  const onSelectRef = useRef(onSelectLocation);
  onSelectRef.current = onSelectLocation;
  const stableOnSelect = useCallback((location: Location) => onSelectRef.current(location), []);

  return (
    <>
      {visibleIndoorLocations.map((location) => {
        if (indoorPlacement?.locationId === location.id) return null;
        const isSelected = selectedLocation !== null && selectedLocation.id === location.id && selectedLocation.type === location.type;
        const building = currentBuildings.find((item) => belongsToBuilding(location, item));
        return (
          <IndoorLocationMarkerItem
            key={`indoor-location:${location.type}:${location.id}`}
            location={location}
            buildingName={building?.name}
            isSelected={isSelected}
            onSelectLocation={stableOnSelect}
          />
        );
      })}

      {indoorPlacement?.position && (() => {
        const location = buildingContentLocations.find((item) => item.id === indoorPlacement.locationId);
        return location ? <Marker
          key={`indoor-placement-preview:${location.type}:${location.id}`}
          position={indoorPlacement.position}
          icon={createIndoorLocationIcon(location.type, true)}
        /> : null;
      })()}
    </>
  );
});
