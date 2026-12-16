/**
 * Every `/api` route. Each module exports its own list, and the networks' lists
 * come with the registry, so a new network needs no change here.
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
