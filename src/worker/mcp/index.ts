/**
 * OWNER: slice S3 (agents). A stub: `/mcp` answers 501.
 *
 * The Worker sends every request to `/mcp` here, before any sign-in check, so
 * this handler must check the bearer token itself. API tokens and their routes
 * go in `tokens.ts`. Read and answer accounts only through `listSources`,
 * `openSource` and `callSource` (`../sources/registry.ts`).
 */
import { errorResponse, type AppContext } from "../http.ts";

export async function handleMcp(_request: Request, _app: AppContext): Promise<Response> {
  return errorResponse(501, "not_implemented", "UP Comms has no MCP tools yet.");
}
