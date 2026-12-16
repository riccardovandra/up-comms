/**
 * `/mcp`, for agents: the Model Context Protocol over Streamable HTTP, in its
 * stateless JSON form. Each POST carries one JSON-RPC message and gets a JSON
 * answer. There is no session and no stream from the server, so GET is refused.
 *
 * The Worker sends every request here before any sign-in check. The only way in
 * is a bearer token from Settings: the session cookie is never looked at,
 * because a browser would attach it to requests other sites make.
 */
import { errorResponse, type AppContext } from "../http.ts";
import { ToolError } from "./errors.ts";
import { instructions } from "./instructions.ts";
import { authenticateToken } from "./tokens.ts";
import { callTool, listTools, type ToolContext } from "./tools.ts";

const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

interface RpcRequest {
  readonly id?: string | number | null;
  readonly method: string;
  readonly params?: unknown;
}

const NO_STORE = { "Cache-Control": "no-store" };
const rpcResult = (id: RpcRequest["id"], result: unknown) =>
  Response.json({ jsonrpc: "2.0", id, result }, { headers: NO_STORE });
const rpcError = (id: RpcRequest["id"], code: number, message: string, status = 200) =>
  Response.json(
    { jsonrpc: "2.0", id: id ?? null, error: { code, message } },
    { status, headers: NO_STORE },
  );

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isRpcRequest = (body: unknown): body is RpcRequest => {
  if (!isObject(body)) return false;
  const { jsonrpc, method } = body;
  return jsonrpc === "2.0" && typeof method === "string";
};

/** RFC 6750, which MCP clients follow. `invalid_token` only when one was sent. */
function unauthorized(request: Request): Response {
  const sent = request.headers.has("Authorization");
  const response = errorResponse(
    401,
    sent ? "invalid_token" : "unauthorized",
    sent
      ? "UP Comms does not know this API token. It may have been revoked. Create a new one in UP Comms, under Settings."
      : "Send an API token as `Authorization: Bearer <token>`. Create one in UP Comms, under Settings.",
  );
  response.headers.set(
    "WWW-Authenticate",
    `Bearer realm="up-comms"${sent ? ', error="invalid_token"' : ""}`,
  );
  return response;
}

const toolResult = (body: object, isError: boolean) => ({
  // JSON keeps other people's text inside its quotes, whatever it holds.
  content: [{ type: "text", text: JSON.stringify(body, null, 1) }],
  ...(isError ? { isError } : {}),
});

async function runTool(
  id: RpcRequest["id"],
  params: Readonly<Record<string, unknown>>,
  ctx: ToolContext,
): Promise<Response> {
  if (typeof params.name !== "string") return rpcError(id, -32602, "The tool's name is missing.");
  try {
    const result = await callTool(params.name, params.arguments, ctx);
    return result
      ? rpcResult(id, toolResult(result, false))
      : rpcError(id, -32602, "There is no tool with that name. tools/list names them.");
  } catch (cause) {
    if (cause instanceof ToolError) return rpcResult(id, toolResult(cause.body, true));
    // The name only: an error's message can quote what was being read.
    console.error(`[up-comms] mcp tool failed: ${cause instanceof Error ? cause.name : "unknown"}`);
    // A send that began never ends here: `act` turns its failures into ToolErrors.
    const body = {
      error: "internal",
      message: "UP Comms had a problem of its own. Nothing was sent or changed.",
      next: "Try once more. If it happens again, tell the owner.",
    };
    return rpcResult(id, toolResult(body, true));
  }
}

export async function handleMcp(request: Request, app: AppContext): Promise<Response> {
  if (new URL(request.url).pathname.replace(/\/+$/, "") !== "/mcp") {
    return errorResponse(404, "not_found");
  }
  const token = await authenticateToken(app, request);
  if (!token) return unauthorized(request);
  if (request.method !== "POST") {
    return new Response(null, { status: 405, headers: { Allow: "POST" } });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return rpcError(null, -32700, "That is not JSON.", 400);
  }
  if (!isRpcRequest(body)) {
    return rpcError(null, -32600, "Send one JSON-RPC 2.0 request at a time.", 400);
  }
  const { id, method } = body;
  // A notification wants no answer.
  if (id === undefined) return new Response(null, { status: 202 });
  // Some clients write null for "none".
  const params = body.params ?? {};
  if (!isObject(params)) return rpcError(id, -32602, "params must be an object.");

  switch (method) {
    case "initialize": {
      const wanted = PROTOCOL_VERSIONS.find((version) => version === params.protocolVersion);
      return rpcResult(id, {
        protocolVersion: wanted ?? PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "up-comms", title: "UP Comms", version: "0.1.0" },
        instructions: instructions(token),
      });
    }
    case "ping":
      return rpcResult(id, {});
    case "tools/list":
      return rpcResult(id, { tools: listTools(token) });
    case "tools/call":
      return runTool(id, params, { app, token });
    default:
      return rpcError(id, -32601, "UP Comms does not know that method.");
  }
}
