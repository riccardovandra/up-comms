import { beforeEach, describe, expect, it, vi } from "vitest";

import { createFakeSlack, type FakeSlack } from "../../../scripts/fake/slack.ts";
import type {
  CommsConversationsResult,
  CommsMessagesResult,
  CommsSearchResult,
  CommsSourcesResult,
} from "../../shared/comms.ts";
import type { SlackStatus } from "../../shared/slackSettings.ts";
import { makeHarness, type Harness } from "../testing/harness.ts";

/** A user token, and a browser session with its cookie. */
const NORTH = "slack:north";
const ATELIER = "slack:atelier";
const GENERAL = "CS1FIXTUREGENERAL";
const ARCHIVE = "CS1FIXTUREARCHIVE";
const FRESH = "CS1FIXTUREFRESH";
const LEE = "DS1FIXTURELEE";
const STUDIO = "CS1FIXTURESTUDIO";
const NOISE = "CS1FIXTURENOISE";
const MAYA = "DS1FIXTUREMAYA";

let app: Harness;
let slack: FakeSlack;
/** The client remembers rate limits by time, so each test starts an hour after the last. */
let hours = 0;

beforeEach(async () => {
  app = makeHarness({
    SLACK_API_URL: "https://slack.fake.example/api",
    SLACK_TOKEN_NORTH: "xoxp-north1",
    SLACK_TOKEN_ATELIER: "xoxc-atelier1",
    SLACK_COOKIE_ATELIER: "xoxd-atelier1/+",
  });
  slack = createFakeSlack();
  Object.assign(app.app, { fetch: slack.fetch });
  app.clock.now += (hours += 1) * 3_600_000;
  await app.signIn();
});

const env = (changes: Record<string, string | undefined>) => Object.assign(app.app.env, changes);
const at = (source: string, path: string) => `/api/sources/${encodeURIComponent(source)}/${path}`;
const sources = async () => (await app.read<CommsSourcesResult>("GET", "/api/sources")).sources;
const list = (source: string, query = "") =>
  app.read<CommsConversationsResult>("GET", at(source, `conversations${query}`));
const unread = async (source: string) => {
  const result = await list(source, "?unread=1");
  return {
    known: result.unreadKnown,
    counts: Object.fromEntries(result.conversations.map((one) => [one.id, one.unreadCount])),
  };
};
const messages = (source: string, conversation: string, extra = "") =>
  app.read<CommsMessagesResult>("GET", at(source, `messages?conversation=${conversation}${extra}`));
const search = (source: string, query: string) =>
  app.read<CommsSearchResult>("GET", at(source, `search?q=${encodeURIComponent(query)}`));
const status = async () => (await app.read<SlackStatus>("GET", "/api/slack/status")).workspaces;
const refusal = async (response: Response) => ({
  status: response.status,
  ...((await response.json()) as { error: string; message: string }),
});
/** What was asked of Slack while `run` ran, counted by method. */
const callsDuring = async (run: () => Promise<unknown>) => {
  const before = slack.calls.length;
  await run();
  const counts: Record<string, number> = {};
  for (const call of slack.calls.slice(before)) {
    const method = call.split(" ")[1]!;
    counts[method] = (counts[method] ?? 0) + 1;
  }
  return counts;
};
/** The refreshes of an open tab, each half a minute after the last. */
const poll = async (source: string, times: number) => {
  for (let turn = 0; turn < times; turn++) {
    await unread(source);
    app.clock.now += 30_000;
  }
};

describe("the Slack workspaces", () => {
  it("come from the secrets, without asking Slack, and get their names once it answered", async () => {
    expect((await sources()).map(({ id, name, status: state }) => [id, name, state])).toEqual([
      [ATELIER, "Slack ATELIER", "ready"],
      [NORTH, "Slack NORTH", "ready"],
    ]);
    expect(slack.calls).toEqual([]);
    await Promise.all([unread(NORTH), unread(ATELIER)]);
    expect((await sources()).map((one) => one.name)).toEqual(["Atelier Fixture", "North Fixture"]);
    expect((await sources())[0]!.capabilities).toEqual({
      drafts: false,
      replyAll: false,
      threads: true,
    });
  });

  it("say what is wrong with secrets that cannot work", async () => {
    env({
      SLACK_TOKEN_BOT: "xoxb-nope",
      SLACK_COOKIE_ATELIER: undefined,
      SLACK_COOKIE_LONELY: "xoxd-x",
    });
    const byId = new Map((await status()).map((one) => [one.id, one]));
    expect(byId.get("bot")?.message).toContain("SLACK_TOKEN_BOT is not a user token");
    expect(byId.get("atelier")?.message).toContain("SLACK_COOKIE_ATELIER");
    expect(byId.get("lonely")?.message).toContain("without SLACK_TOKEN_LONELY");
    expect(byId.get("north")).toMatchObject({ status: "ready", name: "North Fixture" });
    expect((await sources()).map((one) => one.id)).not.toContain("slack:lonely");
    expect(await refusal(await app.call("GET", at(ATELIER, "conversations")))).toMatchObject({
      status: 409,
      error: "needs_sign_in",
    });
  });

  it("forgets a workspace whose secret is gone", async () => {
    await list(NORTH);
    const rows = async (table: string) =>
      (await app.app.db.prepare(`SELECT 1 FROM ${table}`).all()).results.length;
    expect(await rows("slack_names")).toBeGreaterThan(0);
    env({ SLACK_TOKEN_NORTH: undefined, SLACK_TOKEN_ATELIER: undefined, SLACK_COOKIE_ATELIER: undefined });
    expect(await status()).toEqual([]);
    expect([await rows("slack_workspaces"), await rows("slack_names")]).toEqual([0, 0]);
  });

  it("keeps nothing of the old workspace when a name is given another one's token", async () => {
    await poll(NORTH, 2);
    env({ SLACK_TOKEN_NORTH: "xoxc-atelier1", SLACK_COOKIE_NORTH: "xoxd-atelier1/+" });
    const names = (await list(NORTH)).conversations.map((one) => one.name);
    expect(names).toContain("studio");
    expect(names).not.toContain("general");
  });
});

describe("unread", () => {
  it("is exact for a browser session in a few requests, and leaves muted channels out", async () => {
    await list(ATELIER);
    let counts = {};
    const calls = await callsDuring(async () => (counts = await unread(ATELIER)));
    expect(counts).toEqual({ known: true, counts: { [STUDIO]: 4, [MAYA]: 2 } });
    expect(calls).toEqual({ "client.counts": 1, "users.counts": 1, "search.messages": 2 });
    const listed = (await list(ATELIER)).conversations;
    expect(listed).toHaveLength(224);
    expect(listed.find((one) => one.id === NOISE)?.unreadCount).toBe(0);
  });

  it("still works for a session when Slack drops one of the two counts", async () => {
    slack.setMode("atelier", "error", { method: "users.counts" });
    expect((await unread(ATELIER)).known).toBe(false);
    slack.setMode("atelier", "error", { method: "client.counts" });
    expect(await unread(ATELIER)).toEqual({ known: true, counts: { [STUDIO]: 4, [MAYA]: 2 } });
  });

  it("finds what is new for a user token at once, and older unread within minutes", async () => {
    let first = {};
    const calls = await callsDuring(async () => (first = await unread(NORTH)));
    expect(first).toEqual({ known: true, counts: { [GENERAL]: 2, [LEE]: 1 } });
    // 209 conversations, but nowhere near that many requests.
    expect((await list(NORTH)).conversations).toHaveLength(209);
    expect(calls["search.messages"]).toBe(2);
    expect(calls["conversations.info"]).toBeLessThanOrEqual(16);
    expect(Object.values(calls).reduce((sum, count) => sum + count)).toBeLessThan(45);

    await poll(NORTH, 15);
    expect((await unread(NORTH)).counts).toEqual({ [GENERAL]: 2, [LEE]: 1, [ARCHIVE]: 3, [FRESH]: 2 });
    // Everything was looked at once: only the unread ones are asked about again.
    app.clock.now += 30_000;
    const settled = await callsDuring(() => unread(NORTH));
    expect(settled["conversations.info"]).toBe(4);
    expect(settled["users.info"]).toBeUndefined();
  });

  it("follows new messages and what was read in Slack itself, but not thread replies", async () => {
    await unread(NORTH);
    app.clock.now += 30_000;
    slack.readElsewhere("north", GENERAL);
    slack.deliver("north", LEE);
    const thread = (await messages(NORTH, "CS1FIXTUREROADMAP")).messages[0]!.id;
    slack.deliver("north", "CS1FIXTUREROADMAP", {}, thread);
    slack.deliver("north", "CS1FIXTUREGROUP", { text: "One more" });
    expect((await unread(NORTH)).counts).toEqual({ [LEE]: 2, CS1FIXTUREGROUP: 1 });
  });

  it("says that a user token's list only repeats counts, and a session's are live", async () => {
    await unread(NORTH);
    app.clock.now += 30_000;
    slack.readElsewhere("north", LEE);
    const listed = await list(NORTH);
    expect(listed.unreadKnown).toBe(false);
    expect(listed.conversations.find((one) => one.id === LEE)?.unreadCount).toBe(1);
    expect(await unread(NORTH)).toEqual({ known: true, counts: { [GENERAL]: 2 } });
    expect((await list(ATELIER)).unreadKnown).toBe(true);
  });

  it("counts past the page that an open channel shows", async () => {
    for (let one = 0; one < 60; one++) slack.deliver("north", GENERAL);
    expect((await unread(NORTH)).counts[GENERAL]).toBe(62);
    const open = await messages(NORTH, GENERAL);
    expect(open.messages).toHaveLength(50);
    expect(open.conversation?.unreadCount).toBe(62);
  });

  it("is not called complete for a user token that may not search", async () => {
    slack.setMode("north", "noscope", { method: "search.messages" });
    expect((await unread(NORTH)).known).toBe(false);
    await poll(NORTH, 15);
    expect(await unread(NORTH)).toEqual({
      known: true,
      counts: { [GENERAL]: 2, [LEE]: 1, [ARCHIVE]: 3, [FRESH]: 2 },
    });
  });
});

describe("the list", () => {
  it("names people, orders by the newest message and shows its first words", async () => {
    for (const source of [NORTH, ATELIER]) {
      const { conversations } = await list(source);
      const times = conversations.map((one) => one.lastActivity ?? "");
      expect(times).toEqual(times.toSorted().toReversed());
    }
    const rows = new Map((await list(NORTH)).conversations.map((one) => [one.id, one]));
    expect(rows.get(LEE)).toMatchObject({
      name: "Lee Park",
      kind: "dm",
      preview: "Yes, see you at 10 👍",
    });
    expect(rows.get("DS1FIXTUREADA")?.name).toBe("Ada North (you)");
    expect(rows.get("CS1FIXTUREGROUP")).toMatchObject({
      name: "Lee Park, Noor <Design> Haddad",
      kind: "group",
    });
    expect(rows.get("DS1FIXTUREP40")?.name).toBe("Guest 40");
    expect(rows.has("CS1FIXTUREBUSY")).toBe(false);
  });
});

describe("messages", () => {
  it("pages from the newest back to the first, oldest first on each page", async () => {
    const seen: Array<string> = [];
    let cursor: string | null = "";
    while (cursor !== null) {
      const page: CommsMessagesResult = await messages(
        NORTH,
        GENERAL,
        cursor ? `&cursor=${encodeURIComponent(cursor)}` : "",
      );
      seen.unshift(...page.messages.map((one) => one.id));
      cursor = page.nextCursor;
    }
    expect(seen).toEqual(seen.toSorted());
    expect(new Set(seen).size).toBe(135);
  });

  it("names the apps that post, also those whose messages only have an id", async () => {
    const authors = async () =>
      (await messages(NORTH, "CS1FIXTUREALERTS")).messages.map((one) => one.author);
    expect((await authors()).slice(0, 3)).toEqual(["Order form", "Uptime", "Billing"]);
    // Asked once, then kept.
    expect((await callsDuring(authors))["bots.info"]).toBeUndefined();
  });

  it("carries names, links, replies and how far the channel is read", async () => {
    const { messages: shown, conversation } = await messages(NORTH, GENERAL);
    expect(conversation).toMatchObject({ name: "general", kind: "channel", unreadCount: 2 });
    const message = shown.find((one) => one.replyCount === 2)!;
    expect(message.author).toBe("Lee Park");
    expect(message.text).toBe(
      "Hi <@US1FIXTUREADA|Ada North> and <@US1FIXTURENOOR|Noor ‹Design› Haddad>, see <#CS1FIXTUREROADMAP|roadmap> or <https://plan-fixture.example/q1?a=1&b=2|the plan › Q1>. <!here> *today* 🎉 :party-parrot: 2 < 3 & 10:30 (edited)",
    );
    expect(message.permalink).toBe(
      `https://north-fixture.slack.example/archives/${GENERAL}/p${message.id.replace(".", "")}`,
    );
    expect(shown.some((one) => one.text.endsWith("has joined the channel"))).toBe(true);
  });

  it("reads a long thread page by page, with its first message once, at the start", async () => {
    const start = (await messages(NORTH, GENERAL)).messages.find((one) => one.replyCount === 260)!;
    const newest = await messages(NORTH, GENERAL, `&thread=${start.id}`);
    expect(newest.messages).toHaveLength(200);
    expect(newest.messages.at(-1)!.text).toBe("Reply 260 of the long thread");
    const older = await messages(
      NORTH,
      GENERAL,
      `&thread=${start.id}&cursor=${encodeURIComponent(newest.nextCursor!)}`,
    );
    expect(older.nextCursor).toBeNull();
    const all = [...older.messages, ...newest.messages];
    expect(all).toHaveLength(261);
    expect(all[0]!.id).toBe(start.id);
    expect(all[1]).toMatchObject({ threadId: start.id, text: "Reply 1 of the long thread" });
    expect(all[1]!.permalink).toContain(`thread_ts=${start.id}`);
  });

  it("opens a public channel the owner is not in, with nothing to mark read", async () => {
    const { conversation } = await messages(NORTH, "CS1FIXTUREBUSY");
    expect(conversation).toMatchObject({ name: "everyone-talks-here", unreadCount: 0 });
    expect((await app.call("GET", at(NORTH, "messages?conversation=CNOPE"))).status).toBe(404);
  });
});

describe("writing", () => {
  it("sends to a channel, a person and a thread, as typed", async () => {
    const thread = (await messages(NORTH, GENERAL)).messages.find((one) => one.replyCount === 2)!.id;
    const send = (conversationId: string, text: string, threadId?: string) =>
      app.read<{ messageId: string }>("POST", at(NORTH, "send"), {
        conversationId,
        text,
        ...(threadId ? { threadId } : {}),
      });
    const { messageId } = await send(GENERAL, "a < b & <https://x.example|c>");
    await send(LEE, "Ok");
    await send(GENERAL, "In the thread", thread);
    expect(slack.changes.map(({ kind, channel, thread: to, text }) => [kind, channel, to, text])).toEqual([
      ["send", GENERAL, null, "a &lt; b &amp; &lt;https://x.example|c&gt;"],
      ["send", LEE, null, "Ok"],
      ["send", GENERAL, thread, "In the thread"],
    ]);
    expect((await messages(NORTH, GENERAL)).messages.at(-1)!.id).toBe(messageId);
    expect((await app.call("POST", at(NORTH, "drafts"), { conversationId: LEE, text: "x" })).status).toBe(502);
  });

  it("sends once when the outcome is unknown, and says so", async () => {
    await list(NORTH);
    for (const mode of ["error", "slow"] as const) {
      slack.setMode("north", mode, { delayMs: 60_000 });
      const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => {
        const soon = new AbortController();
        setTimeout(() => soon.abort(), 20);
        return soon.signal;
      });
      const calls = await callsDuring(async () => {
        const answer = await app.call("POST", at(NORTH, "send"), { conversationId: LEE, text: "Hi" });
        expect(await refusal(answer)).toMatchObject({
          status: 503,
          message: expect.stringContaining("may or may not have gone through"),
        });
      });
      timeout.mockRestore();
      expect(calls).toEqual({ "chat.postMessage": 1 });
    }
    // A limit is a plain no, and is not retried either.
    slack.setMode("north", "limited", { retryS: 1 });
    const calls = await callsDuring(async () => {
      const answer = await app.call("POST", at(NORTH, "send"), { conversationId: LEE, text: "Hi" });
      expect((await refusal(answer)).message).toContain("Try again in 1 seconds");
    });
    expect(calls).toEqual({ "chat.postMessage": 1 });
  });

  it("marks read as far as was seen, and never back", async () => {
    for (const [source, channel] of [[NORTH, GENERAL], [ATELIER, STUDIO]] as const) {
      const before = (await unread(source)).counts[channel]!;
      const ids = (await messages(source, channel)).messages.map((one) => one.id);
      const mark = (upToMessageId?: string) =>
        app.read("POST", at(source, "read"), {
          conversationId: channel,
          ...(upToMessageId ? { upToMessageId } : {}),
        });
      await mark(ids.at(-2)!);
      expect((await unread(source)).counts[channel]).toBe(1);
      expect(before).toBeGreaterThan(1);
      await mark(ids[0]!);
      expect((await unread(source)).counts[channel]).toBe(1);
      await mark();
      expect((await unread(source)).counts[channel]).toBeUndefined();
    }
    expect(slack.changes.map((one) => one.kind)).toEqual(["mark", "mark", "mark", "mark"]);
  });
});

describe("search", () => {
  it("finds messages everywhere and conversations by name", async () => {
    const { hits, nextCursor } = await search(NORTH, "dock");
    expect(nextCursor).toBe("2");
    const stranger = hits.find((hit) => hit.conversation.id === "CS1FIXTUREBUSY")!;
    expect(stranger.conversation.name).toBe("everyone-talks-here");
    expect(stranger.message).toMatchObject({ author: "Sam Kimura" });
    const person = (await search(NORTH, "lee park")).hits[0]!;
    expect(person).toMatchObject({ conversation: { id: LEE, name: "Lee Park" }, message: null });
    const reply = (await search(NORTH, "looks right")).hits[0]!.message!;
    expect(reply.threadId).not.toBe(reply.id);
    expect(reply.threadId).toMatch(/^\d+\.\d+$/);
  });

  it("falls back to names when the token may not search, and says why when there are none", async () => {
    slack.setMode("north", "noscope", { method: "search.messages" });
    expect((await search(NORTH, "general")).hits).toHaveLength(1);
    const answer = await refusal(await app.call("GET", at(NORTH, "search?q=nothing-called-this")));
    expect(answer.message).toContain("search:read");
  });
});

describe("limits and failures", () => {
  it("waits out a short limit, and stops asking during a long one", async () => {
    await list(ATELIER);
    slack.setMode("atelier", "limited", { retryS: 45, method: "conversations.history" });
    const refused = await refusal(await app.call("GET", at(ATELIER, `messages?conversation=${STUDIO}`)));
    expect(refused).toMatchObject({
      status: 503,
      message: "Slack is limiting requests. Try again in 45 seconds.",
    });
    slack.setMode("atelier", "ok");
    app.clock.now += 20_000;
    const calls = await callsDuring(() => app.call("GET", at(ATELIER, `messages?conversation=${STUDIO}`)));
    expect(calls["conversations.history"]).toBeUndefined();
    // Other methods have their own limit, and this one ends.
    expect((await unread(ATELIER)).counts[STUDIO]).toBe(4);
    app.clock.now += 26_000;
    expect((await messages(ATELIER, STUDIO)).messages).toHaveLength(12);
  });

  it("shows what it knows when Slack limits it half way", async () => {
    await unread(NORTH);
    app.clock.now += 30_000;
    slack.setMode("north", "limited", { method: "conversations.info" });
    expect(await unread(NORTH)).toEqual({ known: false, counts: { [GENERAL]: 2, [LEE]: 1 } });
  });

  it("keeps the other workspace working while one fails", async () => {
    slack.setMode("north", "error");
    expect((await app.call("GET", at(NORTH, "conversations"))).status).toBe(503);
    expect((await unread(ATELIER)).counts[STUDIO]).toBe(4);
    expect((await status()).map((one) => [one.id, one.status])).toEqual([
      ["atelier", "ready"],
      ["north", "unreachable"],
    ]);
  });

  it("asks for new secrets when a token or session ends, and works again once they are set", async () => {
    const fresh = {
      north: { SLACK_TOKEN_NORTH: "xoxp-north2" },
      atelier: { SLACK_TOKEN_ATELIER: "xoxc-atelier2", SLACK_COOKIE_ATELIER: "xoxd-atelier2/+" },
    };
    await status();
    for (const key of ["north", "atelier"] as const) {
      const id = `slack:${key}`;
      await list(id);
      slack.expire(key);
      const ended = await refusal(await app.call("GET", at(id, "conversations?unread=1")));
      expect(ended).toMatchObject({ status: 409, error: "needs_sign_in" });
      expect(ended.message).toContain(`Replace SLACK_TOKEN_${key.toUpperCase()}`);

      // Slack is left alone until something changes.
      const quiet = await callsDuring(async () => {
        await app.call("GET", at(id, "conversations"));
        const shown = (await sources()).find((one) => one.id === id)!;
        expect(shown).toMatchObject({ status: "needs_sign_in", name: expect.stringMatching(/Fixture$/) });
        await status();
      });
      expect(quiet).toEqual({});

      env(fresh[key]);
      expect((await sources()).find((one) => one.id === id)!.status).toBe("ready");
      expect((await list(id)).conversations.length).toBeGreaterThan(100);
      expect((await status()).find((one) => one.id === key)).toMatchObject({ status: "ready", message: null });
    }
  });

  it("checks the same secrets again when asked to", async () => {
    await status();
    slack.expire("north");
    await app.call("GET", at(NORTH, "conversations"));
    const check = () =>
      app.read<{ status: string }>("POST", "/api/slack/workspaces/north/check", {});
    expect((await check()).status).toBe("needs_sign_in");
    slack.reset();
    expect((await check()).status).toBe("ready");
    expect((await sources()).find((one) => one.id === NORTH)!.status).toBe("ready");
  });

  it("puts no message text in the database", async () => {
    await poll(NORTH, 2);
    await list(ATELIER);
    await messages(NORTH, GENERAL);
    await search(NORTH, "dock");
    const stored = JSON.stringify([
      (await app.app.db.prepare("SELECT * FROM slack_workspaces").all()).results,
      (await app.app.db.prepare("SELECT * FROM slack_names").all()).results,
    ]);
    for (const secret of ["Morning note", "see you at 10", "dock opens", "Frame", "xoxp-", "xoxc-", "xoxd-"]) {
      expect(stored).not.toContain(secret);
    }
  });
});
