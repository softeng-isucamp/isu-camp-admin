import { lazy } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { services } from "../services/api";
import { fetchLocationDirectory, LOCATION_DIRECTORY_QUERY_KEY } from "../services/locationDirectory";

const loaders = {
  "/dashboard": () => import("../features/dashboard/Dashboard").then((m) => ({ default: m.Dashboard })),
  "/analytics": () => import("../features/analytics/AnalyticsPage").then((m) => ({ default: m.AnalyticsPage })),
  "/map-editor": () => import("../features/map/MapEditor").then((m) => ({ default: m.MapEditor })),
  "/locations": () => import("../features/locations/Locations").then((m) => ({ default: m.Locations })),
  "/users": () => import("../features/users/Users").then((m) => ({ default: m.Users })),
  "/system-logs": () => import("../features/logs/Logs").then((m) => ({ default: m.Logs })),
  "/profile": () => import("../features/profile/Profile").then((m) => ({ default: m.Profile })),
  "/login": () => import("../features/auth/AuthPages").then((m) => ({ default: m.Login })),
  "/forgot-password": () => import("../features/auth/ForgotPassword").then((m) => ({ default: m.ForgotPassword })),
  "/forgot-username": () => import("../features/auth/ForgotUsername").then((m) => ({ default: m.ForgotUsername })),
  "/home": () => import("../features/landing/Landing").then((m) => ({ default: m.Landing })),
  "/privacy": () => import("../features/landing/Privacy").then((m) => ({ default: m.Privacy })),
} as const;

export type PreloadableRoute = keyof typeof loaders;

export const DashboardRoute = lazy(loaders["/dashboard"]);
export const AnalyticsRoute = lazy(loaders["/analytics"]);
export const MapEditorRoute = lazy(loaders["/map-editor"]);
export const LocationsRoute = lazy(loaders["/locations"]);
export const UsersRoute = lazy(loaders["/users"]);
export const LogsRoute = lazy(loaders["/system-logs"]);
export const ProfileRoute = lazy(loaders["/profile"]);
export const LoginRoute = lazy(loaders["/login"]);
export const ForgotPasswordRoute = lazy(loaders["/forgot-password"]);
export const ForgotUsernameRoute = lazy(loaders["/forgot-username"]);
export const LandingRoute = lazy(loaders["/home"]);
export const PrivacyRoute = lazy(loaders["/privacy"]);

const preloadedChunks = new Set<string>();

/** Starts downloading a lazy route chunk once. Safe to call on hover/focus. */
export function preloadRouteChunk(pathname: string): void {
  if (preloadedChunks.has(pathname)) return;
  const loader = loaders[pathname as PreloadableRoute];
  if (!loader) return;
  preloadedChunks.add(pathname);
  void loader().catch(() => {
    // Allow retry if a transient network error interrupted chunk fetch.
    preloadedChunks.delete(pathname);
  });
}

/**
 * Warms both the route's JS chunk and its primary TanStack Query cache
 * when the user hovers or focuses a navigation link, making page transitions instant.
 */
export function prefetchRoute(pathname: string, queryClient: QueryClient): void {
  preloadRouteChunk(pathname);

  switch (pathname) {
    case "/dashboard":
      void queryClient.prefetchQuery({
        queryKey: ["dashboard", "week"],
        queryFn: () => services.dashboard.summary("week"),
      });
      break;
    case "/analytics":
      void queryClient.prefetchQuery({
        queryKey: ["decision-analytics", "week"],
        queryFn: () => services.dashboard.decisionAnalytics("week"),
      });
      break;
    case "/locations":
      void queryClient.prefetchQuery({
        queryKey: LOCATION_DIRECTORY_QUERY_KEY,
        queryFn: () => fetchLocationDirectory(),
      });
      break;
    case "/map-editor":
      void queryClient.prefetchQuery({
        queryKey: ["map"],
        queryFn: async () => {
          const [buildings, locations, nodes, pathways] = await Promise.all([
            services.map.buildings(),
            services.map.locations(),
            services.map.nodes(),
            services.map.pathways(),
          ]);
          return { buildings, locations, nodes, pathways };
        },
      });
      void queryClient.prefetchQuery({
        queryKey: LOCATION_DIRECTORY_QUERY_KEY,
        queryFn: () => fetchLocationDirectory(),
      });
      break;
    case "/users":
      void queryClient.prefetchQuery({
        queryKey: ["users", "", "all", "all", 1],
        queryFn: () => services.users.list("", 1, 10, "all", "all"),
      });
      break;
    case "/system-logs":
      void queryClient.prefetchQuery({
        queryKey: ["logs", "all", "", "all", 1],
        queryFn: () => services.logs.list("All", "", "All Actors", "all", 1, 10),
      });
      break;
  }
}
