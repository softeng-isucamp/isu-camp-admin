import { memo, useCallback, useMemo, useRef } from "react";
import { Marker, Tooltip } from "react-leaflet";
import type { Building, Location } from "../../../types";
import type { MapPoint } from "../campusBoundary";
import { createIndoorLocationIcon } from "../mapIcons";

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
  placementLocationId: string | null;
  placementPosition: MapPoint | null;
  visibleLocations: Location[];
  contentLocations: Location[];
  buildings: Building[];
  selectedLocation: Pick<Location, "id" | "type"> | null;
  onSelectLocation: (location: Location) => void;
}

/** Indoor Location markers, plus the preview marker for the Location being positioned. */
export const IndoorLocationMapLayers = memo(function IndoorLocationMapLayers({
  placementLocationId,
  placementPosition,
  visibleLocations: visibleIndoorLocations,
  contentLocations: buildingContentLocations,
  buildings: currentBuildings,
  selectedLocation,
  onSelectLocation,
}: IndoorLocationMapLayersProps) {
  const onSelectRef = useRef(onSelectLocation);
  onSelectRef.current = onSelectLocation;
  const stableOnSelect = useCallback((location: Location) => onSelectRef.current(location), []);

  const { buildingById, buildingByName } = useMemo(() => {
    const byId = new Map<string, Building>();
    const byName = new Map<string, Building>();
    for (let i = 0; i < currentBuildings.length; i += 1) {
      const building = currentBuildings[i];
      if (!byId.has(building.id)) byId.set(building.id, building);
      if (building.name && !byName.has(building.name)) byName.set(building.name, building);
    }
    return { buildingById: byId, buildingByName: byName };
  }, [currentBuildings]);

  const previewLocation = useMemo(() => {
    if (!placementLocationId || !placementPosition) return null;
    for (let i = 0; i < buildingContentLocations.length; i += 1) {
      const item = buildingContentLocations[i];
      if (item.id === placementLocationId) return item;
    }
    return null;
  }, [placementLocationId, placementPosition, buildingContentLocations]);

  return (
    <>
      {visibleIndoorLocations.map((location) => {
        if (placementLocationId === location.id) return null;
        const isSelected = selectedLocation !== null && selectedLocation.id === location.id && selectedLocation.type === location.type;
        const building = (location.parentId != null ? buildingById.get(location.parentId) : undefined)
          ?? (location.building != null ? buildingByName.get(location.building) : undefined);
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

      {previewLocation && placementPosition && (
        <Marker
          key={`indoor-placement-preview:${previewLocation.type}:${previewLocation.id}`}
          position={placementPosition}
          icon={createIndoorLocationIcon(previewLocation.type, true)}
        />
      )}
    </>
  );
});
