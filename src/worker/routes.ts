/**
 * Every `/api` route that a network or a slice brings. A slice fills in its own
 * list and does not edit this file.
 */
import type { ApiRoute } from "./http.ts";
import { liveRoutes } from "./live/index.ts";
import { tokenRoutes } from "./mcp/tokens.ts";
import { NETWORKS } from "./sources/registry.ts";
import { sourceRoutes } from "./sources/routes.ts";

export const ROUTES: ReadonlyArray<ApiRoute> = [
  ...sourceRoutes,
  ...NETWORKS.flatMap((network) => network.routes),
  ...liveRoutes,
  ...tokenRoutes,
];
