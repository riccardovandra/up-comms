/**
 * What is new in a workspace, without asking about every channel.
 *
 * A browser session may ask for all counts at once, as Slack's own page does. A
 * user token may not, so for it one search over the owner's own conversations
 * says where something was written lately, and only those are looked at closely.
 * The rest are checked a few at a time, which finds unread messages from before
 * the search reaches back. What was found is kept in D1: read positions and
 * counts, never a message.
 */
import { chunks, mapParallel } from "./batches.ts";
import { isLimited, isNotAllowed, isSignedOut, SlackError } from "./client.ts";
import type { Entry, SlackChannel } from "./directory.ts";
import { isAfter } from "./messages.ts";
import type { SlackMessage } from "./text.ts";
import type { Workspace } from "./workspace.ts";

export interface Activity {
  readonly unread: number;
  /** Slack's timestamp of the newest message, when known. */
  readonly latest: string | null;
}

export interface Snapshot {
  readonly byId: ReadonlyMap<string, Activity>;
  readonly unreadKnown: boolean;
}

// --- Browser session tokens ------------------------------------------------

interface ClientCount {
  readonly id: string;
  readonly latest?: string;
  readonly has_unreads?: boolean;
  readonly mention_count?: number;
}

interface UserCount {
  readonly id: string;
  readonly is_muted?: boolean;
  readonly unread_count_display?: number;
  readonly mention_count_display?: number;
  readonly dm_count?: number;
}

/**
 * Two requests, whatever the number of channels. `users.counts` has the numbers
 * and the mutes, `client.counts` the times. Slack documents neither, so one of
 * them failing leaves what the other knows.
 */
export async function sessionSnapshot(
  { client }: Workspace,
  signal: AbortSignal,
): Promise<Snapshot> {
  const [times, counts] = await Promise.allSettled([
    client.read<{
      channels?: ReadonlyArray<ClientCount>;
      mpims?: ReadonlyArray<ClientCount>;
      ims?: ReadonlyArray<ClientCount>;
    }>("client.counts", {}, signal),
    client.read<{
      channels?: ReadonlyArray<UserCount>;
      groups?: ReadonlyArray<UserCount>;
      ims?: ReadonlyArray<UserCount>;
    }>("users.counts", {}, signal),
  ]);
  for (const result of [times, counts]) {
    if (result.status === "rejected" && isSignedOut(result.reason)) throw result.reason;
  }
  if (times.status === "rejected" && counts.status === "rejected") throw times.reason;

  const byId = new Map<string, Activity>();
  if (times.status === "fulfilled") {
    const { channels = [], mpims = [], ims = [] } = times.value;
    for (const row of [...channels, ...mpims, ...ims]) {
      byId.set(row.id, {
        unread: row.has_unreads ? row.mention_count || 1 : 0,
        latest: isAfter(row.latest, null) ? row.latest! : null,
      });
    }
  }
  if (counts.status === "fulfilled") {
    const { channels = [], groups = [], ims = [] } = counts.value;
    for (const row of [...channels, ...groups, ...ims]) {
      // A muted channel only counts when it names the owner, as in Slack itself.
      const unread = row.is_muted
        ? row.mention_count_display
        : (row.unread_count_display ?? row.dm_count);
      byId.set(row.id, { unread: unread ?? 0, latest: byId.get(row.id)?.latest ?? null });
    }
  }
  return { byId, unreadKnown: counts.status === "fulfilled" };
}

// --- Search: the newest messages of the owner's own conversations ----------

export interface SearchMatch extends SlackMessage {
  readonly channel: SlackChannel;
}

export interface SearchAnswer {
  readonly messages?: {
    readonly matches?: ReadonlyArray<SearchMatch>;
    readonly paging?: { readonly page?: number; readonly pages?: number };
  };
}

/** Where a reply in a thread says which thread: a match has no `thread_ts` of its own. */
export const threadOfMatch = (match: SearchMatch): string | null =>
  /[?&]thread_ts=(\d+\.\d+)/.exec(match.permalink ?? "")?.[1] ?? null;

/** The search term for one conversation. Slack joins several with "or". */
const place = (entry: Entry) =>
  entry.kind === "dm" ? `in:<@${entry.user}>` : `in:<#${entry.id}>`;

export interface Recent {
  /** The newest message of each conversation, and all that the search returned of it. */
  readonly byId: ReadonlyMap<string, ReadonlyArray<SearchMatch>>;
  /** For each conversation asked about: nothing in it newer than this was left out. */
  readonly since: ReadonlyMap<string, string>;
}

const RECENT_COUNT = 100;
/** Slack took 600 conversations in one query; this leaves room. */
const PER_QUERY = 300;
const MAX_QUERIES = 4;

/**
 * The newest messages across the owner's conversations: one request for people
 * and one for channels, so a busy channel does not push every person out, and
 * another for each 300 more. Naming them all keeps channels the owner is not in
 * out of the answer. Null when Slack does not let this token search, or not now.
 */
export async function recentMessages(
  { client }: Workspace,
  entries: ReadonlyArray<Entry>,
  signal: AbortSignal,
): Promise<Recent | null> {
  const groups = [
    entries.filter((entry) => entry.kind !== "channel"),
    entries.filter((entry) => entry.kind === "channel"),
  ]
    .flatMap((some) => chunks(some, PER_QUERY))
    .slice(0, MAX_QUERIES);
  const byId = new Map<string, Array<SearchMatch>>();
  const since = new Map<string, string>();
  try {
    const pages = await Promise.all(
      groups.map((group) =>
        client.read<SearchAnswer>(
          "search.messages",
          { query: group.map(place).join(" "), sort: "timestamp", sort_dir: "desc", count: String(RECENT_COUNT) },
          signal,
        ),
      ),
    );
    for (const [at, { messages }] of pages.entries()) {
      const matches = messages?.matches ?? [];
      for (const match of matches) {
        // A reply in a thread does not make its channel unread.
        if (threadOfMatch(match)) continue;
        byId.set(match.channel.id, [...(byId.get(match.channel.id) ?? []), match]);
      }
      const all = (messages?.paging?.pages ?? 1) <= 1;
      for (const { id } of groups[at]!) since.set(id, all ? "0" : (matches.at(-1)?.ts ?? "0"));
    }
  } catch (cause) {
    if (isNotAllowed(cause) || isLimited(cause)) return null;
    throw cause;
  }
  for (const matches of byId.values()) matches.sort((a, b) => Number(b.ts) - Number(a.ts));
  return { byId, since };
}

// --- User tokens -----------------------------------------------------------

/** What is known about one conversation's read position. Kept in D1. */
export interface Mark {
  /** Read up to this message. */
  readonly read: string;
  readonly latest: string | null;
  readonly unread: number;
  /** When this was last asked of Slack, in milliseconds. 0 asks again at once. */
  readonly at: number;
}

export type Marks = Readonly<Record<string, Mark>>;

export const marksOf = ({ row }: Workspace): Marks =>
  row?.marks ? (JSON.parse(row.marks) as Marks) : {};

/** Merges these into what is kept, so two tabs refreshing at once lose nothing. Null removes one. */
export async function saveMarks(
  { app, config }: Workspace,
  changed: Readonly<Record<string, Mark | null>>,
): Promise<void> {
  if (Object.keys(changed).length === 0) return;
  await app.db
    .prepare(
      "UPDATE slack_workspaces SET marks = json_patch(coalesce(marks, '{}'), ?) WHERE id = ?",
    )
    .bind(JSON.stringify(changed), config.id)
    .run();
}

/** Each check costs one request, or two when the search does not reach back far enough. */
const CHECKS_PER_CALL = 16;
/** Several tabs share one answer. */
const FRESH_MS = 15_000;
/**
 * A quiet conversation is looked at again this often, for what the search does
 * not show: some messages of apps, and what was marked unread in Slack.
 */
const QUIET_MS = 20 * 60 * 1_000;
const QUIET_PER_CALL = 4;
const COUNT_LIMIT = 100;

/** Not a message to read: Slack does not count these either. */
const isNotice = (message: SlackMessage) =>
  /^(channel|group)_(join|leave)$/.test(message.subtype ?? "");

export const countAfter = (
  messages: ReadonlyArray<SlackMessage>,
  read: string | undefined,
  self: string,
) =>
  messages.filter(
    (message) => isAfter(message.ts, read) && message.user !== self && !isNotice(message),
  ).length;

/** Asks Slack how far one conversation is read, and counts what came after. */
async function check(
  { app, client, identity }: Workspace,
  entry: Entry,
  recent: Recent | null,
  signal: AbortSignal,
): Promise<Mark> {
  const { channel } = await client.read<{ channel?: SlackChannel }>(
    "conversations.info",
    { channel: entry.id },
    signal,
  );
  const read = channel?.last_read ?? "0";
  const found = recent?.byId.get(entry.id) ?? [];
  const newest = (latest: string | undefined) =>
    [latest, found[0]?.ts, read].reduce<string | null>(
      (best, ts) => (isAfter(ts, best) ? ts! : best),
      null,
    );
  // Slack counts direct messages itself.
  if (channel?.unread_count_display !== undefined) {
    return {
      read,
      latest: newest(channel.latest?.ts),
      unread: channel.unread_count_display,
      at: app.now(),
    };
  }
  // Not when the search found nothing here: it leaves some messages of apps out.
  if (recent && found.length > 0 && !isAfter(recent.since.get(entry.id), read)) {
    const unread = countAfter(found, read, identity.userId);
    return { read, latest: newest(undefined), unread, at: app.now() };
  }
  const { messages = [] } = await client.read<{ messages?: ReadonlyArray<SlackMessage> }>(
    "conversations.history",
    // A channel never opened has only zeros here, which this method refuses.
    { channel: entry.id, oldest: isAfter(read, null) ? read : "0", limit: String(COUNT_LIMIT) },
    signal,
  );
  return {
    read,
    latest: newest(messages[0]?.ts),
    unread: countAfter(messages, read, identity.userId),
    at: app.now(),
  };
}

/** Which conversations to look at now: where something happened first, then what was never looked at. */
export function dueChecks(
  entries: ReadonlyArray<Entry>,
  marks: Marks,
  recent: Recent | null,
  now: number,
): ReadonlyArray<Entry> {
  const latest = (entry: Entry) => recent?.byId.get(entry.id)?.[0]?.ts;
  const age = (entry: Entry) => now - (marks[entry.id]?.at ?? 0);
  const due = entries.filter((entry) => age(entry) > FRESH_MS);
  const active = due
    .filter((entry) => {
      const mark = marks[entry.id];
      return (mark?.unread ?? 0) > 0 || mark?.at === 0 || isAfter(latest(entry), mark?.latest);
    })
    .sort((a, b) => Number(latest(b) ?? 0) - Number(latest(a) ?? 0) || age(b) - age(a));
  const chosen = new Set(active.slice(0, CHECKS_PER_CALL));
  const add = (more: ReadonlyArray<Entry>) => {
    for (const entry of more) if (chosen.size < CHECKS_PER_CALL) chosen.add(entry);
  };
  // People first: an old unread direct message matters more than an old channel.
  add(
    due
      .filter((entry) => !marks[entry.id])
      .sort((a, b) => Number(a.kind === "channel") - Number(b.kind === "channel")),
  );
  add(
    due
      .filter((entry) => age(entry) > QUIET_MS)
      .sort((a, b) => age(b) - age(a))
      .slice(0, QUIET_PER_CALL),
  );
  return [...chosen];
}

/** Unread counts for a user token. */
export async function userSnapshot(
  workspace: Workspace,
  entries: ReadonlyArray<Entry>,
  recent: Recent | null,
  signal: AbortSignal,
): Promise<Snapshot> {
  const marks = marksOf(workspace);
  const changed: Record<string, Mark | null> = {};
  let stopped: unknown = null;
  await mapParallel(dueChecks(entries, marks, recent, workspace.app.now()), async (entry) => {
    if (stopped) return;
    try {
      changed[entry.id] = await check(workspace, entry, recent, signal);
    } catch (cause) {
      // Gone, or not readable with this token: nothing to show, and no reason to keep asking.
      const own = cause instanceof SlackError && cause.reason !== "unavailable" && !isSignedOut(cause);
      if (!own) return void (stopped ??= cause);
      const latest = recent?.byId.get(entry.id)?.[0]?.ts ?? null;
      changed[entry.id] = { read: "0", latest, unread: 0, at: workspace.app.now() };
    }
  });
  if (isSignedOut(stopped)) throw stopped;

  const mine = new Set(entries.map((entry) => entry.id));
  for (const id of Object.keys(marks)) if (!mine.has(id)) changed[id] = null;
  await saveMarks(workspace, changed);
  // Busy or slow: what is already known still stands, unless nothing is.
  if (stopped && Object.keys(marks).length === 0 && !Object.values(changed).some(Boolean)) {
    throw stopped;
  }
  const snapshot = storedSnapshot(workspace, entries, recent, { ...marks, ...changed });
  return { ...snapshot, unreadKnown: snapshot.unreadKnown && !stopped };
}

/** What is known without asking about any conversation. */
export function storedSnapshot(
  workspace: Workspace,
  entries: ReadonlyArray<Entry>,
  recent: Recent | null,
  marks: Readonly<Record<string, Mark | null>> = marksOf(workspace),
): Snapshot {
  const byId = new Map<string, Activity>();
  for (const { id } of entries) {
    const mark = marks[id];
    const found = recent?.byId.get(id)?.[0]?.ts;
    byId.set(id, {
      unread: mark?.unread ?? 0,
      latest: isAfter(found, mark?.latest) ? found! : (mark?.latest ?? null),
    });
  }
  // Without a search, the counts are complete once every conversation was looked at.
  return { byId, unreadKnown: recent !== null || entries.every(({ id }) => Boolean(marks[id])) };
}
