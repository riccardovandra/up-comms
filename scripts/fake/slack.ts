#!/usr/bin/env bun
/**
 * A pretend Slack for local development and tests: the Web API methods the app
 * calls, with the invented workspaces in `slackData.ts`. It checks what Slack
 * checks (token, cookie, which kind of token may call what) and keeps everything
 * in memory. Never point a deployment at it.
 *
 *   bun scripts/fake/slack.ts             listens on http://localhost:8811
 *
 * Open that address for the workspaces, the mode switches and what was sent.
 * The app finds it through SLACK_API_URL in `.dev.vars` (see `.dev.vars.example`).
 *
 * Control (all GET; `workspace` is `north` or `atelier`):
 *   /fake/mode?workspace=<w>&mode=ok|error|slow[&delay=8000]
 *   /fake/mode?workspace=<w>&mode=limited[&retry=30][&method=search.messages]
 *   /fake/mode?workspace=<w>&mode=noscope&method=search.messages
 *   /fake/expire?workspace=<w>            ends the current token; the next one works
 *   /fake/deliver?workspace=<w>&channel=<id>[&from=LEE&text=&thread=<ts>]
 *   /fake/state                           modes, sends, marks and calls, as JSON
 *   /fake/reset                           back to the start
 */
import {
  APPS,
  FIXTURE_WORKSPACES,
  PEOPLE,
  userId,
  type FixtureChannel,
  type FixtureSlackMessage,
  type FixtureWorkspace,
} from "./slackData.ts";

export type FakeSlackMode = "ok" | "slow" | "error" | "limited" | "noscope";

interface Stored {
  readonly ts: string;
  readonly thread?: string;
  readonly message: Record<string, unknown>;
}

interface Channel {
  readonly fixture: FixtureChannel;
  /** Oldest first, replies in threads included. */
  messages: Array<Stored>;
  lastRead: string;
}

interface Workspace {
  readonly fixture: FixtureWorkspace;
  readonly channels: Map<string, Channel>;
  /** Which of its tokens works now. */
  token: number;
  mode: FakeSlackMode;
  method: string | null;
  delayMs: number;
  retryS: number;
}

/** What the app changed, for a test to check. */
export interface SlackChange {
  readonly kind: "send" | "mark";
  readonly workspace: string;
  readonly channel: string;
  readonly thread: string | null;
  readonly text: string;
  readonly ts: string;
}

export interface FakeSlack {
  readonly fetch: (request: Request) => Promise<Response>;
  readonly changes: ReadonlyArray<SlackChange>;
  /** Every call, as `north conversations.info`. */
  readonly calls: ReadonlyArray<string>;
  setMode(
    workspace: string,
    mode: FakeSlackMode,
    options?: { method?: string; delayMs?: number; retryS?: number },
  ): void;
  expire(workspace: string): void;
  deliver(workspace: string, channel: string, message?: Partial<FixtureSlackMessage>, thread?: string): string;
  /** As if the owner read or unread it in Slack itself. */
  readElsewhere(workspace: string, channel: string, ts?: string): void;
  reset(): void;
}

const SESSION_ONLY = new Set(["client.counts", "users.counts"]);
const json = (body: unknown, status = 200, headers: HeadersInit = {}) =>
  Response.json(body, { status, headers });
const fail = (error: string, extra: object = {}) => json({ ok: false, error, ...extra });
const escapeHtml = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const isNotice = (stored: Stored) => stored.message.subtype === "channel_join";

export function createFakeSlack(): FakeSlack {
  const workspaces = new Map<string, Workspace>();
  const changes: Array<SlackChange> = [];
  const calls: Array<string> = [];
  let counter = 0;

  const stamp = (minutesAgo: number) =>
    `${Math.floor(Date.now() / 1_000 - minutesAgo * 60)}.${String((counter += 1)).padStart(6, "0")}`;

  function build(message: FixtureSlackMessage, ts: string, thread?: string): Record<string, unknown> {
    const { from, app, text, subtype, edited, blocks, attachments, files, replies } = message;
    return {
      type: "message",
      ts,
      ...(app
        ? app === "unnamed"
          ? { subtype: "bot_message", bot_id: from }
          : { subtype: "bot_message", username: from, bot_id: "BS1FIXTURE1" }
        : { user: userId(from) }),
      text: text ?? "",
      ...(subtype ? { subtype } : {}),
      ...(edited ? { edited: { user: userId(from), ts } } : {}),
      ...(blocks ? { blocks } : {}),
      ...(attachments ? { attachments } : {}),
      ...(files ? { files } : {}),
      ...(thread ? { thread_ts: thread } : replies ? { thread_ts: ts } : {}),
    };
  }

  function store(channel: Channel, message: FixtureSlackMessage, thread?: string): string {
    const ts = stamp(message.minutesAgo);
    channel.messages.push({ ts, ...(thread ? { thread } : {}), message: build(message, ts, thread) });
    for (const reply of message.replies ?? []) store(channel, reply, ts);
    return ts;
  }
  const sort = (channel: Channel) =>
    channel.messages.sort((a, b) => Number(a.ts) - Number(b.ts));

  function reset(): void {
    workspaces.clear();
    changes.length = 0;
    calls.length = 0;
    for (const fixture of FIXTURE_WORKSPACES) {
      const channels = new Map<string, Channel>();
      for (const one of fixture.channels) {
        const channel: Channel = { fixture: one, messages: [], lastRead: "0000000000.000000" };
        for (const message of one.messages) store(channel, message);
        sort(channel);
        const main = channel.messages.filter((message) => !message.thread);
        channel.lastRead = main.at(-1 - (one.unread ?? 0))?.ts ?? channel.lastRead;
        channels.set(one.id, channel);
      }
      workspaces.set(fixture.key, {
        fixture,
        channels,
        token: 0,
        mode: "ok",
        method: null,
        delayMs: 8_000,
        retryS: 30,
      });
    }
  }
  reset();

  const find = (key: string) => {
    const workspace = workspaces.get(key);
    if (!workspace) throw new Error(`no such workspace: ${key}`);
    return workspace;
  };
  const channelIn = (workspace: Workspace, id: string) => {
    const channel = workspace.channels.get(id);
    if (!channel) throw new Error(`no such channel: ${id}`);
    return channel;
  };

  /** Messages of the channel itself: the first of a thread, not its replies. */
  const main = (channel: Channel) => channel.messages.filter((message) => !message.thread);
  const unreadOf = (channel: Channel) =>
    main(channel).filter((one) => Number(one.ts) > Number(channel.lastRead) && !isNotice(one)).length;

  const shown = (channel: Channel, stored: Stored) => {
    const replies = channel.messages.filter((one) => one.thread === stored.ts).length;
    return replies > 0
      ? { ...stored.message, thread_ts: stored.ts, reply_count: replies }
      : stored.message;
  };

  const channelJson = (workspace: Workspace, { fixture }: Channel) => {
    const { kind, id, people = [] } = fixture;
    return {
      id,
      ...(kind === "dm" ? { user: userId(people[0]!) } : { name: fixture.name }),
      is_channel: kind === "public",
      is_group: kind === "private",
      is_im: kind === "dm",
      is_mpim: kind === "group",
      is_private: kind !== "public",
      // As Slack does: a session gets the people of a group message with the list.
      ...(kind === "group" && workspace.fixture.tokenKind === "session"
        ? { members: [workspace.fixture.owner, ...people].map(userId) }
        : {}),
    };
  };

  function matches(workspace: Workspace, query: string) {
    const places = [...query.matchAll(/in:<([#@])([A-Z0-9]+)>/g)];
    const words = query
      .replace(/in:<[^>]*>/g, "")
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    return [...workspace.channels.values()]
      .filter(({ fixture }) =>
        places.length === 0
          ? true
          : places.some(([, mark, id]) =>
              mark === "#"
                ? fixture.id === id
                : fixture.kind === "dm" && userId(fixture.people![0]!) === id,
            ),
      )
      .flatMap((channel) => channel.messages.map((stored) => ({ channel, stored })))
      .filter(({ stored }) => {
        const text = String(stored.message.text).toLowerCase();
        return !isNotice(stored) && words.every((word) => text.includes(word));
      })
      .sort((a, b) => Number(b.stored.ts) - Number(a.stored.ts));
  }

  const permalink = (workspace: Workspace, channel: string, stored: Stored) =>
    `${workspace.fixture.url}archives/${channel}/p${stored.ts.replace(".", "")}${
      stored.thread ? `?thread_ts=${stored.thread}` : ""
    }`;

  /** A page of `items`, newest first, as both history and replies are cut. */
  const pageOf = <T>(items: ReadonlyArray<T>, params: URLSearchParams) => {
    const start = Number((params.get("cursor") ?? "").replace("next:", "") || 0);
    const end = start + Number(params.get("limit") ?? 100);
    return {
      items: items.slice(start, end),
      more: end < items.length ? { response_metadata: { next_cursor: `next:${end}` } } : {},
    };
  };

  function answer(workspace: Workspace, method: string, params: URLSearchParams): Response {
    const { fixture } = workspace;
    const id = params.get("channel") ?? "";
    const channel = workspace.channels.get(id);
    const joined = [...workspace.channels.values()].filter((one) => !one.fixture.notJoined);
    switch (method) {
      case "auth.test":
        return json({
          ok: true,
          url: fixture.url,
          team: fixture.teamName,
          user: PEOPLE[fixture.owner]!.handle,
          team_id: fixture.teamId,
          user_id: userId(fixture.owner),
        });
      case "users.conversations": {
        const { items, more } = pageOf(joined, params);
        return json({ ok: true, channels: items.map((one) => channelJson(workspace, one)), ...more });
      }
      case "users.info": {
        const wanted = (params.get("users") ?? params.get("user") ?? "").split(",");
        if (wanted.length > 30) return fail("too_many_users");
        // As Slack does, a batch leaves out ids it does not know, and people of
        // another organisation unless it names nobody else.
        const known = Object.entries(PEOPLE).filter(([key]) => wanted.includes(userId(key)));
        const home = known.filter(([, person]) => !person.away);
        const users = (home.length > 0 ? home : known)
          .map(([key, { handle, name }]) => ({
            id: userId(key),
            name: handle,
            real_name: name,
            profile: { real_name: name, display_name: handle },
          }));
        if (params.has("users")) return json({ ok: true, users });
        return users[0] ? json({ ok: true, user: users[0] }) : fail("user_not_found");
      }
      case "bots.info": {
        const id = params.get("bot") ?? "";
        return APPS[id] ? json({ ok: true, bot: { id, name: APPS[id] } }) : fail("bot_not_found");
      }
      case "usergroups.list":
        return json({ ok: true, usergroups: [{ id: "SS1FIXTURE1", handle: "dock-team", name: "Dock team" }] });
      case "client.counts": {
        const rows = (kinds: ReadonlyArray<string>) =>
          joined
            .filter((one) => kinds.includes(one.fixture.kind))
            .map((one) => ({
              id: one.fixture.id,
              last_read: one.lastRead,
              latest: main(one).at(-1)?.ts ?? "0000000000.000000",
              mention_count: one.fixture.kind === "dm" ? unreadOf(one) : 0,
              has_unreads: unreadOf(one) > 0,
            }));
        return json({ ok: true, channels: rows(["public", "private"]), mpims: rows(["group"]), ims: rows(["dm"]) });
      }
      case "users.counts": {
        const rows = joined.filter((one) => one.fixture.kind !== "dm");
        return json({
          ok: true,
          channels: rows.map((one) => ({
            id: one.fixture.id,
            name: one.fixture.name,
            is_muted: one.fixture.muted ?? false,
            unread_count: unreadOf(one),
            unread_count_display: unreadOf(one),
            mention_count_display: 0,
          })),
          groups: [],
          ims: joined
            .filter((one) => one.fixture.kind === "dm")
            .map((one) => ({ id: one.fixture.id, dm_count: unreadOf(one) })),
        });
      }
      case "search.messages": {
        const query = params.get("query") ?? "";
        if (!query.trim()) return fail("no_query");
        const count = Number(params.get("count") ?? 20);
        const page = Number(params.get("page") ?? 1);
        const all = matches(workspace, query);
        return json({
          ok: true,
          messages: {
            total: all.length,
            paging: { count, total: all.length, page, pages: Math.max(1, Math.ceil(all.length / count)) },
            matches: all.slice((page - 1) * count, page * count).map(({ channel: from, stored }) => {
              const { thread_ts: _thread, ...message } = stored.message;
              const user = from.fixture.people?.[0];
              return {
                ...message,
                channel: {
                  ...channelJson(workspace, from),
                  // Slack names a direct message after the other person's id here.
                  name: from.fixture.kind === "dm" ? userId(user!) : from.fixture.name,
                },
                permalink: permalink(workspace, from.fixture.id, stored),
              };
            }),
          },
        });
      }
    }

    if (!channel) return fail("channel_not_found");
    switch (method) {
      case "conversations.members":
        return json({
          ok: true,
          members: [fixture.owner, ...(channel.fixture.people ?? [])].map(userId),
        });
      case "conversations.info":
        return json({
          ok: true,
          channel: {
            ...channelJson(workspace, channel),
            is_member: !channel.fixture.notJoined,
            ...(channel.fixture.notJoined ? {} : { last_read: channel.lastRead }),
            ...(channel.fixture.kind === "dm"
              ? {
                  unread_count: unreadOf(channel),
                  unread_count_display: unreadOf(channel),
                  latest: main(channel).at(-1)?.message ?? null,
                }
              : {}),
          },
        });
      case "conversations.history": {
        if (params.get("oldest") === "0000000000.000000") return fail("invalid_ts_oldest");
        const oldest = Number(params.get("oldest") ?? 0);
        const newest = main(channel)
          .filter((one) => Number(one.ts) > oldest)
          .toReversed();
        const { items, more } = pageOf(newest, params);
        return json({ ok: true, messages: items.map((one) => shown(channel, one)), has_more: "response_metadata" in more, ...more });
      }
      case "conversations.replies": {
        const thread = params.get("ts") ?? "";
        const first = channel.messages.find((one) => one.ts === thread);
        if (!first) return fail("thread_not_found");
        // The newest page first, each page oldest first and led by the first message.
        const replies = channel.messages.filter((one) => one.thread === thread).toReversed();
        const { items, more } = pageOf(replies, params);
        return json({
          ok: true,
          messages: [shown(channel, first), ...items.toReversed().map((one) => one.message)],
          has_more: "response_metadata" in more,
          ...more,
        });
      }
      case "conversations.mark": {
        const ts = params.get("ts") ?? "";
        if (!/^\d+\.\d{6}$/.test(ts)) return fail("invalid_timestamp");
        channel.lastRead = ts;
        changes.push({ kind: "mark", workspace: fixture.key, channel: id, thread: null, text: "", ts });
        return json({ ok: true });
      }
      case "chat.postMessage": {
        const text = params.get("text") ?? "";
        const thread = params.get("thread_ts");
        if (channel.fixture.notJoined) return fail("not_in_channel");
        if (!text) return fail("no_text");
        if (text.length > 40_000) return fail("msg_too_long");
        const ts = store(channel, { from: fixture.owner, text, minutesAgo: 0 }, thread ?? undefined);
        if (!thread) channel.lastRead = ts;
        changes.push({ kind: "send", workspace: fixture.key, channel: id, thread, text, ts });
        return json({ ok: true, channel: id, ts });
      }
      default:
        return fail("unknown_method");
    }
  }

  async function api(request: Request, method: string): Promise<Response> {
    const params = new URLSearchParams(await request.text());
    const token = (request.headers.get("Authorization") ?? "").replace("Bearer ", "");
    if (!token) return fail("not_authed");
    const workspace = [...workspaces.values()].find((one) => one.fixture.tokens.includes(token));
    if (!workspace) return fail("invalid_auth");
    const { fixture } = workspace;
    calls.push(`${fixture.key} ${method}`);
    const at = fixture.tokens.indexOf(token);
    if (at < workspace.token) {
      return fail(fixture.tokenKind === "user" ? "token_revoked" : "invalid_auth");
    }
    if (fixture.tokenKind === "session") {
      const cookie = /(?:^|;\s*)d=([^;]*)/.exec(request.headers.get("Cookie") ?? "")?.[1] ?? "";
      if (decodeURIComponent(cookie) !== fixture.cookies[at]) return fail("invalid_auth");
    } else if (SESSION_ONLY.has(method)) {
      return fail("not_allowed_token_type");
    }
    const affected = !workspace.method || workspace.method === method;
    if (affected && workspace.mode === "slow") {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, workspace.delayMs);
        // As a real connection, it fails at once when the app gives up.
        request.signal.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(new Error("aborted"));
        });
      });
    }
    if (affected && workspace.mode === "error") return new Response("upstream", { status: 503 });
    if (affected && workspace.mode === "limited") {
      return json({ ok: false, error: "ratelimited" }, 429, { "Retry-After": String(workspace.retryS) });
    }
    if (affected && workspace.mode === "noscope") {
      return fail("missing_scope", { needed: "search:read", provided: "channels:read" });
    }
    return answer(workspace, method, params);
  }

  const setMode: FakeSlack["setMode"] = (key, mode, options = {}) => {
    Object.assign(find(key), {
      mode,
      method: options.method ?? null,
      delayMs: options.delayMs ?? 8_000,
      retryS: options.retryS ?? 30,
    });
  };

  const deliver: FakeSlack["deliver"] = (key, id, message = {}, thread) => {
    const channel = channelIn(find(key), id);
    const ts = store(channel, { from: "LEE", text: "This one just arrived", minutesAgo: 0, ...message }, thread);
    sort(channel);
    return ts;
  };

  function control(url: URL): Response {
    const get = (name: string) => url.searchParams.get(name) ?? undefined;
    const key = get("workspace") ?? "";
    const known = workspaces.has(key);
    switch (url.pathname) {
      case "/fake/mode": {
        const mode = get("mode") ?? "";
        if (!known || !["ok", "slow", "error", "limited", "noscope"].includes(mode)) {
          return json({ error: "workspace and mode=ok|slow|error|limited|noscope are needed" }, 400);
        }
        const method = get("method");
        setMode(key, mode as FakeSlackMode, {
          ...(method ? { method } : {}),
          delayMs: Number(get("delay") ?? 8_000),
          retryS: Number(get("retry") ?? 30),
        });
        return json({ ok: true, workspace: key, mode });
      }
      case "/fake/expire":
        if (!known) return json({ error: "workspace is needed" }, 400);
        find(key).token = 1;
        return json({ ok: true, works: find(key).fixture.tokens[1] });
      case "/fake/deliver": {
        const id = get("channel") ?? "";
        if (!known || !find(key).channels.has(id)) {
          return json({ error: "workspace and one of its channels are needed" }, 400);
        }
        const text = get("text");
        const from = get("from");
        const ts = deliver(key, id, { ...(text ? { text } : {}), ...(from ? { from } : {}) }, get("thread"));
        return json({ ok: true, ts });
      }
      case "/fake/state":
        return json({
          workspaces: [...workspaces.values()].map(({ fixture, mode, method, token, channels }) => ({
            workspace: fixture.key,
            mode,
            method,
            token: fixture.tokens[token],
            unread: [...channels.values()]
              .filter((one) => !one.fixture.notJoined && unreadOf(one) > 0)
              .map((one) => ({ channel: one.fixture.id, unread: unreadOf(one) })),
          })),
          changes,
          calls: calls.slice(-300),
        });
      case "/fake/reset":
        reset();
        return json({ ok: true });
      default:
        return new Response(
          `<!doctype html><meta charset="utf-8"><title>Fake Slack</title><style>body{font:15px/1.6 system-ui;max-width:46rem;margin:6vh auto;padding:0 1rem}a{margin-right:1rem}</style><h1>Fake Slack</h1>${[
            ...workspaces.values(),
          ]
            .map(({ fixture, mode, token }) => {
              const query = `workspace=${fixture.key}`;
              return `<h2>${escapeHtml(fixture.teamName)}</h2><p>Mode: ${mode}. Token: <code>${fixture.tokens[token]}</code></p><p>${["ok", "slow", "error", "limited"]
                .map((next) => `<a href="/fake/mode?${query}&mode=${next}">${next}</a>`)
                .join("")}<a href="/fake/expire?${query}">expire the token</a><a href="/fake/deliver?${query}&channel=${fixture.channels[0]!.id}">deliver a message</a></p>`;
            })
            .join("")}<p><a href="/fake/state">What was sent and read</a><a href="/fake/reset">Reset</a></p>`,
          { headers: { "Content-Type": "text/html; charset=utf-8" } },
        );
    }
  }

  return {
    changes,
    calls,
    setMode,
    deliver,
    reset,
    expire: (key) => void (find(key).token = 1),
    readElsewhere(key, id, ts) {
      const channel = channelIn(find(key), id);
      channel.lastRead = ts ?? main(channel).at(-1)!.ts;
    },
    async fetch(request) {
      const url = new URL(request.url);
      const method = /^\/api\/([A-Za-z.]+)$/.exec(url.pathname)?.[1];
      return method && request.method === "POST" ? api(request, method) : control(url);
    },
  };
}

declare const Bun: {
  serve(options: {
    port: number;
    hostname: string;
    idleTimeout: number;
    fetch: (request: Request) => Promise<Response>;
  }): { readonly url: URL };
};

if ((import.meta as { main?: boolean }).main) {
  const fake = createFakeSlack();
  const port = Number(process.env.FAKE_SLACK_PORT ?? 8811);
  // Local only: it answers whoever asks.
  Bun.serve({ port, hostname: "localhost", idleTimeout: 60, fetch: (request) => fake.fetch(request) });
  console.log(`Fake Slack on http://localhost:${port}`);
}
