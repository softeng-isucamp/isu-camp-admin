export type MapPoint = [number, number];

// Developer-defined Echague campus boundary. Admins cannot move it by editing
// data; it is the single source of the Map Editor's campus limits.
export const echagueCampusBoundary: MapPoint[] = [
  [16.717488361227918, 121.68360872005417],
  [16.716379340457028, 121.68979066085349],
  [16.71589670903417, 121.69245232980877],
  [16.715794021339867, 121.69441638391689],
  [16.719829606126755, 121.69662728635554],
  [16.72098994930749, 121.6975610169971],
  [16.722704779843443, 121.69806544619426],
  [16.723269541015803, 121.69819423662759],
  [16.72442934084097, 121.69829188026694],
  [16.726524064022428, 121.69827041519467],
  [16.72708881388261, 121.69654247688096],
  [16.72744819928623, 121.69378421510072],
  [16.72812589563264, 121.69015661789554],
  [16.727602221394683, 121.68951266572894],
  [16.7257393991726, 121.68814769481655],
  [16.723860302589397, 121.68676319765835],
  [16.72217628773228, 121.68543236318074],
];

export const campusBoundaryPaddingMeters = 100;
const metersPerDegree = 111_320;

const orientation = (
  pLat: number,
  pLng: number,
  qLat: number,
  qLng: number,
  rLat: number,
  rLng: number,
): number => (qLat - pLat) * (rLng - pLng) - (qLng - pLng) * (rLat - pLat);

const onSegment = (
  pLat: number,
  pLng: number,
  qLat: number,
  qLng: number,
  rLat: number,
  rLng: number,
): boolean =>
  (pLat < rLat ? pLat : rLat) <= qLat
  && qLat <= (pLat > rLat ? pLat : rLat)
  && (pLng < rLng ? pLng : rLng) <= qLng
  && qLng <= (pLng > rLng ? pLng : rLng);

function segmentsIntersectFlat(
  aLat: number,
  aLng: number,
  bLat: number,
  bLng: number,
  cLat: number,
  cLng: number,
  dLat: number,
  dLng: number,
): boolean {
  const first = orientation(aLat, aLng, bLat, bLng, cLat, cLng);
  const second = orientation(aLat, aLng, bLat, bLng, dLat, dLng);
  const third = orientation(cLat, cLng, dLat, dLng, aLat, aLng);
  const fourth = orientation(cLat, cLng, dLat, dLng, bLat, bLng);
  return (first * second < 0 && third * fourth < 0)
    || (first === 0 && onSegment(aLat, aLng, cLat, cLng, bLat, bLng))
    || (second === 0 && onSegment(aLat, aLng, dLat, dLng, bLat, bLng))
    || (third === 0 && onSegment(cLat, cLng, aLat, aLng, dLat, dLng))
    || (fourth === 0 && onSegment(cLat, cLng, bLat, bLng, dLat, dLng));
}

function pointToSegmentDistSq(
  pLat: number,
  pLng: number,
  aLat: number,
  aLng: number,
  bLat: number,
  bLng: number,
): number {
  const dLat = bLat - aLat;
  const dLng = bLng - aLng;
  const lenSq = dLat * dLat + dLng * dLng;
  if (lenSq === 0) {
    const eLat = pLat - aLat;
    const eLng = pLng - aLng;
    return eLat * eLat + eLng * eLng;
  }
  let t = ((pLat - aLat) * dLat + (pLng - aLng) * dLng) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const eLat = pLat - (aLat + t * dLat);
  const eLng = pLng - (aLng + t * dLng);
  return eLat * eLat + eLng * eLng;
}

function segmentIntersectsClosedRect(
  aLat: number,
  aLng: number,
  bLat: number,
  bLng: number,
  minLat: number,
  maxLat: number,
  minLng: number,
  maxLng: number,
): boolean {
  // Fast AABB rejection.
  if (
    (aLat < minLat && bLat < minLat)
    || (aLat > maxLat && bLat > maxLat)
    || (aLng < minLng && bLng < minLng)
    || (aLng > maxLng && bLng > maxLng)
  ) {
    return false;
  }
  // Endpoint inside or on the closed rectangle.
  if (
    (aLat >= minLat && aLat <= maxLat && aLng >= minLng && aLng <= maxLng)
    || (bLat >= minLat && bLat <= maxLat && bLng >= minLng && bLng <= maxLng)
  ) {
    return true;
  }
  // Crossing any of the 4 rectangle edges.
  return segmentsIntersectFlat(aLat, aLng, bLat, bLng, minLat, minLng, minLat, maxLng)
    || segmentsIntersectFlat(aLat, aLng, bLat, bLng, minLat, maxLng, maxLat, maxLng)
    || segmentsIntersectFlat(aLat, aLng, bLat, bLng, maxLat, maxLng, maxLat, minLng)
    || segmentsIntersectFlat(aLat, aLng, bLat, bLng, maxLat, minLng, minLat, minLng);
}

interface PreparedBoundary {
  /** Flat edge buffer: [lat1, lng1, lat2, lng2] per edge. */
  edges: Float64Array;
  edgeCount: number;
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
  meanLat: number;
  /**
   * Verified axis-aligned rectangle strictly inside the polygon with NO boundary
   * edges touching, crossing, or lying inside it. Invalidated (hasSafeRect=false)
   * when no interior rectangle exists.
   */
  hasSafeRect: boolean;
  safeMinLat: number;
  safeMaxLat: number;
  safeMinLng: number;
  safeMaxLng: number;
}

const preparedBoundaryCache = new WeakMap<MapPoint[], PreparedBoundary>();

function rectIsClearOfEdges(
  edges: Float64Array,
  minLat: number,
  maxLat: number,
  minLng: number,
  maxLng: number,
): boolean {
  for (let i = 0; i < edges.length; i += 4) {
    if (segmentIntersectsClosedRect(
      edges[i], edges[i + 1], edges[i + 2], edges[i + 3],
      minLat, maxLat, minLng, maxLng,
    )) {
      return false;
    }
  }
  return true;
}

function pointInFlatEdges(lat: number, lng: number, edges: Float64Array): boolean {
  let inside = false;
  for (let i = 0; i < edges.length; i += 4) {
    const aLat = edges[i];
    const aLng = edges[i + 1];
    const bLat = edges[i + 2];
    const bLng = edges[i + 3];
    if (
      (aLng > lng) !== (bLng > lng)
      && lat < ((bLat - aLat) * (lng - aLng)) / (bLng - aLng) + aLat
    ) {
      inside = !inside;
    }
  }
  return inside;
}

function computeSafeInteriorRect(
  edges: Float64Array,
  minLat: number,
  maxLat: number,
  minLng: number,
  maxLng: number,
): { hasSafeRect: boolean; safeMinLat: number; safeMaxLat: number; safeMinLng: number; safeMaxLng: number } {
  const height = maxLat - minLat;
  const width = maxLng - minLng;
  if (edges.length < 12 || height <= 0 || width <= 0) {
    return { hasSafeRect: false, safeMinLat: Infinity, safeMaxLat: -Infinity, safeMinLng: Infinity, safeMaxLng: -Infinity };
  }

  // Sample a 12x12 interior grid to find a well-centered interior seed point.
  const steps = 12;
  let bestLat = 0;
  let bestLng = 0;
  let bestDistSq = 0;
  for (let r = 1; r < steps; r += 1) {
    const lat = minLat + (height * r) / steps;
    for (let c = 1; c < steps; c += 1) {
      const lng = minLng + (width * c) / steps;
      if (!pointInFlatEdges(lat, lng, edges)) continue;
      let minDistSq = Infinity;
      for (let i = 0; i < edges.length; i += 4) {
        const dSq = pointToSegmentDistSq(lat, lng, edges[i], edges[i + 1], edges[i + 2], edges[i + 3]);
        if (dSq < minDistSq) minDistSq = dSq;
        if (minDistSq <= bestDistSq) break;
      }
      if (minDistSq > bestDistSq) {
        bestDistSq = minDistSq;
        bestLat = lat;
        bestLng = lng;
      }
    }
  }

  if (bestDistSq <= 0) {
    return { hasSafeRect: false, safeMinLat: Infinity, safeMaxLat: -Infinity, safeMinLng: Infinity, safeMaxLng: -Infinity };
  }

  // Start from a conservative square strictly inside the cleared Euclidean disk.
  const halfSide = Math.sqrt(bestDistSq) * Math.SQRT1_2 * 0.99;
  let safeMinLat = bestLat - halfSide;
  let safeMaxLat = bestLat + halfSide;
  let safeMinLng = bestLng - halfSide;
  let safeMaxLng = bestLng + halfSide;

  if (!rectIsClearOfEdges(edges, safeMinLat, safeMaxLat, safeMinLng, safeMaxLng)) {
    return { hasSafeRect: false, safeMinLat: Infinity, safeMaxLat: -Infinity, safeMinLng: Infinity, safeMaxLng: -Infinity };
  }

  // Expand each side toward the outer AABB via binary search while keeping zero edge intersections.
  const expandIterations = 8;
  let lo = safeMinLat;
  let hi = minLat;
  for (let i = 0; i < expandIterations; i += 1) {
    const mid = (lo + hi) * 0.5;
    if (rectIsClearOfEdges(edges, mid, safeMaxLat, safeMinLng, safeMaxLng)) lo = mid;
    else hi = mid;
  }
  safeMinLat = lo;

  lo = safeMaxLat;
  hi = maxLat;
  for (let i = 0; i < expandIterations; i += 1) {
    const mid = (lo + hi) * 0.5;
    if (rectIsClearOfEdges(edges, safeMinLat, mid, safeMinLng, safeMaxLng)) lo = mid;
    else hi = mid;
  }
  safeMaxLat = lo;

  lo = safeMinLng;
  hi = minLng;
  for (let i = 0; i < expandIterations; i += 1) {
    const mid = (lo + hi) * 0.5;
    if (rectIsClearOfEdges(edges, safeMinLat, safeMaxLat, mid, safeMaxLng)) lo = mid;
    else hi = mid;
  }
  safeMinLng = lo;

  lo = safeMaxLng;
  hi = maxLng;
  for (let i = 0; i < expandIterations; i += 1) {
    const mid = (lo + hi) * 0.5;
    if (rectIsClearOfEdges(edges, safeMinLat, safeMaxLat, safeMinLng, mid)) lo = mid;
    else hi = mid;
  }
  safeMaxLng = lo;

  // Shrink slightly away from edges for floating-point safety and re-verify strictly.
  const epsLat = (safeMaxLat - safeMinLat) * 1e-4;
  const epsLng = (safeMaxLng - safeMinLng) * 1e-4;
  safeMinLat += epsLat;
  safeMaxLat -= epsLat;
  safeMinLng += epsLng;
  safeMaxLng -= epsLng;

  const valid = safeMinLat < safeMaxLat
    && safeMinLng < safeMaxLng
    && pointInFlatEdges((safeMinLat + safeMaxLat) * 0.5, (safeMinLng + safeMaxLng) * 0.5, edges)
    && rectIsClearOfEdges(edges, safeMinLat, safeMaxLat, safeMinLng, safeMaxLng);

  return valid
    ? { hasSafeRect: true, safeMinLat, safeMaxLat, safeMinLng, safeMaxLng }
    : { hasSafeRect: false, safeMinLat: Infinity, safeMaxLat: -Infinity, safeMinLng: Infinity, safeMaxLng: -Infinity };
}

function getPreparedBoundary(boundary: MapPoint[]): PreparedBoundary {
  const cached = preparedBoundaryCache.get(boundary);
  if (cached) return cached;

  const n = boundary.length;
  const edges = new Float64Array(n * 4);
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;
  let latSum = 0;

  for (let i = 0; i < n; i += 1) {
    const a = boundary[i];
    const b = boundary[(i + 1) % n];
    const aLat = a[0];
    const aLng = a[1];
    const offset = i * 4;
    edges[offset] = aLat;
    edges[offset + 1] = aLng;
    edges[offset + 2] = b[0];
    edges[offset + 3] = b[1];
    if (aLat < minLat) minLat = aLat;
    if (aLat > maxLat) maxLat = aLat;
    if (aLng < minLng) minLng = aLng;
    if (aLng > maxLng) maxLng = aLng;
    latSum += aLat;
  }

  const safe = computeSafeInteriorRect(edges, minLat, maxLat, minLng, maxLng);
  const prepared: PreparedBoundary = {
    edges,
    edgeCount: n,
    minLat,
    maxLat,
    minLng,
    maxLng,
    meanLat: n > 0 ? latSum / n : 0,
    ...safe,
  };
  preparedBoundaryCache.set(boundary, prepared);
  return prepared;
}

export function pointInPolygon(point: MapPoint, polygon: MapPoint[]): boolean {
  let inside = false;
  const pointLat = point[0];
  const pointLng = point[1];
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const lat = polygon[i][0];
    const lng = polygon[i][1];
    const previousLat = polygon[j][0];
    const previousLng = polygon[j][1];
    const intersects =
      lng > pointLng !== previousLng > pointLng &&
      pointLat < ((previousLat - lat) * (pointLng - lng)) / (previousLng - lng) + lat;
    if (intersects) inside = !inside;
  }
  return inside;
}

export function pointOnCampus(point: MapPoint, boundary: MapPoint[]): boolean {
  const prepared = getPreparedBoundary(boundary);
  const lat = point[0];
  const lng = point[1];
  if (lat < prepared.minLat || lat > prepared.maxLat || lng < prepared.minLng || lng > prepared.maxLng) {
    return false;
  }
  if (
    prepared.hasSafeRect
    && lat > prepared.safeMinLat
    && lat < prepared.safeMaxLat
    && lng > prepared.safeMinLng
    && lng < prepared.safeMaxLng
  ) {
    return true;
  }
  return pointInFlatEdges(lat, lng, prepared.edges);
}

function segmentCrossesEdges(
  aLat: number,
  aLng: number,
  bLat: number,
  bLng: number,
  edges: Float64Array,
): boolean {
  const segMinLat = aLat < bLat ? aLat : bLat;
  const segMaxLat = aLat > bLat ? aLat : bLat;
  const segMinLng = aLng < bLng ? aLng : bLng;
  const segMaxLng = aLng > bLng ? aLng : bLng;
  for (let e = 0; e < edges.length; e += 4) {
    const cLat = edges[e];
    const cLng = edges[e + 1];
    const dLat = edges[e + 2];
    const dLng = edges[e + 3];
    if (
      (cLat < segMinLat && dLat < segMinLat)
      || (cLat > segMaxLat && dLat > segMaxLat)
      || (cLng < segMinLng && dLng < segMinLng)
      || (cLng > segMaxLng && dLng > segMaxLng)
    ) {
      continue;
    }
    if (segmentsIntersectFlat(aLat, aLng, bLat, bLng, cLat, cLng, dLat, dLng)) return true;
  }
  return false;
}

export function geometryOnCampus(points: MapPoint[], boundary: MapPoint[]): boolean {
  if (points.length === 0) return false;
  const prepared = getPreparedBoundary(boundary);
  const { edges, minLat, maxLat, minLng, maxLng, hasSafeRect, safeMinLat, safeMaxLat, safeMinLng, safeMaxLng } = prepared;

  let allInSafeRect = hasSafeRect;
  for (let i = 0; i < points.length; i += 1) {
    const lat = points[i][0];
    const lng = points[i][1];
    if (lat < minLat || lat > maxLat || lng < minLng || lng > maxLng) return false;
    if (hasSafeRect && lat > safeMinLat && lat < safeMaxLat && lng > safeMinLng && lng < safeMaxLng) {
      continue;
    }
    allInSafeRect = false;
    if (!pointInFlatEdges(lat, lng, edges)) return false;
  }

  // Safe interior rectangle is convex and disjoint from all boundary edges, so
  // every segment between points strictly inside it is strictly inside the campus.
  if (allInSafeRect) return true;

  for (let i = 0; i < points.length - 1; i += 1) {
    const aLat = points[i][0];
    const aLng = points[i][1];
    const bLat = points[i + 1][0];
    const bLng = points[i + 1][1];
    if (
      hasSafeRect
      && aLat > safeMinLat && aLat < safeMaxLat && aLng > safeMinLng && aLng < safeMaxLng
      && bLat > safeMinLat && bLat < safeMaxLat && bLng > safeMinLng && bLng < safeMaxLng
    ) {
      continue;
    }
    if (segmentCrossesEdges(aLat, aLng, bLat, bLng, edges)) return false;
  }
  return true;
}

/**
 * Zero-allocation check verifying that a pathway's endpoints, intermediate pathPoints,
 * and connecting segments all stay inside the campus boundary.
 */
export function pathwayOnCampus(
  source: MapPoint,
  pathPoints: readonly MapPoint[],
  destination: MapPoint,
  boundary: MapPoint[],
): boolean {
  const prepared = getPreparedBoundary(boundary);
  const { edges, minLat, maxLat, minLng, maxLng, hasSafeRect, safeMinLat, safeMaxLat, safeMinLng, safeMaxLng } = prepared;

  const sLat = source[0];
  const sLng = source[1];
  if (sLat < minLat || sLat > maxLat || sLng < minLng || sLng > maxLng) return false;
  const sInSafe = hasSafeRect && sLat > safeMinLat && sLat < safeMaxLat && sLng > safeMinLng && sLng < safeMaxLng;
  if (!sInSafe && !pointInFlatEdges(sLat, sLng, edges)) return false;

  const pathLen = pathPoints.length;
  let allInSafeRect = sInSafe;
  for (let i = 0; i < pathLen; i += 1) {
    const p = pathPoints[i];
    const lat = p[0];
    const lng = p[1];
    if (lat < minLat || lat > maxLat || lng < minLng || lng > maxLng) return false;
    if (hasSafeRect && lat > safeMinLat && lat < safeMaxLat && lng > safeMinLng && lng < safeMaxLng) {
      continue;
    }
    allInSafeRect = false;
    if (!pointInFlatEdges(lat, lng, edges)) return false;
  }

  const dLat = destination[0];
  const dLng = destination[1];
  if (dLat < minLat || dLat > maxLat || dLng < minLng || dLng > maxLng) return false;
  const dInSafe = hasSafeRect && dLat > safeMinLat && dLat < safeMaxLat && dLng > safeMinLng && dLng < safeMaxLng;
  if (!dInSafe) {
    allInSafeRect = false;
    if (!pointInFlatEdges(dLat, dLng, edges)) return false;
  }

  if (allInSafeRect) return true;

  let prevLat = sLat;
  let prevLng = sLng;
  let prevInSafe = sInSafe;
  for (let i = 0; i < pathLen; i += 1) {
    const p = pathPoints[i];
    const lat = p[0];
    const lng = p[1];
    const inSafe = hasSafeRect && lat > safeMinLat && lat < safeMaxLat && lng > safeMinLng && lng < safeMaxLng;
    if (!(prevInSafe && inSafe) && segmentCrossesEdges(prevLat, prevLng, lat, lng, edges)) {
      return false;
    }
    prevLat = lat;
    prevLng = lng;
    prevInSafe = inSafe;
  }

  if (!(prevInSafe && dInSafe) && segmentCrossesEdges(prevLat, prevLng, dLat, dLng, edges)) {
    return false;
  }
  return true;
}

export function paddedCampusBounds(boundary: MapPoint[], paddingMeters = campusBoundaryPaddingMeters) {
  const prepared = getPreparedBoundary(boundary);
  const latPadding = paddingMeters / metersPerDegree;
  const lngPadding = paddingMeters / (metersPerDegree * Math.cos((prepared.meanLat * Math.PI) / 180));
  return {
    south: prepared.minLat - latPadding,
    west: prepared.minLng - lngPadding,
    north: prepared.maxLat + latPadding,
    east: prepared.maxLng + lngPadding,
  };
}
