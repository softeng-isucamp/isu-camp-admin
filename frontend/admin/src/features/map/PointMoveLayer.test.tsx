import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MapPoint } from "./campusBoundary";

type MarkerEvents = Record<string, (event: unknown) => void>;

const markerInstances: Array<{
  draggable?: boolean;
  eventHandlers?: MarkerEvents;
  latLng: { lat: number; lng: number };
  setLatLng: ReturnType<typeof vi.fn>;
  element: HTMLDivElement;
}> = [];

const polylineInstances: Array<{
  setLatLngs: ReturnType<typeof vi.fn>;
  setStyle: ReturnType<typeof vi.fn>;
}> = [];

vi.mock("leaflet", () => ({
  default: {
    latLng: (lat: number, lng: number) => ({ lat, lng }),
    point: (x: number, y: number) => ({ x, y }),
    divIcon: (opts: unknown) => opts,
  },
}));

vi.mock("react-leaflet", async () => {
  const React = await import("react");
  return {
    useMap: () => ({
      latLngToContainerPoint: ({ lat, lng }: { lat: number; lng: number }) => ({ x: lng * 1000, y: lat * 1000 }),
      containerPointToLatLng: ({ x, y }: { x: number; y: number }) => ({ lat: y / 1000, lng: x / 1000 }),
    }),
    Marker: React.forwardRef((props: { position: MapPoint; draggable?: boolean; eventHandlers?: MarkerEvents }, ref) => {
      const stateRef = React.useRef<{
        latLng: { lat: number; lng: number };
        setLatLng: ReturnType<typeof vi.fn>;
        element: HTMLDivElement;
        api: Record<string, unknown>;
      } | null>(null);
      if (!stateRef.current) {
        const element = document.createElement("div");
        const inner = document.createElement("div");
        inner.className = "point-moving-marker";
        element.appendChild(inner);
        const latLng = { lat: props.position[0], lng: props.position[1] };
        const setLatLng = vi.fn((next: MapPoint) => {
          latLng.lat = next[0];
          latLng.lng = next[1];
        });
        const api = {
          getLatLng: () => latLng,
          setLatLng,
          getElement: () => element,
          on: vi.fn(),
          off: vi.fn(),
        };
        stateRef.current = { latLng, setLatLng, element, api };
        markerInstances.push({
          draggable: props.draggable,
          eventHandlers: props.eventHandlers,
          latLng,
          setLatLng,
          element,
        });
      } else {
        const entry = markerInstances.find((m) => m.element === stateRef.current!.element);
        if (entry) entry.eventHandlers = props.eventHandlers;
      }
      React.useImperativeHandle(ref, () => stateRef.current!.api, []);
      return null;
    }),
    Polyline: React.forwardRef((props: { children?: React.ReactNode }, ref) => {
      const apiRef = React.useRef<{
        setLatLngs: ReturnType<typeof vi.fn>;
        setStyle: ReturnType<typeof vi.fn>;
      } | null>(null);
      if (!apiRef.current) {
        apiRef.current = { setLatLngs: vi.fn(), setStyle: vi.fn() };
        polylineInstances.push(apiRef.current);
      }
      React.useImperativeHandle(ref, () => apiRef.current!, []);
      return React.createElement("div", { "data-testid": "polyline" }, props.children);
    }),
    Tooltip: ({ children }: { children?: React.ReactNode }) =>
      React.createElement("div", { "data-testid": "tooltip" }, children),
  };
});

import { PointMoveLayer } from "./PointMoveLayer";

const BOUNDARY: MapPoint[] = [
  [16.71, 121.68],
  [16.71, 121.70],
  [16.73, 121.70],
  [16.73, 121.68],
];

afterEach(() => {
  cleanup();
  markerInstances.length = 0;
  polylineInstances.length = 0;
});

describe("PointMoveLayer imperative drag", () => {
  it("keeps React text node intact across snapped-to-unsnapped drags and updates badge on prop changes", () => {
    const onPositionChange = vi.fn();
    const { rerender, getByTestId } = render(
      <PointMoveLayer
        origin={[16.72, 121.69]}
        position={[16.72, 121.69]}
        snapTargets={[{ kind: "pathway_vertex", point: [16.7201, 121.6901] }]}
        campusBoundary={BOUNDARY}
        outsideBoundary={false}
        distanceMeters={0}
        snapped={false}
        onPositionChange={onPositionChange}
        onDropRejected={vi.fn()}
        onDraggingChange={vi.fn()}
      />,
    );

    const moving = markerInstances.find((m) => m.draggable)!;
    // Drag near snap target -> snapped
    moving.eventHandlers?.dragstart?.({});
    moving.latLng.lat = 16.7201;
    moving.latLng.lng = 121.6901;
    moving.eventHandlers?.drag?.({ target: { getLatLng: () => moving.latLng, setLatLng: moving.setLatLng } });
    expect(getByTestId("point-move-tether-badge").textContent).toContain("(Snapped)");
    moving.eventHandlers?.dragend?.({ target: { getLatLng: () => moving.latLng } });

    // Re-render as snapped, then drag again and drop unsnapped — must not throw NotFoundError
    rerender(
      <PointMoveLayer
        origin={[16.72, 121.69]}
        position={[16.7201, 121.6901]}
        snapTargets={[{ kind: "pathway_vertex", point: [16.7201, 121.6901] }]}
        campusBoundary={BOUNDARY}
        outsideBoundary={false}
        distanceMeters={15.2}
        snapped={true}
        onPositionChange={onPositionChange}
        onDropRejected={vi.fn()}
        onDraggingChange={vi.fn()}
      />,
    );

    moving.eventHandlers?.dragstart?.({});
    moving.latLng.lat = 16.725;
    moving.latLng.lng = 121.695;
    moving.eventHandlers?.drag?.({ target: { getLatLng: () => moving.latLng, setLatLng: moving.setLatLng } });
    moving.eventHandlers?.dragend?.({ target: { getLatLng: () => moving.latLng } });

    expect(() =>
      rerender(
        <PointMoveLayer
          origin={[16.72, 121.69]}
          position={[16.725, 121.695]}
          snapTargets={[{ kind: "pathway_vertex", point: [16.7201, 121.6901] }]}
          campusBoundary={BOUNDARY}
          outsideBoundary={false}
          distanceMeters={750.4}
          snapped={false}
          onPositionChange={onPositionChange}
          onDropRejected={vi.fn()}
          onDraggingChange={vi.fn()}
        />,
      ),
    ).not.toThrow();
    expect(getByTestId("point-move-tether-badge").textContent).toBe("Δ 750.4m");
  });

  it("resets tether color, outside-boundary class, and badge text when a drop outside campus is rejected", () => {
    const onDropRejected = vi.fn();
    const { getByTestId } = render(
      <PointMoveLayer
        origin={[16.72, 121.69]}
        position={[16.72, 121.69]}
        snapTargets={[]}
        campusBoundary={BOUNDARY}
        outsideBoundary={false}
        distanceMeters={0}
        snapped={false}
        onPositionChange={vi.fn()}
        onDropRejected={onDropRejected}
        onDraggingChange={vi.fn()}
      />,
    );

    const moving = markerInstances.find((m) => m.draggable)!;
    const tether = polylineInstances[0]!;

    moving.eventHandlers?.dragstart?.({});
    moving.latLng.lat = 16.80;
    moving.latLng.lng = 121.80;
    moving.eventHandlers?.drag?.({ target: { getLatLng: () => moving.latLng, setLatLng: moving.setLatLng } });
    expect(moving.element.classList.contains("outside-boundary")).toBe(true);
    expect(tether.setStyle).toHaveBeenLastCalledWith({ color: expect.not.stringMatching(/^#005931$/) });

    moving.eventHandlers?.dragend?.({ target: { getLatLng: () => moving.latLng } });
    expect(onDropRejected).toHaveBeenCalledTimes(1);
    expect(moving.element.classList.contains("outside-boundary")).toBe(false);
    expect(tether.setStyle).toHaveBeenLastCalledWith({ color: "#005931" });
    expect(getByTestId("point-move-tether-badge").textContent).toBe("Δ 0.0m");
  });
});
