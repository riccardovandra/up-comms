/** Slack's Web API for one workspace: credentials, rate limits, and errors in our words. */
import type { CommsErrorReason } from "../../../shared/comms.ts";
import type { AppContext } from "../../http.ts";
import { SourceError } from "../types.ts";
import { problemText, slackApiUrl, type SlackConfig } from "./config.ts";

/** A refusal by Slack. `code` is Slack's own error code, such as `channel_not_found`. */
export class SlackError extends SourceError {
  readonly code: string;

  constructor(code: string, reason: CommsErrorReason, detail: string) {
    super(reason, detail);
    this.name = "SlackError";
    this.code = code;
  }
}

export type SlackParams = Readonly<Record<string, string>>;

export interface SlackClient {
  /** A call that changes nothing. Tried once more when Slack is briefly busy. */
  read<T>(method: string, params: SlackParams, signal: AbortSignal): Promise<T>;
  /** A call that changes something. Never tried again: it may have gone through. */
  write<T>(method: string, params: SlackParams, signal: AbortSignal): Promise<T>;
}

/** The token or session itself is over: only a new secret helps. */
const SIGNED_OUT = new Set([
  "invalid_auth",
  "not_authed",
  "token_revoked",
  "token_expired",
  "account_inactive",
  "user_removed_from_team",
  "two_factor_setup_required",
]);
/** Slack's docs: part of the operation may have succeeded before one of these. */
const OUTCOME_UNKNOWN = new Set([
  "fatal_error",
  "internal_error",
  "request_timeout",
  "service_unavailable",
]);
const NOT_FOUND = new Set([
  "channel_not_found",
  "not_in_channel",
  "thread_not_found",
  "message_not_found",
]);
export const isSignedOut = (cause: unknown) =>
  cause instanceof SlackError && cause.reason === "needs_sign_in";
export const isLimited = (cause: unknown) =>
  cause instanceof SlackError && cause.code === "ratelimited";
/** Slack will keep refusing this token this method: no point in asking again. */
export const isNotAllowed = (cause: unknown) =>
  cause instanceof SlackError &&
  ["missing_scope", "not_allowed_token_type", "unknown_method", "method_deprecated"].includes(
    cause.code,
  );

const RETRY_DELAY_MS = 400;
/** A longer wait is told to the user instead of making them sit through it. */
const MAX_WAIT_S = 3;
/** When Slack sends no Retry-After. */
const DEFAULT_WAIT_S = 30;

/**
 * When each method may be called again, by credentials and method: Slack limits
 * each one on its own. In memory, so an isolate stops asking for as long as it lives.
 */
const blockedUntil = new Map<string, number>();

const limited = (seconds: number) =>
  new SlackError(
    "ratelimited",
    "unavailable",
    `Slack is limiting requests. Try again in ${Math.max(1, Math.ceil(seconds))} seconds.`,
  );

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => (clearTimeout(timer), resolve()), { once: true });
  });

interface Answer {
  readonly ok?: boolean;
  readonly error?: string;
  readonly needed?: string;
}

export function slackClient(
  app: AppContext,
  config: SlackConfig,
  fingerprint: string,
  onSignedOut: () => Promise<void>,
): SlackClient {
  const base = slackApiUrl(app.env);
  const headers: Record<string, string> = {
    Authorization: `Bearer ${config.token}`,
    "Content-Type": "application/x-www-form-urlencoded",
  };
  if (config.cookie) {
    // Browsers show the cookie already encoded; some tools decode it.
    const value = config.cookie.includes("%") ? config.cookie : encodeURIComponent(config.cookie);
    headers.Cookie = `d=${value}`;
  }

  const attempt = async (method: string, params: SlackParams, signal: AbortSignal) => {
    try {
      const response = await app.fetch(
        new Request(`${base}/${method}`, {
          method: "POST",
          headers,
          body: new URLSearchParams(params),
          redirect: "manual",
          signal,
        }),
      );
      if (response.status === 429) {
        await response.body?.cancel();
        const wait = Number(response.headers.get("Retry-After"));
        return { status: 429, wait: wait > 0 ? wait : DEFAULT_WAIT_S, answer: null };
      }
      const answer = response.ok ? ((await response.json()) as Answer) : null;
      if (!answer) await response.body?.cancel();
      if (answer?.error === "ratelimited" || answer?.error === "rate_limited") {
        return { status: 429, wait: DEFAULT_WAIT_S, answer: null };
      }
      return { status: response.status, wait: 0, answer };
    } catch {
      // Not reached, cut off half way, or not JSON.
      return { status: 0, wait: 0, answer: null };
    }
  };

  async function refusal(answer: Answer, writing: boolean): Promise<SlackError> {
    // Both come from a service, so only what a code can look like is kept.
    const code = /^[a-z_]{1,60}$/.test(answer.error ?? "") ? answer.error! : "unknown_error";
    const nothing = writing ? " Nothing was changed." : "";
    if (SIGNED_OUT.has(code)) {
      await onSignedOut();
      return new SlackError(code, "needs_sign_in", problemText(config));
    }
    if (writing && OUTCOME_UNKNOWN.has(code)) return unknownOutcome(code);
    if (OUTCOME_UNKNOWN.has(code)) {
      return new SlackError(code, "unavailable", "Slack is having trouble. Try again.");
    }
    if (code === "org_login_required" || code === "team_added_to_org") {
      return new SlackError(code, "unavailable", "Slack is moving this workspace. Try again later.");
    }
    if (NOT_FOUND.has(code)) {
      return new SlackError(code, "not_found", `That is no longer in Slack.${nothing}`);
    }
    if (code === "missing_scope") {
      const scope = /^[a-z:._,-]{1,200}$/.test(answer.needed ?? "") ? ` (${answer.needed})` : "";
      return new SlackError(
        code,
        "upstream_error",
        `The Slack token lacks a permission this needs${scope}.${nothing}`,
      );
    }
    if (code === "is_archived") {
      return new SlackError(code, "upstream_error", `This channel is archived.${nothing}`);
    }
    if (code === "msg_too_long") {
      return new SlackError(code, "upstream_error", "That is too long for Slack. Nothing was sent.");
    }
    return new SlackError(
      code,
      "upstream_error",
      `Slack refused the request (${code}).${nothing}`,
    );
  }

  async function call<T>(
    method: string,
    params: SlackParams,
    signal: AbortSignal,
    writing: boolean,
  ): Promise<T> {
    const key = `${fingerprint}\n${method}`;
    const blocked = ((blockedUntil.get(key) ?? 0) - app.now()) / 1_000;
    if (blocked > 0) throw limited(blocked);

    let result = await attempt(method, params, signal);
    // A refused write did nothing, but it is still the owner who decides to repeat it.
    if (!writing && !signal.aborted) {
      const busy = result.status === 429 && result.wait <= MAX_WAIT_S;
      if (busy || result.status === 0 || result.status >= 500) {
        await sleep(busy ? result.wait * 1_000 : RETRY_DELAY_MS, signal);
        if (!signal.aborted) result = await attempt(method, params, signal);
      }
    }
    if (result.status === 429) {
      blockedUntil.set(key, app.now() + result.wait * 1_000);
      throw limited(result.wait);
    }
    if (result.answer?.ok) return result.answer as T;
    if (result.answer) throw await refusal(result.answer, writing);
    if (writing && (result.status === 0 || result.status >= 500)) {
      throw unknownOutcome(`http_${result.status}`);
    }
    throw new SlackError(
      `http_${result.status}`,
      "unavailable",
      result.status === 0
        ? "Slack did not answer. Try again."
        : `Slack is having trouble (${result.status}). Try again.`,
    );
  }

  return {
    read: (method, params, signal) => call(method, params, signal, false),
    write: (method, params, signal) => call(method, params, signal, true),
  };
}

export const unknownOutcome = (code: string) =>
  new SlackError(
    code,
    "unavailable",
    "Slack did not confirm this, so it may or may not have gone through. Check Slack before you try again.",
  );
