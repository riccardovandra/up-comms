/**
 * THE SOURCE INTERFACE. Every network is a `NetworkModule` in `registry.ts`;
 * each of its connected accounts is a source, read and answered through a
 * `SourceAdapter`. The API, the inbox and `/mcp` use only these two.
 */
import {
  commsErrorMessage,
  type CommsConversationsResult,
  type CommsErrorReason,
  type CommsMarkReadInput,
  type CommsMessagesResult,
  type CommsSaveDraftResult,
  type CommsSearchResult,
  type CommsSendInput,
  type CommsSendResult,
  type CommsSource,
} from "../../shared/comms.ts";
import type { ApiRoute, AppContext } from "../http.ts";

/**
 * The only error an adapter may throw on purpose; anything else is shown as a
 * plain "returned an error". `detail` is shown to the user as is and may be
 * logged, so it must never hold message content, a token, or a service's raw
 * answer.
 */
export class SourceError extends Error {
  readonly reason: CommsErrorReason;

  constructor(reason: CommsErrorReason, detail?: string) {
    super(commsErrorMessage(reason, detail));
    this.name = "SourceError";
    this.reason = reason;
  }
}

export interface PageInput {
  /** `nextCursor` of the previous page. */
  readonly cursor?: string;
  /** How many the caller has use for. A hint: a network may ignore it and answer with more. */
  readonly limit?: number;
}

/**
 * One connected account. Every call reads the network live; nothing is stored.
 *
 * `signal` aborts when the caller stops waiting (SOURCE_TIMEOUT_MS). Pass it to
 * every fetch, so a slow network ends in `unavailable` rather than hanging.
 */
export interface SourceAdapter {
  readonly source: CommsSource;
  /** Recent conversations, newest first. Set `unreadKnown` when the counts are real. */
  listConversations(input: PageInput, signal: AbortSignal): Promise<CommsConversationsResult>;
  /**
   * Only the conversations with unread messages, including ones the first page leaves out.
   * A network that answers with `nextCursor` takes it back in `input`.
   */
  unread(signal: AbortSignal, input?: PageInput): Promise<CommsConversationsResult>;
  /** The conversation's messages. Older pages come through `cursor`. */
  messages(
    input: PageInput & { readonly conversationId: string },
    signal: AbortSignal,
  ): Promise<CommsMessagesResult>;
  /** One thread inside a conversation, first message included. Only with `capabilities.threads`. */
  thread(
    input: PageInput & { readonly conversationId: string; readonly threadId: string },
    signal: AbortSignal,
  ): Promise<CommsMessagesResult>;
  /** Never retry a send whose outcome is unknown: say so instead. */
  send(input: CommsSendInput, signal: AbortSignal): Promise<CommsSendResult>;
  /** Only with `capabilities.drafts`; others throw `unsupported()`. */
  draft(input: CommsSendInput, signal: AbortSignal): Promise<CommsSaveDraftResult>;
  markRead(input: CommsMarkReadInput, signal: AbortSignal): Promise<void>;
  /** Finds conversations by name and messages by text across the whole account. */
  search(
    input: PageInput & { readonly query: string },
    signal: AbortSignal,
  ): Promise<CommsSearchResult>;
}

/** A network: how its accounts become sources, and the routes its settings need. */
export interface NetworkModule {
  /** The part of a source id before the first colon. Never change it: URLs hold it. */
  readonly id: string;
  /** Its own `/api/<name>/*` routes, for connecting accounts. */
  readonly routes: ReadonlyArray<ApiRoute>;
  /** Its connected accounts. Reads D1 or secrets only, so the source list stays fast. */
  listSources(app: AppContext): Promise<ReadonlyArray<CommsSource>>;
  /** The adapter for one of its source ids, or null when it has no such account. */
  openSource(app: AppContext, sourceId: string): Promise<SourceAdapter | null>;
}

/** For the optional methods a network does not have. */
export const unsupported = () =>
  new SourceError("upstream_error", "This account does not support that.");

/** `gmail:<account id>` and back. */
export const sourceIdOf = (network: string, accountId: string) => `${network}:${accountId}`;
export const accountIdOf = (sourceId: string) => sourceId.slice(sourceId.indexOf(":") + 1);
export const networkIdOf = (sourceId: string) => sourceId.split(":", 1)[0] ?? "";
