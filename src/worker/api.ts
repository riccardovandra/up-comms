import type { AuthConfig, Me } from "../shared/account.ts";
import { boundedText } from "../shared/comms.ts";
import * as Auth from "./auth.ts";
import { sha256Hex } from "./crypto.ts";
import {
  errorResponse,
  isOwnRequest,
  json,
  matchPath,
  readJson,
  type AppContext,
} from "./http.ts";
import { ROUTES } from "./routes.ts";

export interface SignInDeps {
  /** Whether sign-in codes can reach anyone. */
  readonly emailEnabled: boolean;
  readonly adminPassword: string | undefined;
  readonly sendLoginCode: (email: string, code: string) => Promise<unknown>;
}

const forbiddenOrigin = () => errorResponse(403, "forbidden_origin");

/** `/api/*`: sign-in first, then every registered route behind the session. */
export async function handleApi(
  request: Request,
  app: AppContext,
  signIn: SignInDeps,
): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "");
  if (path.startsWith("/api/auth/")) return handleAuth(request, path, app, signIn);

  const matches = ROUTES.flatMap((route) => {
    const params = matchPath(route.path, path);
    return params ? [{ route, params }] : [];
  });
  const match = matches.find(({ route }) => route.method === request.method);
  if (match?.route.public) {
    return match.route.handle({ request, url, params: match.params, session: null }, app);
  }
  const session = await Auth.authenticate(app.db, request, { owners: app.owners, now: app.now() });
  if (!session) return errorResponse(401, "unauthorized");
  if (!isOwnRequest(request, app.publicOrigin)) return forbiddenOrigin();
  if (path === "/api/me" && request.method === "GET") {
    return json({ email: session.email } satisfies Me);
  }
  if (match) return match.route.handle({ request, url, params: match.params, session }, app);
  return matches.length > 0
    ? errorResponse(405, "method_not_allowed")
    : errorResponse(404, "not_found");
}

async function handleAuth(
  request: Request,
  path: string,
  app: AppContext,
  deps: SignInDeps,
): Promise<Response> {
  if (path === "/api/auth/config" && request.method === "GET") {
    return json({
      emailEnabled: deps.emailEnabled,
      passwordEnabled: Auth.isUsableAdminPassword(deps.adminPassword),
    } satisfies AuthConfig);
  }
  if (request.method !== "POST") return errorResponse(405, "method_not_allowed");
  if (!isOwnRequest(request, app.publicOrigin)) return forbiddenOrigin();
  const body = await readJson(request);
  const now = app.now();
  const signedIn = (token: string) =>
    json({ ok: true }, 200, { "Set-Cookie": Auth.sessionCookie(token, Auth.SESSION_TTL_MS) });

  if (path === "/api/auth/request-code") {
    const email = boundedText(body.email, 320);
    if (!email) return errorResponse(400, "invalid_email");
    if (!deps.emailEnabled) return errorResponse(503, "email_not_configured");
    // Answers the same for every address, so it reveals nothing about the owner.
    const code = await Auth.issueLoginCode(app.db, { email, owners: app.owners, now });
    // Delivery happens after the response so owners and strangers answer alike.
    if (code) app.waitUntil(deps.sendLoginCode(Auth.normalizeEmail(email), code));
    return json({ ok: true });
  }

  if (path === "/api/auth/verify") {
    const email = boundedText(body.email, 320);
    const code = boundedText(body.code, 12);
    const token =
      email && code
        ? await Auth.verifyLoginCode(app.db, { email, code, owners: app.owners, now })
        : null;
    return token ? signedIn(token) : errorResponse(401, "invalid_code");
  }

  if (path === "/api/auth/password") {
    if (!Auth.isUsableAdminPassword(deps.adminPassword)) {
      return errorResponse(503, "password_not_configured");
    }
    // A password is compared exactly, spaces included.
    const candidate = typeof body.password === "string" ? body.password : "";
    if (!candidate) return errorResponse(401, "invalid_password");
    const result = await Auth.verifyAdminPassword(app.db, {
      password: deps.adminPassword,
      candidate,
      now,
    });
    if (result.ok) return signedIn(result.token);
    return result.locked
      ? errorResponse(429, "too_many_attempts")
      : errorResponse(401, "invalid_password");
  }

  if (path === "/api/auth/logout") {
    const token = Auth.readCookie(request, Auth.SESSION_COOKIE);
    if (token) await Auth.deleteSession(app.db, await sha256Hex(token));
    return json({ ok: true }, 200, { "Set-Cookie": Auth.sessionCookie("", 0) });
  }

  return errorResponse(404, "not_found");
}
