/** Shapes of the Slack settings API, shared by the Worker and the client. */

/** A user token of a Slack app (`xoxp-`), or a browser session's own token (`xoxc-`). */
export type SlackTokenKind = "user" | "session";

/** Why the secrets of a workspace cannot be used, before Slack is even asked. */
export type SlackProblem = "token_missing" | "cookie_missing" | "token_kind";

export interface SlackWorkspaceStatus {
  readonly id: string;
  /** The workspace's name in Slack, or null when Slack has not accepted the token yet. */
  readonly name: string | null;
  readonly kind: SlackTokenKind;
  /** The names of its secrets, for telling the owner which to replace. */
  readonly tokenSecret: string;
  readonly cookieSecret: string;
  /** `unreachable`: Slack did not answer just now, which says nothing about the token. */
  readonly status: "ready" | "needs_sign_in" | "unreachable";
  /** What to do about it, when it is not ready. */
  readonly message: string | null;
}

export interface SlackStatus {
  readonly workspaces: ReadonlyArray<SlackWorkspaceStatus>;
}
