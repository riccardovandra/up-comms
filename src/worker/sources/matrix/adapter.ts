/** One bridged network of a bridge box, read and answered over Synapse's client API. */
import type { BridgedNetwork } from "../../../shared/bridge.ts";
import {
  COMMS_KIND_LABELS,
  type CommsConversation,
  type CommsMessagesResult,
  type CommsSearchHit,
  type CommsSource,
} from "../../../shared/comms.ts";
import type { Account } from "../../accounts.ts";
import { randomToken } from "../../crypto.ts";
import type { AppContext } from "../../http.ts";
import { SourceError, sourceIdOf, unsupported, type SourceAdapter } from "../types.ts";
import { BoxError, MATRIX_NETWORK, matrixClient, roomPath, type MatrixClient } from "./client.ts";
import {
  answeredId,
  editedId,
  isVisible,
  MESSAGE_TYPES,
  SEND_STATUS,
  sendStatusOf,
  toMessage,
  type MatrixEvent,
  type MessageContext,
  type SendStatus,
} from "./events.ts";
import { readLogins, rememberLogins, type LinkedNetwork } from "./networks.ts";
import {
  applySync,
  bridgeInvites,
  LIST_FILTER,
  roomsOf,
  toConversation,
  type Room,
  type RoomList,
  type SyncAnswer,
} from "./rooms.ts";

const LIST_SIZE = 50;
const MAX_UNREAD = 200;
const PAGE_SIZE = 40;
const SEARCH_SIZE = 20;
const MAX_INVITES = 20;
/** Quoted messages and names that a page did not bring, read one by one. */
const MAX_LOOKUPS = 12;
/** When to look whether a message reached its network, after the send. */
const STATUS_WAITS_MS = [400, 900, 1_700];
const LOGIN_CHECK_MS = 60_000;

const SYNC = "/_matrix/client/v3/sync";

/**
 * Each box's rooms, so that a refresh costs one small request instead of the
 * whole list. In memory only: an isolate keeps it for as long as it lives.
 */
const lists = new Map<string, { readonly version: string; readonly list: RoomList }>();
const loginsCheckedAt = new Map<string, number>();

/** For tests: what a new isolate starts with. */
export function forgetBoxes(): void {
  lists.clear();
  loginsCheckedAt.clear();
}

/** The box's rooms as they are now. */
async function readRooms(
  client: MatrixClient,
  accountId: string,
  signal: AbortSignal,
): Promise<RoomList> {
  const sync = (since: string | undefined) =>
    client.get<SyncAnswer>(SYNC, { filter: LIST_FILTER, since, timeout: "0" }, signal);
  const known = lists.get(accountId);
  let before = known?.version === client.version ? known.list : null;
  let answer: SyncAnswer;
  try {
    answer = await sync(before?.since);
  } catch (cause) {
    // A box that was set up anew does not know where the old one was.
    if (!before || !(cause instanceof BoxError) || cause.status !== 400) throw cause;
    before = null;
    answer = await sync(undefined);
  }
  let list = applySync(before, answer, client.userId);

  // The bridges join their user to new chats themselves. This is for one they could not.
  const invites = bridgeInvites(answer, client.userId).slice(0, MAX_INVITES);
  if (invites.length > 0) {
    await Promise.allSettled(
      invites.map((id) => client.post(`${roomPath(id)}/join`, {}, signal)),
    );
    list = applySync(list, await sync(list.since), client.userId);
  }
  lists.set(accountId, { version: client.version, list });
  return list;
}

interface Page {
  readonly chunk?: ReadonlyArray<MatrixEvent>;
  readonly state?: ReadonlyArray<MatrixEvent>;
  readonly end?: string;
}

const displayName = (value: unknown) =>
  typeof value === "string" && value.trim() ? value.trim() : null;

const cursorOf = (room: Room) => `${room.last?.time ?? 0} ${room.id}`;

/** The rooms after a cursor. One that moved up meanwhile is in the first page again. */
function roomsAfter(rooms: ReadonlyArray<Room>, cursor: string | undefined): ReadonlyArray<Room> {
  if (!cursor) return rooms;
  const [time = "", id = ""] = cursor.split(" ");
  const at = Number(time);
  return rooms.filter((room) => {
    const last = room.last?.time ?? 0;
    return last < at || (last === at && room.id > id);
  });
}

export const matrixSource = (account: Account, linked: LinkedNetwork): CommsSource => ({
  id: sourceIdOf(MATRIX_NETWORK, `${account.id}:${linked.network}`),
  // Its phone number is not stored, and one box has one account per network as a rule.
  name: COMMS_KIND_LABELS[linked.network],
  kind: linked.network,
  capabilities: { drafts: false, replyAll: false, threads: false },
  status: account.status === "ready" ? linked.status : "needs_sign_in",
});

export const mediaPath = (accountId: string, mediaId: string) =>
  `/api/matrix/accounts/${encodeURIComponent(accountId)}/media/${encodeURIComponent(mediaId)}`;

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => (clearTimeout(timer), resolve()), { once: true });
  });

export async function matrixAdapter(
  app: AppContext,
  account: Account,
  linked: LinkedNetwork,
  waits: ReadonlyArray<number> = STATUS_WAITS_MS,
): Promise<SourceAdapter> {
  const { network } = linked;
  const label = COMMS_KIND_LABELS[network];
  const client = await matrixClient(app, account);

  const readNetwork = async (signal: AbortSignal) =>
    roomsOf(await readRooms(client, account.id, signal), network);

  /** Notices within a minute or so that the phone ended the link. Never holds up a list. */
  function checkLogins(): void {
    const key = `${account.id} ${network}`;
    if (app.now() - (loginsCheckedAt.get(key) ?? 0) < LOGIN_CHECK_MS) return;
    loginsCheckedAt.set(key, app.now());
    app.waitUntil(
      readLogins(client, network, AbortSignal.timeout(10_000))
        .then((logins) => rememberLogins(app, account, network, logins))
        // The bridge is down. The chats on the box can still be read.
        .catch(() => undefined),
    );
  }

  /** Messages a page answers but does not hold. One that cannot be read shows no quote. */
  async function findAnswered(
    roomId: string,
    chunk: ReadonlyArray<MatrixEvent>,
    signal: AbortSignal,
  ): Promise<Map<string, MatrixEvent>> {
    const found = new Map(chunk.map((event) => [event.event_id!, event]));
    const missing = new Set(
      chunk.flatMap((event) => {
        const id = isVisible(event, client.userId) ? answeredId(event) : null;
        return id && !found.has(id) ? [id] : [];
      }),
    );
    await Promise.all(
      [...missing].slice(0, MAX_LOOKUPS).map(async (id) => {
        const event = await client
          .get<MatrixEvent>(`${roomPath(roomId)}/event/${encodeURIComponent(id)}`, {}, signal)
          .catch(() => null);
        if (event) found.set(id, event);
      }),
    );
    return found;
  }

  async function findNames(
    userIds: Iterable<string>,
    names: Map<string, string>,
    signal: AbortSignal,
  ): Promise<void> {
    const missing = [...new Set(userIds)].filter((id) => id !== client.userId && !names.has(id));
    await Promise.all(
      missing.slice(0, MAX_LOOKUPS).map(async (id) => {
        const profile = await client
          .get<{ displayname?: unknown }>(
            `/_matrix/client/v3/profile/${encodeURIComponent(id)}/displayname`,
            {},
            signal,
          )
          .catch(() => null);
        const name = displayName(profile?.displayname);
        if (name) names.set(id, name);
      }),
    );
  }

  const context = (
    parts: Pick<MessageContext, "names" | "answered" | "outcomes">,
  ): MessageContext => ({
    ...parts,
    network,
    ownId: client.userId,
    pictureUrl: (mediaId) => mediaPath(account.id, mediaId),
  });

  async function readMessages(
    conversationId: string,
    cursor: string | undefined,
    signal: AbortSignal,
  ): Promise<CommsMessagesResult> {
    const [rooms, page] = await Promise.all([
      readNetwork(signal),
      client.get<Page>(
        `${roomPath(conversationId)}/messages`,
        {
          dir: "b",
          limit: String(PAGE_SIZE),
          from: cursor,
          filter: JSON.stringify({
            types: [...MESSAGE_TYPES, SEND_STATUS],
            lazy_load_members: true,
          }),
        },
        signal,
      ),
    ]);
    const room = rooms.find((one) => one.id === conversationId);
    if (!room) throw new SourceError("not_found", "That chat is no longer there.");

    const chunk = page.chunk ?? [];
    const names = new Map(
      (page.state ?? []).flatMap((event) => {
        const name = displayName(event.content?.displayname);
        return event.type === "m.room.member" && event.state_key && name
          ? [[event.state_key, name] as const]
          : [];
      }),
    );
    const outcomes = new Map<string, SendStatus["outcome"]>();
    // Newest first, so the first report on a message is its latest.
    for (const event of chunk) {
      const status = sendStatusOf(event, client.userId);
      if (status && !outcomes.has(status.eventId)) outcomes.set(status.eventId, status.outcome);
    }
    const shown = chunk.filter((event) => isVisible(event, client.userId));
    const answered = await findAnswered(conversationId, chunk, signal);
    await findNames(
      shown.flatMap((event) => {
        const quoted = answered.get(answeredId(event) ?? "");
        return quoted ? [event.sender, quoted.sender] : [event.sender];
      }),
      names,
      signal,
    );
    const about = context({ names, answered, outcomes });
    return {
      messages: shown.map((event) => toMessage(event, about)).reverse(),
      nextCursor: chunk.length > 0 && page.end ? page.end : null,
      conversation: toConversation(room),
    };
  }

  /** Whether a bridge has said what became of a message, as far as it says so quickly. */
  async function readOutcome(
    conversationId: string,
    eventId: string,
    signal: AbortSignal,
  ): Promise<SendStatus["outcome"]> {
    const path =
      `/_matrix/client/v1/rooms/${encodeURIComponent(conversationId)}/relations/` +
      `${encodeURIComponent(eventId)}/m.reference/${SEND_STATUS}`;
    for (const wait of waits) {
      await pause(wait, signal);
      const { chunk = [] } = await client
        .get<Page>(path, { limit: "5" }, signal)
        .catch((): Page => ({}));
      const latest = chunk.map((event) => sendStatusOf(event, client.userId)).find(Boolean);
      if (latest && latest.outcome !== "pending") return latest.outcome;
    }
    return "pending";
  }

  return {
    source: matrixSource(account, linked),

    async listConversations({ cursor }, signal) {
      if (!cursor) checkLogins();
      const rooms = roomsAfter(await readNetwork(signal), cursor);
      const page = rooms.slice(0, LIST_SIZE);
      return {
        conversations: page.map(toConversation),
        nextCursor: rooms.length > page.length ? cursorOf(page.at(-1)!) : null,
        unreadKnown: true,
      };
    },

    async unread(signal) {
      const rooms = (await readNetwork(signal)).filter((room) => room.unread > 0);
      return {
        conversations: rooms.slice(0, MAX_UNREAD).map(toConversation),
        nextCursor: null,
        unreadKnown: true,
      };
    },

    messages: ({ conversationId, cursor }, signal) => readMessages(conversationId, cursor, signal),
    thread: async () => {
      throw unsupported();
    },
    draft: async () => {
      throw unsupported();
    },

    async send({ conversationId, text }, signal) {
      if (linked.status !== "ready") {
        throw new SourceError(
          "needs_sign_in",
          `${label} is no longer linked, so nothing was sent. Link it again in Settings.`,
        );
      }
      const rooms = await readNetwork(signal);
      if (!rooms.some((room) => room.id === conversationId)) {
        throw new SourceError("not_found", "That chat is no longer there. Nothing was sent.");
      }
      // Sent once. The random part only keeps it apart from every other message.
      const { event_id: messageId } = await client.send<{ readonly event_id?: string }>(
        `${roomPath(conversationId)}/send/m.room.message/${randomToken()}`,
        { msgtype: "m.text", body: text, "m.mentions": {} },
        signal,
      );
      const outcome = messageId
        ? await readOutcome(conversationId, messageId, signal)
        : "pending";
      if (outcome === "failed") {
        throw new SourceError("upstream_error", `${label} did not take this message. It was not delivered.`);
      }
      if (outcome === "unsure") {
        throw new SourceError(
          "upstream_error",
          `This message may not have reached ${label}. Check the chat on your phone before you send it again.`,
        );
      }
      return { messageId: messageId ?? null };
    },

    async markRead({ conversationId, upToMessageId }, signal) {
      let upTo = upToMessageId;
      if (!upTo) {
        const page = await client.get<Page>(
          `${roomPath(conversationId)}/messages`,
          { dir: "b", limit: "1" },
          signal,
        );
        upTo = page.chunk?.[0]?.event_id;
      }
      if (!upTo) return;
      await client.post(
        `${roomPath(conversationId)}/receipt/m.read/${encodeURIComponent(upTo)}`,
        {},
        signal,
      );
    },

    async search({ query, cursor }, signal) {
      const rooms = new Map((await readNetwork(signal)).map((room) => [room.id, room]));
      if (rooms.size === 0) return { hits: [], nextCursor: null };
      const wanted = query.toLowerCase();
      const byName = cursor
        ? []
        : [...rooms.values()]
            .filter((room) => room.name.toLowerCase().includes(wanted))
            .slice(0, SEARCH_SIZE)
            .map((room): CommsSearchHit => ({ conversation: toConversation(room), message: null }));

      const answer = await client.post<SearchAnswer>(
        "/_matrix/client/v3/search",
        {
          search_categories: {
            room_events: {
              search_term: query,
              keys: ["content.body"],
              order_by: "recent",
              filter: { types: ["m.room.message"], rooms: [...rooms.keys()], limit: SEARCH_SIZE },
              event_context: { before_limit: 0, after_limit: 0, include_profile: true },
            },
          },
        },
        signal,
        { next_batch: cursor },
      );
      const found = answer.search_categories?.room_events;
      const names = new Map<string, string>();
      const hits = new Map<string, { conversation: CommsConversation; event: MatrixEvent }>();
      for (const { result, context: around } of found?.results ?? []) {
        const room = rooms.get(result?.room_id ?? "");
        if (!room || !result) continue;
        for (const [id, profile] of Object.entries(around?.profile_info ?? {})) {
          const name = displayName(profile.displayname);
          if (name) names.set(id, name);
        }
        // An edit is found as an event of its own. It stands for the message it changed.
        const original = editedId(result);
        const event: MatrixEvent = original
          ? {
              ...result,
              event_id: original,
              content: { ...(result.content?.["m.new_content"] as MatrixEvent["content"]) },
            }
          : result;
        if (!isVisible(event, client.userId) || hits.has(event.event_id!)) continue;
        hits.set(event.event_id!, { conversation: toConversation(room), event });
      }
      const about = context({ names, answered: new Map(), outcomes: new Map() });
      return {
        hits: [
          ...byName,
          ...[...hits.values()].map(({ conversation, event }) => ({
            conversation,
            message: toMessage(event, about),
          })),
        ],
        nextCursor: found?.next_batch ?? null,
      };
    },
  };
}

interface SearchAnswer {
  readonly search_categories?: {
    readonly room_events?: {
      readonly next_batch?: string;
      readonly results?: ReadonlyArray<{
        readonly result?: MatrixEvent & { readonly room_id?: string };
        readonly context?: {
          readonly profile_info?: Readonly<Record<string, { readonly displayname?: unknown }>>;
        };
      }>;
    };
  };
}
