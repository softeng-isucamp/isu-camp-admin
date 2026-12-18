import { useCallback, useSyncExternalStore } from "react";
import { useQuery, useQueryClient, type QueryClient, type UseQueryResult } from "@tanstack/react-query";
import { services } from "../../../services/api";
import { errorMessage } from "../../../services/errors";
import { fetchLocationDirectory, LOCATION_DIRECTORY_QUERY_KEY } from "../../../services/locationDirectory";
import type { Location, Pathway, RouteNode } from "../../../types";
import { echagueCampusBoundary } from "../campusBoundary";
import { deriveMapLoad, mapLoadProgressFor, type MapLoadState, type QueryLoadState } from "./mapLoadProgress";

const EMPTY_LOCATIONS: Location[] = [];
const EMPTY_NODES: RouteNode[] = [];
const EMPTY_PATHWAYS: Pathway[] = [];

export async function fetchMapData(queryClient: QueryClient) {
  const loadProgress = mapLoadProgressFor(queryClient);
  loadProgress.update({ mapStagesDone: 0 });
  let stagesDone = 0;
  const trackStage = <T,>(request: Promise<T>): Promise<T> =>
    request.then((result) => {
      stagesDone += 1;
      loadProgress.update({ mapStagesDone: stagesDone });
      return result;
    });
  // In real HTTP mode, `services.map.locations()` fetches the exact same paginated
  // `/api/locations` directory as `LOCATION_DIRECTORY_QUERY_KEY`. Sharing that query
  // deduplicates cold-load fetches (half the requests) and reuses warm cache when
  // navigating from Locations -> Map Editor (zero extra `/api/locations` requests).
  const isRealHttpMode = import.meta.env.VITE_TEST_LOCAL_ADAPTER !== "true";
  const locationsPromise = isRealHttpMode
    ? queryClient.fetchQuery({
        queryKey: LOCATION_DIRECTORY_QUERY_KEY,
        staleTime: 30_000,
        queryFn: () => {
          loadProgress.update({ directoryDetail: undefined });
          return fetchLocationDirectory((fetched, pages) => {
            loadProgress.update({ directoryDetail: `${fetched} of ${pages} pages` });
          });
        },
      })
    : services.map.locations();
  const [buildings, locations, nodes, pathways] = await Promise.all([
    trackStage(services.map.buildings()),
    trackStage(locationsPromise),
    trackStage(services.map.nodes()),
    trackStage(services.map.pathways()),
  ]);
  return { buildings, locations, nodes, pathways };
}

const queryLoadState = (query: UseQueryResult<unknown>): QueryLoadState => ({
  hasData: query.data !== undefined,
  fetching: query.isFetching,
  // A refetch that fails keeps the data on screen; only a load with nothing to show is an error.
  error: query.isError && query.data === undefined
    ? errorMessage(query.error, "The Map Editor data couldn't be loaded. Please try again.")
    : null,
  retrying: query.isFetching && query.failureCount > 0,
});

/**
 * The directory data the Map Editor loads: the map records and the full
 * Locations directory, plus the campus boundary and how far loading has got.
 * Session changes are layered on top by `useSessionMapData`.
 */
export function useMapData() {
  const queryClient = useQueryClient();
  const loadProgress = mapLoadProgressFor(queryClient);
  const mapQuery = useQuery({
    queryKey: ["map"],
    queryFn: () => fetchMapData(queryClient),
  });
  const directoryQuery = useQuery({
    queryKey: LOCATION_DIRECTORY_QUERY_KEY,
    queryFn: async () => {
      loadProgress.update({ directoryDetail: undefined });
      return fetchLocationDirectory((fetched, pages) => {
        loadProgress.update({ directoryDetail: `${fetched} of ${pages} pages` });
      });
    },
    retry: false,
  });
  const { data } = mapQuery;
  const { data: locationDirectory } = directoryQuery;

  const progress = useSyncExternalStore(loadProgress.subscribe, loadProgress.getSnapshot);
  const mapState = queryLoadState(mapQuery);
  const directoryState = queryLoadState(directoryQuery);
  const derivedLoad = deriveMapLoad({ map: mapState, directory: directoryState, progress });
  const { refetch: refetchMap } = mapQuery;
  const { refetch: refetchDirectory } = directoryQuery;
  // Retry re-runs only the query that failed.
  const retry = useCallback(() => {
    if (mapState.error) void refetchMap();
    if (directoryState.error) void refetchDirectory();
  }, [mapState.error, directoryState.error, refetchMap, refetchDirectory]);

  const load: MapLoadState = { ...derivedLoad, retry };

  const directoryLocations = data?.locations ?? EMPTY_LOCATIONS;
  const directoryNodes = data?.nodes ?? EMPTY_NODES;
  const directoryPathways = data?.pathways ?? EMPTY_PATHWAYS;
  // The campus boundary is used below for validation and navigation bounds.
  const campusBoundary = echagueCampusBoundary;

  return {
    data,
    locationDirectory,
    directoryLocations,
    directoryNodes,
    directoryPathways,
    campusBoundary,
    load,
  };
}
