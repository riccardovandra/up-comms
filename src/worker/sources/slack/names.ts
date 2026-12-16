/** Names of people, apps, channels and user groups by Slack id, kept in D1. */
import { chunks, mapParallel } from "./batches.ts";
import { isSignedOut, SlackError } from "./client.ts";
import type { Workspace } from "./workspace.ts";

/** Names by id. An id Slack does not know is absent. */
export type Names = ReadonlyMap<string, string>;

const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1_000;
/** D1 takes at most 100 values in one statement. */
const D1_CHUNK = 90;
/** Slack refuses more with `too_many_users`. */
const USERS_PER_CALL = 30;
/** People looked up in one go; the rest follow on the next refresh. */
const MAX_USER_CALLS = 6;
/** People the batches left out, asked about one by one. */
const MAX_SINGLE_CALLS = 10;
/** A mentioned channel costs a request of its own, and so does an app. */
const MAX_CHANNEL_CALLS = 5;
const MAX_APP_CALLS = 5;

export interface SlackUser {
  readonly id: string;
  readonly name?: string;
  readonly real_name?: string;
  readonly profile?: { readonly real_name?: string; readonly display_name?: string };
}

const userName = (user: SlackUser) =>
  [user.profile?.real_name, user.real_name, user.profile?.display_name, user.name]
    .map((name) => name?.trim())
    .find(Boolean) ?? "";

const UNKNOWN_USER = new Set(["user_not_found", "user_not_visible", "users_not_found"]);

const isUser = (id: string) => /^[UW][A-Z0-9]+$/.test(id);
const isChannel = (id: string) => /^[CG][A-Z0-9]+$/.test(id);
const isGroup = (id: string) => /^S[A-Z0-9]+$/.test(id);
const isApp = (id: string) => /^B[A-Z0-9]+$/.test(id);

/**
 * The names of these ids, the most wanted first. Unknown and week-old ones are
 * asked of Slack, as far as one call's budget goes. A failed lookup only leaves
 * names out: it never takes the messages down with it.
 */
export async function resolveNames(
  workspace: Workspace,
  wanted: Iterable<string>,
  signal: AbortSignal,
): Promise<Names> {
  const { app, client, config } = workspace;
  const ids = [...new Set(wanted)].filter((id) =>
    [isUser, isChannel, isGroup, isApp].some((is) => is(id)),
  );
  if (ids.length === 0) return new Map();

  const known = new Map<string, { name: string; fetched_at: number }>();
  for (const answer of await app.db.batch<{ id: string; name: string; fetched_at: number }>(
    chunks(ids, D1_CHUNK).map((chunk) =>
      app.db
        .prepare(
          `SELECT id, name, fetched_at FROM slack_names
           WHERE workspace = ? AND id IN (${chunk.map(() => "?").join(", ")})`,
        )
        .bind(config.id, ...chunk),
    ),
  )) {
    for (const row of answer.results) known.set(row.id, row);
  }

  const oldest = app.now() - MAX_AGE_MS;
  const missing = ids.filter((id) => !((known.get(id)?.fetched_at ?? 0) > oldest));
  const found = new Map<string, string>();
  const lookups: Array<Promise<void>> = [];
  const leftOut: Array<string> = [];

  for (const chunk of chunks(missing.filter(isUser), USERS_PER_CALL).slice(0, MAX_USER_CALLS)) {
    lookups.push(
      client
        .read<{ users?: ReadonlyArray<SlackUser> }>("users.info", { users: chunk.join(",") }, signal)
        .then(({ users }) => {
          if (!users) return;
          for (const user of users) found.set(user.id, userName(user));
          leftOut.push(...chunk.filter((id) => !found.has(id)));
        }),
    );
  }
  for (const id of missing.filter(isChannel).slice(0, MAX_CHANNEL_CALLS)) {
    lookups.push(
      client
        .read<{ channel?: { name?: string } }>("conversations.info", { channel: id }, signal)
        .then(({ channel }) => void found.set(id, channel?.name ?? "")),
    );
  }
  for (const id of missing.filter(isApp).slice(0, MAX_APP_CALLS)) {
    lookups.push(
      client
        .read<{ bot?: { name?: string } }>("bots.info", { bot: id }, signal)
        .then(({ bot }) => void found.set(id, bot?.name?.trim() ?? "")),
    );
  }
  if (missing.some(isGroup)) {
    lookups.push(
      client
        .read<{ usergroups?: ReadonlyArray<{ id: string; handle?: string; name?: string }> }>(
          "usergroups.list",
          { include_disabled: "true" },
          signal,
        )
        .then(({ usergroups = [] }) => {
          for (const id of missing.filter(isGroup)) found.set(id, "");
          for (const group of usergroups) found.set(group.id, group.handle || group.name || "");
        }),
    );
  }
  const settled = await Promise.allSettled(lookups);
  // A batch leaves out people of other organisations in a shared channel without
  // a word, and answers when asked about one of them alone.
  const singles = await mapParallel(leftOut.slice(0, MAX_SINGLE_CALLS), async (id) => {
    try {
      const { user } = await client.read<{ user?: SlackUser }>("users.info", { user: id }, signal);
      found.set(id, user ? userName(user) : "");
      return null;
    } catch (cause) {
      // Kept as unknown, so it is asked about once. Anything else may pass.
      if (cause instanceof SlackError && UNKNOWN_USER.has(cause.code)) found.set(id, "");
      return cause;
    }
  });
  const failed = [
    ...settled.map((result) => (result.status === "rejected" ? (result.reason as unknown) : null)),
    ...singles,
  ];
  const over = failed.find(isSignedOut);
  if (over) throw over;

  if (found.size > 0) {
    await app.db
      .prepare(
        `INSERT INTO slack_names (workspace, id, name, fetched_at)
         SELECT ?, key, value, ? FROM json_each(?) WHERE true
         ON CONFLICT (workspace, id) DO UPDATE SET name = excluded.name, fetched_at = excluded.fetched_at`,
      )
      .bind(config.id, app.now(), JSON.stringify(Object.fromEntries(found)))
      .run();
  }
  const names = new Map<string, string>();
  for (const id of ids) {
    const name = found.get(id) ?? known.get(id)?.name;
    if (name) names.set(id, name);
  }
  return names;
}
