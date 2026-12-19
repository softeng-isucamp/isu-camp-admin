import { backendLocationType } from "../../lib/locationPolicy";
import type { Building, Location, Pathway, RouteNode } from "../../types";
import type { MapPoint } from "./campusBoundary";

export type CanvasSelectionType = "location" | "node" | "pathway" | "building";

interface SelectionCandidateDetails {
  label: string;
  kindLabel: string;
  distance: number;
}

export type SelectionCandidate =
  | (SelectionCandidateDetails & { id: string; type: "location"; locationType: Location["type"] })
  | (SelectionCandidateDetails & { id: string; type: Exclude<CanvasSelectionType, "location">; locationType?: never });

interface SelectionCandidatesInput {
  locations: Location[];
  nodes: RouteNode[];
  pathways: Pathway[];
  buildings: Building[];
}

const DEFAULT_MAX_DISTANCE = 0.00005; // Approximate search radius in degrees (~5 meters)
const GRID_CELL_SIZE = 0.0002; // 4x default maxDistance so queries visit at most 4-9 cells
const INV_CELL_SIZE = 1 / GRID_CELL_SIZE;
const CELL_QUERY_EPS = 1e-12;
const MAX_DENSE_CELLS = 65_536;
const MAX_CELLS_PER_ITEM = 64;
const COORD_PACK_OFFSET = 1_048_576;
const COORD_PACK_STRIDE = 2_097_152;

function packCellKey(row: number, col: number): number {
  return (row + COORD_PACK_OFFSET) * COORD_PACK_STRIDE + (col + COORD_PACK_OFFSET);
}

interface PointGrid {
  dense: boolean;
  minR: number;
  maxR: number;
  minC: number;
  maxC: number;
  cols: number;
  cellOffsets: Int32Array;
  sparseCells: Map<number, number[]> | null;
  items: Int32Array;
  lats: Float64Array;
  lngs: Float64Array;
}

interface AabbGrid {
  dense: boolean;
  minR: number;
  maxR: number;
  minC: number;
  maxC: number;
  cols: number;
  cellOffsets: Int32Array;
  sparseCells: Map<number, number[]> | null;
  items: Int32Array;
  overflow: Int32Array;
  stamps: Int32Array;
  stamp: number;
}

interface PreparedPathway {
  pathway: Pathway;
  coords: Float64Array;
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
}

interface PreparedBuilding {
  building: Building;
  coords: Float64Array;
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
}

interface CachedLocationsIndex {
  locations: Location[];
  grid: PointGrid;
}

interface CachedNodesIndex {
  nodes: RouteNode[];
  nodeById: Map<string, RouteNode>;
  grid: PointGrid;
}

interface CachedPathwaysIndex {
  entries: PreparedPathway[];
  grid: AabbGrid;
}

interface CachedBuildingsIndex {
  entries: PreparedBuilding[];
  grid: AabbGrid;
}

const EMPTY_INT32 = new Int32Array(0);
const EMPTY_FLOAT64 = new Float64Array(0);

const EMPTY_POINT_GRID: PointGrid = {
  dense: true,
  minR: 0,
  maxR: -1,
  minC: 0,
  maxC: -1,
  cols: 0,
  cellOffsets: EMPTY_INT32,
  sparseCells: null,
  items: EMPTY_INT32,
  lats: EMPTY_FLOAT64,
  lngs: EMPTY_FLOAT64,
};

const EMPTY_AABB_GRID: AabbGrid = {
  dense: true,
  minR: 0,
  maxR: -1,
  minC: 0,
  maxC: -1,
  cols: 0,
  cellOffsets: EMPTY_INT32,
  sparseCells: null,
  items: EMPTY_INT32,
  overflow: EMPTY_INT32,
  stamps: EMPTY_INT32,
  stamp: 0,
};

const locationsIndexCache = new WeakMap<Location[], CachedLocationsIndex>();
const nodesIndexCache = new WeakMap<RouteNode[], CachedNodesIndex>();
const pathwaysIndexCache = new WeakMap<Pathway[], WeakMap<RouteNode[], CachedPathwaysIndex>>();
const buildingsIndexCache = new WeakMap<Building[], CachedBuildingsIndex>();

function nextStamp(grid: AabbGrid): number {
  let stamp = grid.stamp + 1;
  if (stamp === 0x7fffffff) {
    grid.stamps.fill(0);
    stamp = 1;
  }
  grid.stamp = stamp;
  return stamp;
}

function buildPointGrid(lats: Float64Array, lngs: Float64Array, validIndices: number[]): PointGrid {
  const count = validIndices.length;
  if (count === 0) return EMPTY_POINT_GRID;

  let minR = Infinity;
  let maxR = -Infinity;
  let minC = Infinity;
  let maxC = -Infinity;
  for (let i = 0; i < count; i += 1) {
    const idx = validIndices[i];
    const r = Math.floor(lats[idx] * INV_CELL_SIZE);
    const c = Math.floor(lngs[idx] * INV_CELL_SIZE);
    if (r < minR) minR = r;
    if (r > maxR) maxR = r;
    if (c < minC) minC = c;
    if (c > maxC) maxC = c;
  }

  const rows = maxR - minR + 1;
  const cols = maxC - minC + 1;
  const totalCells = rows * cols;

  if (totalCells <= MAX_DENSE_CELLS) {
    const counts = new Int32Array(totalCells);
    for (let i = 0; i < count; i += 1) {
      const idx = validIndices[i];
      const r = Math.floor(lats[idx] * INV_CELL_SIZE) - minR;
      const c = Math.floor(lngs[idx] * INV_CELL_SIZE) - minC;
      counts[r * cols + c] += 1;
    }
    const cellOffsets = new Int32Array(totalCells + 1);
    for (let i = 0; i < totalCells; i += 1) {
      cellOffsets[i + 1] = cellOffsets[i] + counts[i];
    }
    const cursor = cellOffsets.slice(0, totalCells);
    const items = new Int32Array(count);
    for (let i = 0; i < count; i += 1) {
      const idx = validIndices[i];
      const r = Math.floor(lats[idx] * INV_CELL_SIZE) - minR;
      const c = Math.floor(lngs[idx] * INV_CELL_SIZE) - minC;
      const cellIdx = r * cols + c;
      items[cursor[cellIdx]] = idx;
      cursor[cellIdx] += 1;
    }
    return {
      dense: true,
      minR,
      maxR,
      minC,
      maxC,
      cols,
      cellOffsets,
      sparseCells: null,
      items,
      lats,
      lngs,
    };
  }

  const sparseCells = new Map<number, number[]>();
  for (let i = 0; i < count; i += 1) {
    const idx = validIndices[i];
    const key = packCellKey(
      Math.floor(lats[idx] * INV_CELL_SIZE),
      Math.floor(lngs[idx] * INV_CELL_SIZE),
    );
    let bucket = sparseCells.get(key);
    if (!bucket) {
      bucket = [];
      sparseCells.set(key, bucket);
    }
    bucket.push(idx);
  }
  return {
    dense: false,
    minR,
    maxR,
    minC,
    maxC,
    cols: 0,
    cellOffsets: EMPTY_INT32,
    sparseCells,
    items: EMPTY_INT32,
    lats,
    lngs,
  };
}

function buildAabbGrid(
  count: number,
  minLats: Float64Array,
  maxLats: Float64Array,
  minLngs: Float64Array,
  maxLngs: Float64Array,
  valid: Uint8Array,
): AabbGrid {
  if (count === 0) return EMPTY_AABB_GRID;

  let minR = Infinity;
  let maxR = -Infinity;
  let minC = Infinity;
  let maxC = -Infinity;
  let hasAny = false;
  const overflowList: number[] = [];

  for (let i = 0; i < count; i += 1) {
    if (valid[i] === 0) continue;
    const r0 = Math.floor(minLats[i] * INV_CELL_SIZE);
    const r1 = Math.floor(maxLats[i] * INV_CELL_SIZE);
    const c0 = Math.floor(minLngs[i] * INV_CELL_SIZE);
    const c1 = Math.floor(maxLngs[i] * INV_CELL_SIZE);
    if ((r1 - r0 + 1) * (c1 - c0 + 1) > MAX_CELLS_PER_ITEM) {
      overflowList.push(i);
      continue;
    }
    hasAny = true;
    if (r0 < minR) minR = r0;
    if (r1 > maxR) maxR = r1;
    if (c0 < minC) minC = c0;
    if (c1 > maxC) maxC = c1;
  }

  const overflow = overflowList.length > 0 ? Int32Array.from(overflowList) : EMPTY_INT32;
  const stamps = new Int32Array(count);

  if (!hasAny) {
    return {
      dense: true,
      minR: 0,
      maxR: -1,
      minC: 0,
      maxC: -1,
      cols: 0,
      cellOffsets: EMPTY_INT32,
      sparseCells: null,
      items: EMPTY_INT32,
      overflow,
      stamps,
      stamp: 0,
    };
  }

  const rows = maxR - minR + 1;
  const cols = maxC - minC + 1;
  const totalCells = rows * cols;

  if (totalCells <= MAX_DENSE_CELLS) {
    const counts = new Int32Array(totalCells);
    let totalRefs = 0;
    for (let i = 0; i < count; i += 1) {
      if (valid[i] === 0) continue;
      const r0 = Math.floor(minLats[i] * INV_CELL_SIZE);
      const r1 = Math.floor(maxLats[i] * INV_CELL_SIZE);
      const c0 = Math.floor(minLngs[i] * INV_CELL_SIZE);
      const c1 = Math.floor(maxLngs[i] * INV_CELL_SIZE);
      const span = (r1 - r0 + 1) * (c1 - c0 + 1);
      if (span > MAX_CELLS_PER_ITEM) continue;
      totalRefs += span;
      for (let r = r0; r <= r1; r += 1) {
        const rowBase = (r - minR) * cols;
        for (let c = c0; c <= c1; c += 1) {
          counts[rowBase + (c - minC)] += 1;
        }
      }
    }

    const cellOffsets = new Int32Array(totalCells + 1);
    for (let i = 0; i < totalCells; i += 1) {
      cellOffsets[i + 1] = cellOffsets[i] + counts[i];
    }
    const cursor = cellOffsets.slice(0, totalCells);
    const items = new Int32Array(totalRefs);
    for (let i = 0; i < count; i += 1) {
      if (valid[i] === 0) continue;
      const r0 = Math.floor(minLats[i] * INV_CELL_SIZE);
      const r1 = Math.floor(maxLats[i] * INV_CELL_SIZE);
      const c0 = Math.floor(minLngs[i] * INV_CELL_SIZE);
      const c1 = Math.floor(maxLngs[i] * INV_CELL_SIZE);
      if ((r1 - r0 + 1) * (c1 - c0 + 1) > MAX_CELLS_PER_ITEM) continue;
      for (let r = r0; r <= r1; r += 1) {
        const rowBase = (r - minR) * cols;
        for (let c = c0; c <= c1; c += 1) {
          const cellIdx = rowBase + (c - minC);
          items[cursor[cellIdx]] = i;
          cursor[cellIdx] += 1;
        }
      }
    }

    return {
      dense: true,
      minR,
      maxR,
      minC,
      maxC,
      cols,
      cellOffsets,
      sparseCells: null,
      items,
      overflow,
      stamps,
      stamp: 0,
    };
  }

  const sparseCells = new Map<number, number[]>();
  for (let i = 0; i < count; i += 1) {
    if (valid[i] === 0) continue;
    const r0 = Math.floor(minLats[i] * INV_CELL_SIZE);
    const r1 = Math.floor(maxLats[i] * INV_CELL_SIZE);
    const c0 = Math.floor(minLngs[i] * INV_CELL_SIZE);
    const c1 = Math.floor(maxLngs[i] * INV_CELL_SIZE);
    if ((r1 - r0 + 1) * (c1 - c0 + 1) > MAX_CELLS_PER_ITEM) continue;
    for (let r = r0; r <= r1; r += 1) {
      for (let c = c0; c <= c1; c += 1) {
        const key = packCellKey(r, c);
        let bucket = sparseCells.get(key);
        if (!bucket) {
          bucket = [];
          sparseCells.set(key, bucket);
        }
        bucket.push(i);
      }
    }
  }

  return {
    dense: false,
    minR,
    maxR,
    minC,
    maxC,
    cols: 0,
    cellOffsets: EMPTY_INT32,
    sparseCells,
    items: EMPTY_INT32,
    overflow,
    stamps,
    stamp: 0,
  };
}

function getLocationsIndex(locations: Location[]): CachedLocationsIndex {
  const cached = locationsIndexCache.get(locations);
  if (cached) return cached;

  const lats = new Float64Array(locations.length);
  const lngs = new Float64Array(locations.length);
  const validIndices: number[] = [];
  for (let i = 0; i < locations.length; i += 1) {
    const location = locations[i];
    if (location.lat !== null && location.lng !== null) {
      lats[i] = location.lat;
      lngs[i] = location.lng;
      validIndices.push(i);
    }
  }

  const index: CachedLocationsIndex = {
    locations,
    grid: buildPointGrid(lats, lngs, validIndices),
  };
  locationsIndexCache.set(locations, index);
  return index;
}

function getNodesIndex(nodes: RouteNode[]): CachedNodesIndex {
  const cached = nodesIndexCache.get(nodes);
  if (cached) return cached;

  const nodeById = new Map<string, RouteNode>();
  const lats = new Float64Array(nodes.length);
  const lngs = new Float64Array(nodes.length);
  const validIndices: number[] = new Array(nodes.length);
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    nodeById.set(node.id, node);
    lats[i] = node.lat;
    lngs[i] = node.lng;
    validIndices[i] = i;
  }

  const index: CachedNodesIndex = {
    nodes,
    nodeById,
    grid: buildPointGrid(lats, lngs, validIndices),
  };
  nodesIndexCache.set(nodes, index);
  return index;
}

function getPathwaysIndex(pathways: Pathway[], nodes: RouteNode[]): CachedPathwaysIndex {
  let byNodes = pathwaysIndexCache.get(pathways);
  if (!byNodes) {
    byNodes = new WeakMap<RouteNode[], CachedPathwaysIndex>();
    pathwaysIndexCache.set(pathways, byNodes);
  }
  const cached = byNodes.get(nodes);
  if (cached) return cached;

  const { nodeById } = getNodesIndex(nodes);
  const count = pathways.length;
  const entries: PreparedPathway[] = new Array(count);
  const minLats = new Float64Array(count);
  const maxLats = new Float64Array(count);
  const minLngs = new Float64Array(count);
  const maxLngs = new Float64Array(count);
  const valid = new Uint8Array(count);

  for (let i = 0; i < count; i += 1) {
    const pathway = pathways[i];
    const source = nodeById.get(pathway.sourceNodeId);
    const destination = nodeById.get(pathway.destinationNodeId);
    const pathPoints = pathway.pathPoints;
    const pointCount = (source ? 1 : 0) + pathPoints.length + (destination ? 1 : 0);
    const coords = new Float64Array(pointCount * 2);
    let offset = 0;
    let minLat = Infinity;
    let maxLat = -Infinity;
    let minLng = Infinity;
    let maxLng = -Infinity;

    if (source) {
      const lat = source.lat;
      const lng = source.lng;
      coords[offset] = lat;
      coords[offset + 1] = lng;
      offset += 2;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
      if (lng < minLng) minLng = lng;
      if (lng > maxLng) maxLng = lng;
    }

    for (let j = 0; j < pathPoints.length; j += 1) {
      const lat = pathPoints[j][0];
      const lng = pathPoints[j][1];
      coords[offset] = lat;
      coords[offset + 1] = lng;
      offset += 2;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
      if (lng < minLng) minLng = lng;
      if (lng > maxLng) maxLng = lng;
    }

    if (destination) {
      const lat = destination.lat;
      const lng = destination.lng;
      coords[offset] = lat;
      coords[offset + 1] = lng;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
      if (lng < minLng) minLng = lng;
      if (lng > maxLng) maxLng = lng;
    }

    entries[i] = { pathway, coords, minLat, maxLat, minLng, maxLng };
    if (pointCount > 0) {
      valid[i] = 1;
      minLats[i] = minLat;
      maxLats[i] = maxLat;
      minLngs[i] = minLng;
      maxLngs[i] = maxLng;
    }
  }

  const index: CachedPathwaysIndex = {
    entries,
    grid: buildAabbGrid(count, minLats, maxLats, minLngs, maxLngs, valid),
  };
  byNodes.set(nodes, index);
  return index;
}

function getBuildingsIndex(buildings: Building[]): CachedBuildingsIndex {
  const cached = buildingsIndexCache.get(buildings);
  if (cached) return cached;

  const count = buildings.length;
  const entries: PreparedBuilding[] = new Array(count);
  const minLats = new Float64Array(count);
  const maxLats = new Float64Array(count);
  const minLngs = new Float64Array(count);
  const maxLngs = new Float64Array(count);
  const valid = new Uint8Array(count);

  for (let i = 0; i < count; i += 1) {
    const building = buildings[i];
    const points = building.points;
    const coords = new Float64Array(points.length * 2);
    let minLat = Infinity;
    let maxLat = -Infinity;
    let minLng = Infinity;
    let maxLng = -Infinity;
    for (let j = 0; j < points.length; j += 1) {
      const lat = points[j][0];
      const lng = points[j][1];
      coords[j * 2] = lat;
      coords[j * 2 + 1] = lng;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
      if (lng < minLng) minLng = lng;
      if (lng > maxLng) maxLng = lng;
    }
    entries[i] = { building, coords, minLat, maxLat, minLng, maxLng };
    if (points.length > 0) {
      valid[i] = 1;
      minLats[i] = minLat;
      maxLats[i] = maxLat;
      minLngs[i] = minLng;
      maxLngs[i] = maxLng;
    }
  }

  const index: CachedBuildingsIndex = {
    entries,
    grid: buildAabbGrid(count, minLats, maxLats, minLngs, maxLngs, valid),
  };
  buildingsIndexCache.set(buildings, index);
  return index;
}

function pointInFlatCoords(pointLat: number, pointLng: number, coords: Float64Array): boolean {
  let inside = false;
  const len = coords.length;
  for (let i = 0, j = len - 2; i < len; j = i, i += 2) {
    const lat = coords[i];
    const lng = coords[i + 1];
    const previousLat = coords[j];
    const previousLng = coords[j + 1];
    if (
      (lng > pointLng) !== (previousLng > pointLng)
      && pointLat < ((previousLat - lat) * (pointLng - lng)) / (previousLng - lng) + lat
    ) {
      inside = !inside;
    }
  }
  return inside;
}

const distanceToSegmentSq = (
  pointLat: number,
  pointLng: number,
  startLat: number,
  startLng: number,
  endLat: number,
  endLng: number,
): number => {
  const latitudeDelta = endLat - startLat;
  const longitudeDelta = endLng - startLng;
  const lengthSquared = latitudeDelta * latitudeDelta + longitudeDelta * longitudeDelta;
  if (lengthSquared === 0) {
    const dLat = pointLat - startLat;
    const dLng = pointLng - startLng;
    return dLat * dLat + dLng * dLng;
  }
  let projection = ((pointLat - startLat) * latitudeDelta + (pointLng - startLng) * longitudeDelta) / lengthSquared;
  if (projection < 0) projection = 0;
  else if (projection > 1) projection = 1;
  const dLat = pointLat - (startLat + projection * latitudeDelta);
  const dLng = pointLng - (startLng + projection * longitudeDelta);
  return dLat * dLat + dLng * dLng;
};

function testPathwayCandidate(
  entry: PreparedPathway,
  anchorLat: number,
  anchorLng: number,
  maxDistance: number,
  maxDistanceSq: number,
  candidates: SelectionCandidate[],
): void {
  if (
    anchorLat <= entry.minLat - maxDistance
    || anchorLat >= entry.maxLat + maxDistance
    || anchorLng <= entry.minLng - maxDistance
    || anchorLng >= entry.maxLng + maxDistance
  ) {
    return;
  }

  const coords = entry.coords;
  let bestDistSq = Infinity;
  if (coords.length === 2) {
    const dLat = coords[0] - anchorLat;
    const dLng = coords[1] - anchorLng;
    bestDistSq = dLat * dLat + dLng * dLng;
  } else {
    for (let j = 0; j < coords.length - 2; j += 2) {
      const startLat = coords[j];
      const startLng = coords[j + 1];
      const endLat = coords[j + 2];
      const endLng = coords[j + 3];
      const segMinLat = startLat < endLat ? startLat : endLat;
      const segMaxLat = startLat > endLat ? startLat : endLat;
      const segMinLng = startLng < endLng ? startLng : endLng;
      const segMaxLng = startLng > endLng ? startLng : endLng;
      if (
        anchorLat <= segMinLat - maxDistance
        || anchorLat >= segMaxLat + maxDistance
        || anchorLng <= segMinLng - maxDistance
        || anchorLng >= segMaxLng + maxDistance
      ) {
        continue;
      }
      const distSq = distanceToSegmentSq(anchorLat, anchorLng, startLat, startLng, endLat, endLng);
      if (distSq < bestDistSq) bestDistSq = distSq;
    }
  }

  if (bestDistSq < maxDistanceSq) {
    candidates.push({
      id: entry.pathway.id,
      type: "pathway",
      label: entry.pathway.name,
      kindLabel: "Pathway",
      distance: Math.sqrt(bestDistSq),
    });
  }
}

function testBuildingCandidate(
  entry: PreparedBuilding,
  anchorLat: number,
  anchorLng: number,
  maxDistance: number,
  maxDistanceSq: number,
  candidates: SelectionCandidate[],
): void {
  if (
    anchorLat <= entry.minLat - maxDistance
    || anchorLat >= entry.maxLat + maxDistance
    || anchorLng <= entry.minLng - maxDistance
    || anchorLng >= entry.maxLng + maxDistance
  ) {
    return;
  }

  const coords = entry.coords;
  const building = entry.building;
  if (pointInFlatCoords(anchorLat, anchorLng, coords)) {
    candidates.push({
      id: building.id,
      type: "building",
      label: building.name,
      kindLabel: "Building",
      distance: 0,
    });
    return;
  }

  let bestDistSq = Infinity;
  const len = coords.length;
  for (let j = 0; j < len; j += 2) {
    const next = j + 2 < len ? j + 2 : 0;
    const startLat = coords[j];
    const startLng = coords[j + 1];
    const endLat = coords[next];
    const endLng = coords[next + 1];
    const segMinLat = startLat < endLat ? startLat : endLat;
    const segMaxLat = startLat > endLat ? startLat : endLat;
    const segMinLng = startLng < endLng ? startLng : endLng;
    const segMaxLng = startLng > endLng ? startLng : endLng;
    if (
      anchorLat <= segMinLat - maxDistance
      || anchorLat >= segMaxLat + maxDistance
      || anchorLng <= segMinLng - maxDistance
      || anchorLng >= segMaxLng + maxDistance
    ) {
      continue;
    }
    const distSq = distanceToSegmentSq(anchorLat, anchorLng, startLat, startLng, endLat, endLng);
    if (distSq < bestDistSq) bestDistSq = distSq;
  }

  if (bestDistSq < maxDistanceSq) {
    candidates.push({
      id: building.id,
      type: "building",
      label: building.name,
      kindLabel: "Building",
      distance: Math.sqrt(bestDistSq),
    });
  }
}

/**
 * Finds the nearest RouteNode within maxDistance degrees using the cached spatial grid.
 */
export function findNearestRouteNode(
  anchor: MapPoint,
  nodes: RouteNode[],
  maxDistance = DEFAULT_MAX_DISTANCE,
): RouteNode | null {
  if (nodes.length === 0 || maxDistance <= 0) return null;

  const anchorLat = anchor[0];
  const anchorLng = anchor[1];
  const maxDistanceSq = maxDistance * maxDistance;
  const { grid } = getNodesIndex(nodes);

  const rawRMin = Math.floor((anchorLat - maxDistance - CELL_QUERY_EPS) * INV_CELL_SIZE);
  const rawRMax = Math.floor((anchorLat + maxDistance + CELL_QUERY_EPS) * INV_CELL_SIZE);
  const rawCMin = Math.floor((anchorLng - maxDistance - CELL_QUERY_EPS) * INV_CELL_SIZE);
  const rawCMax = Math.floor((anchorLng + maxDistance + CELL_QUERY_EPS) * INV_CELL_SIZE);

  const rMin = rawRMin > grid.minR ? rawRMin : grid.minR;
  const rMax = rawRMax < grid.maxR ? rawRMax : grid.maxR;
  const cMin = rawCMin > grid.minC ? rawCMin : grid.minC;
  const cMax = rawCMax < grid.maxC ? rawCMax : grid.maxC;
  if (rMin > rMax || cMin > cMax) return null;

  let bestIdx = -1;
  let bestDistSq = maxDistanceSq;
  const lats = grid.lats;
  const lngs = grid.lngs;

  const queryCells = (rMax - rMin + 1) * (cMax - cMin + 1);
  if (queryCells > nodes.length && queryCells > 256) {
    for (let i = 0; i < nodes.length; i += 1) {
      const dLat = lats[i] - anchorLat;
      const dLng = lngs[i] - anchorLng;
      if (dLat <= -maxDistance || dLat >= maxDistance || dLng <= -maxDistance || dLng >= maxDistance) continue;
      const distSq = dLat * dLat + dLng * dLng;
      if (distSq < bestDistSq) {
        bestDistSq = distSq;
        bestIdx = i;
      }
    }
    return bestIdx === -1 ? null : nodes[bestIdx];
  }

  if (grid.dense) {
    const { cols, cellOffsets, items, minR, minC } = grid;
    for (let r = rMin; r <= rMax; r += 1) {
      const rowBase = (r - minR) * cols;
      for (let c = cMin; c <= cMax; c += 1) {
        const cellIdx = rowBase + (c - minC);
        const start = cellOffsets[cellIdx];
        const end = cellOffsets[cellIdx + 1];
        for (let k = start; k < end; k += 1) {
          const idx = items[k];
          const dLat = lats[idx] - anchorLat;
          const dLng = lngs[idx] - anchorLng;
          if (dLat <= -maxDistance || dLat >= maxDistance || dLng <= -maxDistance || dLng >= maxDistance) continue;
          const distSq = dLat * dLat + dLng * dLng;
          if (distSq < bestDistSq) {
            bestDistSq = distSq;
            bestIdx = idx;
          }
        }
      }
    }
  } else {
    const sparseCells = grid.sparseCells!;
    for (let r = rMin; r <= rMax; r += 1) {
      for (let c = cMin; c <= cMax; c += 1) {
        const bucket = sparseCells.get(packCellKey(r, c));
        if (!bucket) continue;
        for (let k = 0; k < bucket.length; k += 1) {
          const idx = bucket[k];
          const dLat = lats[idx] - anchorLat;
          const dLng = lngs[idx] - anchorLng;
          if (dLat <= -maxDistance || dLat >= maxDistance || dLng <= -maxDistance || dLng >= maxDistance) continue;
          const distSq = dLat * dLat + dLng * dLng;
          if (distSq < bestDistSq) {
            bestDistSq = distSq;
            bestIdx = idx;
          }
        }
      }
    }
  }

  return bestIdx === -1 ? null : nodes[bestIdx];
}

/**
 * Finds selection candidates near a given anchor point.
 * Used for disambiguation when multiple objects are near a click location.
 */
export function findSelectionCandidates(
  anchor: MapPoint,
  collections: SelectionCandidatesInput,
  maxDistance: number = DEFAULT_MAX_DISTANCE,
): SelectionCandidate[] {
  const candidates: SelectionCandidate[] = [];
  const maxDistanceSq = maxDistance * maxDistance;
  const anchorLat = anchor[0];
  const anchorLng = anchor[1];

  const rawRMin = Math.floor((anchorLat - maxDistance - CELL_QUERY_EPS) * INV_CELL_SIZE);
  const rawRMax = Math.floor((anchorLat + maxDistance + CELL_QUERY_EPS) * INV_CELL_SIZE);
  const rawCMin = Math.floor((anchorLng - maxDistance - CELL_QUERY_EPS) * INV_CELL_SIZE);
  const rawCMax = Math.floor((anchorLng + maxDistance + CELL_QUERY_EPS) * INV_CELL_SIZE);

  // Search locations via point spatial grid
  const locations = collections.locations;
  if (locations.length > 0) {
    const { grid } = getLocationsIndex(locations);
    const rMin = rawRMin > grid.minR ? rawRMin : grid.minR;
    const rMax = rawRMax < grid.maxR ? rawRMax : grid.maxR;
    const cMin = rawCMin > grid.minC ? rawCMin : grid.minC;
    const cMax = rawCMax < grid.maxC ? rawCMax : grid.maxC;
    if (rMin <= rMax && cMin <= cMax) {
      const lats = grid.lats;
      const lngs = grid.lngs;
      if (grid.dense) {
        const { cols, cellOffsets, items, minR, minC } = grid;
        for (let r = rMin; r <= rMax; r += 1) {
          const rowBase = (r - minR) * cols;
          for (let c = cMin; c <= cMax; c += 1) {
            const cellIdx = rowBase + (c - minC);
            const start = cellOffsets[cellIdx];
            const end = cellOffsets[cellIdx + 1];
            for (let k = start; k < end; k += 1) {
              const idx = items[k];
              const dLat = lats[idx] - anchorLat;
              const dLng = lngs[idx] - anchorLng;
              if (dLat <= -maxDistance || dLat >= maxDistance || dLng <= -maxDistance || dLng >= maxDistance) continue;
              const distSq = dLat * dLat + dLng * dLng;
              if (distSq < maxDistanceSq) {
                const location = locations[idx];
                candidates.push({
                  id: location.id,
                  type: "location",
                  locationType: location.type,
                  label: location.name,
                  kindLabel: backendLocationType(location) ?? "Unclassified",
                  distance: Math.sqrt(distSq),
                });
              }
            }
          }
        }
      } else {
        const sparseCells = grid.sparseCells!;
        for (let r = rMin; r <= rMax; r += 1) {
          for (let c = cMin; c <= cMax; c += 1) {
            const bucket = sparseCells.get(packCellKey(r, c));
            if (!bucket) continue;
            for (let k = 0; k < bucket.length; k += 1) {
              const idx = bucket[k];
              const dLat = lats[idx] - anchorLat;
              const dLng = lngs[idx] - anchorLng;
              if (dLat <= -maxDistance || dLat >= maxDistance || dLng <= -maxDistance || dLng >= maxDistance) continue;
              const distSq = dLat * dLat + dLng * dLng;
              if (distSq < maxDistanceSq) {
                const location = locations[idx];
                candidates.push({
                  id: location.id,
                  type: "location",
                  locationType: location.type,
                  label: location.name,
                  kindLabel: backendLocationType(location) ?? "Unclassified",
                  distance: Math.sqrt(distSq),
                });
              }
            }
          }
        }
      }
    }
  }

  // Search nodes via point spatial grid
  const nodes = collections.nodes;
  if (nodes.length > 0) {
    const { grid } = getNodesIndex(nodes);
    const rMin = rawRMin > grid.minR ? rawRMin : grid.minR;
    const rMax = rawRMax < grid.maxR ? rawRMax : grid.maxR;
    const cMin = rawCMin > grid.minC ? rawCMin : grid.minC;
    const cMax = rawCMax < grid.maxC ? rawCMax : grid.maxC;
    if (rMin <= rMax && cMin <= cMax) {
      const lats = grid.lats;
      const lngs = grid.lngs;
      if (grid.dense) {
        const { cols, cellOffsets, items, minR, minC } = grid;
        for (let r = rMin; r <= rMax; r += 1) {
          const rowBase = (r - minR) * cols;
          for (let c = cMin; c <= cMax; c += 1) {
            const cellIdx = rowBase + (c - minC);
            const start = cellOffsets[cellIdx];
            const end = cellOffsets[cellIdx + 1];
            for (let k = start; k < end; k += 1) {
              const idx = items[k];
              const dLat = lats[idx] - anchorLat;
              const dLng = lngs[idx] - anchorLng;
              if (dLat <= -maxDistance || dLat >= maxDistance || dLng <= -maxDistance || dLng >= maxDistance) continue;
              const distSq = dLat * dLat + dLng * dLng;
              if (distSq < maxDistanceSq) {
                const node = nodes[idx];
                candidates.push({
                  id: node.id,
                  type: "node",
                  label: node.name,
                  kindLabel: "Route Node",
                  distance: Math.sqrt(distSq),
                });
              }
            }
          }
        }
      } else {
        const sparseCells = grid.sparseCells!;
        for (let r = rMin; r <= rMax; r += 1) {
          for (let c = cMin; c <= cMax; c += 1) {
            const bucket = sparseCells.get(packCellKey(r, c));
            if (!bucket) continue;
            for (let k = 0; k < bucket.length; k += 1) {
              const idx = bucket[k];
              const dLat = lats[idx] - anchorLat;
              const dLng = lngs[idx] - anchorLng;
              if (dLat <= -maxDistance || dLat >= maxDistance || dLng <= -maxDistance || dLng >= maxDistance) continue;
              const distSq = dLat * dLat + dLng * dLng;
              if (distSq < maxDistanceSq) {
                const node = nodes[idx];
                candidates.push({
                  id: node.id,
                  type: "node",
                  label: node.name,
                  kindLabel: "Route Node",
                  distance: Math.sqrt(distSq),
                });
              }
            }
          }
        }
      }
    }
  }

  // Search pathways by proximity to their complete rendered geometry.
  const pathways = collections.pathways;
  if (pathways.length > 0) {
    const { entries, grid } = getPathwaysIndex(pathways, nodes);
    const stamp = nextStamp(grid);
    const stamps = grid.stamps;
    const rMin = rawRMin > grid.minR ? rawRMin : grid.minR;
    const rMax = rawRMax < grid.maxR ? rawRMax : grid.maxR;
    const cMin = rawCMin > grid.minC ? rawCMin : grid.minC;
    const cMax = rawCMax < grid.maxC ? rawCMax : grid.maxC;

    if (rMin <= rMax && cMin <= cMax) {
      if (grid.dense) {
        const { cols, cellOffsets, items, minR, minC } = grid;
        for (let r = rMin; r <= rMax; r += 1) {
          const rowBase = (r - minR) * cols;
          for (let c = cMin; c <= cMax; c += 1) {
            const cellIdx = rowBase + (c - minC);
            const start = cellOffsets[cellIdx];
            const end = cellOffsets[cellIdx + 1];
            for (let k = start; k < end; k += 1) {
              const idx = items[k];
              if (stamps[idx] === stamp) continue;
              stamps[idx] = stamp;
              testPathwayCandidate(entries[idx], anchorLat, anchorLng, maxDistance, maxDistanceSq, candidates);
            }
          }
        }
      } else {
        const sparseCells = grid.sparseCells!;
        for (let r = rMin; r <= rMax; r += 1) {
          for (let c = cMin; c <= cMax; c += 1) {
            const bucket = sparseCells.get(packCellKey(r, c));
            if (!bucket) continue;
            for (let k = 0; k < bucket.length; k += 1) {
              const idx = bucket[k];
              if (stamps[idx] === stamp) continue;
              stamps[idx] = stamp;
              testPathwayCandidate(entries[idx], anchorLat, anchorLng, maxDistance, maxDistanceSq, candidates);
            }
          }
        }
      }
    }

    const overflow = grid.overflow;
    for (let k = 0; k < overflow.length; k += 1) {
      const idx = overflow[k];
      if (stamps[idx] === stamp) continue;
      stamps[idx] = stamp;
      testPathwayCandidate(entries[idx], anchorLat, anchorLng, maxDistance, maxDistanceSq, candidates);
    }
  }

  // Search buildings by footprint containment or proximity to an edge.
  const buildings = collections.buildings;
  if (buildings.length > 0) {
    const { entries, grid } = getBuildingsIndex(buildings);
    const stamp = nextStamp(grid);
    const stamps = grid.stamps;
    const rMin = rawRMin > grid.minR ? rawRMin : grid.minR;
    const rMax = rawRMax < grid.maxR ? rawRMax : grid.maxR;
    const cMin = rawCMin > grid.minC ? rawCMin : grid.minC;
    const cMax = rawCMax < grid.maxC ? rawCMax : grid.maxC;

    if (rMin <= rMax && cMin <= cMax) {
      if (grid.dense) {
        const { cols, cellOffsets, items, minR, minC } = grid;
        for (let r = rMin; r <= rMax; r += 1) {
          const rowBase = (r - minR) * cols;
          for (let c = cMin; c <= cMax; c += 1) {
            const cellIdx = rowBase + (c - minC);
            const start = cellOffsets[cellIdx];
            const end = cellOffsets[cellIdx + 1];
            for (let k = start; k < end; k += 1) {
              const idx = items[k];
              if (stamps[idx] === stamp) continue;
              stamps[idx] = stamp;
              testBuildingCandidate(entries[idx], anchorLat, anchorLng, maxDistance, maxDistanceSq, candidates);
            }
          }
        }
      } else {
        const sparseCells = grid.sparseCells!;
        for (let r = rMin; r <= rMax; r += 1) {
          for (let c = cMin; c <= cMax; c += 1) {
            const bucket = sparseCells.get(packCellKey(r, c));
            if (!bucket) continue;
            for (let k = 0; k < bucket.length; k += 1) {
              const idx = bucket[k];
              if (stamps[idx] === stamp) continue;
              stamps[idx] = stamp;
              testBuildingCandidate(entries[idx], anchorLat, anchorLng, maxDistance, maxDistanceSq, candidates);
            }
          }
        }
      }
    }

    const overflow = grid.overflow;
    for (let k = 0; k < overflow.length; k += 1) {
      const idx = overflow[k];
      if (stamps[idx] === stamp) continue;
      stamps[idx] = stamp;
      testBuildingCandidate(entries[idx], anchorLat, anchorLng, maxDistance, maxDistanceSq, candidates);
    }
  }

  if (candidates.length <= 1) {
    return candidates;
  }

  // A footprint-backed Building is also present in the Locations collection
  // because the Building's identity and descriptive content are canonical
  // there. Treat those records as one selectable object, preferring the
  // footprint candidate so selection opens the Building inspector.
  const uniqueCandidates = new Map<string, SelectionCandidate>();
  for (let i = 0; i < candidates.length; i += 1) {
    const candidate = candidates[i];
    const canonicalBuilding = candidate.type === "building"
      || (candidate.type === "location" && candidate.locationType === "Place");
    const key = canonicalBuilding
      ? `building:${candidate.id}`
      : candidate.type === "location"
        ? `location:${candidate.locationType}:${candidate.id}`
        : `${candidate.type}:${candidate.id}`;
    const existing = uniqueCandidates.get(key);
    if (!existing || (candidate.type === "building" && existing.type === "location")) {
      uniqueCandidates.set(key, candidate);
    }
  }

  // Sort by distance and return
  return Array.from(uniqueCandidates.values()).sort((a, b) => a.distance - b.distance);
}
