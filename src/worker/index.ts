import { parseEmbedOrigins } from "../shared/embed.ts";
import { accountStore } from "./accounts.ts";
import { handleApi, type SignInDeps } from "./api.ts";
import { withAssetCaching } from "./assets.ts";
import { parseOwnerEmails } from "./auth.ts";
import { emailEnabled, isLocalRequest, sendLoginCode } from "./email.ts";
import { withEmbedPolicy } from "./embed.ts";
import { resolvePublicOrigin, type Env } from "./env.ts";
import { errorResponse, type AppContext } from "./http.ts";
import { handleMcp } from "./mcp/index.ts";
import { openVault } from "./vault.ts";

// The live-update Durable Object class, once S2 adds it.
export * from "./live/durable.ts";

function appContext(request: Request, env: Env, ctx: ExecutionContext): AppContext {
  const now = () => Date.now();
  return {
    env,
    db: env.DB,
    accounts: accountStore(env.DB, () => openVault(env.ENCRYPTION_KEY), now),
    publicOrigin: resolvePublicOrigin(env.PUBLIC_ORIGIN, request.url),
    owners: parseOwnerEmails(env.OWNER_EMAILS),
    now,
    fetch: (outgoing) => fetch(outgoing),
    waitUntil: (promise) => ctx.waitUntil(promise),
  };
}

function signInDeps(request: Request, env: Env): SignInDeps {
  const local = isLocalRequest(request);
  return {
    emailEnabled: parseOwnerEmails(env.OWNER_EMAILS).size > 0 && emailEnabled(env, local),
    adminPassword: env.ADMIN_PASSWORD,
    sendLoginCode: (email, code) => sendLoginCode(env, local, email, code),
  };
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const { pathname } = new URL(request.url);
    const isApi = pathname === "/api" || pathname.startsWith("/api/");
    const isMcp = pathname === "/mcp" || pathname.startsWith("/mcp/");
    if (isApi || isMcp) {
      const app = appContext(request, env, ctx);
      try {
        return isMcp
          ? await handleMcp(request, app)
          : await handleApi(request, app, signInDeps(request, env));
      } catch (cause) {
        // The name only: an error's message can quote what was being read.
        const name = cause instanceof Error ? cause.name : "unknown";
        console.error(`[up-comms] ${request.method} request failed: ${name}`);
        return errorResponse(500, "internal", "Something went wrong. Try again.");
      }
    }
    return withAssetCaching(
      await withEmbedPolicy(await env.ASSETS.fetch(request), parseEmbedOrigins(env.FRAME_ANCESTORS)),
      pathname,
    );
  },
} satisfies ExportedHandler<Env>;
