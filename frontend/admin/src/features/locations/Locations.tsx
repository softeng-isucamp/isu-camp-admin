import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "react-router-dom";
import { API_MODE, services, setMockFailure } from "../../services/api";
import { fetchLocationDirectory, LOCATION_DIRECTORY_QUERY_KEY } from "../../services/locationDirectory";
import { errorMessage } from "../../services/errors";
import {
  Badge,
  Button,
  Card,
  Empty,
  Field,
  LoadingState,
  Pagination,
  ProgressBar,
  SelectField,
  Spinner,
} from "../../components/UI";
import { FeedbackStack, useFeedback } from "../../components/Feedback";
import { PasswordConfirmationField, usePasswordConfirmation } from "../auth/PasswordConfirmation";
import { PLACE_CLASSIFICATIONS } from "../../types";
import type { Location, LocationDraft, LocationPhotoDraft, LocationType } from "../../types";
import { locations as initialLocations } from "../../services/mockData";
import { PageIcon } from "../../components/PageIcon";
import { backendLocationType, blockedReclassifications, indoorLocationsOf, floorLevelsInPhysicalOrder, floorNameRank, indoorLocationTypes, isBlockedReclassification, isLocationContainer, isPlace, isUnclassifiedPlace, locationIdentityKey, locationPolicy, locationTypeOptionLabel, normalizeLocationKey, placeClassificationOf, placeClassificationOptions, reclassificationBlockedMessage, standardFloorLevels, withLocationTypeOption, type BackendLocationType } from "../../lib/locationPolicy";
import { LocationCoordinatesFields, LocationDetailsFields } from "./LocationDetailsModal";
import { LocationTypeIcon } from "./LocationTypeIcon";
import { LocationPhotoUpload } from "./LocationPhotoUpload";
import { FilterCombobox } from "../../components/FilterCombobox";
import { RowActionMenu } from "../../components/RowActionMenu";
import { ParentBuildingField } from "./ParentBuildingField";
import { usePermissions } from "../auth/usePermissions";
import { useDebouncedValue } from "../../lib/useDebouncedValue";

/** The locationKey deep link; old bookmarks use "Building:12" or "Facility:12". */
const keyParam = (params: URLSearchParams) => {
  const key = params.get("locationKey");
  return key === null ? null : normalizeLocationKey(key);
};

/**
 * The Analytics hand-off, in three forms; `why` names the reason in the filter chip.
 * - `keys=Place:12,Room:5` (comma-separated typed identity keys, as `locationIdentityKey` spells them) narrows to exactly those records. Legacy "Building:12" / "Facility:12" read as "Place:12". Wins over `ids`.
 * - `ids=12,13` (Place IDs) narrows to those Places only.
 * - `scope=places` shows every Place and no indoor Location.
 */
const analyticsParam = (params: URLSearchParams): { ids: Set<string> | null; keys: Set<string> | null; label: string } | null => {
  const keys = params.get("keys");
  if (keys) {
    const entries = keys.split(",").map((entry) => entry.trim()).filter(Boolean).map(normalizeLocationKey);
    return { ids: null, keys: new Set(entries), label: params.get("why") ?? "From Analytics" };
  }
  const ids = params.get("ids");
  if (ids) return { ids: new Set(ids.split(",").filter(Boolean)), keys: null, label: params.get("why") ?? "From Analytics" };
  // Every Place and no indoor Location: the Analytics "Places" slice spans every classification.
  if (params.get("scope") === "places") return { ids: null, keys: null, label: params.get("why") ?? "Places only" };
  return null;
};
/** A `keys` filter matches typed identities exactly. Otherwise Analytics `ids` links only name Places, and Place and indoor Location IDs can collide, so only Places match. */
const matchesAnalytics = (filter: ReturnType<typeof analyticsParam>, item: Location) => {
  if (!filter) return true;
  if (filter.keys) return filter.keys.has(locationIdentityKey(item));
  return isPlace(item) && (!filter.ids || filter.ids.has(item.id));
};
const ANALYTICS_PARAMS = ["keys", "ids", "why", "scope"];
/** The chip names the reason and, for a keys or ids narrowing, how many records it names. */
const analyticsChipLabel = (filter: NonNullable<ReturnType<typeof analyticsParam>>) => {
  const named = filter.keys ?? filter.ids;
  return named ? `${filter.label} (${named.size})` : filter.label;
};
/** A TYPE filter value requested by link, accepted only when it is a real option. */
const typeParam = (params: URLSearchParams) => {
  const requested = params.get("type");
  return requested && typeFilterOptions.some((option) => option.id === requested) ? requested : "All Types";
};

/** Prefix of a FLOOR filter value that stands for a floor name across all Buildings, so it never collides with a floor record ID. */
const floorNameValuePrefix = "floor-name:";

// The TYPE filter's option IDs are the names the backend filters on.
const typeFilterOptions = [
  ...PLACE_CLASSIFICATIONS.map((value) => ({ id: value, name: locationTypeOptionLabel(value), group: "Places" })),
  ...indoorLocationTypes.map((value) => ({ id: value, name: value, group: "Locations" })),
];
const statusFilterOptions = ["Active", "Inactive"].map((value) => ({ id: value, name: value }));

/** Distinct floor names in storey order: the standard levels first, other names alphabetically, Unspecified Floor last. */
function floorNamesInOrder(names: string[]): string[] {
  return [...new Set(names)].sort((a, b) => floorNameRank(a) - floorNameRank(b) || a.localeCompare(b));
}

type FamilyRow = { item: Location; level: number; hasChildren: boolean; isLast: boolean; isCollapsed: boolean; childSummary?: string };
const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

const blankLocation = (): LocationDraft => ({
  name: "",
  code: `LOC-${Date.now().toString().slice(-4)}`,
  type: "Laboratory",
  parentId: null,
  building: undefined,
  floor: undefined,
  function: "Academic and laboratory activities",
  keywords: "",
  status: "Active",
  lat: null,
  lng: null,
  positioned: false,
});

type LocationsRouteState = {
  indoorLocationParent?: Location;
};

export function Locations() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const routeLocation = useLocation();
  const { can } = usePermissions();
  const canAdd = can("add");
  const canEdit = can("edit");
  const canDelete = can("delete");
  const canRef = useRef(can);
  canRef.current = can;

  useEffect(() => {
    const failure = new URLSearchParams(window.location.search).get(
      "mockFailure",
    );
    if (failure === "locationSave" || failure === "locationRemove") {
      setMockFailure(failure, true);
      return () => setMockFailure(failure, false);
    }
    return undefined;
  }, []);

  const [query, setQuery] = useState(() => new URLSearchParams(routeLocation.search).get("q") ?? "");
  const [targetKey, setTargetKey] = useState<string | null>(() => keyParam(new URLSearchParams(routeLocation.search)));
  const [analyticsFilter, setAnalyticsFilter] = useState(() => analyticsParam(new URLSearchParams(routeLocation.search)));
  const [type, setType] = useState(() => typeParam(new URLSearchParams(routeLocation.search)));
  const previousSearch = useRef(routeLocation.search);
  useEffect(() => {
    const params = new URLSearchParams(routeLocation.search);
    const hadType = new URLSearchParams(previousSearch.current).has("type");
    previousSearch.current = routeLocation.search;
    const q = params.get("q");
    setQuery(q ?? "");
    setTargetKey(keyParam(params));
    setAnalyticsFilter(analyticsParam(params));
    // A link that sets or drops ?type= decides the TYPE filter; any other URL change keeps the admin's choice.
    if (params.has("type") || hadType) setType(typeParam(params));
  }, [routeLocation.search]);
  /** Clears the Analytics filter from the URL too, so a reload does not bring it back. */
  const clearAnalyticsFilter = () => {
    setAnalyticsFilter(null);
    const params = new URLSearchParams(routeLocation.search);
    if (!ANALYTICS_PARAMS.some((name) => params.has(name))) return;
    ANALYTICS_PARAMS.forEach((name) => params.delete(name));
    const search = params.toString();
    navigate({ pathname: routeLocation.pathname, search: search ? `?${search}` : "" }, { replace: true });
  };

  const [status, setStatus] = useState("All Statuses");
  const [buildingId, setBuildingId] = useState("All Buildings");
  const [floorId, setFloorId] = useState("All Floors");
  const [viewMode, setViewMode] = useState<"hierarchy" | "flat">("hierarchy");
  // An Analytics list is narrowed in the hierarchy view only; see the view toggle.
  useEffect(() => { if (analyticsFilter) setViewMode("hierarchy"); }, [analyticsFilter]);
  // Nodes with children start collapsed; with search/filters/deep link active they start expanded. toggledNodes flips that default.
  const [toggledNodes, setToggledNodes] = useState<Set<string>>(new Set());
  const expandByDefault = query.trim() !== "" || !!targetKey || !!analyticsFilter || type !== "All Types" || buildingId !== "All Buildings" || floorId !== "All Floors" || status !== "All Statuses";
  useEffect(() => setToggledNodes(new Set()), [expandByDefault]);

  const [dialog, setDialog] = useState<
    "add" | "edit" | "history" | "remove" | null
  >(null);
  const dialogRef = useRef(dialog);
  dialogRef.current = dialog;
  const [draft, setDraft] = useState<LocationDraft>(blankLocation());
  const [lockedParentId, setLockedParentId] = useState<string | null>(null);
  const [selected, setSelected] = useState<Location | null>(null);
  const feedback = useFeedback();
  const passwordConfirmation = usePasswordConfirmation();
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Array<{ field?: keyof LocationDraft; message: string }>>([]);
  // Set when a save is refused, so the next render moves focus to the first invalid field and a
  // screen reader announces its message (the banner no longer repeats messages shown inline).
  const focusInvalidRef = useRef(false);
  useEffect(() => {
    if (!focusInvalidRef.current || !fieldErrors.length) return;
    focusInvalidRef.current = false;
    const body = document.querySelector<HTMLElement>(".locations-modal-body");
    const target = body?.querySelector<HTMLElement>('[aria-invalid="true"]:not(:disabled)') ?? body?.querySelector<HTMLElement>('[role="alert"]');
    target?.focus();
  }, [fieldErrors]);
  const [page, setPage] = useState(1);
  const pageSize = 10;
  const [photos, setPhotos] = useState<LocationPhotoDraft[]>([]);
  const [loadingPhotos, setLoadingPhotos] = useState(false);
  const [photoLoadFailed, setPhotoLoadFailed] = useState(false);
  const photoLoadSequence = useRef(0);
  const photosRef = useRef<LocationPhotoDraft[]>([]);
  photosRef.current = photos;
  const releasePhotoPreviews = () => {
    photosRef.current.forEach((photo) => { if (photo.previewUrl.startsWith("blob:")) URL.revokeObjectURL(photo.previewUrl); });
  };
  const [customFloorMode, setCustomFloorMode] = useState(false);
  const [success, setSuccess] = useState<{
    name: string;
    id: string;
    building?: string;
    floor?: string;
    mapTargetId: string;
    indoor: boolean;
    positioned: boolean;
    kind: "added" | "edited";
  } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [saving, setSaving] = useState(false);
  // Every open, close and change of mode starts the form with no errors, so an
  // abandoned Add's messages never show under an Edit. Layout effect: the reset
  // lands before the new dialog is painted.
  useLayoutEffect(() => {
    setError("");
    setFieldErrors([]);
  }, [dialog]);
  const openerRef = useRef<HTMLElement | null>(null);
  const directoryHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const processedIndoorHandoffRef = useRef<string | null>(null);
  const pendingRef = useRef(false);
  pendingRef.current = saving || deleting;

  const activeOverlay = success ? "success" : dialog;
  const openDialog = (next: NonNullable<typeof dialog>) => {
    if ((next === "add" && !canRef.current("add")) ||
        (next === "edit" && !canRef.current("edit")) ||
        (next === "remove" && !canRef.current("delete"))) return;
    openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setDialog(next);
  };
  const closeOverlay = () => {
    if (pendingRef.current) return;
    photoLoadSequence.current += 1;
    releasePhotoPreviews();
    setPhotos([]);
    setDialog(null);
    setSuccess(null);
    passwordConfirmation.reset();
  };

  useEffect(() => {
    if ((dialog !== "add" || canAdd) &&
        (dialog !== "edit" || canEdit) &&
        (dialog !== "remove" || canDelete)) return;
    // Revocation also closes a delete that is waiting for password confirmation.
    photoLoadSequence.current += 1;
    releasePhotoPreviews();
    setPhotos([]);
    setDialog(null);
    passwordConfirmation.reset();
  }, [dialog, canAdd, canEdit, canDelete]);

  useEffect(() => {
    if (!activeOverlay) return;
    const overlay = document.querySelector<HTMLElement>(".locations-overlay");
    if (!overlay) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const page = document.querySelector<HTMLElement>(".locations-page");
    const backgroundNodes = page
      ? Array.from(page.children).filter((node) => !node.contains(overlay))
      : [];
    const focusable = () => Array.from(overlay.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ));
    const initial = overlay.querySelector<HTMLElement>("[data-modal-initial]") ?? focusable()[0];
    // Move focus into the dialog before hiding the opener's container. Chrome
    // otherwise rejects aria-hidden while the opener still owns focus.
    initial?.focus();
    backgroundNodes.forEach((node) => {
      node.setAttribute("aria-hidden", "true");
      (node as HTMLElement).inert = true;
    });
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (!pendingRef.current) closeOverlay();
        return;
      }
      if (event.key !== "Tab") return;
      const controls = focusable();
      if (!controls.length) return;
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = previousOverflow;
      backgroundNodes.forEach((node) => {
        node.removeAttribute("aria-hidden");
        (node as HTMLElement).inert = false;
      });
      // Returning focus to whatever opened the dialog keeps the keyboard where
      // the user was. After a delete that opener is gone with its row, so fall
      // back to the directory heading instead of dropping focus on <body>,
      // which would restart tabbing at the top of the page.
      window.setTimeout(() => {
        const opener = openerRef.current;
        if (opener?.isConnected) {
          opener.focus();
          return;
        }
        // preventScroll keeps the viewport on the part of the directory the user
        // was working in; scrolling the heading into view would throw them back
        // up to the search field.
        directoryHeadingRef.current?.focus({ preventScroll: true });
      }, 0);
    };
  }, [activeOverlay]);

  const directoryQuery = useQuery({
    queryKey: LOCATION_DIRECTORY_QUERY_KEY,
    queryFn: () => fetchLocationDirectory(),
  });
  const directory = directoryQuery.data;

  const { data: history } = useQuery({
    queryKey: ["logs", "location-history", selected ? locationIdentityKey(selected) : null],
    queryFn: () => services.logs.forLocation(selected!.id, selected!.name, backendLocationType(selected!)),
    enabled: dialog === "history" && selected !== null,
  });

  const routeState = routeLocation.state as LocationsRouteState | null;
  const handoffParent = routeState?.indoorLocationParent;
  const allLocations = useMemo(() => {
    const locations = directory ?? (API_MODE === "local" ? initialLocations : []);
    const withHandoff = !handoffParent || locations.some((item) => locationIdentityKey(item) === locationIdentityKey(handoffParent))
      ? locations
      : [...locations, handoffParent];
    return [...new Map(withHandoff.map((item) => [locationIdentityKey(item), item])).values()];
  }, [directory, handoffParent]);
  const isChildType = (type: LocationType) => locationPolicy.classify(type).requiresBuildingParent;
  const normalizeDraft = (next: LocationDraft) => locationPolicy.normalize(next, {
    directory: allLocations,
    previous: draft,
  });

  useEffect(() => {
    const params = new URLSearchParams(routeLocation.search);
    // The hand-off from the map opens the Add form, so it needs Add like the button does.
    if (params.get("add") !== "indoor" || !canAdd) {
      processedIndoorHandoffRef.current = null;
      return;
    }
    const parentId = params.get("parentId") ?? params.get("buildingId");
    const handoffKey = `${parentId ?? ""}:${params.get("floor") ?? ""}`;
    if (processedIndoorHandoffRef.current === handoffKey) return;
    const parent = parentId ? allLocations.find((item) => item.id === parentId && isLocationContainer(item)) : undefined;
    if (!parent) {
      if (allLocations.length) setError("The selected Building is unavailable for an Indoor Location handoff.");
      return;
    }
    processedIndoorHandoffRef.current = handoffKey;
    const floor = params.get("floor") ?? "";
    photoLoadSequence.current += 1;
    releasePhotoPreviews();
    setPhotos([]);
    setLoadingPhotos(false);
    setPhotoLoadFailed(false);
    setSelected(parent);
    setDraft({ ...blankLocation(), type: "Room", parentId: parent.id, building: parent.name, floor: floor || undefined });
    setLockedParentId(parent.id);
    setCustomFloorMode(Boolean(floor && !standardFloorLevels.includes(floor as typeof standardFloorLevels[number])));
    setFieldErrors([]);
    setError("");
    openDialog("add");
  }, [allLocations, routeLocation.search, canAdd]);
  const buildingOptions = useMemo(() => allLocations.filter(isLocationContainer), [allLocations]);
  const buildingsById = useMemo(
    () => new Map(buildingOptions.map((item) => [item.id, item])),
    [buildingOptions],
  );
  const directoryIndexByKey = useMemo(() => {
    const index = new Map<string, number>();
    allLocations.forEach((loc, idx) => index.set(locationIdentityKey(loc), idx));
    return index;
  }, [allLocations]);
  const childrenByParentId = useMemo(() => {
    const grouped = new Map<string, Location[]>();
    for (const loc of allLocations) {
      if (!loc.parentId) continue;
      const list = grouped.get(loc.parentId);
      if (list) list.push(loc);
      else grouped.set(loc.parentId, [loc]);
    }
    return grouped;
  }, [allLocations]);
  const floors = useMemo(() => {
    const compatibilityFloors = allLocations.filter((item) => item.type === "Floor" && item.parentId && buildingsById.has(item.parentId));
    const derivedFloors = allLocations
      .filter((item) => indoorLocationTypes.includes(item.type as typeof indoorLocationTypes[number]) && item.parentId && item.floor)
      .map((item) => {
        const parent = buildingsById.get(item.parentId!);
        return { id: `${item.parentId}-floor-${item.floor}`, name: item.floor!, code: `${parent?.code ?? "BLDG"}-${item.floor}`, type: "Floor" as const, parentId: item.parentId, building: parent?.name ?? item.building, status: parent?.status ?? item.status, lat: null, lng: null, positioned: false } satisfies Location;
      });
    const unique = new Map<string, Location>();
    const unspecifiedFloors = allLocations
      .filter((item) => indoorLocationTypes.includes(item.type as typeof indoorLocationTypes[number]) && item.parentId && !item.floor)
      .map((item) => {
        const parent = buildingsById.get(item.parentId!);
        return { id: `${item.parentId}-floor-Unspecified-Floor`, name: "Unspecified Floor", code: `${parent?.code ?? "BLDG"}-UNSPECIFIED`, type: "Floor" as const, parentId: item.parentId, building: parent?.name ?? item.building, status: parent?.status ?? item.status, lat: null, lng: null, positioned: false } satisfies Location;
      });
    [...compatibilityFloors, ...derivedFloors, ...unspecifiedFloors].forEach((floor) => {
      const key = `${floor.parentId}:${floor.name}`;
      if (!unique.has(key)) unique.set(key, floor);
    });
    return [...unique.values()];
  }, [allLocations, buildingsById]);
  const selectedBuildingRecord = allLocations.find((item) => isLocationContainer(item) && item.id === buildingId);
  // Floors are per-Building records. Across all Buildings the filter lists each
  // floor name once and matches it in every Building; for one Building it lists
  // that Building's floor records.
  const floorOptions = useMemo(() => {
    if (selectedBuildingRecord) {
      return floors
        .filter((floor) => floor.parentId === selectedBuildingRecord.id)
        .sort((a, b) => floorNameRank(a.name) - floorNameRank(b.name) || a.name.localeCompare(b.name))
        .map((floor) => ({ value: floor.id, label: floor.name }));
    }
    return floorNamesInOrder(floors.map((floor) => floor.name))
      .map((name) => ({ value: `${floorNameValuePrefix}${name}`, label: name }));
  }, [floors, selectedBuildingRecord]);

  const floorFilterOptions = useMemo(
    () => floorOptions.map((option) => ({ id: option.value, name: option.label })),
    [floorOptions],
  );

  useEffect(() => {
    const buildingIsValid = buildingId === "All Buildings" || buildingOptions.some((option) => option.id === buildingId);
    if (!buildingIsValid) {
      setBuildingId("All Buildings");
      setFloorId("All Floors");
      return;
    }
    if (floorId !== "All Floors" && !floorOptions.some((option) => option.value === floorId)) {
      setFloorId("All Floors");
    }
  }, [buildingId, buildingOptions, floorId, floorOptions]);

  const selectedFloorRecord = floorId === "All Floors" || floorId.startsWith(floorNameValuePrefix)
    ? undefined
    : floors.find((floor) => floor.id === floorId);
  const selectedFloorName = floorId.startsWith(floorNameValuePrefix) ? floorId.slice(floorNameValuePrefix.length) : selectedFloorRecord?.name;
  const matchesFloor = (item: Location) => {
    if (floorId === "All Floors") return true;
    if (selectedFloorRecord) {
      return (item.type === "Floor" && item.id === floorId) || item.parentId === floorId || (indoorLocationTypes.includes(item.type as typeof indoorLocationTypes[number]) && (item.floor || "Unspecified Floor") === selectedFloorRecord.name && item.parentId === selectedFloorRecord.parentId);
    }
    return (item.type === "Floor" ? item.name : indoorLocationTypes.includes(item.type as typeof indoorLocationTypes[number]) ? item.floor || "Unspecified Floor" : undefined) === selectedFloorName;
  };
  // Only the flat view pages through the server. The hierarchy view filters the
  // directory loaded above, so searching there sends no request at all; in the
  // flat view the search waits for typing to pause rather than asking per key.
  const debouncedQuery = useDebouncedValue(query);
  const pageQuery = useQuery({
    queryKey: ["locations", "page", debouncedQuery, page, type, status, buildingId, selectedFloorName],
    queryFn: () => services.locations.list(debouncedQuery, page, pageSize, {
      type: type === "All Types" ? undefined : type as BackendLocationType,
      status: status === "All Statuses" || status === "All Status" ? undefined : status as Location["status"],
      buildingId: selectedBuildingRecord?.id,
      floor: selectedFloorName,
    }),
    placeholderData: (previous) => previous,
    enabled: viewMode === "flat",
  });
  const { data } = pageQuery;
  const shownQuery = viewMode === "flat" ? pageQuery : directoryQuery;
  const { isLoading, isFetching, error: listError } = shownQuery;
  const rawItems = data?.items ?? [];
  const items = useMemo(() => {
    return rawItems.filter(
      (item) =>
        (!targetKey || locationIdentityKey(item) === targetKey) &&
        matchesAnalytics(analyticsFilter, item) &&
        (type === "All Types" || backendLocationType(item) === type) &&
        (status === "All Statuses" || status === "All Status" || item.status === status) &&
        (buildingId === "All Buildings" || item.parentId === buildingId || (isPlace(item) && item.id === buildingId)) &&
        matchesFloor(item),
    );
  }, [rawItems, targetKey, analyticsFilter, type, status, buildingId, floorId, selectedFloorRecord, selectedFloorName]);

  useEffect(() => setPage(1), [query, type, status, buildingId, floorId, viewMode]);

  const hierarchyFilterItems = useMemo(() => {
    return allLocations.filter((item) =>
      (!targetKey || locationIdentityKey(item) === targetKey) &&
      matchesAnalytics(analyticsFilter, item) &&
      (type === "All Types" || backendLocationType(item) === type) &&
      (status === "All Statuses" || status === "All Status" || item.status === status) &&
      (buildingId === "All Buildings" || item.parentId === buildingId || (isPlace(item) && item.id === buildingId)) &&
      matchesFloor(item)
    );
  }, [allLocations, targetKey, analyticsFilter, type, status, buildingId, floorId, selectedFloorRecord, selectedFloorName]);
  const hierarchyFilterKeys = useMemo(() => new Set(hierarchyFilterItems.map(locationIdentityKey)), [hierarchyFilterItems]);
  const hierarchyItems = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    return hierarchyFilterItems.filter((item) =>
      !normalizedQuery || [item.name, item.code, backendLocationType(item) ?? "", item.function ?? "", item.keywords ?? "", item.building ?? "", item.floor ?? ""]
        .some((value) => value.toLowerCase().includes(normalizedQuery)),
    );
  }, [hierarchyFilterItems, query]);

  const matchingKeys = useMemo(() => new Set((viewMode === "hierarchy" ? hierarchyItems : items).map(locationIdentityKey)), [hierarchyItems, items, viewMode]);

  // Build complete hierarchy families. Filtering can reduce a family to the
  // matching descendants, but a matching indoor record always keeps its root
  // Building and Floor Level context visible.
  const hierarchyFamilies = useMemo<FamilyRow[][]>(() => {
    if (viewMode === "flat") return items.map((item) => [{ item, level: 0, hasChildren: false, isLast: false, isCollapsed: false }]);

    const result: FamilyRow[][] = [];

    // Find roots
    const rootBuildings = buildingOptions.filter((loc) =>
      matchingKeys.has(locationIdentityKey(loc)) ||
      (childrenByParentId.get(loc.id) ?? []).some((child) => matchingKeys.has(locationIdentityKey(child))),
    );
    const standalone = hierarchyItems.filter((loc) => loc.parentId === null && isPlace(loc) && !isLocationContainer(loc));
    // Rows nested under a Building, including ones hidden by a collapsed node.
    const nestedKeys = new Set<string>();

    for (const bldg of rootBuildings) {
      const rootWasMatched = matchingKeys.has(locationIdentityKey(bldg));
      const bldgCollapsed = expandByDefault === toggledNodes.has(bldg.id);
      const directChildren = childrenByParentId.get(bldg.id) ?? [];
      const childLocations = directChildren.filter((loc) =>
        loc.type !== "Floor" && !isLocationContainer(loc) &&
        (matchingKeys.has(locationIdentityKey(loc)) || (rootWasMatched && hierarchyFilterKeys.has(locationIdentityKey(loc)))),
      );
      const explicitFloors = directChildren.filter((loc) =>
        loc.type === "Floor" &&
        ((query.trim() !== "" && matchingKeys.has(locationIdentityKey(loc))) || (rootWasMatched && type === "All Types" && (status === "All Statuses" || status === "All Status")) || childLocations.some((child) =>
          child.parentId === loc.id ||
          (child.floor === loc.name && child.parentId === bldg.id)
        )),
      );
      const knownFloorNames = new Set(explicitFloors.map((floor) => floor.name));
      const inferredFloorNames = Array.from(new Set(childLocations.map((loc) => loc.floor).filter(Boolean)));
      if (childLocations.some((loc) => !loc.floor)) inferredFloorNames.push("Unspecified Floor");
      const inferredFloors = inferredFloorNames
        .filter((floorName) => !knownFloorNames.has(floorName as string))
        .map((floorName) => ({
          id: `${bldg.id}-floor-${floorName}`,
          name: floorName as string,
          code: `${bldg.code}-${floorName}`,
          type: "Floor" as const,
          parentId: bldg.id,
          building: bldg.name,
          status: bldg.status,
          lat: null,
          lng: null,
          positioned: false,
        }));
      const childFloors = [...explicitFloors, ...inferredFloors].sort((a, b) => floorNameRank(a.name) - floorNameRank(b.name) || a.name.localeCompare(b.name));
      for (const floor of childFloors) {
        nestedKeys.add(locationIdentityKey(floor));
        for (const loc of childrenByParentId.get(floor.id) ?? []) {
          nestedKeys.add(locationIdentityKey(loc));
        }
      }
      for (const loc of childLocations) {
        nestedKeys.add(locationIdentityKey(loc));
      }
      const family: FamilyRow[] = [];
      family.push({ item: bldg, level: 0, hasChildren: childFloors.length > 0, isLast: false, isCollapsed: bldgCollapsed, childSummary: childFloors.length > 0 ? `${plural(childFloors.length, "floor")} · ${plural(childLocations.length, "indoor location")}` : undefined });

      if (!bldgCollapsed) {
        const directByFloorName = new Map<string, Location[]>();
        for (const loc of directChildren) {
          if (loc.type === "Floor" || isLocationContainer(loc)) continue;
          const key = locationIdentityKey(loc);
          if (!matchingKeys.has(key) && !(rootWasMatched && hierarchyFilterKeys.has(key))) continue;
          const floorName = loc.floor || "Unspecified Floor";
          const bucket = directByFloorName.get(floorName);
          if (bucket) bucket.push(loc);
          else directByFloorName.set(floorName, [loc]);
        }

        childFloors.forEach((flr, flrIndex) => {
          const flrCollapsed = expandByDefault === toggledNodes.has(flr.id);
          const floorChildren = childrenByParentId.get(flr.id) ?? [];
          const seenRoomKeys = new Set<string>();
          const childRooms: Location[] = [];
          for (const loc of floorChildren) {
            const key = locationIdentityKey(loc);
            if (!matchingKeys.has(key) && !(rootWasMatched && hierarchyFilterKeys.has(key))) continue;
            if (seenRoomKeys.has(key)) continue;
            seenRoomKeys.add(key);
            childRooms.push(loc);
          }
          const directFloorRooms = directByFloorName.get(flr.name) ?? [];
          for (const loc of directFloorRooms) {
            const key = locationIdentityKey(loc);
            if (seenRoomKeys.has(key)) continue;
            seenRoomKeys.add(key);
            childRooms.push(loc);
          }
          if (floorChildren.length > 0 && directFloorRooms.length > 0) {
            childRooms.sort((a, b) =>
              (directoryIndexByKey.get(locationIdentityKey(a)) ?? 0) -
              (directoryIndexByKey.get(locationIdentityKey(b)) ?? 0),
            );
          }
          family.push({
            item: flr,
            level: 1,
            hasChildren: childRooms.length > 0,
            isLast: flrIndex === childFloors.length - 1,
            isCollapsed: flrCollapsed,
            childSummary: childRooms.length > 0 ? plural(childRooms.length, "indoor location") : undefined,
          });

          if (!flrCollapsed) {
            childRooms.forEach((rm, rmIndex) => {
              family.push({
                item: rm,
                level: 2,
                hasChildren: false,
                isLast: rmIndex === childRooms.length - 1,
                isCollapsed: false,
              });
            });
          }
        });
      }
      result.push(family);
    }

    // Add standalone items
    for (const s of standalone) {
      result.push([{ item: s, level: 0, hasChildren: false, isLast: false, isCollapsed: false }]);
    }

    // If filter produced items not in tree, include them
    const includedKeys = new Set([...nestedKeys, ...result.flat().map((r) => locationIdentityKey(r.item))]);
    for (const item of hierarchyItems) {
      // Compatibility Floors are grouping rows, never standalone directory records.
      if (item.type === "Floor") continue;
      if (!includedKeys.has(locationIdentityKey(item))) {
        result.push([{ item, level: 0, hasChildren: false, isLast: false, isCollapsed: false }]);
      }
    }

    return result;
  }, [items, hierarchyItems, hierarchyFilterKeys, matchingKeys, buildingOptions, childrenByParentId, directoryIndexByKey, viewMode, toggledNodes, expandByDefault, type, status, query]);

  const hierarchyTotal = hierarchyFamilies.length;
  const hierarchyDisplayCount = useMemo(
    () => hierarchyItems.filter((item) => item.type !== "Floor").length,
    [hierarchyItems],
  );
  const hierarchyPageCount = Math.max(1, Math.ceil(hierarchyTotal / pageSize));
  const effectiveHierarchyPage = Math.min(page, hierarchyPageCount);
  const uniqueVisibleRows = useMemo(() => {
    const pagedFamilies = viewMode === "hierarchy"
      ? hierarchyFamilies.slice((effectiveHierarchyPage - 1) * pageSize, effectiveHierarchyPage * pageSize)
      : hierarchyFamilies;
    const seen = new Set<string>();
    const rows: FamilyRow[] = [];
    for (const family of pagedFamilies) {
      for (const row of family) {
        const key = locationIdentityKey(row.item);
        if (seen.has(key)) continue;
        seen.add(key);
        rows.push(row);
      }
    }
    return rows;
  }, [hierarchyFamilies, viewMode, effectiveHierarchyPage, pageSize]);

  useEffect(() => {
    if (viewMode !== "hierarchy") return;
    setPage((current) => Math.min(current, hierarchyPageCount));
  }, [viewMode, hierarchyPageCount]);

  useEffect(() => {
    if (!data || viewMode === "hierarchy") return;
    const totalPages = Math.max(1, Math.ceil((data?.total ?? 0) / pageSize));
    setPage((current) => Math.min(current, totalPages));
  }, [data, viewMode]);

  const toggleCollapse = (id: string) => {
    setToggledNodes((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["locations"] }),
      queryClient.invalidateQueries({ queryKey: ["map"] }),
      queryClient.invalidateQueries({ queryKey: ["dashboard"] }),
      queryClient.invalidateQueries({ queryKey: ["dashboard-map-preview"] }),
      queryClient.invalidateQueries({ queryKey: ["dashboard-analytics"] }),
      queryClient.invalidateQueries({ queryKey: ["decision-analytics"] }),
      queryClient.invalidateQueries({ queryKey: ["logs"] }),
    ]);
  };

  const save = async (options: { refreshAfterSave?: boolean } = {}): Promise<Location | null> => {
    if ((dialog !== "add" && dialog !== "edit") || dialogRef.current !== dialog ||
        !canRef.current(dialog === "add" ? "add" : "edit")) return null;
    setError("");
    setFieldErrors([]);
    const adding = dialog === "add";
    const normalized = normalizeDraft(draft);
    const evaluation = locationPolicy.evaluate(normalized, { context: "record", directory: allLocations, requireFloorLevel: adding, currentId: adding ? "__new__" : selected?.id });
    const requiredIssues = [
      ["name", "Location name is required."],
      ["code", "Location code is required."],
      ["function", "Description / purpose is required."],
    ] as const;
    const validationIssues = [
      ...requiredIssues.filter(([field]) => !String(normalized[field] ?? "").trim()).map(([field, message]) => ({ field: field as keyof LocationDraft, message })),
      ...(adding && normalized.type === "Floor" ? [{ field: "type" as keyof LocationDraft, message: "Floor records are read-only compatibility data and cannot be created here." }] : []),
      ...(!adding && selected && isPlace(normalized) && isBlockedReclassification(indoorLocationsOf(selected, allLocations).length, placeClassificationOf(normalized))
        ? [{ field: "type" as keyof LocationDraft, message: reclassificationBlockedMessage(indoorLocationsOf(selected, allLocations).length) }]
        : []),
      ...evaluation.issues.map((issue) => ({ field: issue.field, message: issue.message })),
    ];
    if (validationIssues.length) {
      focusInvalidRef.current = true;
      setFieldErrors(validationIssues.filter((issue, index, all) => all.findIndex((candidate) => candidate.field === issue.field && candidate.message === issue.message) === index));
      return null;
    }
    setSaving(true);
    try {
      // A Map Editor Building can be handed off before its directory query has
      // refreshed. Register that local draft in the same fixture store before
      // saving its child so the parent relationship remains valid end to end.
      if (adding && API_MODE === "local" && handoffParent && !directory?.some((item) => item.id === handoffParent.id)) {
        await services.locations.save(handoffParent);
      }
      if (dialogRef.current !== dialog || !canRef.current(adding ? "add" : "edit")) return null;
      const gallery = !adding && (loadingPhotos || photoLoadFailed) ? undefined : photos;
      let saved = await services.locations.save(normalized, gallery);
      if (isChildType(saved.type) && saved.parentId && normalized.lat !== null && normalized.lng !== null) {
        if (dialogRef.current !== dialog || !canRef.current(adding ? "add" : "edit")) return null;
        saved = await services.locations.saveIndoorPosition({
          id: saved.id,
          buildingId: saved.parentId,
          lat: normalized.lat ?? null,
          lng: normalized.lng ?? null,
        });
      }
      if (options.refreshAfterSave !== false) await refresh();
      releasePhotoPreviews();
      setPhotos([]);
      setDialog(null);
      feedback.reportSuccess(
        `${saved.name || draft.name || "Location"} was ${adding ? "added" : "updated"} successfully.`,
      );
      setSuccess({
        name: saved.name || "Location",
        id: saved.id,
        building: normalized.building,
        floor: normalized.floor,
        mapTargetId: isChildType(saved.type) && saved.parentId ? saved.parentId : saved.id,
        indoor: isChildType(saved.type),
        positioned: saved.positioned,
        kind: adding ? "added" : "edited",
      });
      return saved;
    } catch (cause) {
      const backendFields = (cause as Error & { fieldErrors?: Record<string, string> }).fieldErrors;
      const fieldEntries = Object.entries(backendFields ?? {});
      if (fieldEntries.length) {
        focusInvalidRef.current = true;
        setFieldErrors(fieldEntries.map(([field, message]) => ({ field: field as keyof LocationDraft, message })));
      }
      // When every refused field shows its own message inline, the server's general message would only repeat it.
      if (!fieldEntries.length || !fieldEntries.every(([field]) => fieldIsShown(field as keyof LocationDraft))) {
        setError(errorMessage(cause, "The location couldn't be saved. Please try again.", { mutation: true }));
      }
      return null;
    } finally {
      setSaving(false);
    }
  };

  const saveAndLocateIndoorLocation = async () => {
    if (!isChildType(draft.type)) return;
    const saved = await save({ refreshAfterSave: false });
    if (saved?.parentId) navigate(`/map-editor?indoorLocation=${encodeURIComponent(saved.id)}`);
  };

  const indoorPositionAction = dialog === "edit" && selected?.positioned ? "edit" : "add";
  const pickIndoorLocationOnMap = () => {
    if (!isChildType(draft.type) || !canRef.current(indoorPositionAction) || dialogRef.current !== dialog) return;
    if (dialog === "edit" && selected) {
      closeOverlay();
      navigate(`/map-editor?indoorLocation=${encodeURIComponent(selected.id)}&place=1`);
      return;
    }
    // A new location must exist before Map Editor can persist its coordinates.
    void saveAndLocateIndoorLocation();
  };

  const remove = async () => {
    if (!selected || deleting || dialogRef.current !== "remove" || !canRef.current("delete")) return;
    setError("");
    // A permanent delete is re-authenticated: the signed-in admin retypes their password.
    if (!await passwordConfirmation.confirm()) return;
    if (dialogRef.current !== "remove" || !canRef.current("delete")) return;
    setDeleting(true);
    try {
      await services.locations.remove(selected.id, backendLocationType(selected));
      await refresh();
      setDialog(null);
      passwordConfirmation.reset();
      feedback.reportSuccess(`${selected.name} was deleted successfully.`);
    } catch (cause) {
      if (passwordConfirmation.handleRejection(cause)) return;
      setError(errorMessage(cause, "The location couldn't be deleted. Please try again.", { mutation: true }));
    } finally {
      setDeleting(false);
    }
  };

  const openEdit = (item: Location) => {
    setSelected(item);
    setDraft({ ...item, photoRemoved: false });
    releasePhotoPreviews();
    setPhotos([]);
    setLoadingPhotos(true);
    setPhotoLoadFailed(false);
    setCustomFloorMode(Boolean(item.floor && !(standardFloorLevels as readonly string[]).includes(item.floor)));
    setLockedParentId(null);
    openDialog("edit");
    const sequence = ++photoLoadSequence.current;
    void services.locations.getPhotos(item.id, backendLocationType(item)).then((loaded) => {
      if (sequence !== photoLoadSequence.current) {
        loaded.forEach((photo) => { if (photo.previewUrl.startsWith("blob:")) URL.revokeObjectURL(photo.previewUrl); });
        return;
      }
      setPhotos(loaded);
    }).catch((cause) => {
      if (sequence === photoLoadSequence.current) {
        setPhotoLoadFailed(true);
        setError(errorMessage(cause, "The location photos couldn't be loaded. Please try again."));
      }
    }).finally(() => {
      if (sequence === photoLoadSequence.current) setLoadingPhotos(false);
    });
  };

  const openAddRoom = (parent: Location) => {
    photoLoadSequence.current += 1;
    setLoadingPhotos(false);
    setPhotoLoadFailed(false);
    setSelected(parent);
    setDraft({
      ...blankLocation(),
      type: "Room",
      parentId: parent.id,
      building: parent.name,
      floor: undefined,
    });
    releasePhotoPreviews();
    setPhotos([]);
    setCustomFloorMode(false);
    setLockedParentId(parent.id);
    openDialog("add");
  };

  const isChildLocation = (item: Location) => isChildType(item.type);
  const isBuilding = (item: Location) => isLocationContainer(item);
  // Any Place, classified or not: the backend deletes every Location under it, so the warning must list them.
  const selectedChildren = selected && isPlace(selected)
    ? allLocations.filter((location) => isChildType(location.type) && location.parentId === selected.id)
    : [];
  // Only an edit reclassifies; the add dialog's `selected` is the parent of a new indoor Location.
  const reclassifyingChildren = dialog === "edit" && selected && isPlace(draft) ? indoorLocationsOf(selected, allLocations) : [];

  const activeFilters = [
    ...(analyticsFilter ? [{ key: "analytics", label: analyticsChipLabel(analyticsFilter), clear: clearAnalyticsFilter }] : []),
    ...(query.trim() ? [{ key: "q", label: `Search: ${query.trim()}`, clear: () => { setTargetKey(null); setQuery(""); } }] : []),
    ...(targetKey && !query.trim() ? [{ key: "target", label: "Selected location", clear: () => setTargetKey(null) }] : []),
    ...(type !== "All Types" ? [{ key: "type", label: `Type: ${locationTypeOptionLabel(type as BackendLocationType)}`, clear: () => setType("All Types") }] : []),
    ...(buildingId !== "All Buildings" ? [{ key: "building", label: `Building: ${buildingsById.get(buildingId)?.name ?? "Unknown"}`, clear: () => { setBuildingId("All Buildings"); setFloorId("All Floors"); } }] : []),
    ...(floorId !== "All Floors" ? [{ key: "floor", label: `Floor: ${floorOptions.find((option) => option.value === floorId)?.label ?? selectedFloorName ?? "Unknown"}`, clear: () => setFloorId("All Floors") }] : []),
    ...(status !== "All Statuses" ? [{ key: "status", label: `Status: ${status}`, clear: () => setStatus("All Statuses") }] : []),
  ];
  const clearFilters = () => {
    setTargetKey(null);
    clearAnalyticsFilter();
    setQuery("");
    setType("All Types");
    setBuildingId("All Buildings");
    setFloorId("All Floors");
    setStatus("All Statuses");
  };

  const errorFor = (field: keyof LocationDraft) => fieldErrors.find((issue) => issue.field === field)?.message;
  // Mirrors what the form renders: a field's message sits under that field, so the banner
  // carries only the messages with no field on screen (coordinates, the Building name, a
  // photo the form replaced with its own load failure, or a field the form is not showing).
  const showsParentFields = isChildType(draft.type) || draft.parentId !== null;
  const fieldIsShown = (field?: keyof LocationDraft) => {
    switch (field) {
      case "type": case "name": case "code": case "function": return true;
      // A locked parent (quick-add) cannot take focus, so its error belongs in the announced banner.
      case "parentId": return showsParentFields && lockedParentId === null;
      case "floor": return showsParentFields && draft.type !== "Floor";
      case "photo": return !photoLoadFailed;
      default: return false;
    }
  };
  const bannerErrors = fieldErrors.filter((issue) => !fieldIsShown(issue.field));

  return (
    <div className="page locations-page">
      <div className="page-hero">
        <PageIcon name="locations" />
        <div>
          <h1>Campus Locations</h1>
          <p>
            Manage Buildings and Indoor Locations. Create mapped campus places in Map Editor.
          </p>
        </div>
      </div>

      <Card className="filters locations-filters">
        <Field
          className="filters-search filters-search-stacked"
          label="SEARCH LOCATIONS"
          aria-label="Search locations"
          placeholder="Search by building, room, office, lab, facility, or keyword..."
          value={query}
          onChange={(event) => {
            setTargetKey(null);
            setQuery(event.target.value);
          }}
        />

        {/* Filters and Actions Row */}
        <div className="locations-filter-row">
          <div className="locations-filter-fields">
            <FilterCombobox
              label="TYPE"
              noun="types"
              allLabel="All Types"
              searchable={false}
              // Option IDs are the names the backend filters on.
              options={typeFilterOptions}
              value={type === "All Types" ? null : type}
              onChange={(id) => setType(id ?? "All Types")}
            />
            <FilterCombobox
              label="BUILDING"
              noun="buildings"
              allLabel="All Buildings"
              options={buildingOptions}
              value={buildingId === "All Buildings" ? null : buildingId}
              onChange={(id) => {
                setBuildingId(id ?? "All Buildings");
                setFloorId("All Floors");
              }}
            />
            <FilterCombobox
              label="FLOOR"
              noun="floors"
              allLabel="All Floors"
              searchable={false}
              options={floorFilterOptions}
              value={floorId === "All Floors" ? null : floorId}
              onChange={(id) => setFloorId(id ?? "All Floors")}
            />
            <FilterCombobox
              label="STATUS"
              noun="statuses"
              allLabel="All Statuses"
              searchable={false}
              options={statusFilterOptions}
              value={status === "All Statuses" ? null : status}
              onChange={(id) => setStatus(id ?? "All Statuses")}
            />
          </div>

          <div className="locations-filter-actions">
            {can("add") && (
            <Button
              className="locations-add-button"
              onClick={() => {
                photoLoadSequence.current += 1;
                setLoadingPhotos(false);
                setPhotoLoadFailed(false);
                setDraft(blankLocation());
                releasePhotoPreviews();
                setPhotos([]);
                setCustomFloorMode(false);
                setLockedParentId(null);
                openDialog("add");
              }}
            >
              ＋ Add Location
            </Button>
            )}
          </div>
        </div>

        {activeFilters.length > 0 && (
          <div className="filter-chips" role="group" aria-label="Active filters">
            {activeFilters.map((filter) => (
              <span className="filter-chip" key={filter.key}>
                {filter.label}
                <button type="button" aria-label={`Remove filter ${filter.label}`} onClick={filter.clear}>
                  <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true"><path d="M2 2l6 6M8 2L2 8" /></svg>
                </button>
              </span>
            ))}
            <button type="button" className="filter-clear" onClick={clearFilters}>Clear filters</button>
          </div>
        )}
      </Card>

      <FeedbackStack messages={feedback.messages} onDismiss={feedback.dismiss} />
      {error && !dialog && (
        <div className="inline-alert" role="alert">
          {error}
        </div>
      )}

      {/* Success Dialogs */}
      {success && (
        <div className="modal-backdrop locations-overlay">
          <div className="modal-card locations-modal-card locations-dialog locations-success-dialog" role="dialog" aria-modal="true" aria-labelledby="location-success-title" aria-describedby="location-success-description">
            <div className="locations-dialog-glyph is-success">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="20 6 9 17 4 12" />
              </svg>
            </div>
            <h2 id="location-success-title" tabIndex={-1} className="locations-dialog-title">
              {success.kind === "added" ? "Location added" : "Location updated"}
            </h2>
            <p id="location-success-description" className="locations-dialog-copy">
              <strong>{success.name}</strong> was {success.kind === "added" ? "added" : "updated"}
              {success.building ? ` under ${success.building}${success.floor ? ` / ${success.floor}` : ""}.` : "."}
            </p>
            <div className="locations-dialog-stack">
              <Button className="w-full" onClick={() => navigate(success.indoor ? `/map-editor?indoorLocation=${encodeURIComponent(success.id)}${success.positioned ? "" : "&place=1"}` : `/map-editor?location=${encodeURIComponent(success.mapTargetId)}`)}>
                {success.indoor ? success.positioned ? "View location on map" : "Place marker" : success.kind === "added" ? "Place on map" : "Edit position on map"}
              </Button>
              <Button data-modal-initial variant="subtle" className="w-full" onClick={() => setSuccess(null)}>
                Done
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Main Table Card */}
      {listError && !dialog && <div className="inline-alert" role="alert">
        {errorMessage(listError, "Campus locations couldn't be loaded. Please try again.")}
      </div>}
      <Card className="table-card locations-table-card">
        <div className="table-heading locations-table-heading">
          <div>
            <h2 ref={directoryHeadingRef} tabIndex={-1}>Location Directory</h2>
            <p className="locations-table-count">
              {isLoading ? "Loading…" : viewMode === "hierarchy" ? `${plural(hierarchyDisplayCount, "location")}, including indoor` : `${data?.total ?? 0} locations`}
              {isFetching && !isLoading && <Spinner size={13} />}
            </p>
          </div>
          <div className="locations-table-actions">
            <button
              type="button"
              className="btn btn-pill btn-subtle"
              aria-label="Toggle view mode"
              // The flat view pages through the server, so it cannot narrow to an Analytics list; that list stays in the hierarchy.
              disabled={!!analyticsFilter && viewMode === "hierarchy"}
              title={analyticsFilter && viewMode === "hierarchy" ? "Clear the Analytics filter to use the flat view" : undefined}
              onClick={() => setViewMode(viewMode === "hierarchy" ? "flat" : "hierarchy")}
            >
              {viewMode === "hierarchy" ? "Switch to Flat View" : "Switch to Hierarchy View"}
            </button>
          </div>
        </div>

        <ProgressBar active={isFetching && !isLoading} />

        <div className="table-wrap locations-table-wrap">
          {isLoading && !shownQuery.data ? (
            <LoadingState size={22}>Loading campus locations…</LoadingState>
          ) : listError ? (
            <div className="locations-table-unavailable" role="alert">
              Campus locations are unavailable. No location records were loaded.
            </div>
          ) : (
          <table className="locations-table">
            <thead>
              <tr>
                <th>Name &amp; ID</th>
                <th>Type</th>
                <th>Function / Purpose</th>
                <th>Status</th>
                <th style={{ textAlign: "right" }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {uniqueVisibleRows.map(({ item, level, hasChildren, isCollapsed, childSummary }, index) => {
                const hasResultFocus = query.trim() !== "" || !!targetKey || floorId !== "All Floors";
                // Derived Floors are grouping rows, so resolve their match independently
                // of the directory's typed record identities.
                const isResultMatch = hasResultFocus && (item.type === "Floor"
                  ? (query.trim() !== "" && item.name.toLowerCase().includes(query.trim().toLowerCase())) || (floorId !== "All Floors" && matchesFloor(item))
                  : matchingKeys.has(locationIdentityKey(item)));
                const isContextBuilding = viewMode === "hierarchy" && isLocationContainer(item) && !matchingKeys.has(locationIdentityKey(item));
                const isContextRow = isContextBuilding || (hasResultFocus && item.type === "Floor" && !isResultMatch);
                return (
                <tr key={locationIdentityKey(item)} className={[isContextBuilding && "location-context-building", isContextRow && "location-context-row", isResultMatch && "location-result-match"].filter(Boolean).join(" ")} >
                  <td colSpan={item.type === "Floor" ? 5 : undefined}>
                    <div className="location-name-cell" style={{ paddingLeft: `${level * 28}px` }}>
                      {/* Tree connector graphics */}
                      {level === 1 && (
                        <div className="location-tree-guide" aria-hidden="true">
                          <div className="location-tree-elbow" />
                        </div>
                      )}
                      {level === 2 && (
                        <div className="location-tree-guide is-deep" aria-hidden="true">
                          <div className="location-tree-rail" />
                          <div className="location-tree-elbow" />
                        </div>
                      )}
                      {hasChildren && (
                        <button
                          type="button"
                          aria-label={isCollapsed ? `Expand ${item.name}` : `Collapse ${item.name}`}
                          onClick={() => toggleCollapse(item.id)}
                          className="location-tree-toggle"
                        >
                          <svg
                            width="14"
                            height="14"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2.5"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            className={isCollapsed ? "is-collapsed" : undefined}
                          >
                            <polyline points="6 9 12 15 18 9" />
                          </svg>
                        </button>
                      )}
                      <div className="location-type-symbol" aria-hidden="true">
                        <LocationTypeIcon type={item.type} classification={item.classification} />
                      </div>
                      <div>
                        <strong className="location-name">{item.name}</strong>
                        {item.type !== "Floor" && (
                          <small className="location-code">{item.code}</small>
                        )}
                        {childSummary && <small className="group-count">{childSummary}</small>}
                        {level > 0 && item.floor && (
                          <span className="location-floor-pill">
                            {item.floor}
                          </span>
                        )}
                      </div>
                    </div>
                  </td>
                  {item.type !== "Floor" && <>
                  <td>
                    {isUnclassifiedPlace(item)
                      ? <Badge tone="grey">Unclassified</Badge>
                      : <Badge tone={isContextBuilding ? "grey" : "green"}>{backendLocationType(item)}</Badge>}
                  </td>
                  <td className="location-function">
                    {item.function || "—"}
                  </td>
                  <td>
                    <Badge tone={isContextBuilding || item.status !== "Active" ? "grey" : "green"}>{item.status}</Badge>
                  </td>
                  <td className="location-actions">
                    <RowActionMenu
                      label={`Actions for ${item.name}`}
                    >
                      <button
                        role="menuitem"
                        onClick={() => {
                          const parent = item.parentId
                            ? allLocations.find((location) => location.id === item.parentId && isLocationContainer(location))
                              ?? allLocations.find((location) => location.name === item.building && isLocationContainer(location))
                            : undefined;
                          if (isChildLocation(item) && !parent) {
                            setError(`Unable to locate ${item.name}: its parent Building is missing. Edit the location to restore its hierarchy.`);
                            return;
                          }
                          if (isChildLocation(item)) navigate(`/map-editor?indoorLocation=${encodeURIComponent(item.id)}`);
                          else navigate(`/map-editor?location=${encodeURIComponent(item.id)}`);
                        }}
                      >
                        {isChildLocation(item) ? "Locate parent building on map" : "Locate on map"}
                      </button>
                      {isBuilding(item) && can("add") && (
                        <button role="menuitem" onClick={() => openAddRoom(item)}>
                          ＋ Add room to this building
                        </button>
                      )}
                      {can("edit") && (
                        <button role="menuitem" onClick={() => openEdit(item)}>
                          Edit location
                        </button>
                      )}
                      <button
                        role="menuitem"
                        onClick={() => {
                          setSelected(item);
                          openDialog("history");
                        }}
                      >
                        View history
                      </button>
                      {can("delete") && <div role="separator" />}
                      {can("delete") && (
                        <button
                          role="menuitem"
                          className="danger"
                          onClick={() => {
                            setSelected(item);
                            openDialog("remove");
                          }}
                        >
                          Delete location
                        </button>
                      )}
                    </RowActionMenu>
                  </td>
                  </>}
                </tr>
                );
              })}
            </tbody>
          </table>
          )}
          {!isLoading && !listError && (viewMode === "flat" ? data && !items.length : directory && !hierarchyFamilies.length) && (
            <Empty>{query ? "No campus location records matching filter criteria." : "No campus location records have been created yet."}</Empty>
          )}
        </div>
        <Pagination
          total={viewMode === "hierarchy" ? hierarchyTotal : data?.total ?? 0}
          page={viewMode === "hierarchy" ? effectiveHierarchyPage : page}
          pageSize={pageSize}
          unit={viewMode === "hierarchy" ? "top-level places" : undefined}
          onChange={setPage}
        />
      </Card>

      {/* Add / Edit Location Modal */}
      {((dialog === "add" && canAdd) || (dialog === "edit" && canEdit)) && (
        <div className="modal-backdrop locations-overlay">
          <div className="modal-card locations-modal-card locations-form-dialog" role="dialog" aria-modal="true" aria-labelledby="location-form-title" aria-describedby="location-form-description">
            {/* Top Green Banner */}
            <div className="locations-form-header">
              <div className="locations-form-heading">
                <div className="locations-form-badge">
                  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M3 21h18M4 18h16M6 18V9M10 18V9M14 18V9M18 18V9M12 3l9 4.5H3L12 3z" />
                  </svg>
                </div>
                <div>
                  <h2 id="location-form-title" tabIndex={-1}>
                    {dialog === "add" ? "Add Location" : "Edit Location"}
                  </h2>
                  <p id="location-form-description">
                    {dialog === "add"
                      ? "Add a Room, Office, Laboratory, or Restroom under an existing Building."
                      : isChildType(draft.type)
                        ? "Update this indoor location's details, or set its optional marker position inside its building."
                        : "Update this place's name, code, classification, and description. Its map position comes from its footprint in Map Editor."}
                  </p>
                </div>
              </div>
              <button
                type="button"
                aria-label="Close location dialog"
                data-modal-initial
                onClick={closeOverlay}
                className="locations-form-close"
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            </div>

            {/* Form Body */}
            <div className="locations-modal-body">
              {(error || bannerErrors.length > 0) && (
                <div className="inline-alert" role="alert" tabIndex={-1}>
                  {error}
                  {bannerErrors.length > 0 && <ul className={error ? "inline-alert-list has-lead" : "inline-alert-list"}>{bannerErrors.map(({ field, message }) => <li key={`${field}-${message}`}>{message}</li>)}</ul>}
                </div>
              )}
              <LocationDetailsFields
                draft={draft}
                allowedTypes={dialog === "add"
                  ? ["Laboratory", "Room", "Office", "Restroom"]
                  : isPlace(draft)
                    ? placeClassificationOptions()
                    : ["Laboratory", "Room", "Office", "Restroom", ...(draft.type === "Floor" ? ["Floor" as const] : [])]}
                disabledTypes={blockedReclassifications(reclassifyingChildren.length)}
                typeHelper={reclassifyingChildren.length ? reclassificationBlockedMessage(reclassifyingChildren.length) : undefined}
                errors={{ type: errorFor("type"), name: errorFor("name"), code: errorFor("code"), function: errorFor("function") }}
                onChange={setDraft}
                onTypeChange={(type) => setDraft(normalizeDraft(withLocationTypeOption(draft, type)))}
                afterType={(isChildType(draft.type) || draft.parentId !== null) && (
                <div className="locations-form-grid">
                  <ParentBuildingField
                    buildings={buildingOptions}
                    value={draft.parentId}
                    disabled={lockedParentId !== null}
                    error={errorFor("parentId")}
                    onChange={(parent) => {
                      setCustomFloorMode(false);
                      setDraft(normalizeDraft({ ...draft, parentId: parent?.id ?? null, building: parent?.name }));
                    }}
                  />
                  {lockedParentId && <p className="locations-form-note">This Building was selected from its quick-add action and is locked to preserve that context.</p>}
                  {draft.type !== "Floor" && (
                    <div>
                      <SelectField
                        label="FLOOR LEVEL"
                        aria-label="FLOOR LEVEL"
                        required
                        error={!customFloorMode ? errorFor("floor") : undefined}
                        value={customFloorMode ? "__custom__" : draft.floor ?? ""}
                        onChange={(event) => {
                          const custom = event.target.value === "__custom__";
                          setCustomFloorMode(custom);
                          setDraft({ ...draft, floor: custom ? "" : event.target.value || undefined });
                        }}
                      >
                        {/* Not a choice. The field is required, so picking
                            "None" only ever produced a validation error. It
                            stays as a hidden placeholder rather than being
                            deleted, because a record saved before the Floor
                            Level was required still has none, and an empty
                            value with no option to render would show that
                            record standing on the Ground Floor. */}
                        <option value="" disabled hidden>Select a floor level</option>
                        {floorLevelsInPhysicalOrder.map((floorLevel) => <option key={floorLevel} value={floorLevel}>{floorLevel}</option>)}
                        {dialog === "edit" && customFloorMode && <option value="__custom__">Custom Floor Level</option>}
                      </SelectField>
                      {customFloorMode && (
                        <Field label="CUSTOM FLOOR LEVEL" required value={draft.floor ?? ""} placeholder="Mezzanine" error={errorFor("floor")} onChange={(event) => setDraft({ ...draft, floor: event.target.value })} />
                      )}
                    </div>
                  )}
                </div>
              )}
              />


              {locationPolicy.classify(draft.type).kind === "indoor" && <p className="locations-form-note">
                Routing is inherited from the selected building. The map position below is an optional marker for this place inside that building.
              </p>}
              <LocationCoordinatesFields
                lat={draft.lat}
                lng={draft.lng}
                positioned={draft.positioned}
                parentLabel={draft.building}
                creating={dialog === "add"}
                busy={saving}
                onPickOnMap={isChildType(draft.type) && can(indoorPositionAction)
                  ? pickIndoorLocationOnMap
                  : undefined}
              />

              {/* Upload Box */}
              <LocationPhotoUpload
                photos={photos}
                onChange={setPhotos}
                loading={loadingPhotos}
                disabled={photoLoadFailed}
                error={photoLoadFailed
                  ? "Photos could not be loaded. Metadata can still be saved; reopen the editor to manage photos."
                  : errorFor("photo")}
              />
            </div>

            {/* Bottom Actions */}
            <div className="locations-form-actions">
              <Button variant="subtle" onClick={closeOverlay}>
                Cancel
              </Button>
              <Button loading={saving} aria-busy={saving} onClick={() => void save()}>
                {saving ? "Saving…" : "Save Location"}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {dialog === "remove" && canDelete && selected && (
        <div className="modal-backdrop locations-overlay">
          {/* The shared Modal's danger layout (red header, body, action row), so every delete confirmation in the portal looks alike. */}
          <div className="modal-card modal-md locations-modal-card" role="dialog" aria-modal="true" aria-labelledby="location-delete-title" aria-describedby="location-delete-description">
            <div className="modal-header modal-header-danger">
              <div className="flex items-center gap-3.5">
                <div className="modal-header-icon-badge">
                  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                    <line x1="12" y1="9" x2="12" y2="13" />
                    <line x1="12" y1="17" x2="12.01" y2="17" />
                  </svg>
                </div>
                <div className="modal-header-text">
                  <h2 id="location-delete-title" tabIndex={-1}>Delete location?</h2>
                  <p className="modal-subtitle">Delete {selected.name}?</p>
                </div>
              </div>
              <button type="button" className="modal-close-btn" aria-label="Close dialog" onClick={closeOverlay}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
            <div className="modal-body">
              <p id="location-delete-description" className="locations-dialog-copy">
                {selectedChildren.length > 0
                  ? `This Building contains ${selectedChildren.length} associated Indoor Locations. Deleting this Building will permanently remove it and its child Locations. This action cannot be undone.`
                  : `This will permanently delete ${selected.name} from ${selected.building ?? "campus"}${selected.floor ? ` / ${selected.floor}` : ""}. This action cannot be undone.`}
              </p>
              {error && <div className="inline-alert" role="alert" aria-live="assertive">{error}</div>}
              <PasswordConfirmationField
                confirmation={passwordConfirmation}
                disabled={deleting}
                onSubmit={() => void remove()}
              />
              <div className="modal-actions">
                <Button disabled={deleting || passwordConfirmation.confirming} data-modal-initial variant="subtle" onClick={closeOverlay}>
                  Cancel
                </Button>
                <Button variant="danger" loading={deleting || passwordConfirmation.confirming} onClick={remove}>
                  {deleting ? "Deleting…" : passwordConfirmation.confirming ? "Confirming…" : "Delete"}
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* View History Modal */}
      {dialog === "history" && selected && (
        <div className="modal-backdrop locations-overlay">
          <div className="modal-card locations-modal-card locations-dialog locations-history-dialog" role="dialog" aria-modal="true" aria-labelledby="location-history-title" aria-describedby="location-history-description">
            <h2 id="location-history-title" tabIndex={-1} className="locations-dialog-title">Audit History</h2>
            <p className="locations-history-subject">{selected.name}</p>
            <p id="location-history-description" className="locations-dialog-copy">Record changes for this location.</p>

            <div className="locations-history-list">
              {history?.items.length ? history.items.map((entry) => (
                <div key={entry.id} className="locations-history-entry">
                  <span className="locations-history-dot" aria-hidden="true" />
                  <div>
                    <div className="locations-history-when">{entry.createdAt}</div>
                    <div className="locations-history-actor">{entry.actor}</div>
                    <strong className="locations-history-action">{entry.action}</strong>
                    {entry.detail && <p className="locations-history-detail">{entry.detail}</p>}
                  </div>
                </div>
              )) : <p className="locations-history-empty">No recorded changes for this location yet.</p>}
            </div>

            <div className="locations-dialog-actions">
              <Button variant="subtle" data-modal-initial className="w-full" onClick={closeOverlay}>
                Close
              </Button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
