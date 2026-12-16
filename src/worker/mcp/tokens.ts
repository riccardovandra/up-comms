/**
 * API tokens for `/mcp`, and the routes the settings page uses to manage them.
 * A token opens `/mcp` only: `/api` reads nothing but the session cookie.
 */
import {
  MAX_TOKEN_NAME,
  type AgentSettings,
  type AgentToken,
  type CreatedAgentToken,
} from "../../shared/agents.ts";
import { boundedText } from "../../shared/comms.ts";
import { randomId, randomToken, sha256Hex, timingSafeEqual } from "../crypto.ts";
import { errorResponse, json, readJson, type ApiRoute, type AppContext } from "../http.ts";
import { recentActions } from "./actions.ts";

const TOKEN_PREFIX = "uct_";
/** "Last used" is for a person to read, so a busy agent does not write it on every call. */
const LAST_USED_STEP_MS = 60_000;

interface TokenRow {
  readonly id: string;
  readonly name: string;
  readonly token_hash: string;
  readonly can_send: number;
  readonly created_at: number;
  readonly last_used_at: number | null;
}

const toToken = (row: TokenRow): AgentToken => ({
  id: row.id,
  name: row.name,
  canSend: row.can_send === 1,
  createdAt: row.created_at,
  lastUsedAt: row.last_used_at,
});

export const mcpUrl = (app: AppContext) => `${app.publicOrigin}/mcp`;

/** The token in `Authorization: Bearer`, while it exists. Cookies are never looked at. */
export async function authenticateToken(
  app: AppContext,
  request: Request,
): Promise<AgentToken | null> {
  const secret = /^Bearer +(\S+)$/i.exec(request.headers.get("Authorization") ?? "")?.[1];
  if (!secret?.startsWith(TOKEN_PREFIX)) return null;
  const hash = await sha256Hex(secret);
  const row = await app.db
    .prepare("SELECT * FROM api_tokens WHERE token_hash = ?")
    .bind(hash)
    .first<TokenRow>();
  if (!row || !timingSafeEqual(row.token_hash, hash)) return null;
  const now = app.now();
  if (now - (row.last_used_at ?? 0) >= LAST_USED_STEP_MS) {
    const used = app.db
      .prepare("UPDATE api_tokens SET last_used_at = ? WHERE id = ?")
      .bind(now, row.id)
      .run();
    app.waitUntil(used.catch(() => undefined));
  }
  return toToken(row);
}

async function createToken(
  app: AppContext,
  name: string,
  canSend: boolean,
): Promise<CreatedAgentToken> {
  const secret = `${TOKEN_PREFIX}${randomToken()}`;
  const token: AgentToken = {
    id: randomId(),
    name,
    canSend,
    createdAt: app.now(),
    lastUsedAt: null,
  };
  await app.db
    .prepare(
      "INSERT INTO api_tokens (id, name, token_hash, can_send, created_at) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(token.id, name, await sha256Hex(secret), canSend ? 1 : 0, token.createdAt)
    .run();
  return { token, secret };
}

async function listTokens(app: AppContext): Promise<ReadonlyArray<AgentToken>> {
  const { results } = await app.db
    .prepare("SELECT * FROM api_tokens ORDER BY created_at DESC")
    .all<TokenRow>();
  return results.map(toToken);
}

export const tokenRoutes: ReadonlyArray<ApiRoute> = [
  {
    method: "GET",
    path: "/api/tokens",
    async handle(_route, app) {
      const [tokens, actions] = await Promise.all([listTokens(app), recentActions(app)]);
      return json({ url: mcpUrl(app), tokens, actions } satisfies AgentSettings);
    },
  },
  {
    method: "POST",
    path: "/api/tokens",
    async handle({ request }, app) {
      const body = await readJson(request);
      const name = boundedText(body.name, MAX_TOKEN_NAME);
      if (!name) {
        return errorResponse(
          400,
          "bad_request",
          `Give the token a name of at most ${MAX_TOKEN_NAME} characters.`,
        );
      }
      // Only a plain `true` lets a token send.
      return json(await createToken(app, name, body.canSend === true), 201);
    },
  },
  {
    method: "DELETE",
    path: "/api/tokens/:id",
    async handle({ params }, app) {
      const gone = await app.db
        .prepare("DELETE FROM api_tokens WHERE id = ?")
        .bind(params.id)
        .run();
      return gone.meta.changes > 0
        ? json({ ok: true })
        : errorResponse(404, "not_found", "That token was already revoked.");
    },
  },
];
