/** Failures an agent reads, each with what to do next. */
import type { CommsErrorReason } from "../../shared/comms.ts";
import { callSource } from "../sources/registry.ts";
import { SourceError } from "../sources/types.ts";

export interface ToolFailure {
  /** A stable code. */
  readonly error: string;
  readonly message: string;
  readonly next?: string;
  readonly [detail: string]: unknown;
}

/** Any tool may throw it. It becomes a tool result marked as an error. */
export class ToolError extends Error {
  readonly body: ToolFailure;

  constructor(body: ToolFailure) {
    super(body.error);
    this.name = "ToolError";
    this.body = body;
  }
}

const NEXT: Readonly<Record<CommsErrorReason, string>> = {
  not_found: "Get current ids from list_accounts, list_conversations or search.",
  disabled: "Only the owner can fix this, in UP Comms under Settings. Other accounts still work.",
  needs_sign_in: "Only the owner can fix this, in UP Comms under Settings. Other accounts still work.",
  unavailable: "Wait a minute, then try once more. Other accounts still work.",
  send_disabled: "Tell the owner. Other accounts still work.",
  upstream_error: "If it happens again, tell the owner. Other accounts still work.",
};

export const sourceFailure = (cause: SourceError): ToolFailure => ({
  error: cause.reason,
  message: cause.message,
  next: NEXT[cause.reason],
});

/** One call on one account, under the deadline, with a failure the agent can act on. */
export async function ask<T>(call: (signal: AbortSignal) => Promise<T>): Promise<T> {
  try {
    return await callSource(call);
  } catch (cause) {
    throw cause instanceof SourceError ? new ToolError(sourceFailure(cause)) : cause;
  }
}
