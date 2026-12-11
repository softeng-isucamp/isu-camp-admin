import { describe, expect, it } from "vitest";
import { PATHWAY_COLORS, pathwayStroke } from "./pathwayStyle";

const stroke = (overrides: Partial<Parameters<typeof pathwayStroke>[0]> = {}) =>
  pathwayStroke({ type: "Walkway", selected: false, outsideBoundary: false, isOverviewZoom: false, pathTool: false, ...overrides });

describe("pathwayStroke", () => {
  it("keeps a Walkway dashed green", () => {
    expect(stroke()).toEqual({ color: PATHWAY_COLORS.walkway, weight: 4, dashArray: "7 6" });
  });

  it("draws a Road solid blue and one step thicker", () => {
    expect(stroke({ type: "Road" })).toEqual({ color: PATHWAY_COLORS.road, weight: 5, dashArray: undefined });
    expect(stroke({ type: "Road", pathTool: true }).weight).toBe(stroke({ pathTool: true }).weight + 1);
  });

  it("follows the app's Way type vocabulary for historical labels and draws anything unknown as a Walkway", () => {
    expect(stroke({ type: " road " }).color).toBe(PATHWAY_COLORS.road);
    expect(stroke({ type: "Service road" })).toEqual(stroke({ type: "Road" }));
    expect(stroke({ type: "Pedestrian path" })).toEqual(stroke());
    expect(stroke({ type: "Service lane" })).toEqual(stroke());
    expect(stroke({ type: undefined })).toEqual(stroke());
  });
  it("separates the types by colour alone at overview zoom", () => {
    expect(stroke({ isOverviewZoom: true })).toEqual({ color: PATHWAY_COLORS.walkway, weight: 2, dashArray: undefined });
    expect(stroke({ type: "Road", isOverviewZoom: true })).toEqual({ color: PATHWAY_COLORS.road, weight: 2, dashArray: undefined });
  });
});
