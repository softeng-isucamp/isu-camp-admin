import { normalizePathwayWayType } from "../../../types";
import { MAP_DANGER } from "../mapColors";

/** Stroke colours of a Pathway on the map. Way type picks the base colour; the states override it. */
export const PATHWAY_COLORS = {
  walkway: "#005931",
  road: "#1d4ed8",
  selected: "#e67e22",
  outsideBoundary: MAP_DANGER,
} as const;

interface PathwayStrokeInput {
  /** The Pathway's Way type, read through the app's vocabulary; anything that is not a Road is drawn as a Walkway. */
  type: string | undefined;
  selected: boolean;
  outsideBoundary: boolean;
  isOverviewZoom: boolean;
  /** The pathway tool is active, which thickens every Pathway. */
  pathTool: boolean;
}

export interface PathwayStrokeStyle {
  readonly color: string;
  readonly weight: number;
  readonly dashArray: string | undefined;
}

const STROKE_STYLE_CACHE: readonly PathwayStrokeStyle[] = Array.from({ length: 32 }, (_, key) => {
  const road = Boolean(key & 1);
  const selected = Boolean(key & 2);
  const outsideBoundary = Boolean(key & 4);
  const isOverviewZoom = Boolean(key & 8);
  const pathTool = Boolean(key & 16);
  const color = outsideBoundary
    ? PATHWAY_COLORS.outsideBoundary
    : selected
      ? PATHWAY_COLORS.selected
      : road ? PATHWAY_COLORS.road : PATHWAY_COLORS.walkway;
  const base = pathTool ? 5 : 4;
  return Object.freeze({
    color,
    weight: selected ? 6 : isOverviewZoom ? 2 : road ? base + 1 : base,
    dashArray: selected || isOverviewZoom || road ? undefined : "7 6",
  });
});

/**
 * How a Pathway is stroked. Only Way type sets the base look: a Walkway is dashed green and a
 * Road is solid blue and one step thicker. Outside the campus boundary is red, then selected
 * is orange, and both keep their own weight and dash. At overview zoom every line is thin and
 * solid, so only the colour tells the types apart.
 *
 * Returns a cached frozen object per discrete state combination for reference equality.
 */
export function pathwayStroke({ type, selected, outsideBoundary, isOverviewZoom, pathTool }: PathwayStrokeInput): PathwayStrokeStyle {
  const road = normalizePathwayWayType(type) === "Road";
  const key = (road ? 1 : 0)
    | (selected ? 2 : 0)
    | (outsideBoundary ? 4 : 0)
    | (isOverviewZoom ? 8 : 0)
    | (pathTool ? 16 : 0);
  return STROKE_STYLE_CACHE[key];
}
