/** The owner's conversations in a workspace: which there are, and what to call them. */
import type { CommsConversationKind } from "../../../shared/comms.ts";
import { mapParallel } from "./batches.ts";
import { isSignedOut } from "./client.ts";
import { resolveNames, type Names } from "./names.ts";
import type { Workspace } from "./workspace.ts";

/** As kept in D1. People are ids here; `resolveNames` gives their names. */
export interface Entry {
  readonly id: string;
  readonly kind: CommsConversationKind;
  /** A channel's name, or the handles a group message is named after. */
  readonly name: string;
  /** Who a direct message is with. */
  readonly user?: string;
  /** Everyone in a group message but the owner. */
  readonly members?: ReadonlyArray<string>;
}

/** What Slack says about a conversation, in the lists, a lookup or a search hit. */
export interface SlackChannel {
  readonly id: string;
  readonly name?: string;
  readonly user?: string;
  readonly is_im?: boolean;
  readonly is_mpim?: boolean;
  readonly is_member?: boolean;
  readonly is_user_deleted?: boolean;
  readonly members?: ReadonlyArray<string>;
  readonly last_read?: string;
  readonly unread_count_display?: number;
  readonly latest?: { readonly ts?: string } | null;
}

const DIRECTORY_MS = 3 * 60 * 1_000;
/** An id that is not in the list yet refreshes it, but not on every poll. */
const REFRESH_GAP_MS = 60_000;
const PAGE = "999";
const MAX_PAGES = 5;
/** Group messages whose people are looked up in one go, one request each. */
const MAX_MEMBER_CALLS = 10;

export const entryOf = (channel: SlackChannel, self: string): Entry => {
  if (channel.is_im) {
    // A search hit names a direct message after the other person's id.
    return { id: channel.id, kind: "dm", name: "", user: channel.user ?? channel.name ?? "" };
  }
  if (channel.is_mpim) {
    return {
      id: channel.id,
      kind: "group",
      name: channel.name ?? "",
      ...(channel.members?.length
        ? { members: channel.members.filter((id) => id !== self) }
        : {}),
    };
  }
  return { id: channel.id, kind: "channel", name: channel.name ?? "" };
};

/** `mpdm-ada--lee.park--sam-1` without the numbering. */
const handles = (name: string) =>
  name
    .replace(/^mpdm-/, "")
    .replace(/-\d+$/, "")
    .split("--")
    .join(", ");

export function entryName(entry: Entry, names: Names, self: string): string {
  if (entry.kind === "dm") {
    const name = names.get(entry.user ?? "") ?? "Direct message";
    return entry.user === self ? `${name} (you)` : name;
  }
  if (entry.kind === "group") {
    const people = entry.members?.map((id) => names.get(id));
    if (people?.length && people.every(Boolean)) return people.join(", ");
    return handles(entry.name) || "Group message";
  }
  return entry.name || "Channel";
}

/** The ids whose names `entryName` needs. */
export const peopleIn = (entry: Entry): ReadonlyArray<string> =>
  entry.user ? [entry.user] : (entry.members ?? []);

/** The names for these conversations, the first ones first when there are many. */
export const entryNames = (
  workspace: Workspace,
  entries: ReadonlyArray<Entry>,
  signal: AbortSignal,
) => resolveNames(workspace, entries.flatMap(peopleIn), signal);

const parse = (stored: string | null): ReadonlyArray<Entry> | null =>
  stored ? (JSON.parse(stored) as ReadonlyArray<Entry>) : null;

/**
 * The conversations the owner is in, from D1 for a few minutes and then from
 * Slack. Pass `seen` when Slack just named conversations, so a new one is found.
 */
export async function readDirectory(
  workspace: Workspace,
  signal: AbortSignal,
  seen: ReadonlyArray<string> = [],
): Promise<ReadonlyArray<Entry>> {
  const { app, client, config, identity, row } = workspace;
  const stored = parse(row?.directory ?? null);
  const age = app.now() - (row?.directory_at ?? 0);
  if (stored) {
    const ids = new Set(stored.map((entry) => entry.id));
    const isNew = seen.some((id) => !ids.has(id));
    if (age < (isNew ? REFRESH_GAP_MS : DIRECTORY_MS)) return stored;
  }

  const channels: Array<SlackChannel> = [];
  let cursor = "";
  try {
    for (let page = 0; page < MAX_PAGES; page++) {
      const answer = await client.read<{
        channels?: ReadonlyArray<SlackChannel>;
        response_metadata?: { next_cursor?: string };
      }>(
        "users.conversations",
        {
          types: "public_channel,private_channel,mpim,im",
          exclude_archived: "true",
          limit: PAGE,
          ...(cursor ? { cursor } : {}),
        },
        signal,
      );
      channels.push(...(answer.channels ?? []));
      cursor = answer.response_metadata?.next_cursor ?? "";
      if (!cursor) break;
    }
  } catch (cause) {
    // A list a few minutes old is better than none.
    if (stored && !isSignedOut(cause)) return stored;
    throw cause;
  }

  const members = new Map(stored?.map((entry) => [entry.id, entry.members]));
  let entries = channels
    .filter((channel) => !channel.is_user_deleted)
    .map((channel) => {
      const entry = entryOf(channel, identity.userId);
      const known = members.get(entry.id);
      return entry.kind === "group" && !entry.members && known ? { ...entry, members: known } : entry;
    });
  // Session tokens get the people with the list; for user tokens each group is asked once.
  const unknown = entries
    .filter((entry) => entry.kind === "group" && !entry.members)
    .slice(0, MAX_MEMBER_CALLS);
  const asked = new Map(
    await mapParallel(unknown, async (entry) => {
      try {
        const answer = await client.read<{ members?: ReadonlyArray<string> }>(
          "conversations.members",
          { channel: entry.id, limit: "20" },
          signal,
        );
        const others = (answer.members ?? []).filter((id) => id !== identity.userId);
        return [entry.id, others] as const;
      } catch (cause) {
        if (isSignedOut(cause)) throw cause;
        return [entry.id, undefined] as const;
      }
    }),
  );
  entries = entries.map((entry) => {
    const found = asked.get(entry.id);
    return found ? { ...entry, members: found } : entry;
  });

  await app.db
    .prepare("UPDATE slack_workspaces SET directory = ?, directory_at = ? WHERE id = ?")
    .bind(JSON.stringify(entries), app.now(), config.id)
    .run();
  return entries;
}
