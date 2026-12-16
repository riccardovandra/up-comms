/** Which Slack workspaces the Worker's secrets name, and what is wrong with any of them. */
import type { SlackProblem, SlackTokenKind } from "../../../shared/slackSettings.ts";

/**
 * One workspace per name: `SLACK_TOKEN_ACME`, and `SLACK_COOKIE_ACME` beside it
 * when the token is a browser session's. The README says how to get each.
 */
export interface SlackEnv {
  readonly [token: `SLACK_TOKEN_${string}`]: string | undefined;
  readonly [cookie: `SLACK_COOKIE_${string}`]: string | undefined;
  /** Only for local development against `scripts/fake/slack.ts`; unset means Slack. */
  readonly SLACK_API_URL?: string;
}

export interface SlackConfig {
  /** The name in lower case. It is part of the source id, so URLs hold it. */
  readonly id: string;
  /** The name as it is in the secrets, for telling the owner which one to replace. */
  readonly suffix: string;
  readonly kind: SlackTokenKind;
  readonly token: string;
  readonly cookie: string | null;
  readonly problem: SlackProblem | null;
}

export const tokenSecret = (config: SlackConfig) => `SLACK_TOKEN_${config.suffix}`;
export const cookieSecret = (config: SlackConfig) => `SLACK_COOKIE_${config.suffix}`;

export const slackApiUrl = (env: SlackEnv) =>
  (env.SLACK_API_URL?.trim() || "https://slack.com/api").replace(/\/+$/, "");

const SECRET = /^SLACK_(TOKEN|COOKIE)_([A-Za-z0-9_]{1,40})$/;

const problemOf = (token: string, cookie: string | null): SlackProblem | null => {
  if (!token) return "token_missing";
  // A rotating user token arrives as `xoxe.xoxp-…`.
  if (token.startsWith("xoxp-") || token.startsWith("xoxe.xoxp-")) return null;
  if (!token.startsWith("xoxc-")) return "token_kind";
  return cookie ? null : "cookie_missing";
};

/** Every workspace named in the secrets, usable or not, in name order. */
export function slackConfigs(env: SlackEnv): ReadonlyArray<SlackConfig> {
  const found = new Map<string, { suffix: string; token: string; cookie: string }>();
  for (const [name, value] of Object.entries(env as Readonly<Record<string, unknown>>)) {
    const match = SECRET.exec(name);
    if (!match || typeof value !== "string" || !value.trim()) continue;
    const suffix = match[2]!;
    const known = found.get(suffix.toLowerCase()) ?? { suffix, token: "", cookie: "" };
    found.set(suffix.toLowerCase(), {
      ...known,
      ...(match[1] === "TOKEN"
        ? { token: value.trim() }
        : { cookie: value.trim().replace(/^d=/, "") }),
    });
  }
  return [...found]
    .map(([id, { suffix, token, cookie }]): SlackConfig => {
      const kind = token.startsWith("xoxc-") ? "session" : "user";
      return {
        id,
        suffix,
        kind,
        token,
        cookie: kind === "session" && cookie ? cookie : null,
        problem: problemOf(token, cookie || null),
      };
    })
    .sort((a, b) => a.id.localeCompare(b.id));
}

/** What the owner has to do about a workspace that cannot be used, naming the secret. */
export function problemText(config: SlackConfig): string {
  switch (config.problem) {
    case "token_missing":
      return `${cookieSecret(config)} is set without ${tokenSecret(config)}. Add the token, or delete the cookie.`;
    case "cookie_missing":
      return `${tokenSecret(config)} is a browser session token, so it also needs the cookie in ${cookieSecret(config)}.`;
    case "token_kind":
      return `${tokenSecret(config)} is not a user token (xoxp-) or a browser session token (xoxc-).`;
    case null:
      return config.kind === "session"
        ? `Slack ended this browser session. Replace ${tokenSecret(config)} and ${cookieSecret(config)}.`
        : `Slack no longer accepts this token. Replace ${tokenSecret(config)}.`;
  }
}
