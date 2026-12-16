import type {
  CommsConversationsResult,
  CommsMessagesResult,
  CommsSearchResult,
  CommsSourcesResult,
} from "../../shared/comms.ts";
import { api } from "../api.ts";
import { loadQuery, updateQuery, type QuerySpec } from "../query.ts";
import type { OpenConversation } from "../router.ts";

export const sourcesQuery: QuerySpec<CommsSourcesResult> = { key: "sources", load: api.sources };

/** How many pages of an account's list are open, by source id. One until "Load more". */
const depth = new Map<string, number>();

/**
 * An account's list, as one answer however many pages are open: reading them all
 * again keeps a conversation that moved between pages from being lost.
 */
export const conversationsQuery = (sourceId: string): QuerySpec<CommsConversationsResult> => ({
  key: `conversations ${sourceId}`,
  async load() {
    let result = await api.conversations(sourceId);
    const conversations = new Map(result.conversations.map((row) => [row.id, row]));
    for (let page = 1; page < (depth.get(sourceId) ?? 1) && result.nextCursor; page++) {
      result = await api.conversations(sourceId, result.nextCursor);
      for (const row of result.conversations) {
        if (!conversations.has(row.id)) conversations.set(row.id, row);
      }
    }
    return { ...result, conversations: [...conversations.values()] };
  },
});

export function loadMoreConversations(sourceId: string): void {
  depth.set(sourceId, (depth.get(sourceId) ?? 1) + 1);
  void loadQuery(conversationsQuery(sourceId), { force: true });
}

export const unreadQuery = (sourceId: string): QuerySpec<CommsConversationsResult> => ({
  key: `unread ${sourceId}`,
  load: () => api.unread(sourceId),
});

const readMessages = (open: OpenConversation, cursor?: string) =>
  api.messages(open.sourceId, {
    conversationId: open.conversationId,
    threadId: open.threadId ?? undefined,
    cursor,
  });

/** The newest messages. Older ones are read once each, with `readOlder`. */
export const messagesQuery = (open: OpenConversation): QuerySpec<CommsMessagesResult> => ({
  key: `messages ${open.sourceId} ${open.conversationId} ${open.threadId ?? ""}`,
  load: () => readMessages(open),
});

export const readOlder = (open: OpenConversation, cursor: string) => readMessages(open, cursor);

export const searchQuery = (sourceId: string, text: string): QuerySpec<CommsSearchResult> => ({
  key: `search ${sourceId} ${text}`,
  load: () => api.search(sourceId, text),
});

/** Reads an account's lists again. `force` after a change made here. */
export function refreshLists(sourceId: string, force = false): void {
  void loadQuery(conversationsQuery(sourceId), { force });
  void loadQuery(unreadQuery(sourceId), { force });
}

/** Shows a conversation as read at once, before its source confirms it. */
export function showAsRead(open: OpenConversation): void {
  const change = (data: CommsConversationsResult): CommsConversationsResult => ({
    ...data,
    conversations: data.conversations.map((conversation) =>
      conversation.id === open.conversationId ? { ...conversation, unreadCount: 0 } : conversation,
    ),
  });
  updateQuery(conversationsQuery(open.sourceId).key, change);
  updateQuery(unreadQuery(open.sourceId).key, change);
}
