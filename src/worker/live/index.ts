/**
 * OWNER: slice S2 (live updates). A stub: there is no live route yet, and the
 * app refreshes on focus and on a short poll.
 *
 * Put the WebSocket route here (say GET `/api/live`). It is already mounted by
 * `routes.ts`, after the session check and the check that the socket comes from
 * the app's own origin. The Durable Object class goes in `durable.ts`, its
 * binding in `LiveEnv` (`env.ts`) and in `wrangler.jsonc`, where a comment shows
 * the lines. The browser side is `src/client/live.ts`.
 */
import type { ApiRoute } from "../http.ts";

export const liveRoutes: ReadonlyArray<ApiRoute> = [];
