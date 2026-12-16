/** How the list is put together: merging accounts, sections and short account names. */
import {
  COMMS_KIND_LABELS,
  type CommsConversation,
  type CommsConversationsResult,
  type CommsSource,
  type CommsSourceKind,
} from "../../shared/comms.ts";
import type { QueryState } from "../query.ts";

/**
 * Whether a listed conversation that the unread answer leaves out has been read.
 * Only for a list whose own counts are not live, and once every unread
 * conversation is known: until then, what the list remembers is the best there is.
 */
export const missingIsRead = (
  listed: CommsConversationsResult | undefined,
  unread: Pick<QueryState<CommsConversationsResult>, "data" | "error"> | undefined,
): boolean =>
  listed?.unreadKnown === false &&
  !unread?.error &&
  unread?.data?.unreadKnown === true &&
  unread.data.nextCursor === null;

/** Unread counts onto the listed conversations, plus unread ones the list left out. */
export function withUnreadCounts(
  listed: ReadonlyArray<CommsConversation>,
  unread: ReadonlyArray<CommsConversation>,
  missingRead = false,
): Array<CommsConversation> {
  const unreadById = new Map(unread.map((conversation) => [conversation.id, conversation]));
  const merged = listed.map((conversation) => {
    const counted = unreadById.get(conversation.id);
    unreadById.delete(conversation.id);
    if (counted) {
      return { ...conversation, unreadCount: counted.unreadCount, lastActivity: counted.lastActivity };
    }
    return missingRead ? { ...conversation, unreadCount: 0 } : conversation;
  });
  return [...merged, ...unreadById.values()];
}

export interface InboxFeed {
  readonly source: CommsSource;
  /** Null until the source answers. */
  readonly listed: ReadonlyArray<CommsConversation> | null;
  readonly unread: ReadonlyArray<CommsConversation> | null;
  /** See `missingIsRead`. */
  readonly missingRead?: boolean;
}

export interface InboxEntry {
  readonly source: CommsSource;
  readonly conversation: CommsConversation;
}

export interface Inbox {
  readonly unread: ReadonlyArray<InboxEntry>;
  /** Read conversations with a known last activity; channels without one stay in their source. */
  readonly recent: ReadonlyArray<InboxEntry>;
}

const byLatest = (a: CommsConversation, b: CommsConversation) =>
  (b.lastActivity ?? "").localeCompare(a.lastActivity ?? "");

/**
 * Every account's conversations as one list: unread first, then recent, each
 * newest first. An account that has not answered, or failed, only leaves its
 * own rows out.
 */
export function mergeInbox(feeds: ReadonlyArray<InboxFeed>): Inbox {
  const entries = feeds.flatMap((feed) =>
    withUnreadCounts(feed.listed ?? [], feed.unread ?? [], feed.missingRead).map(
      (conversation): InboxEntry => ({ source: feed.source, conversation }),
    ),
  );
  const newestFirst = (a: InboxEntry, b: InboxEntry) => byLatest(a.conversation, b.conversation);
  return {
    unread: entries.filter((entry) => entry.conversation.unreadCount > 0).sort(newestFirst),
    recent: entries
      .filter((entry) => entry.conversation.unreadCount === 0 && entry.conversation.lastActivity)
      .sort(newestFirst),
  };
}

export interface Section<T> {
  readonly title: string;
  readonly items: ReadonlyArray<T>;
}

/** One account's list: unread first, then channels, direct and group messages, and mail. */
export function sourceSections(
  conversations: ReadonlyArray<CommsConversation>,
): ReadonlyArray<Section<CommsConversation>> {
  const read = conversations.filter((conversation) => conversation.unreadCount === 0);
  const ofKind = (...kinds: ReadonlyArray<CommsConversation["kind"]>) =>
    read.filter((conversation) => kinds.includes(conversation.kind));
  return [
    {
      title: "Unread",
      items: conversations.filter((conversation) => conversation.unreadCount > 0).sort(byLatest),
    },
    { title: "Channels", items: ofKind("channel") },
    { title: "Direct messages", items: ofKind("dm", "group") },
    { title: "Inbox", items: ofKind("mail-thread") },
  ].filter((section) => section.items.length > 0);
}

export const NO_SUBJECT = "(no subject)";

/** A row's second line. A mail without a subject says so, as it does once opened. */
export const previewOf = (conversation: CommsConversation): string | null =>
  conversation.preview || (conversation.kind === "mail-thread" ? NO_SUBJECT : null);

export const matchesFilter = (conversation: CommsConversation, filter: string) => {
  const wanted = filter.trim().toLowerCase();
  return (
    !wanted ||
    [conversation.name, conversation.preview].some((text) => text?.toLowerCase().includes(wanted))
  );
};

const domainOf = (source: CommsSource) => source.name.split("@").at(-1) ?? "";

/**
 * A short name for each account, for rows in the merged list: a mail account's
 * domain (its full address when two share one), any other account's name.
 */
export function sourceHints(sources: ReadonlyArray<CommsSource>): ReadonlyMap<string, string> {
  const mail = sources.filter((source) => source.kind === "gmail");
  return new Map(
    sources.map((source) => {
      if (source.kind !== "gmail") return [source.id, source.name];
      const shared = mail.filter((other) => domainOf(other) === domainOf(source)).length > 1;
      return [source.id, shared ? source.name : domainOf(source)];
    }),
  );
}

/** The picker's groups, in the order people read them. */
export function sourceGroups(
  sources: ReadonlyArray<CommsSource>,
): ReadonlyArray<{ readonly label: string; readonly sources: ReadonlyArray<CommsSource> }> {
  const kinds: ReadonlyArray<CommsSourceKind> = ["gmail", "slack", "whatsapp", "telegram", "signal"];
  return kinds
    .map((kind) => ({
      label: kind === "gmail" ? "Mail" : COMMS_KIND_LABELS[kind],
      sources: sources.filter((source) => source.kind === kind),
    }))
    .filter((group) => group.sources.length > 0);
}
