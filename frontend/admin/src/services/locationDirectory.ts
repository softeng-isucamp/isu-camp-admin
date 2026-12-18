import { services } from "./api";
import type { Location } from "../types";

/**
 * Shared query key for the full Locations directory used by both the Locations
 * hierarchy view and the Map Editor so navigating between them reuses one cache.
 */
export const LOCATION_DIRECTORY_QUERY_KEY = ["locations", "directory"] as const;

export async function fetchLocationDirectory(
  onPageProgress?: (fetched: number, totalPages: number) => void,
): Promise<Location[]> {
  const first = await services.locations.list("", 1, 100);
  const pages = Math.max(1, Math.ceil(first.total / first.pageSize));
  let fetched = 1;
  onPageProgress?.(fetched, pages);
  if (pages <= 1) return first.items;
  const remaining = await Promise.all(
    Array.from({ length: pages - 1 }, async (_, index) => {
      const page = await services.locations.list("", index + 2, first.pageSize);
      fetched += 1;
      onPageProgress?.(fetched, pages);
      return page;
    }),
  );
  const all: Location[] = [];
  for (const item of first.items) all.push(item);
  for (const page of remaining) {
    for (const item of page.items) all.push(item);
  }
  return all;
}
