import type { LiveEnv } from "./live/env.ts";
import type { McpEnv } from "./mcp/env.ts";
import type { GmailEnv } from "./sources/gmail/env.ts";
import type { MatrixEnv } from "./sources/matrix.ts";
import type { SlackEnv } from "./sources/slack.ts";

/** Each network and feature declares its own bindings, vars and secrets in its own file. */
export interface Env extends CoreEnv, GmailEnv, SlackEnv, MatrixEnv, LiveEnv, McpEnv {}

interface CoreEnv {
  readonly DB: D1Database;
  readonly ASSETS: Fetcher;
  /** Media from chat networks. Optional: the app works without the bucket. */
  readonly MEDIA?: R2Bucket;
  /** Signs the owner in. Unset, or under 12 characters, turns password sign-in off. */
  readonly ADMIN_PASSWORD?: string;
  /** Comma-separated; each address signs in as the owner by email code. */
  readonly OWNER_EMAILS?: string;
  /** Sender of sign-in codes, such as `UP Comms <comms@example.com>`. Unset means no email. */
  readonly EMAIL_FROM?: string;
  /** Unset, or no EMAIL_FROM, means no email: codes go to the console in local dev and nowhere otherwise. */
  readonly RESEND_API_KEY?: string;
  /** Encrypts account credentials in D1 (vault.ts). Unset or under 32 characters: no account can be connected. */
  readonly ENCRYPTION_KEY?: string;
  /** Where the app is served, such as `https://comms.example.com`. Unset: the request's origin. */
  readonly PUBLIC_ORIGIN?: string;
  /** CSP host-sources (space-separated) allowed to frame the app: the T3 Code clients. */
  readonly FRAME_ANCESTORS?: string;
}

/** The base of every URL the app hands out. A blank or malformed PUBLIC_ORIGIN counts as unset. */
export function resolvePublicOrigin(configured: string | undefined, requestUrl: string): string {
  const value = configured?.trim();
  return new URL(value && URL.canParse(value) ? value : requestUrl).origin;
}
