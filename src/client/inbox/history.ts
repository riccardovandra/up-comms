import type { CommsMessage } from "../../shared/comms.ts";

/** The messages on screen: one unbroken run up to the newest. */
export interface History {
  /** Oldest first. */
  readonly messages: ReadonlyArray<CommsMessage>;
  /** Reads the messages before these. */
  readonly nextCursor: string | null;
}

/**
 * The newest page, read again, onto what is shown. Older messages stay even once
 * new ones push them off that page. When the two share no message, too much has
 * arrived to know what lies between, so only the new page stays.
 */
export function mergeLatest(shown: History | null, latest: History): History {
  const ids = new Set(latest.messages.map((message) => message.id));
  const joined = shown?.messages.findIndex((message) => ids.has(message.id)) ?? -1;
  if (!shown || joined < 1) return { messages: latest.messages, nextCursor: latest.nextCursor };
  return {
    messages: [...shown.messages.slice(0, joined), ...latest.messages],
    nextCursor: shown.nextCursor,
  };
}

/** An older page above what is shown. */
export function prependOlder(shown: History, older: History): History {
  const ids = new Set(shown.messages.map((message) => message.id));
  return {
    messages: [...older.messages.filter((message) => !ids.has(message.id)), ...shown.messages],
    nextCursor: older.nextCursor,
  };
}
