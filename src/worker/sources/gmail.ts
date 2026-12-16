/**
 * Gmail, over its HTTP API with `fetch`. One source per connected Google
 * account; a conversation is a mail thread. See `gmail/` for the parts: OAuth,
 * the HTTP client, parsing and MIME.
 */
import type {
  CommsConversation,
  CommsConversationsResult,
  CommsSendInput,
  CommsSource,
} from "../../shared/comms.ts";
import type { Account } from "../accounts.ts";
import type { AppContext } from "../http.ts";
import { decodeEntities } from "./gmail/htmlText.ts";
import { gmailClient, RECONNECT_GOOGLE, type GmailClient, type QueryValue } from "./gmail/client.ts";
import { buildReply, rawMessage } from "./gmail/mime.ts";
import { GMAIL_NETWORK, googleRoutes, missingGoogleConfig } from "./gmail/oauth.ts";
import {
  replyTargets,
  replyTo,
  toConversation,
  toMessage,
  visibleMessages,
  type GmailThread,
} from "./gmail/parse.ts";
import {
  accountIdOf,
  SourceError,
  sourceIdOf,
  type NetworkModule,
  type PageInput,
  type SourceAdapter,
} from "./types.ts";

// Each row costs one request, and a Worker on the Free plan may make 50 per call.
const PAGE_SIZE = 30;
const SEARCH_SIZE = 20;
/** Workers opens at most six connections at once; more would only queue. */
const PARALLEL = 6;
const ROW_HEADERS = ["From", "To", "Subject"];
const REPLY_HEADERS = [
  ...["From", "To", "Cc", "Reply-To", "Subject"],
  ...["Message-ID", "In-Reply-To", "References"],
];

/**
 * Rows already read, by account, thread and the thread's `historyId`, which
 * changes with the thread. So a poll that finds nothing new costs one request.
 * In memory only: an isolate keeps it for as long as it lives.
 */
const rows = new Map<string, CommsConversation | null>();
const MAX_ROWS = 1_000;

function remember(key: string, row: CommsConversation | null): void {
  rows.set(key, row);
  if (rows.size > MAX_ROWS) rows.delete(rows.keys().next().value!);
}

async function mapParallel<A, B>(
  items: ReadonlyArray<A>,
  run: (item: A) => Promise<B>,
): Promise<Array<B>> {
  const results = new Array<B>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const at = next++;
      results[at] = await run(items[at]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, items.length) }, worker));
  return results;
}

interface ThreadList {
  readonly threads?: ReadonlyArray<{ readonly id: string; readonly historyId?: string }>;
  readonly nextPageToken?: string;
}

const threadPath = (id: string) => `/threads/${encodeURIComponent(id)}`;

const toSource = (account: Account): CommsSource => ({
  id: sourceIdOf(GMAIL_NETWORK, account.id),
  name: account.name,
  kind: "gmail",
  capabilities: { drafts: true, replyAll: true, threads: false },
  status: account.status,
});

/** Rows for the threads Gmail lists, in its order: newest first. */
async function listThreads(
  client: GmailClient,
  account: Account,
  query: Readonly<Record<string, QueryValue>>,
  signal: AbortSignal,
): Promise<CommsConversationsResult> {
  const page = await client.get<ThreadList>("/threads", query, signal);
  const found = await mapParallel(page.threads ?? [], async ({ id, historyId }) => {
    const key = historyId ? `${account.id}\n${id}\n${historyId}` : null;
    if (key && rows.has(key)) return rows.get(key)!;
    try {
      const thread = await client.get<GmailThread>(
        threadPath(id),
        { format: "metadata", metadataHeaders: ROW_HEADERS },
        signal,
      );
      const row = toConversation(thread, account.name);
      if (key) remember(key, row);
      return row;
    } catch (cause) {
      // Deleted since it was listed.
      if (cause instanceof SourceError && cause.reason === "not_found") return null;
      throw cause;
    }
  });
  return {
    conversations: found.filter((row) => row !== null),
    nextCursor: page.nextPageToken ?? null,
    unreadKnown: true,
  };
}

function gmailAdapter(app: AppContext, account: Account): SourceAdapter {
  const client = gmailClient(app, account);

  const readThread = async (threadId: string, signal: AbortSignal) => {
    const thread = await client.get<GmailThread>(threadPath(threadId), { format: "full" }, signal);
    return {
      messages: visibleMessages(thread).map((message) => toMessage(message, account.name)),
      nextCursor: null,
      conversation: toConversation(thread, account.name),
      replyTargets: replyTargets(thread, account.name),
    };
  };

  /** The reply to one message of a thread, as Gmail takes it. */
  const reply = async (input: CommsSendInput, signal: AbortSignal) => {
    const thread = await client.get<GmailThread>(
      threadPath(input.conversationId),
      { format: "metadata", metadataHeaders: REPLY_HEADERS },
      signal,
    );
    const to = replyTo(thread, account.name, input.replyAll === true, input.replyToMessageId);
    if (!to) {
      throw new SourceError(
        "upstream_error",
        "The message you are answering is gone or has no one to reply to. Nothing was sent.",
      );
    }
    return { raw: rawMessage(buildReply(account.name, to, input.text)), threadId: thread.id };
  };

  /** A shorter page costs fewer requests, so `/mcp` can list several accounts in one call. */
  const pageOf = ({ cursor, limit }: PageInput, most: number) => ({
    maxResults: String(Math.min(limit ?? most, most)),
    ...(cursor ? { pageToken: cursor } : {}),
  });

  return {
    source: toSource(account),

    listConversations: (page, signal) =>
      listThreads(client, account, { labelIds: "INBOX", ...pageOf(page, PAGE_SIZE) }, signal),

    unread: (signal, page = {}) =>
      listThreads(
        client,
        account,
        { labelIds: ["INBOX", "UNREAD"], ...pageOf(page, PAGE_SIZE) },
        signal,
      ),

    messages: ({ conversationId }, signal) => readThread(conversationId, signal),

    // A mail thread is the conversation itself.
    thread: ({ conversationId }, signal) => readThread(conversationId, signal),

    async send(input, signal) {
      const sent = await client.post<{ readonly id?: string }>(
        "/messages/send",
        await reply(input, signal),
        signal,
      );
      return { messageId: sent.id ?? null };
    },

    async draft(input, signal) {
      const saved = await client.post<{ readonly id?: string }>(
        "/drafts",
        { message: await reply(input, signal) },
        signal,
      );
      return { draftId: saved.id ?? null };
    },

    async markRead({ conversationId, upToMessageId }, signal) {
      if (!upToMessageId) {
        await client.post(
          `${threadPath(conversationId)}/modify`,
          { removeLabelIds: ["UNREAD"] },
          signal,
        );
        return;
      }
      // A message that came in after the one the user saw stays unread.
      const { messages = [] } = await client.get<GmailThread>(
        threadPath(conversationId),
        { format: "minimal" },
        signal,
      );
      const last = messages.findIndex((message) => message.id === upToMessageId);
      const ids = messages
        .slice(0, last + 1)
        .filter((message) => message.labelIds?.includes("UNREAD"))
        .map((message) => message.id);
      if (ids.length > 0) {
        await client.post("/messages/batchModify", { ids, removeLabelIds: ["UNREAD"] }, signal);
      }
    },

    async search({ query, ...page }, signal) {
      const found = await client.get<{
        readonly messages?: ReadonlyArray<{ readonly id: string; readonly threadId: string }>;
        readonly nextPageToken?: string;
      }>(
        "/messages",
        { q: query, ...pageOf(page, SEARCH_SIZE) },
        signal,
      );
      // Newest first, so the first hit in a thread is its latest match.
      const byThread = new Map<string, string>();
      for (const { id, threadId } of found.messages ?? []) {
        if (!byThread.has(threadId)) byThread.set(threadId, id);
      }
      const hits = await mapParallel([...byThread], async ([threadId, messageId]) => {
        try {
          const thread = await client.get<GmailThread>(
            threadPath(threadId),
            { format: "metadata", metadataHeaders: ROW_HEADERS },
            signal,
          );
          const conversation = toConversation(thread, account.name);
          const match = thread.messages?.find((message) => message.id === messageId);
          if (!conversation || !match) return null;
          // Gmail's excerpt: the whole text would cost a full read per thread.
          const text = decodeEntities(match.snippet ?? "").trim();
          return { conversation, message: { ...toMessage(match, account.name), text } };
        } catch (cause) {
          if (cause instanceof SourceError && cause.reason === "not_found") return null;
          throw cause;
        }
      });
      return { hits: hits.filter((hit) => hit !== null), nextCursor: found.nextPageToken ?? null };
    },
  };
}

export const gmail: NetworkModule = {
  id: GMAIL_NETWORK,
  routes: googleRoutes,

  listSources: async (app) => (await app.accounts.list(GMAIL_NETWORK)).map(toSource),

  async openSource(app, sourceId) {
    const account = await app.accounts.get(GMAIL_NETWORK, accountIdOf(sourceId));
    if (!account) return null;
    const missing = missingGoogleConfig(app);
    if (missing.length > 0) {
      throw new SourceError("disabled", `Gmail needs ${missing.join(", ")} set on the Worker.`);
    }
    if (account.status === "needs_sign_in") throw new SourceError("needs_sign_in", RECONNECT_GOOGLE);
    return gmailAdapter(app, account);
  },
};
