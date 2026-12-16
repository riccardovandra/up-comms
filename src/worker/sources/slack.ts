/**
 * Slack, over its Web API with `fetch`. One source per workspace whose token is
 * set as a Worker secret. See `slack/` for the parts: which secrets there are,
 * the HTTP client, the list of conversations, unread counts and message text.
 */
import type {
  CommsConversation,
  CommsConversationsResult,
  CommsMessagesResult,
  CommsSearchHit,
  CommsSource,
} from "../../shared/comms.ts";
import type { AppContext } from "../http.ts";
import {
  countAfter,
  marksOf,
  recentMessages,
  saveMarks,
  sessionSnapshot,
  storedSnapshot,
  threadOfMatch,
  userSnapshot,
  type Activity,
  type Recent,
  type SearchAnswer,
  type Snapshot,
} from "./slack/activity.ts";
import { isNotAllowed, isSignedOut, SlackError } from "./slack/client.ts";
import { problemText, slackConfigs, type SlackConfig } from "./slack/config.ts";
import {
  entryName,
  entryNames,
  entryOf,
  readDirectory,
  type Entry,
  type SlackChannel,
} from "./slack/directory.ts";
import { isAfter, messageNames, toMessage, tsToIso } from "./slack/messages.ts";
import { resolveNames, type Names } from "./slack/names.ts";
import { slackRoutes } from "./slack/routes.ts";
import { escapeSlack, idsIn, messageText, previewText, rawText, type SlackMessage } from "./slack/text.ts";
import {
  fingerprintOf,
  listWorkspaceRows,
  openWorkspace,
  readWorkspaceRow,
  type Workspace,
} from "./slack/workspace.ts";
import {
  accountIdOf,
  SourceError,
  sourceIdOf,
  unsupported,
  type NetworkModule,
  type SourceAdapter,
} from "./types.ts";

export type { SlackEnv } from "./slack/config.ts";

const SLACK_NETWORK = "slack";
const LIST_PAGE = 500;
const HISTORY_PAGE = 50;
const THREAD_PAGE = 200;
const SEARCH_PAGE = 20;
const NAME_HITS = 10;
/** Ends before SOURCE_TIMEOUT_MS does, whose message would invite sending it twice. */
const SEND_TIMEOUT_MS = 15_000;
/** The rows' second line is a nicety, so the list does not wait long for it. */
const PREVIEW_TIMEOUT_MS = 4_000;

const toSource = (
  config: SlackConfig,
  name: string | null,
  status: CommsSource["status"],
): CommsSource => ({
  id: sourceIdOf(SLACK_NETWORK, config.id),
  name: name ?? `Slack ${config.suffix}`,
  kind: "slack",
  capabilities: { drafts: false, replyAll: false, threads: true },
  status,
});

const toConversation = (
  entry: Entry,
  names: Names,
  self: string,
  activity: Activity | undefined,
  preview: string | null = null,
): CommsConversation => ({
  id: entry.id,
  name: entryName(entry, names, self),
  kind: entry.kind,
  unreadCount: activity?.unread ?? 0,
  lastActivity: tsToIso(activity?.latest),
  preview,
});

const byLatest = (a: CommsConversation, b: CommsConversation) =>
  (b.lastActivity ?? "").localeCompare(a.lastActivity ?? "") || a.name.localeCompare(b.name);

const unreadIn = (entries: ReadonlyArray<Entry>, { byId }: Snapshot) =>
  entries.filter((entry) => (byId.get(entry.id)?.unread ?? 0) > 0);

const offsetOf = (cursor: string | undefined) => Math.max(0, Math.trunc(Number(cursor ?? 0)) || 0);

interface MessagePage {
  readonly messages?: ReadonlyArray<SlackMessage>;
  readonly response_metadata?: { readonly next_cursor?: string };
}

function slackAdapter(app: AppContext, config: SlackConfig, source: CommsSource): SourceAdapter {
  // Opened once per adapter, which lives for one request.
  let opened: Promise<Workspace> | null = null;
  const open = (signal: AbortSignal) => (opened ??= openWorkspace(app, config, signal));

  /** The rows, each with its count, its time and its newest message's first words. */
  async function rows(
    workspace: Workspace,
    entries: ReadonlyArray<Entry>,
    { byId }: Snapshot,
    recent: Recent | null,
    signal: AbortSignal,
  ): Promise<Array<CommsConversation>> {
    const latest = new Map(
      entries.flatMap((entry) => {
        const message = recent?.byId.get(entry.id)?.[0];
        // An older message than the newest one would be the wrong thing to show.
        return message && !isAfter(byId.get(entry.id)?.latest, message.ts)
          ? [[entry.id, message] as const]
          : [];
      }),
    );
    const first = [...entries].sort(
      (a, b) => Number(byId.get(b.id)?.latest ?? 0) - Number(byId.get(a.id)?.latest ?? 0),
    );
    const [people, mentioned] = await Promise.all([
      entryNames(workspace, first, signal),
      resolveNames(workspace, [...latest.values()].flatMap((one) => idsIn(rawText(one))), signal),
    ]);
    return entries
      .map((entry) => {
        const message = latest.get(entry.id);
        const preview = message ? previewText(messageText(message, mentioned)) : null;
        return toConversation(entry, people, workspace.identity.userId, byId.get(entry.id), preview);
      })
      .sort(byLatest);
  }

  /** The counts and times of every conversation, the way this kind of token allows. */
  async function look(
    signal: AbortSignal,
    wanted: "list" | "unread",
  ): Promise<{
    workspace: Workspace;
    entries: ReadonlyArray<Entry>;
    snapshot: Snapshot;
    recent: Recent | null;
  }> {
    const workspace = await open(signal);
    if (config.kind === "session") {
      const snapshot = await sessionSnapshot(workspace, signal);
      const entries = await readDirectory(workspace, signal, [...snapshot.byId.keys()]);
      // The search is only for the rows' second line here, so it may fail or be left out.
      const asked = wanted === "unread" ? unreadIn(entries, snapshot) : entries;
      const limit = AbortSignal.any([signal, AbortSignal.timeout(PREVIEW_TIMEOUT_MS)]);
      const recent = await recentMessages(workspace, asked, limit).catch((cause: unknown) => {
        if (isSignedOut(cause)) throw cause;
        return null;
      });
      return { workspace, entries, snapshot, recent };
    }
    const entries = await readDirectory(workspace, signal);
    const recent = await recentMessages(workspace, entries, signal);
    const snapshot =
      wanted === "unread"
        ? await userSnapshot(workspace, entries, recent, signal)
        : storedSnapshot(workspace, entries, recent);
    return { workspace, entries, snapshot, recent };
  }

  async function readPage(
    method: "conversations.history" | "conversations.replies",
    input: { conversationId: string; threadId?: string; cursor?: string },
    signal: AbortSignal,
  ): Promise<CommsMessagesResult> {
    const workspace = await open(signal);
    const { client, identity } = workspace;
    const channel = input.conversationId;
    const thread = method === "conversations.replies";
    const [page, info] = await Promise.all([
      client.read<MessagePage>(
        method,
        {
          channel,
          limit: String(thread ? THREAD_PAGE : HISTORY_PAGE),
          ...(input.threadId ? { ts: input.threadId } : {}),
          ...(input.cursor ? { cursor: input.cursor } : {}),
        },
        signal,
      ),
      // How far it is read, and what it is called when it was opened by a link.
      input.cursor
        ? null
        : client
            .read<{ channel?: SlackChannel }>("conversations.info", { channel }, signal)
            .then((answer) => answer.channel ?? null),
    ]);
    const nextCursor = page.response_metadata?.next_cursor || null;
    const messages = [...(page.messages ?? [])]
      .sort((a, b) => Number(a.ts) - Number(b.ts))
      // Slack repeats the first message on every page of a thread. It belongs to
      // the last page only, or what lies between would seem to be missing.
      .filter((message) => !(thread && nextCursor && message.ts === input.threadId));
    const known = info
      ? (await readDirectory(workspace, signal)).find((entry) => entry.id === channel)
      : undefined;
    const entry = info ? (known ?? entryOf(info, identity.userId)) : null;
    const counted =
      info?.last_read && !thread ? countAfter(messages, info.last_read, identity.userId) : 0;
    // Unread further back than this page: the count from the list knows more.
    const reachesBack = thread || !nextCursor || !isAfter(messages[0]?.ts, info?.last_read);
    const listed = reachesBack ? 0 : (marksOf(workspace)[channel]?.unread ?? 0);
    const [names, people] = await Promise.all([
      messageNames(workspace, messages.toReversed(), signal),
      entry ? entryNames(workspace, [entry], signal) : null,
    ]);
    return {
      messages: messages.map((message) => toMessage(workspace, channel, message, names)),
      nextCursor,
      conversation:
        entry && people
          ? toConversation(entry, people, identity.userId, {
              // No read position: the owner is not in this channel.
              unread: info!.unread_count_display ?? Math.max(counted, listed),
              latest: thread ? null : (messages.at(-1)?.ts ?? null),
            })
          : null,
    };
  }

  return {
    source,

    async listConversations({ cursor }, signal): Promise<CommsConversationsResult> {
      const { workspace, entries, snapshot, recent } = await look(signal, "list");
      const all = await rows(workspace, entries, snapshot, recent, signal);
      const end = offsetOf(cursor) + LIST_PAGE;
      return {
        conversations: all.slice(end - LIST_PAGE, end),
        nextCursor: end < all.length ? String(end) : null,
        // A user token's counts are from the last `unread`, which may be running right now.
        unreadKnown: config.kind === "session" && snapshot.unreadKnown,
      };
    },

    async unread(signal) {
      const { workspace, entries, snapshot, recent } = await look(signal, "unread");
      return {
        conversations: await rows(
          workspace,
          unreadIn(entries, snapshot),
          snapshot,
          recent,
          signal,
        ),
        nextCursor: null,
        unreadKnown: snapshot.unreadKnown,
      };
    },

    messages: (input, signal) => readPage("conversations.history", input, signal),

    thread: (input, signal) => readPage("conversations.replies", input, signal),

    async send({ conversationId, threadId, text }, signal) {
      const { client } = await open(signal);
      const limit = AbortSignal.any([signal, AbortSignal.timeout(SEND_TIMEOUT_MS)]);
      const sent = await client.write<{ ts?: string }>(
        "chat.postMessage",
        {
          channel: conversationId,
          text: escapeSlack(text),
          ...(threadId ? { thread_ts: threadId } : {}),
        },
        limit,
      );
      return { messageId: sent.ts ?? null };
    },

    draft: () => Promise.reject(unsupported()),

    async markRead({ conversationId, upToMessageId }, signal) {
      const workspace = await open(signal);
      const { client } = workspace;
      const [info, newest] = await Promise.all([
        client.read<{ channel?: SlackChannel }>(
          "conversations.info",
          { channel: conversationId },
          signal,
        ),
        upToMessageId
          ? null
          : client.read<MessagePage>(
              "conversations.history",
              { channel: conversationId, limit: "1" },
              signal,
            ),
      ]);
      const upTo = upToMessageId ?? newest?.messages?.[0]?.ts;
      // Marking an older message would make the ones after it unread again.
      if (!upTo || !isAfter(upTo, info.channel?.last_read)) return;
      await client.write("conversations.mark", { channel: conversationId, ts: upTo }, signal);
      if (config.kind === "user") {
        // Asked again on the next refresh: something may have come in after it.
        const latest = marksOf(workspace)[conversationId]?.latest ?? upTo;
        await saveMarks(workspace, {
          [conversationId]: { read: upTo, latest, unread: 0, at: 0 },
        });
      }
    },

    async search({ query, cursor }, signal) {
      const workspace = await open(signal);
      const { client, identity } = workspace;
      const page = Math.max(1, offsetOf(cursor));
      const [entries, answer] = await Promise.all([
        readDirectory(workspace, signal),
        client
          .read<SearchAnswer>(
            "search.messages",
            {
              query,
              sort: "timestamp",
              sort_dir: "desc",
              count: String(SEARCH_PAGE),
              page: String(page),
            },
            signal,
          )
          .catch((cause: unknown) => {
            if (isNotAllowed(cause)) return cause as SlackError;
            throw cause;
          }),
      ]);
      const people = await entryNames(workspace, entries, signal);
      const snapshot = storedSnapshot(workspace, entries, null);
      const row = (entry: Entry) =>
        toConversation(entry, people, identity.userId, snapshot.byId.get(entry.id));
      const wanted = query.toLowerCase();
      const named: Array<CommsSearchHit> =
        page > 1
          ? []
          : entries
              .map(row)
              .filter((one) => one.name.toLowerCase().includes(wanted))
              .sort(byLatest)
              .slice(0, NAME_HITS)
              .map((conversation) => ({ conversation, message: null }));
      if (answer instanceof SlackError) {
        // Names can still be found without the permission to search messages.
        if (named.length > 0) return { hits: named, nextCursor: null };
        throw answer;
      }

      const matches = answer.messages?.matches ?? [];
      const mine = new Map(entries.map((entry) => [entry.id, entry]));
      const others = matches
        .filter((match) => !mine.has(match.channel.id))
        .map((match) => entryOf(match.channel, identity.userId));
      const [names, strangers] = await Promise.all([
        messageNames(workspace, matches, signal),
        entryNames(workspace, others, signal),
      ]);
      const found = matches.map((match): CommsSearchHit => {
        const thread = threadOfMatch(match);
        const known = mine.get(match.channel.id);
        return {
          conversation: known
            ? row(known)
            : toConversation(
                entryOf(match.channel, identity.userId),
                strangers,
                identity.userId,
                undefined,
              ),
          message: toMessage(
            workspace,
            match.channel.id,
            thread ? { ...match, thread_ts: thread } : match,
            names,
          ),
        };
      });
      const pages = answer.messages?.paging?.pages ?? 1;
      return { hits: [...named, ...found], nextCursor: page < pages ? String(page + 1) : null };
    },
  };
}

/** The workspaces that have a token. A cookie on its own only shows in Settings. */
const withToken = (app: AppContext) =>
  slackConfigs(app.env).filter((config) => config.problem !== "token_missing");

/** A refusal counts only against the very secrets it was about: new ones start afresh. */
const statusOf = (
  config: SlackConfig,
  row: { readonly fingerprint: string; readonly status: string } | null | undefined,
  fingerprint: string,
): CommsSource["status"] =>
  config.problem || (row?.status === "needs_sign_in" && row.fingerprint === fingerprint)
    ? "needs_sign_in"
    : "ready";

export const slack: NetworkModule = {
  id: SLACK_NETWORK,
  routes: slackRoutes,

  async listSources(app) {
    const configs = withToken(app);
    if (configs.length === 0) return [];
    const known = await listWorkspaceRows(app.db);
    return Promise.all(
      configs.map(async (config) => {
        const row = known.get(config.id);
        return toSource(
          config,
          row?.team_name ?? null,
          statusOf(config, row, await fingerprintOf(config)),
        );
      }),
    );
  },

  async openSource(app, sourceId) {
    const config = withToken(app).find((one) => one.id === accountIdOf(sourceId));
    if (!config) return null;
    const row = await readWorkspaceRow(app.db, config.id);
    const status = statusOf(config, row, await fingerprintOf(config));
    if (status === "needs_sign_in") throw new SourceError("needs_sign_in", problemText(config));
    return slackAdapter(app, config, toSource(config, row?.team_name ?? null, status));
  },
};
