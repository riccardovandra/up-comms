/**
 * Short pages for agents, cut out of whatever page size a network has. A cursor
 * holds the network's own cursor and the last row shown, so rows that arrive,
 * move or leave between two calls are neither repeated nor skipped.
 */
import type {
  CommsConversationsResult,
  CommsMessage,
  CommsMessagesResult,
  CommsSearchResult,
} from "../../shared/comms.ts";
import { base64UrlDecode, base64UrlEncode } from "../crypto.ts";
import { ToolError } from "./errors.ts";

/** An adapter's cursor may be 2,048 characters, and this one wraps it. */
export const MAX_AGENT_CURSOR = 4_000;
/** Pages of the network read for one call, when the first ones have nothing new. */
const MAX_TURNS = 3;

/** Where a page starts. Empty at the newest. */
export interface Mark {
  /** The network's own cursor. Absent on its first page. */
  readonly cursor?: string;
  /** The last row shown, and its time in case it has moved or gone. */
  readonly id?: string;
  readonly time?: string;
  /** For search: hits already shown of this page. */
  readonly skip?: number;
}

const encode = (mark: Mark) => base64UrlEncode(new TextEncoder().encode(JSON.stringify(mark)));

/** Reads a cursor the agent gave back. Do it before `ask`, which hides errors that are not a network's. */
export function startAt(cursor: string | undefined): Mark {
  if (!cursor) return {};
  try {
    const mark = JSON.parse(new TextDecoder().decode(base64UrlDecode(cursor))) as Mark;
    const texts = [mark.cursor, mark.id, mark.time];
    const ok =
      texts.every((value) => value === undefined || typeof value === "string") &&
      (mark.skip === undefined || (Number.isSafeInteger(mark.skip) && mark.skip >= 0));
    if (ok) return mark;
  } catch {
    // Not one of ours: refused below.
  }
  throw new ToolError({
    error: "invalid_cursor",
    message: "That cursor is not valid.",
    next: "Pass nextCursor exactly as a result gave it, with the same other arguments, or leave it out to start over.",
  });
}

const pageInput = (mark: Mark) => (mark.cursor ? { cursor: mark.cursor } : {});
const following = (cursor: string | null) => (cursor ? encode({ cursor }) : null);

/** Newest first: the rows after the last one shown. */
export async function pageOfConversations(
  read: (page: { cursor?: string }) => Promise<CommsConversationsResult>,
  start: Mark,
  limit: number,
) {
  let mark = start;
  for (let turn = 1; ; turn++) {
    const page = await read(pageInput(mark));
    const all = page.conversations;
    const time = mark.time ?? "";
    let from = 0;
    if (mark.id !== undefined) {
      const at = all.findIndex((row) => row.id === mark.id);
      if (at >= 0 && (all[at]!.lastActivity ?? "") === time) from = at + 1;
      else {
        from = all.findIndex((row) => (row.lastActivity ?? "") < time);
        if (from < 0) from = all.length;
      }
    }
    const rows = all.slice(from, from + limit);
    if (rows.length === 0 && page.nextCursor && turn < MAX_TURNS) {
      mark = { cursor: page.nextCursor };
      continue;
    }
    const last = rows.at(-1);
    const nextCursor =
      last && from + limit < all.length
        ? encode({ ...pageInput(mark), id: last.id, time: last.lastActivity ?? "" })
        : following(page.nextCursor);
    return { rows, nextCursor, unreadKnown: page.unreadKnown };
  }
}

/** Oldest first: the messages before the oldest one shown, as many as `fit` says. */
export async function pageOfMessages(
  read: (page: { cursor?: string }) => Promise<CommsMessagesResult>,
  start: Mark,
  /** How many of these, counted from the newest, go in one result. At least one. */
  fit: (messages: ReadonlyArray<CommsMessage>) => number,
) {
  let mark = start;
  for (let turn = 1; ; turn++) {
    const page = await read(pageInput(mark));
    const all = page.messages;
    let end = all.length;
    if (mark.id !== undefined) {
      end = all.findIndex((message) => message.id === mark.id);
      if (end < 0) end = all.findIndex((message) => message.time >= (mark.time ?? ""));
      if (end < 0) end = all.length;
    }
    if (end === 0 && page.nextCursor && turn < MAX_TURNS) {
      // The message is kept: newer ones may have pushed it onto this older page.
      mark = { ...mark, cursor: page.nextCursor };
      continue;
    }
    const before = all.slice(0, end);
    const from = Math.max(0, end - Math.max(1, fit(before)));
    const oldest = all[from];
    const nextCursor =
      oldest && from > 0
        ? encode({ ...pageInput(mark), id: oldest.id, time: oldest.time })
        : following(page.nextCursor);
    return { page, messages: all.slice(from, end), nextCursor };
  }
}

/** One message, looked for on the page of `cursor` and the ones before it. */
export async function findMessage(
  read: (page: { cursor?: string }) => Promise<CommsMessagesResult>,
  start: Mark,
  messageId: string,
): Promise<CommsMessage | null> {
  let from = start.cursor;
  for (let turn = 1; turn <= MAX_TURNS; turn++) {
    const page = await read(from ? { cursor: from } : {});
    const found = page.messages.find((message) => message.id === messageId);
    if (found) return found;
    if (!page.nextCursor) return null;
    from = page.nextCursor;
  }
  return null;
}

export async function pageOfHits(
  read: (page: { cursor?: string }) => Promise<CommsSearchResult>,
  start: Mark,
  limit: number,
) {
  const page = await read(pageInput(start));
  const end = (start.skip ?? 0) + limit;
  return {
    hits: page.hits.slice(end - limit, end),
    nextCursor:
      end < page.hits.length ? encode({ ...pageInput(start), skip: end }) : following(page.nextCursor),
  };
}
