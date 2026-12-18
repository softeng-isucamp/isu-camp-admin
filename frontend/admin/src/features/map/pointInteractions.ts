import type { MapPoint } from "./campusBoundary";

export interface ScreenPoint {
  x: number;
  y: number;
}

export type PointSnapTarget =
  | { kind: "building_perimeter"; start: MapPoint; end: MapPoint }
  | { kind: "pathway_vertex"; point: MapPoint };

export interface PointSnap {
  point: MapPoint;
  kind: PointSnapTarget["kind"];
  distancePixels: number;
}

const earthRadiusMeters = 6_371_000;
const radians = (degrees: number) => degrees * Math.PI / 180;
const degrees = (value: number) => value * 180 / Math.PI;

export function distanceInMeters(origin: MapPoint, destination: MapPoint): number {
  const latitudeDelta = radians(destination[0] - origin[0]);
  const longitudeDelta = radians(destination[1] - origin[1]);
  const originLatitude = radians(origin[0]);
  const destinationLatitude = radians(destination[0]);
  const haversine = Math.sin(latitudeDelta / 2) ** 2
    + Math.cos(originLatitude) * Math.cos(destinationLatitude) * Math.sin(longitudeDelta / 2) ** 2;
  return 2 * earthRadiusMeters * Math.asin(Math.sqrt(haversine));
}

export function nudgePoint(
  point: MapPoint,
  direction: "north" | "south" | "east" | "west",
  meters: number,
): MapPoint {
  const latitudeOffset = degrees(meters / earthRadiusMeters);
  const longitudeOffset = degrees(meters / (earthRadiusMeters * Math.cos(radians(point[0]))));
  if (direction === "north") return [point[0] + latitudeOffset, point[1]];
  if (direction === "south") return [point[0] - latitudeOffset, point[1]];
  if (direction === "east") return [point[0], point[1] + longitudeOffset];
  return [point[0], point[1] - longitudeOffset];
}

export type ProjectedSnapTarget =
  | { kind: "building_perimeter"; start: ScreenPoint; end: ScreenPoint; minX: number; maxX: number; minY: number; maxY: number }
  | { kind: "pathway_vertex"; point: MapPoint; screen: ScreenPoint };

const GRID_CELL_SIZE = 32;
const MAX_CELLS_PER_SEGMENT = 64;
const KEY_STRIDE = 0x4000000; // 2^26
const KEY_HALF = 0x2000000;   // 2^25
const MAX_CELL_SPAN = 49;     // Fall back to linear scan when query radius covers too many cells.

interface SnapSpatialGrid {
  cellSize: number;
  originCellX: number;
  originCellY: number;
  cells: Map<number, number[]>;
  overflow: number[];
  seenStamp: Int32Array;
  stamp: number;
}

const snapGridCache = new WeakMap<ProjectedSnapTarget[], SnapSpatialGrid>();

const relativeCellKey = (
  cx: number,
  cy: number,
  originX: number,
  originY: number,
): number | null => {
  const rx = cx - originX;
  const ry = cy - originY;
  if (!Number.isFinite(rx) || !Number.isFinite(ry) || rx < -KEY_HALF || rx >= KEY_HALF || ry < -KEY_HALF || ry >= KEY_HALF) {
    return null;
  }
  return (rx + KEY_HALF) * KEY_STRIDE + (ry + KEY_HALF);
};

function buildSnapSpatialGrid(projected: ProjectedSnapTarget[]): SnapSpatialGrid {
  let originCellX = 0;
  let originCellY = 0;
  if (projected.length > 0) {
    const first = projected[0];
    originCellX = Math.floor((first.kind === "pathway_vertex" ? first.screen.x : first.minX) / GRID_CELL_SIZE);
    originCellY = Math.floor((first.kind === "pathway_vertex" ? first.screen.y : first.minY) / GRID_CELL_SIZE);
  }

  const cells = new Map<number, number[]>();
  const overflow: number[] = [];

  for (let i = 0; i < projected.length; i += 1) {
    const target = projected[i];
    if (target.kind === "pathway_vertex") {
      const key = relativeCellKey(
        Math.floor(target.screen.x / GRID_CELL_SIZE),
        Math.floor(target.screen.y / GRID_CELL_SIZE),
        originCellX,
        originCellY,
      );
      if (key === null) {
        overflow.push(i);
        continue;
      }
      let bucket = cells.get(key);
      if (!bucket) {
        bucket = [];
        cells.set(key, bucket);
      }
      bucket.push(i);
    } else {
      const minCx = Math.floor(target.minX / GRID_CELL_SIZE);
      const maxCx = Math.floor(target.maxX / GRID_CELL_SIZE);
      const minCy = Math.floor(target.minY / GRID_CELL_SIZE);
      const maxCy = Math.floor(target.maxY / GRID_CELL_SIZE);
      if ((maxCx - minCx + 1) * (maxCy - minCy + 1) > MAX_CELLS_PER_SEGMENT) {
        overflow.push(i);
        continue;
      }
      let placedAll = true;
      for (let cy = minCy; cy <= maxCy && placedAll; cy += 1) {
        for (let cx = minCx; cx <= maxCx; cx += 1) {
          const key = relativeCellKey(cx, cy, originCellX, originCellY);
          if (key === null) {
            placedAll = false;
            break;
          }
          let bucket = cells.get(key);
          if (!bucket) {
            bucket = [];
            cells.set(key, bucket);
          }
          bucket.push(i);
        }
      }
      if (!placedAll) overflow.push(i);
    }
  }

  return {
    cellSize: GRID_CELL_SIZE,
    originCellX,
    originCellY,
    cells,
    overflow,
    seenStamp: new Int32Array(projected.length),
    stamp: 0,
  };
}

export function preprojectSnapTargets(
  targets: PointSnapTarget[],
  project: (point: MapPoint) => ScreenPoint,
): ProjectedSnapTarget[] {
  const projected: ProjectedSnapTarget[] = new Array(targets.length);
  for (let i = 0; i < targets.length; i += 1) {
    const target = targets[i];
    if (target.kind === "pathway_vertex") {
      projected[i] = { kind: "pathway_vertex", point: target.point, screen: project(target.point) };
    } else {
      const start = project(target.start);
      const end = project(target.end);
      projected[i] = {
        kind: "building_perimeter",
        start,
        end,
        minX: start.x < end.x ? start.x : end.x,
        maxX: start.x > end.x ? start.x : end.x,
        minY: start.y < end.y ? start.y : end.y,
        maxY: start.y > end.y ? start.y : end.y,
      };
    }
  }
  snapGridCache.set(projected, buildSnapSpatialGrid(projected));
  return projected;
}

export function findPreprojectedPointSnap(
  candidate: MapPoint,
  targets: ProjectedSnapTarget[],
  project: (point: MapPoint) => ScreenPoint,
  unproject: (point: ScreenPoint) => MapPoint,
  radiusPixels = 18,
): PointSnap | null {
  if (targets.length === 0) return null;
  const candidateScreenPoint = project(candidate);
  const cx = candidateScreenPoint.x;
  const cy = candidateScreenPoint.y;
  const radiusSq = radiusPixels * radiusPixels;

  let bestIndex = -1;
  let bestDistSq = Infinity;
  let bestX = 0;
  let bestY = 0;

  const testTarget = (index: number) => {
    const target = targets[index];
    if (target.kind === "pathway_vertex") {
      const dx = cx - target.screen.x;
      const dy = cy - target.screen.y;
      if (dx < -radiusPixels || dx > radiusPixels || dy < -radiusPixels || dy > radiusPixels) return;
      const distSq = dx * dx + dy * dy;
      if (distSq <= radiusSq && distSq < bestDistSq) {
        bestIndex = index;
        bestDistSq = distSq;
      }
    } else {
      if (
        cx < target.minX - radiusPixels
        || cx > target.maxX + radiusPixels
        || cy < target.minY - radiusPixels
        || cy > target.maxY + radiusPixels
      ) {
        return;
      }
      const startX = target.start.x;
      const startY = target.start.y;
      const segX = target.end.x - startX;
      const segY = target.end.y - startY;
      const lenSq = segX * segX + segY * segY;
      let snapX: number;
      let snapY: number;
      if (lenSq === 0) {
        snapX = startX;
        snapY = startY;
      } else {
        let t = ((cx - startX) * segX + (cy - startY) * segY) / lenSq;
        if (t < 0) t = 0;
        else if (t > 1) t = 1;
        snapX = startX + t * segX;
        snapY = startY + t * segY;
      }
      const dx = cx - snapX;
      const dy = cy - snapY;
      const distSq = dx * dx + dy * dy;
      if (distSq <= radiusSq && distSq < bestDistSq) {
        bestIndex = index;
        bestDistSq = distSq;
        bestX = snapX;
        bestY = snapY;
      }
    }
  };

  let grid = snapGridCache.get(targets);
  if (!grid && targets.length >= 16) {
    grid = buildSnapSpatialGrid(targets);
    snapGridCache.set(targets, grid);
  }

  if (grid) {
    const minCx = Math.floor((cx - radiusPixels) / grid.cellSize);
    const maxCx = Math.floor((cx + radiusPixels) / grid.cellSize);
    const minCy = Math.floor((cy - radiusPixels) / grid.cellSize);
    const maxCy = Math.floor((cy + radiusPixels) / grid.cellSize);
    const span = (maxCx - minCx + 1) * (maxCy - minCy + 1);
    if (span <= MAX_CELL_SPAN) {
      let stamp = grid.stamp + 1;
      if (stamp > 0x7fffffff) {
        grid.seenStamp.fill(0);
        stamp = 1;
      }
      grid.stamp = stamp;
      const seenStamp = grid.seenStamp;
      let keyValid = true;
      for (let cellY = minCy; cellY <= maxCy && keyValid; cellY += 1) {
        for (let cellX = minCx; cellX <= maxCx; cellX += 1) {
          const key = relativeCellKey(cellX, cellY, grid.originCellX, grid.originCellY);
          if (key === null) {
            keyValid = false;
            break;
          }
          const bucket = grid.cells.get(key);
          if (!bucket) continue;
          for (let i = 0; i < bucket.length; i += 1) {
            const idx = bucket[i];
            if (seenStamp[idx] === stamp) continue;
            seenStamp[idx] = stamp;
            testTarget(idx);
          }
        }
      }
      if (keyValid) {
        for (let i = 0; i < grid.overflow.length; i += 1) {
          const idx = grid.overflow[i];
          if (seenStamp[idx] === stamp) continue;
          seenStamp[idx] = stamp;
          testTarget(idx);
        }
      } else {
        for (let i = 0; i < targets.length; i += 1) testTarget(i);
      }
    } else {
      for (let i = 0; i < targets.length; i += 1) testTarget(i);
    }
  } else {
    for (let i = 0; i < targets.length; i += 1) testTarget(i);
  }

  if (bestIndex === -1) return null;
  const winner = targets[bestIndex];
  return {
    point: winner.kind === "pathway_vertex" ? winner.point : unproject({ x: bestX, y: bestY }),
    kind: winner.kind,
    distancePixels: Math.sqrt(bestDistSq),
  };
}

export function findPointSnap(
  candidate: MapPoint,
  targets: PointSnapTarget[],
  project: (point: MapPoint) => ScreenPoint,
  unproject: (point: ScreenPoint) => MapPoint,
  radiusPixels = 18,
): PointSnap | null {
  if (targets.length === 0) return null;
  const candidateScreenPoint = project(candidate);
  const cx = candidateScreenPoint.x;
  const cy = candidateScreenPoint.y;
  const radiusSq = radiusPixels * radiusPixels;

  let bestIndex = -1;
  let bestDistSq = Infinity;
  let bestX = 0;
  let bestY = 0;

  for (let i = 0; i < targets.length; i += 1) {
    const target = targets[i];
    let snapX: number;
    let snapY: number;
    if (target.kind === "pathway_vertex") {
      const p = project(target.point);
      snapX = p.x;
      snapY = p.y;
    } else {
      const start = project(target.start);
      const end = project(target.end);
      const segX = end.x - start.x;
      const segY = end.y - start.y;
      const lenSq = segX * segX + segY * segY;
      if (lenSq === 0) {
        snapX = start.x;
        snapY = start.y;
      } else {
        let t = ((cx - start.x) * segX + (cy - start.y) * segY) / lenSq;
        if (t < 0) t = 0;
        else if (t > 1) t = 1;
        snapX = start.x + t * segX;
        snapY = start.y + t * segY;
      }
    }
    const dx = cx - snapX;
    const dy = cy - snapY;
    const distSq = dx * dx + dy * dy;
    if (distSq <= radiusSq && distSq < bestDistSq) {
      bestIndex = i;
      bestDistSq = distSq;
      bestX = snapX;
      bestY = snapY;
    }
  }

  if (bestIndex === -1) return null;
  const winner = targets[bestIndex];
  return {
    point: winner.kind === "pathway_vertex" ? winner.point : unproject({ x: bestX, y: bestY }),
    kind: winner.kind,
    distancePixels: Math.sqrt(bestDistSq),
  };
}
