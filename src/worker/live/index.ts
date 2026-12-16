/**
 * `/api/live`: which accounts have live updates, and a WebSocket for each. The
 * router has checked the session, and that a socket comes from the app's own
 * origin. The browser side is `src/client/live.ts`.
 */
import type { LiveAccounts } from "../../shared/live.ts";
import { errorResponse, json, type ApiRoute } from "../http.ts";
import { MATRIX_NETWORK } from "../sources/matrix/client.ts";

export const liveRoutes: ReadonlyArray<ApiRoute> = [
  {
    method: "GET",
    path: "/api/live",
    async handle(_route, app) {
      const accounts = app.env.LIVE_ROOM ? await app.accounts.list(MATRIX_NETWORK) : [];
      return json({
        accounts: accounts.filter(({ status }) => status === "ready").map(({ id }) => id),
      } satisfies LiveAccounts);
    },
  },
  {
    method: "GET",
    path: "/api/live/:account",
    async handle({ request, params }, app) {
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
        return errorResponse(426, "websocket_only");
      }
      const account = await app.accounts.get(MATRIX_NETWORK, params.account!);
      // Checked first, so that no made-up name starts an object.
      if (!account || !app.env.LIVE_ROOM) return errorResponse(404, "not_found");
      return app.env.LIVE_ROOM.get(app.env.LIVE_ROOM.idFromName(account.id)).fetch(request);
    },
  },
];
