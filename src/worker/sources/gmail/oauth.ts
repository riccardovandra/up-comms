/**
 * Connecting a Google account: OAuth 2.0 code flow with PKCE.
 *
 * The app may run in an iframe, where its session cookie belongs to the host
 * page's partition, and Google's page only opens top-level, where that cookie is
 * absent. So the sign-in window proves itself without it:
 *
 *   1. POST start (session)   makes a flow tied to the session and returns a
 *                             one-use ticket link.
 *   2. GET start?ticket=      (new tab) spends the ticket, sets a cookie only
 *                             this flow's tab holds, and goes to Google with a
 *                             fresh `state`.
 *   3. GET callback           needs the `state`, unused and in time, the cookie
 *                             from step 2, and the session from step 1 still
 *                             signed in. Then it exchanges the code.
 *   4. GET flows/:id          (session) tells the app how it went.
 */
import { GOOGLE_FLOW_ERRORS, type GoogleFlow, type GoogleFlowError } from "../../../shared/account.ts";
import type { Account } from "../../accounts.ts";
import { readCookie, sessionByHash } from "../../auth.ts";
import { randomId, randomToken, sha256Base64Url, sha256Hex, timingSafeEqual } from "../../crypto.ts";
import { errorResponse, json, readJson, type ApiRoute, type AppContext } from "../../http.ts";
import { isUsableEncryptionKey, openVault } from "../../vault.ts";
import { sourceIdOf } from "../types.ts";
import { postToken } from "./client.ts";
import { googleUrls } from "./env.ts";

export const GMAIL_NETWORK = "gmail";
export const CALLBACK_PATH = "/api/google/callback";
const START_PATH = "/api/google/start";
const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.modify";
const SCOPES = `openid email ${GMAIL_SCOPE}`;
/** From asking to opening the window, and again from opening it to coming back. */
export const FLOW_TTL_MS = 10 * 60 * 1000;

export const missingGoogleConfig = (app: AppContext): ReadonlyArray<string> => [
  ...(app.env.GOOGLE_CLIENT_ID?.trim() ? [] : ["GOOGLE_CLIENT_ID"]),
  ...(app.env.GOOGLE_CLIENT_SECRET?.trim() ? [] : ["GOOGLE_CLIENT_SECRET"]),
  ...(isUsableEncryptionKey(app.env.ENCRYPTION_KEY) ? [] : ["ENCRYPTION_KEY"]),
];

const redirectUri = (app: AppContext) => `${app.publicOrigin}${CALLBACK_PATH}`;
const verifierPurpose = (flowId: string) => `google_flows/${flowId}/verifier`;

interface FlowRow {
  readonly id: string;
  readonly session_hash: string;
  readonly nonce_hash: string;
  readonly verifier: string;
  readonly redirect_uri: string;
  readonly login_hint: string | null;
}

/** Lax, not None: only the top-level tab that went to Google may come back. */
const flowCookie = (flowId: string, value: string, maxAgeMs: number) =>
  `comms_google_${flowId.slice(0, 8)}=${value}; Path=/api/google/; HttpOnly; Secure; SameSite=Lax; Max-Age=${Math.floor(maxAgeMs / 1000)}`;

const escapeHtml = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");

/** The page the sign-in tab ends on. It has no script, so it cannot close itself. */
function resultPage(title: string, detail: string, status: number, cookie?: string): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><title>${escapeHtml(title)}</title><style>body{font:15px/1.5 system-ui,sans-serif;max-width:26rem;margin:20vh auto;padding:0 1.5rem}h1{font-size:1.25rem;margin:0 0 .5rem}p{margin:0 0 1rem}</style></head><body><h1>${escapeHtml(title)}</h1><p>${escapeHtml(detail)}</p><p><a href="/settings">Open UP Comms here</a></p></body></html>`;
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy":
        "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      "Referrer-Policy": "no-referrer",
      ...(cookie ? { "Set-Cookie": cookie } : {}),
    },
  });
}

const expiredPage = () =>
  resultPage(
    "This sign-in link no longer works",
    "It was already used or is too old. Go back to UP Comms and connect again.",
    400,
  );

async function failFlow(app: AppContext, flowId: string, error: GoogleFlowError) {
  await app.db
    .prepare("UPDATE google_flows SET status = 'failed', error = ?, verifier = NULL WHERE id = ?")
    .bind(error, flowId)
    .run();
}

/** Step 1. */
const requestStart: ApiRoute = {
  method: "POST",
  path: START_PATH,
  async handle({ request, session }, app) {
    const missing = missingGoogleConfig(app);
    if (missing.length > 0) {
      return errorResponse(
        503,
        "google_not_configured",
        `Gmail is not set up yet. Set ${missing.join(", ")} on the Worker, then try again.`,
      );
    }
    const { accountId } = await readJson(request);
    const account =
      typeof accountId === "string" ? await app.accounts.get(GMAIL_NETWORK, accountId) : null;
    const id = randomId();
    const ticket = randomToken();
    const now = app.now();
    await app.db.batch([
      app.db.prepare("DELETE FROM google_flows WHERE expires_at <= ?").bind(now),
      app.db
        .prepare(
          `INSERT INTO google_flows (id, session_hash, status, ticket_hash, redirect_uri, login_hint, expires_at)
           VALUES (?, ?, 'created', ?, ?, ?, ?)`,
        )
        .bind(
          id,
          session!.hash,
          await sha256Hex(ticket),
          redirectUri(app),
          account?.name ?? null,
          now + FLOW_TTL_MS,
        ),
    ]);
    // On the public origin, so the window's cookie is there when Google returns to it.
    return json(
      { flowId: id, url: `${app.publicOrigin}${START_PATH}?ticket=${encodeURIComponent(ticket)}` },
      201,
    );
  },
};

/** Step 2. Public: the ticket is the credential. */
const openStart: ApiRoute = {
  method: "GET",
  path: START_PATH,
  public: true,
  async handle({ url }, app) {
    const ticket = url.searchParams.get("ticket") ?? "";
    const vault = await openVault(app.env.ENCRYPTION_KEY);
    if (!ticket || !vault) return expiredPage();
    const now = app.now();
    const state = randomToken();
    const nonce = randomToken();
    const verifier = randomToken(48);
    const ticketHash = await sha256Hex(ticket);
    // Single use: only the request that takes the ticket off the row goes on.
    const flow = await app.db
      .prepare(
        `UPDATE google_flows SET status = 'opened', ticket_hash = NULL, state_hash = ?,
           nonce_hash = ?, expires_at = ?
         WHERE ticket_hash = ? AND status = 'created' AND expires_at > ?
         RETURNING id, redirect_uri, login_hint`,
      )
      .bind(await sha256Hex(state), await sha256Hex(nonce), now + FLOW_TTL_MS, ticketHash, now)
      .first<Pick<FlowRow, "id" | "redirect_uri" | "login_hint">>();
    if (!flow) return expiredPage();
    await app.db
      .prepare("UPDATE google_flows SET verifier = ? WHERE id = ?")
      .bind(await vault.seal(verifier, verifierPurpose(flow.id)), flow.id)
      .run();
    const target = new URL(`${googleUrls(app.env).accounts}/o/oauth2/v2/auth`);
    target.search = new URLSearchParams({
      client_id: app.env.GOOGLE_CLIENT_ID?.trim() ?? "",
      redirect_uri: flow.redirect_uri,
      response_type: "code",
      scope: SCOPES,
      access_type: "offline",
      prompt: "consent",
      state,
      code_challenge: await sha256Base64Url(verifier),
      code_challenge_method: "S256",
      ...(flow.login_hint ? { login_hint: flow.login_hint } : {}),
    }).toString();
    return new Response(null, {
      status: 302,
      headers: {
        Location: target.toString(),
        "Set-Cookie": flowCookie(flow.id, nonce, FLOW_TTL_MS),
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
      },
    });
  },
};

interface IdClaims {
  readonly aud?: unknown;
  readonly sub?: unknown;
  readonly email?: unknown;
}

/**
 * The claims of an ID token that came straight from Google's token endpoint over
 * TLS, which is why OpenID Connect lets its signature go unchecked here.
 */
function idClaims(token: string | undefined): IdClaims {
  try {
    const payload = token!.split(".")[1]!;
    const bytes = Uint8Array.from(
      atob(payload.replaceAll("-", "+").replaceAll("_", "/")),
      (char) => char.charCodeAt(0),
    );
    return JSON.parse(new TextDecoder().decode(bytes)) as IdClaims;
  } catch {
    return {};
  }
}

/** Exchanges the code and stores the account. */
async function connect(
  app: AppContext,
  flow: FlowRow,
  code: string,
): Promise<Account | GoogleFlowError> {
  const vault = await openVault(app.env.ENCRYPTION_KEY);
  if (!vault) return "exchange_failed";
  const { status, answer } = await postToken(app, {
    grant_type: "authorization_code",
    code,
    redirect_uri: flow.redirect_uri,
    code_verifier: await vault.open(flow.verifier, verifierPurpose(flow.id)),
  });
  if (answer.error === "invalid_client" || answer.error === "unauthorized_client") {
    return "client_refused";
  }
  if (status !== 200 || !answer.access_token) return "exchange_failed";
  const claims = idClaims(answer.id_token);
  const { sub, email } = claims;
  if (
    claims.aud !== app.env.GOOGLE_CLIENT_ID?.trim() ||
    typeof sub !== "string" ||
    typeof email !== "string" ||
    !sub ||
    !email
  ) {
    return "exchange_failed";
  }
  // Google lets people untick a scope on its own page.
  if (!answer.scope?.split(" ").includes(GMAIL_SCOPE)) return "missing_scope";
  if (!answer.refresh_token) return "no_refresh_token";
  return app.accounts.save({
    network: GMAIL_NETWORK,
    externalId: sub,
    name: email.toLowerCase(),
    secret: answer.refresh_token,
  });
}

/** Step 3. Public: state, cookie and the flow's own session are checked here. */
const callback: ApiRoute = {
  method: "GET",
  path: CALLBACK_PATH,
  public: true,
  async handle({ request, url }, app) {
    const state = url.searchParams.get("state") ?? "";
    if (!state) return expiredPage();
    const now = app.now();
    const stateHash = await sha256Hex(state);
    const flow = await app.db
      .prepare(
        `SELECT id, session_hash, nonce_hash, verifier, redirect_uri, login_hint FROM google_flows
         WHERE state_hash = ? AND status = 'opened' AND expires_at > ?`,
      )
      .bind(stateHash, now)
      .first<FlowRow>();
    if (!flow) return expiredPage();
    const nonce = readCookie(request, `comms_google_${flow.id.slice(0, 8)}`);
    if (!nonce || !timingSafeEqual(await sha256Hex(nonce), flow.nonce_hash)) return expiredPage();
    const taken = await app.db
      .prepare(
        "UPDATE google_flows SET status = 'exchanging', state_hash = NULL WHERE id = ? AND status = 'opened'",
      )
      .bind(flow.id)
      .run();
    if (taken.meta.changes !== 1) return expiredPage();

    const spent = flowCookie(flow.id, "", 0);
    const failed = async (error: GoogleFlowError) => {
      await failFlow(app, flow.id, error);
      return resultPage("Gmail was not connected", GOOGLE_FLOW_ERRORS[error], 400, spent);
    };
    const session = await sessionByHash(app.db, flow.session_hash, { owners: app.owners, now });
    if (!session) return failed("expired");
    if (url.searchParams.get("error")) {
      return failed(
        url.searchParams.get("error") === "access_denied" ? "access_denied" : "exchange_failed",
      );
    }
    const code = url.searchParams.get("code");
    if (!code) return failed("exchange_failed");
    let account: Account | GoogleFlowError;
    try {
      account = await connect(app, flow, code);
    } catch (cause) {
      console.error(`[up-comms] Google sign-in failed: ${cause instanceof Error ? cause.name : "unknown"}`);
      account = "exchange_failed";
    }
    if (typeof account === "string") return failed(account);
    await app.db
      .prepare("UPDATE google_flows SET status = 'connected', verifier = NULL WHERE id = ?")
      .bind(flow.id)
      .run();
    return resultPage(
      "Gmail is connected",
      `${account.name} is now in UP Comms. You can close this tab and go back.`,
      200,
      spent,
    );
  },
};

/** Step 4. Only the session that asked may see it. */
const flowStatus: ApiRoute = {
  method: "GET",
  path: "/api/google/flows/:id",
  async handle({ params, session }, app) {
    const row = await app.db
      .prepare(
        "SELECT status, error FROM google_flows WHERE id = ? AND session_hash = ? AND expires_at > ?",
      )
      .bind(params.id, session!.hash, app.now())
      .first<{ status: string; error: GoogleFlowError | null }>();
    const flow: GoogleFlow = !row
      ? { status: "failed", error: "expired" }
      : {
          status: row.status === "connected" || row.status === "failed" ? row.status : "waiting",
          error: row.error,
        };
    return json(flow);
  },
};

const status: ApiRoute = {
  method: "GET",
  path: "/api/google/status",
  async handle(_route, app) {
    const accounts = await app.accounts.list(GMAIL_NETWORK);
    return json({
      missing: missingGoogleConfig(app),
      redirectUri: redirectUri(app),
      accounts: accounts.map((account) => ({
        id: account.id,
        sourceId: sourceIdOf(GMAIL_NETWORK, account.id),
        email: account.name,
        status: account.status,
      })),
    });
  },
};

const disconnect: ApiRoute = {
  method: "DELETE",
  path: "/api/google/accounts/:id",
  async handle({ params }, app) {
    const account = await app.accounts.get(GMAIL_NETWORK, params.id!);
    if (!account) return errorResponse(404, "not_found", "That account is no longer connected.");
    // Null also when ENCRYPTION_KEY is gone: the row must still be removable.
    const secret = await app.accounts.secret(account).catch(() => null);
    await app.accounts.remove(GMAIL_NETWORK, account.id);
    if (secret) {
      // Best effort: the account is gone from here either way.
      app.waitUntil(
        app
          .fetch(
            new Request(`${googleUrls(app.env).oauth}/revoke`, {
              method: "POST",
              headers: { "Content-Type": "application/x-www-form-urlencoded" },
              body: new URLSearchParams({ token: secret.value }),
              signal: AbortSignal.timeout(10_000),
            }),
          )
          .then((response) => response.body?.cancel())
          .catch(() => undefined),
      );
    }
    return json({ ok: true });
  },
};

export const googleRoutes: ReadonlyArray<ApiRoute> = [
  status,
  requestStart,
  openStart,
  callback,
  flowStatus,
  disconnect,
];
