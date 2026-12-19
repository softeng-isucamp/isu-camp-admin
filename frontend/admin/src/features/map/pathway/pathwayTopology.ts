import type { Pathway, RouteNode } from "../../../types";

export interface GeographicCoordinate {
  latitude: number;
  longitude: number;
}

export interface PathwayCrossing {
  pathwayAId: string;
  pathwayBId: string;
  point: GeographicCoordinate;
}

function segmentMidpoint(
  start: GeographicCoordinate,
  end: GeographicCoordinate,
): GeographicCoordinate {
  return {
    latitude: (start.latitude + end.latitude) / 2,
    longitude: (start.longitude + end.longitude) / 2,
  };
}

export function pathwayConnectionError(
  sourceNodeId: string,
  destinationNodeId: string,
  pathways: Pathway[],
): string | null {
  if (sourceNodeId === destinationNodeId) {
    return "A Pathway must connect two distinct Route Nodes.";
  }
  const duplicate = pathways.some((pathway) => (
    (pathway.sourceNodeId === sourceNodeId && pathway.destinationNodeId === destinationNodeId)
      || (pathway.sourceNodeId === destinationNodeId && pathway.destinationNodeId === sourceNodeId)
  ));
  return duplicate ? "A direct Pathway already connects these Route Nodes." : null;
}

export function insertPathPointAtSegmentMidpoint(
  coordinates: GeographicCoordinate[],
  segmentIndex: number,
): GeographicCoordinate[] {
  const start = coordinates[segmentIndex];
  const end = coordinates[segmentIndex + 1];
  if (!start || !end) return coordinates;
  const midpoint = segmentMidpoint(start, end);
  return [...coordinates.slice(0, segmentIndex + 1), midpoint, ...coordinates.slice(segmentIndex + 1)];
}

export function segmentMidpoints(coordinates: GeographicCoordinate[]): GeographicCoordinate[] {
  return coordinates.slice(0, -1).map((start, index) =>
    segmentMidpoint(start, coordinates[index + 1]));
}

const ENDPOINT_TOLERANCE = 1e-7;
const PARALLEL_EPSILON = 1e-12;

function buildNodeMap(nodes: readonly RouteNode[]): Map<string, RouteNode> {
  const nodeById = new Map<string, RouteNode>();
  for (let i = 0; i < nodes.length; i += 1) {
    nodeById.set(nodes[i].id, nodes[i]);
  }
  return nodeById;
}

function pathwayCoordinatesFromMap(
  pathway: Pathway,
  nodeById: ReadonlyMap<string, RouteNode>,
): GeographicCoordinate[] | null {
  const source = nodeById.get(pathway.sourceNodeId);
  const destination = nodeById.get(pathway.destinationNodeId);
  if (!source || !destination) return null;
  const pathPoints = pathway.pathPoints;
  const coords: GeographicCoordinate[] = new Array(pathPoints.length + 2);
  coords[0] = { latitude: source.lat, longitude: source.lng };
  for (let i = 0; i < pathPoints.length; i += 1) {
    coords[i + 1] = { latitude: pathPoints[i][0], longitude: pathPoints[i][1] };
  }
  coords[pathPoints.length + 1] = { latitude: destination.lat, longitude: destination.lng };
  return coords;
}

export function findPathwayCrossings(pathways: Pathway[], nodes: RouteNode[]): PathwayCrossing[] {
  const nodeById = buildNodeMap(nodes);
  const inputLen = pathways.length;
  const pathwayIds: string[] = new Array(inputLen);
  const activeSources: RouteNode[] = new Array(inputLen);
  const activeDestinations: RouteNode[] = new Array(inputLen);
  const activePathPoints: [number, number][][] = new Array(inputLen);
  let pathwayCount = 0;
  let totalSegs = 0;

  for (let i = 0; i < inputLen; i += 1) {
    const pathway = pathways[i];
    if (pathway.status === "Closed") continue;
    const source = nodeById.get(pathway.sourceNodeId);
    if (!source) continue;
    const destination = nodeById.get(pathway.destinationNodeId);
    if (!destination) continue;

    const pathPoints = pathway.pathPoints;
    pathwayIds[pathwayCount] = pathway.id;
    activeSources[pathwayCount] = source;
    activeDestinations[pathwayCount] = destination;
    activePathPoints[pathwayCount] = pathPoints;
    pathwayCount += 1;
    totalSegs += pathPoints.length + 1;
  }

  if (pathwayCount < 2 || totalSegs < 2) return [];

  // Flatten all active pathway segments into typed arrays in ascending (pathwayIdx, segIdx) order.
  const segX1 = new Float64Array(totalSegs);
  const segY1 = new Float64Array(totalSegs);
  const segMinLat = new Float64Array(totalSegs);
  const segMaxLat = new Float64Array(totalSegs);
  const segMinLng = new Float64Array(totalSegs);
  const segMaxLng = new Float64Array(totalSegs);
  const segDL = new Float64Array(totalSegs);
  const segDG = new Float64Array(totalSegs);
  const segDet = new Float64Array(totalSegs);

  const pathwayStartSeg = new Int32Array(pathwayCount);
  const pathwayEndSeg = new Int32Array(pathwayCount);
  const pMinLat = new Float64Array(pathwayCount);
  const pMaxLat = new Float64Array(pathwayCount);
  const pMinLng = new Float64Array(pathwayCount);
  const pMaxLng = new Float64Array(pathwayCount);
  const pathwayEndpoints = new Float64Array(pathwayCount * 4);

  let s = 0;
  let maxSegPerPathway = 0;

  for (let p = 0; p < pathwayCount; p += 1) {
    const source = activeSources[p];
    const destination = activeDestinations[p];
    const pathPoints = activePathPoints[p];
    const sLat = source.lat;
    const sLng = source.lng;
    const dLat = destination.lat;
    const dLng = destination.lng;

    const epBase = p * 4;
    pathwayEndpoints[epBase] = sLat;
    pathwayEndpoints[epBase + 1] = sLng;
    pathwayEndpoints[epBase + 2] = dLat;
    pathwayEndpoints[epBase + 3] = dLng;

    pathwayStartSeg[p] = s;
    let prevLat = sLat;
    let prevLng = sLng;
    let mnLat = sLat < dLat ? sLat : dLat;
    let mxLat = sLat > dLat ? sLat : dLat;
    let mnLng = sLng < dLng ? sLng : dLng;
    let mxLng = sLng > dLng ? sLng : dLng;
    const ptLen = pathPoints.length;
    if (ptLen + 1 > maxSegPerPathway) maxSegPerPathway = ptLen + 1;

    for (let j = 0; j <= ptLen; j += 1) {
      const nextLat = j < ptLen ? pathPoints[j][0] : dLat;
      const nextLng = j < ptLen ? pathPoints[j][1] : dLng;
      if (j < ptLen) {
        if (nextLat < mnLat) mnLat = nextLat;
        else if (nextLat > mxLat) mxLat = nextLat;
        if (nextLng < mnLng) mnLng = nextLng;
        else if (nextLng > mxLng) mxLng = nextLng;
      }

      segX1[s] = prevLat;
      segY1[s] = prevLng;
      segMinLat[s] = prevLat < nextLat ? prevLat : nextLat;
      segMaxLat[s] = prevLat > nextLat ? prevLat : nextLat;
      segMinLng[s] = prevLng < nextLng ? prevLng : nextLng;
      segMaxLng[s] = prevLng > nextLng ? prevLng : nextLng;
      segDL[s] = prevLat - nextLat;
      segDG[s] = prevLng - nextLng;
      segDet[s] = prevLat * nextLng - prevLng * nextLat;

      prevLat = nextLat;
      prevLng = nextLng;
      s += 1;
    }

    pathwayEndSeg[p] = s;
    pMinLat[p] = mnLat;
    pMaxLat[p] = mxLat;
    pMinLng[p] = mnLng;
    pMaxLng[p] = mxLng;
  }

  // Sweep-and-prune pathways along whichever axis minimizes expected 1D interval overlap.
  let globalMinLat = Infinity;
  let globalMaxLat = -Infinity;
  let globalMinLng = Infinity;
  let globalMaxLng = -Infinity;
  let sumLatSpan = 0;
  let sumLngSpan = 0;
  for (let p = 0; p < pathwayCount; p += 1) {
    if (pMinLat[p] < globalMinLat) globalMinLat = pMinLat[p];
    if (pMaxLat[p] > globalMaxLat) globalMaxLat = pMaxLat[p];
    if (pMinLng[p] < globalMinLng) globalMinLng = pMinLng[p];
    if (pMaxLng[p] > globalMaxLng) globalMaxLng = pMaxLng[p];
    sumLatSpan += pMaxLat[p] - pMinLat[p];
    sumLngSpan += pMaxLng[p] - pMinLng[p];
  }
  const latSpan = globalMaxLat - globalMinLat;
  const lngSpan = globalMaxLng - globalMinLng;
  const sweepByLat = latSpan > 0 && (lngSpan <= 0 || (sumLatSpan / latSpan) < (sumLngSpan / lngSpan));
  const sweepMin = sweepByLat ? pMinLat : pMinLng;
  const sweepMax = sweepByLat ? pMaxLat : pMaxLng;
  const otherMin = sweepByLat ? pMinLng : pMinLat;
  const otherMax = sweepByLat ? pMaxLng : pMaxLat;

  const order = new Int32Array(pathwayCount);
  for (let p = 0; p < pathwayCount; p += 1) order[p] = p;
  order.sort((a, b) => (sweepMin[a] - sweepMin[b]) || (a - b));

  // Linked lists of hits per pathwayA index so final output is emitted in exact (pA, pB) order.
  const hitHead = new Int32Array(pathwayCount);
  hitHead.fill(-1);
  const hitNext: number[] = [];
  const hitPB: number[] = [];
  const hitLat: number[] = [];
  const hitLng: number[] = [];
  const cand1 = new Int32Array(maxSegPerPathway);
  const cand2 = new Int32Array(maxSegPerPathway);

  for (let i = 0; i < pathwayCount - 1; i += 1) {
    const p1 = order[i];
    const limitSweep = sweepMax[p1] + ENDPOINT_TOLERANCE;
    const p1OtherMin = otherMin[p1] - ENDPOINT_TOLERANCE;
    const p1OtherMax = otherMax[p1] + ENDPOINT_TOLERANCE;
    const p1MinLat = pMinLat[p1];
    const p1MaxLat = pMaxLat[p1];
    const p1MinLng = pMinLng[p1];
    const p1MaxLng = pMaxLng[p1];
    const start1 = pathwayStartSeg[p1];
    const end1 = pathwayEndSeg[p1];

    for (let j = i + 1; j < pathwayCount; j += 1) {
      const p2 = order[j];
      if (sweepMin[p2] > limitSweep) break;
      if (otherMax[p2] < p1OtherMin || otherMin[p2] > p1OtherMax) continue;

      // Narrow both pathways' segments to their mutual AABB overlap before testing pairs.
      const ovMinLat = (p1MinLat > pMinLat[p2] ? p1MinLat : pMinLat[p2]) - ENDPOINT_TOLERANCE;
      const ovMaxLat = (p1MaxLat < pMaxLat[p2] ? p1MaxLat : pMaxLat[p2]) + ENDPOINT_TOLERANCE;
      const ovMinLng = (p1MinLng > pMinLng[p2] ? p1MinLng : pMinLng[p2]) - ENDPOINT_TOLERANCE;
      const ovMaxLng = (p1MaxLng < pMaxLng[p2] ? p1MaxLng : pMaxLng[p2]) + ENDPOINT_TOLERANCE;

      let n1 = 0;
      for (let s1 = start1; s1 < end1; s1 += 1) {
        if (
          segMaxLat[s1] < ovMinLat
          || segMinLat[s1] > ovMaxLat
          || segMaxLng[s1] < ovMinLng
          || segMinLng[s1] > ovMaxLng
        ) {
          continue;
        }
        cand1[n1] = s1;
        n1 += 1;
      }
      if (n1 === 0) continue;

      const start2 = pathwayStartSeg[p2];
      const end2 = pathwayEndSeg[p2];
      let n2 = 0;
      for (let s2 = start2; s2 < end2; s2 += 1) {
        if (
          segMaxLat[s2] < ovMinLat
          || segMinLat[s2] > ovMaxLat
          || segMaxLng[s2] < ovMinLng
          || segMinLng[s2] > ovMaxLng
        ) {
          continue;
        }
        cand2[n2] = s2;
        n2 += 1;
      }
      if (n2 === 0) continue;

      // Always test pA < pB in ascending (sA, sB) order so the first crossing matches reference semantics.
      let pA: number;
      let pB: number;
      let arrA: Int32Array;
      let lenA: number;
      let arrB: Int32Array;
      let lenB: number;
      if (p1 < p2) {
        pA = p1;
        pB = p2;
        arrA = cand1;
        lenA = n1;
        arrB = cand2;
        lenB = n2;
      } else {
        pA = p2;
        pB = p1;
        arrA = cand2;
        lenA = n2;
        arrB = cand1;
        lenB = n1;
      }

      const epA = pA * 4;
      const aEp0 = pathwayEndpoints[epA];
      const aEp1 = pathwayEndpoints[epA + 1];
      const aEp2 = pathwayEndpoints[epA + 2];
      const aEp3 = pathwayEndpoints[epA + 3];
      const epB = pB * 4;
      const bEp0 = pathwayEndpoints[epB];
      const bEp1 = pathwayEndpoints[epB + 1];
      const bEp2 = pathwayEndpoints[epB + 2];
      const bEp3 = pathwayEndpoints[epB + 3];

      let found = false;
      for (let ia = 0; ia < lenA && !found; ia += 1) {
        const sA = arrA[ia];
        const aMinLatTol = segMinLat[sA] - ENDPOINT_TOLERANCE;
        const aMaxLatTol = segMaxLat[sA] + ENDPOINT_TOLERANCE;
        const aMinLngTol = segMinLng[sA] - ENDPOINT_TOLERANCE;
        const aMaxLngTol = segMaxLng[sA] + ENDPOINT_TOLERANCE;
        const aLat = segX1[sA];
        const aLng = segY1[sA];
        const dABLat = segDL[sA];
        const dABLng = segDG[sA];
        const abLatValid = Math.abs(dABLat) > PARALLEL_EPSILON;
        const abLngValid = Math.abs(dABLng) > PARALLEL_EPSILON;
        if (!abLatValid && !abLngValid) continue;
        const detAB = segDet[sA];

        for (let ib = 0; ib < lenB; ib += 1) {
          const sB = arrB[ib];
          if (
            segMaxLat[sB] < aMinLatTol
            || segMinLat[sB] > aMaxLatTol
            || segMaxLng[sB] < aMinLngTol
            || segMinLng[sB] > aMaxLngTol
          ) {
            continue;
          }

          const dCDLat = segDL[sB];
          const dCDLng = segDG[sB];
          const denominator = dABLat * dCDLng - dABLng * dCDLat;
          if (Math.abs(denominator) < PARALLEL_EPSILON) continue;

          const detCD = segDet[sB];
          const cLat = segX1[sB];
          const cLng = segY1[sB];
          const cdLatValid = Math.abs(dCDLat) > PARALLEL_EPSILON;
          const cdLngValid = Math.abs(dCDLng) > PARALLEL_EPSILON;
          if (!cdLatValid && !cdLngValid) continue;

          let rawLat = 0;
          let rawLng = 0;
          let haveLat = false;
          let haveLng = false;

          if (abLatValid) {
            rawLat = (detAB * dCDLat - dABLat * detCD) / denominator;
            haveLat = true;
            const ratioA = (aLat - rawLat) / dABLat;
            if (ratioA < -ENDPOINT_TOLERANCE || ratioA > 1 + ENDPOINT_TOLERANCE) continue;
          } else {
            rawLng = (detAB * dCDLng - dABLng * detCD) / denominator;
            haveLng = true;
            const ratioA = (aLng - rawLng) / dABLng;
            if (ratioA < -ENDPOINT_TOLERANCE || ratioA > 1 + ENDPOINT_TOLERANCE) continue;
          }

          if (cdLatValid) {
            if (!haveLat) {
              rawLat = (detAB * dCDLat - dABLat * detCD) / denominator;
              haveLat = true;
            }
            const ratioB = (cLat - rawLat) / dCDLat;
            if (ratioB < -ENDPOINT_TOLERANCE || ratioB > 1 + ENDPOINT_TOLERANCE) continue;
          } else {
            if (!haveLng) {
              rawLng = (detAB * dCDLng - dABLng * detCD) / denominator;
              haveLng = true;
            }
            const ratioB = (cLng - rawLng) / dCDLng;
            if (ratioB < -ENDPOINT_TOLERANCE || ratioB > 1 + ENDPOINT_TOLERANCE) continue;
          }

          if (!haveLat) rawLat = (detAB * dCDLat - dABLat * detCD) / denominator;
          if (!haveLng) rawLng = (detAB * dCDLng - dABLng * detCD) / denominator;

          const latitude = Object.is(rawLat, -0) ? 0 : rawLat;
          const longitude = Object.is(rawLng, -0) ? 0 : rawLng;
          if (
            (Math.abs(aEp0 - latitude) < ENDPOINT_TOLERANCE && Math.abs(aEp1 - longitude) < ENDPOINT_TOLERANCE)
            || (Math.abs(aEp2 - latitude) < ENDPOINT_TOLERANCE && Math.abs(aEp3 - longitude) < ENDPOINT_TOLERANCE)
            || (Math.abs(bEp0 - latitude) < ENDPOINT_TOLERANCE && Math.abs(bEp1 - longitude) < ENDPOINT_TOLERANCE)
            || (Math.abs(bEp2 - latitude) < ENDPOINT_TOLERANCE && Math.abs(bEp3 - longitude) < ENDPOINT_TOLERANCE)
          ) {
            continue;
          }

          const hitId = hitPB.length;
          hitNext.push(hitHead[pA]);
          hitHead[pA] = hitId;
          hitPB.push(pB);
          hitLat.push(latitude);
          hitLng.push(longitude);
          found = true;
          break;
        }
      }
    }
  }

  const hitCount = hitPB.length;
  if (hitCount === 0) return [];
  const crossings: PathwayCrossing[] = new Array(hitCount);
  const bucket: number[] = [];
  let out = 0;

  for (let pA = 0; pA < pathwayCount - 1; pA += 1) {
    let cur = hitHead[pA];
    if (cur === -1) continue;
    bucket.length = 0;
    while (cur !== -1) {
      bucket.push(cur);
      cur = hitNext[cur];
    }
    if (bucket.length > 1) bucket.sort((a, b) => hitPB[a] - hitPB[b]);
    const pathwayAId = pathwayIds[pA];
    for (let k = 0; k < bucket.length; k += 1) {
      const id = bucket[k];
      crossings[out] = {
        pathwayAId,
        pathwayBId: pathwayIds[hitPB[id]],
        point: {
          latitude: hitLat[id],
          longitude: hitLng[id],
        },
      };
      out += 1;
    }
  }

  return crossings;
}

function splitPathPoints(
  pathway: Pathway,
  nodes: RouteNode[],
  point: GeographicCoordinate,
): { before: [number, number][]; after: [number, number][] } {
  const coordinates = pathwayCoordinatesFromMap(pathway, buildNodeMap(nodes));
  if (!coordinates) return { before: [] as [number, number][], after: [] as [number, number][] };
  let closestSegmentIndex = 0;
  let closestDistance = Number.POSITIVE_INFINITY;
  for (let index = 0; index < coordinates.length - 1; index += 1) {
    const start = coordinates[index];
    const end = coordinates[index + 1];
    const latitudeDelta = end.latitude - start.latitude;
    const longitudeDelta = end.longitude - start.longitude;
    const lengthSquared = latitudeDelta ** 2 + longitudeDelta ** 2;
    const projection = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1,
      ((point.latitude - start.latitude) * latitudeDelta
        + (point.longitude - start.longitude) * longitudeDelta) / lengthSquared,
    ));
    const projected: GeographicCoordinate = {
      latitude: start.latitude + projection * latitudeDelta,
      longitude: start.longitude + projection * longitudeDelta,
    };
    const distance = (projected.latitude - point.latitude) ** 2
      + (projected.longitude - point.longitude) ** 2;
    if (distance < closestDistance) {
      closestDistance = distance;
      closestSegmentIndex = index;
    }
  }
  return {
    before: coordinates.slice(1, closestSegmentIndex + 1).map(({ latitude, longitude }) => [latitude, longitude] as [number, number]),
    after: coordinates.slice(closestSegmentIndex + 1, -1).map(({ latitude, longitude }) => [latitude, longitude] as [number, number]),
  };
}

export function createJunctionSplit(
  pathway: Pathway,
  nodes: RouteNode[],
  point: GeographicCoordinate,
  junctionId: string,
): { junction: RouteNode; pathways: [Pathway, Pathway] } {
  const junction: RouteNode = {
    id: junctionId,
    name: `Junction on ${pathway.name}`,
    nodeType: "Junction",
    lat: point.latitude,
    lng: point.longitude,
    status: "Active",
  };
  const split = splitPathPoints(pathway, nodes, point);
  return {
    junction,
    pathways: [
      { ...pathway, id: `${pathway.id}-a`, name: `${pathway.name} A`, destinationNodeId: junctionId, pathPoints: split.before },
      { ...pathway, id: `${pathway.id}-b`, name: `${pathway.name} B`, sourceNodeId: junctionId, pathPoints: split.after },
    ],
  };
}
