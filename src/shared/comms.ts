/**
 * The shapes every network adapter, the API, the client and the embed protocol
 * share. They follow T3 Code's own Comms contract (CommsSource,
 * CommsConversation, CommsMessage), with the kinds widened to every network.
 */

export const COMMS_SOURCE_KINDS = ["gmail", "slack", "whatsapp", "telegram", "signal"] as const;
export type CommsSourceKind = (typeof COMMS_SOURCE_KINDS)[number];

export const COMMS_KIND_LABELS: Readonly<Record<CommsSourceKind, string>> = {
  gmail: "Gmail",
  slack: "Slack",
  whatsapp: "WhatsApp",
  telegram: "Telegram",
  signal: "Signal",
};

/** What the UI may offer on a source. */
export interface CommsCapabilities {
  /** Replies can be saved as a draft instead of sent. */
  readonly drafts: boolean;
  /** Replies can go to everyone on the message, not only its sender. */
  readonly replyAll: boolean;
  /** Messages can start a thread inside the conversation (`thread` on the adapter). */
  readonly threads: boolean;
}

export interface CommsSource {
  /** `<network>:<account id>`, such as `gmail:5f0c…`. The part before the first colon picks the adapter. */
  readonly id: string;
  /** The account as people know it: a mail address, or a workspace name. */
  readonly name: string;
  readonly kind: CommsSourceKind;
  readonly capabilities: CommsCapabilities;
  /** `needs_sign_in` shows "Reconnect" on the account. */
  readonly status: "ready" | "needs_sign_in";
}

export type CommsConversationKind = "channel" | "dm" | "group" | "mail-thread";

export interface CommsConversation {
  readonly id: string;
  /** Who or what it is with: the sender for mail, else the channel or person. */
  readonly name: string;
  readonly kind: CommsConversationKind;
  readonly unreadCount: number;
  /** ISO time of the latest message, when the source reports it. */
  readonly lastActivity: string | null;
  /** The subject for mail, else the latest message's first words. */
  readonly preview: string | null;
}

export interface CommsMessage {
  readonly id: string;
  /** The thread this message belongs to. Equal to `id` on a message that starts a thread. */
  readonly threadId?: string;
  readonly author: string;
  readonly text: string;
  /** ISO time. */
  readonly time: string;
  readonly replyCount?: number;
  readonly permalink?: string;
  /** Mail only. */
  readonly subject?: string;
  readonly to?: string;
  /**
   * Mail only: the original HTML, exactly as received and NOT safe to render.
   * Only `src/client/inbox/mailHtml.ts` may turn it into a document.
   */
  readonly html?: string;
  /** A picture to show under the text. `url` is a path of this app, which checks the session. */
  readonly image?: { readonly url: string; readonly width?: number; readonly height?: number };
}

export interface CommsSourcesResult {
  readonly sources: ReadonlyArray<CommsSource>;
  /** Networks whose accounts could not be listed; the others are still in `sources`. */
  readonly errors: ReadonlyArray<{ readonly network: string; readonly message: string }>;
}

export interface CommsConversationsResult {
  /** Newest first. */
  readonly conversations: ReadonlyArray<CommsConversation>;
  readonly nextCursor: string | null;
  /**
   * False when the counts are not real, so the UI does not show "nothing unread",
   * or when a list only repeats the last known ones: the unread answer has the real ones.
   */
  readonly unreadKnown: boolean;
}

/** Who a reply goes to, each as `Name <address>` or the bare address. */
export interface CommsRecipients {
  readonly to: ReadonlyArray<string>;
  readonly cc: ReadonlyArray<string>;
}

export interface CommsReplyTargets {
  /** The message a reply answers. Send it back as `replyToMessageId` to reach exactly these people. */
  readonly messageId: string;
  readonly reply: CommsRecipients;
  readonly replyAll: CommsRecipients;
}

export interface CommsMessagesResult {
  /** Oldest first. */
  readonly messages: ReadonlyArray<CommsMessage>;
  /** Reads the messages before these. */
  readonly nextCursor: string | null;
  /** The conversation's own row, when the source knows it: a deep link has no list to look in. */
  readonly conversation: CommsConversation | null;
  /** Mail only, and null when there is no one to answer. The UI shows it before anything is sent. */
  readonly replyTargets?: CommsReplyTargets | null;
}

export interface CommsSearchHit {
  readonly conversation: CommsConversation;
  /**
   * The message that matched, or null when the conversation's name did. Its
   * `text` may be an excerpt, so read the conversation for the whole of it.
   */
  readonly message: CommsMessage | null;
}

export interface CommsSearchResult {
  readonly hits: ReadonlyArray<CommsSearchHit>;
  readonly nextCursor: string | null;
}

export interface CommsSendInput {
  readonly conversationId: string;
  readonly threadId?: string;
  readonly text: string;
  /** Mail only: answer everyone on the message. */
  readonly replyAll?: boolean;
  /** Mail only: the message to answer. Absent answers the latest one. */
  readonly replyToMessageId?: string;
}

export interface CommsMarkReadInput {
  readonly conversationId: string;
  /** Mark read up to this message. Absent marks the whole conversation read. */
  readonly upToMessageId?: string;
}

export interface CommsSendResult {
  readonly messageId: string | null;
}

export interface CommsSaveDraftResult {
  readonly draftId: string | null;
}

export const COMMS_ERROR_REASONS = [
  "not_found",
  "disabled",
  "needs_sign_in",
  "unavailable",
  "send_disabled",
  "upstream_error",
] as const;
export type CommsErrorReason = (typeof COMMS_ERROR_REASONS)[number];

/** What the user reads. `detail` is our own wording, never text from a message. */
export function commsErrorMessage(reason: CommsErrorReason, detail?: string): string {
  switch (reason) {
    case "not_found":
      return detail ?? "That is no longer there.";
    case "disabled":
      return detail ?? "That account is turned off in Settings.";
    case "needs_sign_in":
      return detail ?? "This account needs to be connected again in Settings.";
    case "unavailable":
      return detail ?? "Could not reach that account. Try again.";
    case "send_disabled":
      return detail ?? "Sending is off for this account.";
    case "upstream_error":
      return detail ?? "The account returned an error.";
  }
}

export const MAX_SOURCE_ID = 400;
export const MAX_ID = 256;
export const MAX_CURSOR = 2048;
export const MAX_QUERY = 200;
export const MAX_SEND_TEXT = 40_000;

type Fields = Readonly<Record<string, unknown>>;

const isObject = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A trimmed, non-empty string of at most `max` characters, else null. */
export function boundedText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text.length > 0 && text.length <= max ? text : null;
}

/** The body of a send or draft request, or null when malformed. */
export function parseSendInput(value: unknown): CommsSendInput | null {
  if (!isObject(value)) return null;
  const conversationId = boundedText(value.conversationId, MAX_ID);
  const text = boundedText(value.text, MAX_SEND_TEXT);
  if (!conversationId || !text) return null;
  if (value.threadId !== undefined && !boundedText(value.threadId, MAX_ID)) return null;
  if (value.replyAll !== undefined && typeof value.replyAll !== "boolean") return null;
  const replyToMessageId = boundedText(value.replyToMessageId, MAX_ID);
  if (value.replyToMessageId !== undefined && !replyToMessageId) return null;
  return {
    conversationId,
    text,
    ...(value.threadId !== undefined ? { threadId: boundedText(value.threadId, MAX_ID)! } : {}),
    ...(value.replyAll ? { replyAll: true } : {}),
    ...(replyToMessageId ? { replyToMessageId } : {}),
  };
}

/** The body of a mark-read request, or null when malformed. */
export function parseMarkReadInput(value: unknown): CommsMarkReadInput | null {
  if (!isObject(value)) return null;
  const conversationId = boundedText(value.conversationId, MAX_ID);
  if (!conversationId) return null;
  if (value.upToMessageId === undefined) return { conversationId };
  const upToMessageId = boundedText(value.upToMessageId, MAX_ID);
  return upToMessageId ? { conversationId, upToMessageId } : null;
}
