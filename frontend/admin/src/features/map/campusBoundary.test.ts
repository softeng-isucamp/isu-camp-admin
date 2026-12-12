import { describe, expect, it } from "vitest";
import {
  echagueCampusBoundary,
  geometryOnCampus,
  paddedCampusBounds
} from "./campusBoundary";

describe("Echague campus boundary", () => {
  it("rejects a segment that leaves a concave campus boundary between vertices", () => {
    const concaveBoundary: [number, number][] = [
      [0, 0], [0, 4], [4, 4], [4, 3], [1, 3], [1, 1], [4, 1], [4, 0],
    ];

    expect(geometryOnCampus([[3, 0.5], [3, 3.5]], concaveBoundary)).toBe(false);
  });

  it("adds a 100 metre navigation buffer around the campus", () => {
    const bounds = paddedCampusBounds(echagueCampusBoundary);
    expect(bounds.south).toBeLessThan(Math.min(...echagueCampusBoundary.map(([lat]) => lat)));
    expect(bounds.east).toBeGreaterThan(Math.max(...echagueCampusBoundary.map(([, lng]) => lng)));
  });
});
