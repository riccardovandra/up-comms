import type { Session } from "./auth.ts";
import type { AccountStore } from "./accounts.ts";
import type { Env } from "./env.ts";

/** What a route, an adapter and a settings API get to work with. */
export interface AppContext {
  readonly env: Env;
  readonly db: D1Database;
  /** Connected accounts and their sealed credentials. */
  readonly accounts: AccountStore;
  /** PUBLIC_ORIGIN when set, else the request's own origin. */
  readonly publicOrigin: string;
  readonly owners: ReadonlySet<string>;
  readonly now: () => number;
  /** For calls to other services; tests put a fake here. */
  readonly fetch: (request: Request) => Promise<Response>;
  readonly waitUntil: (promise: Promise<unknown>) => void;
}

export interface RouteRequest {
  readonly request: Request;
  readonly url: URL;
  /** The `:name` parts of the path, decoded. */
  readonly params: Readonly<Record<string, string>>;
  /** The signed-in owner. Null only on a `public` route. */
  readonly session: Session | null;
}

/**
 * One `/api` route. The router checks the session first, and that writes and
 * WebSockets come from the app's own origin, so a handler need not.
 */
export interface ApiRoute {
  readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** `/api/slack/accounts/:id`. A `:name` part matches one segment. */
  readonly path: string;
  /**
   * Runs without a session, for pages another site redirects to. The handler
   * must then check its own credential.
   */
  readonly public?: true;
  readonly handle: (route: RouteRequest, app: AppContext) => Promise<Response>;
}

export const json = (body: unknown, status = 200, headers: HeadersInit = {}): Response =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } });

/** `error` is a stable code; `message`, when given, is text for the user. */
export const errorResponse = (status: number, error: string, message?: string): Response =>
  json(message ? { error, message } : { error }, status);

/** The JSON object in the body, or an empty one when there is none. */
export async function readJson(request: Request): Promise<Record<string, unknown>> {
  try {
    const body: unknown = await request.json();
    return body && typeof body === "object" && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

const isOwnOrigin = (origin: string, request: Request, publicOrigin: string) =>
  origin === publicOrigin || origin === new URL(request.url).origin;

/**
 * Cookies are SameSite=None so the app works inside an iframe, which means the
 * browser attaches them to cross-site requests too. So writes must come from
 * this origin and be JSON, which a cross-site form cannot send without a CORS
 * preflight we never grant. Sockets skip CORS, so they are checked as well.
 */
export function isOwnRequest(request: Request, publicOrigin: string): boolean {
  const socket = request.headers.get("Upgrade")?.toLowerCase() === "websocket";
  if (!socket && (request.method === "GET" || request.method === "HEAD")) return true;
  const origin = request.headers.get("Origin");
  if (origin !== null && !isOwnOrigin(origin, request, publicOrigin)) return false;
  if (socket) return origin !== null;
  return (
    request.method !== "POST" ||
    (request.headers.get("Content-Type") ?? "").startsWith("application/json")
  );
}

/** The values of the pattern's `:name` parts when the path matches it, else null. */
export function matchPath(
  pattern: string,
  pathname: string,
): Readonly<Record<string, string>> | null {
  const wanted = pattern.split("/");
  const given = pathname.replace(/\/+$/, "").split("/");
  if (wanted.length !== given.length) return null;
  const params: Record<string, string> = {};
  for (const [at, part] of wanted.entries()) {
    const value = given[at]!;
    if (part.startsWith(":")) {
      if (!value) return null;
      try {
        params[part.slice(1)] = decodeURIComponent(value);
      } catch {
        return null;
      }
    } else if (part !== value) {
      return null;
    }
  }
  return params;
}
