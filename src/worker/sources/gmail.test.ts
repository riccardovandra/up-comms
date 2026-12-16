import { beforeEach, describe, expect, it, vi } from "vitest";

import type {
  CommsConversationsResult,
  CommsMessagesResult,
  CommsSearchResult,
  CommsSource,
  CommsSourcesResult,
} from "../../shared/comms.ts";
import { ADA, ATELIER, makeHarness, type Harness } from "../testing/harness.ts";

const VENDOR = "s0-fixture-vendor";

let app: Harness;
let source: CommsSource;
beforeEach(async () => {
  app = makeHarness();
  await app.signIn();
  await app.connectGoogle(ADA);
  source = await only();
});

const sources = async () => (await app.read<CommsSourcesResult>("GET", "/api/sources")).sources;
const only = async () => (await sources())[0]!;
const at = (path: string, id = source.id) => `/api/sources/${encodeURIComponent(id)}/${path}`;
const list = (query = "") =>
  app.read<CommsConversationsResult>("GET", at(`conversations${query}`));
const messages = (conversation: string) =>
  app.read<CommsMessagesResult>("GET", at(`messages?conversation=${conversation}`));
const refusal = async (response: Response) => ({
  status: response.status,
  ...((await response.json()) as { error: string; message: string }),
});

describe("the Gmail source", () => {
  it("lists the inbox newest first, with real unread counts", async () => {
    expect(source).toMatchObject({
      name: ADA,
      kind: "gmail",
      capabilities: { drafts: true, replyAll: true, threads: false },
      status: "ready",
    });
    const { conversations, unreadKnown } = await list();
    expect(unreadKnown).toBe(true);
    const times = conversations.map((conversation) => conversation.lastActivity!);
    expect(times).toEqual(times.toSorted().toReversed());
    const unread = (await list("?unread=1")).conversations;
    expect(unread.map((one) => one.id).toSorted()).toEqual(
      conversations
        .filter((one) => one.unreadCount > 0)
        .map((one) => one.id)
        .toSorted(),
    );
  });

  it("asks Gmail once for a list that has not changed", async () => {
    await list();
    const before = app.google.calls.length;
    await list();
    expect(app.google.calls.slice(before)).toEqual(["GET /threads"]);
  });

  it("pages through a long inbox without repeats", async () => {
    await app.connectGoogle(ATELIER);
    source = (await sources()).find((one) => one.name === ATELIER)!;
    const first = await list();
    const second = await list(`?cursor=${first.nextCursor}`);
    expect(second.nextCursor).toBeNull();
    const ids = [...first.conversations, ...second.conversations].map((one) => one.id);
    expect(new Set(ids).size).toBe(46);
  });

  it("reads a thread with its own row, and marks it read only as far as was seen", async () => {
    const { messages: shown, conversation } = await messages(VENDOR);
    expect(conversation).toMatchObject({ id: VENDOR, unreadCount: 1 });
    const markUpTo = async (upToMessageId: string) => {
      await app.read("POST", at("read"), { conversationId: VENDOR, upToMessageId });
      return (await messages(VENDOR)).conversation!.unreadCount;
    };
    // As if the last one arrived after the page was read.
    expect(await markUpTo(shown.at(-2)!.id)).toBe(1);
    expect(await markUpTo(shown.at(-1)!.id)).toBe(0);
  });

  it("replies in the thread, to the sender or to everyone, in any language", async () => {
    const text = "Grüße, 10:30 passt 👍\nBis dann";
    await app.read("POST", at("send"), { conversationId: VENDOR, text });
    await app.read("POST", at("send"), { conversationId: "s0-fixture-long", text, replyAll: true });
    const [first, second] = app.google.mail;
    expect(first).toMatchObject({ kind: "send", account: ADA, threadId: VENDOR });
    expect(first!.text.trim()).toBe("Grüße, 10:30 passt 👍\r\nBis dann");
    expect(first!.headers.subject).toMatch(/^Re: (?!Re:)/i);
    expect(first!.headers["in-reply-to"]).toContain(`<${VENDOR}-m`);
    expect(first!.headers.references).toContain(first!.headers["in-reply-to"]);
    expect(first!.headers.to).not.toContain(ADA);
    expect(first!.headers.cc).toBeUndefined();
    expect(second!.headers.cc ?? "").not.toContain(ADA);
  });

  it("sends to the people it showed, also when the account wrote last", async () => {
    const shown = async () => (await messages(VENDOR)).replyTargets!;
    const send = (extra: object) =>
      app.read("POST", at("send"), { conversationId: VENDOR, text: "Ok", ...extra });
    const desk = ["Vendor Desk <desk@vendor-fixture.example>"];

    const first = await shown();
    expect(first.reply).toEqual({ to: desk, cc: [] });
    expect(first.replyAll.cc).toHaveLength(2);
    await send({ replyToMessageId: first.messageId, replyAll: true });

    // Now the account's own message is the last one.
    const second = await shown();
    expect(second.messageId).not.toBe(first.messageId);
    expect(second.reply).toEqual({ to: desk, cc: [] });
    await send({ replyToMessageId: second.messageId });

    const sent = app.google.mail.map(({ headers }) => [headers.to, headers.cc]);
    expect(sent).toEqual([
      [first.replyAll.to.join(", "), first.replyAll.cc.join(", ")],
      [second.reply.to.join(", "), undefined],
    ]);
  });

  it("sends nothing when the message it answers is gone", async () => {
    const response = await app.call("POST", at("send"), {
      conversationId: VENDOR,
      text: "Ok",
      replyToMessageId: "gone",
    });
    expect((await refusal(response)).message).toContain("Nothing was sent");
    expect(app.google.mail).toEqual([]);
  });

  it("saves a draft without sending or showing it in the thread", async () => {
    const before = (await messages(VENDOR)).messages.length;
    await app.read("POST", at("drafts"), { conversationId: VENDOR, text: "Later" });
    expect(app.google.mail.map((mail) => mail.kind)).toEqual(["draft"]);
    expect((await messages(VENDOR)).messages).toHaveLength(before);
  });

  it("searches the whole account", async () => {
    const { hits } = await app.read<CommsSearchResult>("GET", at("search?q=vendor"));
    expect(hits.map((hit) => hit.conversation.id)).toContain(VENDOR);
    expect((await app.read<CommsSearchResult>("GET", at("search?q=nothing-like-it"))).hits).toEqual([]);
  });

  it("refuses malformed input before asking Gmail", async () => {
    const before = app.google.calls.length;
    for (const [method, path, body] of [
      ["GET", at("messages")],
      ["GET", at("search?q=")],
      ["GET", at(`search?q=${"x".repeat(201)}`)],
      ["POST", at("send"), { conversationId: VENDOR, text: "  " }],
      ["POST", at("send"), { conversationId: VENDOR, text: "x".repeat(40_001) }],
      ["POST", at("read"), {}],
    ] as const) {
      expect((await app.call(method, path, body)).status).toBe(400);
    }
    expect(app.google.calls).toHaveLength(before);
  });
});

describe("Google access tokens", () => {
  it("are renewed once when several requests find them ended", async () => {
    await list();
    app.google.expireAccessTokens();
    app.google.deliver(ADA);
    app.google.deliver(ADA);
    const fetched = vi.spyOn(app.app, "fetch");
    expect((await list()).conversations.length).toBeGreaterThan(0);
    const renewals = fetched.mock.calls.filter(([request]) => request.url.endsWith("/token"));
    expect(renewals).toHaveLength(1);
  });

  it("are renewed before they run out", async () => {
    await list();
    app.clock.now += 3_600_000;
    const fetched = vi.spyOn(app.app, "fetch");
    await list();
    expect(fetched.mock.calls[0]![0].url).toMatch(/\/token$/);
  });

  it("show Reconnect once Google ends them, and reconnecting keeps the account", async () => {
    app.google.setMode(ADA, "revoked");
    expect(await refusal(await app.call("GET", at("conversations")))).toEqual({
      status: 409,
      error: "needs_sign_in",
      message: "Google access for this account has ended. Reconnect it in Settings.",
    });
    expect((await only()).status).toBe("needs_sign_in");
    await app.connectGoogle(ADA);
    expect(await only()).toEqual(source);
    expect((await list()).conversations.length).toBeGreaterThan(0);
  });

  it("a late refusal of the old sign-in does not undo a reconnect", async () => {
    const account = (await app.app.accounts.list("gmail"))[0]!;
    const old = await app.app.accounts.secret(account);
    await app.connectGoogle(ADA);
    await app.app.accounts.markSignedOut(account, old);
    expect((await only()).status).toBe("ready");
  });

  it("need a new sign-in after ENCRYPTION_KEY changed", async () => {
    await app.app.db
      .prepare("UPDATE accounts SET secret = 'v1.AAAAAAAAAAAAAAAA.AAAA', access = NULL")
      .run();
    expect((await app.call("GET", at("conversations"))).status).toBe(409);
    expect((await only()).status).toBe("needs_sign_in");
  });
});

describe("a Gmail that has trouble", () => {
  it("is reported on its account while the other one works", async () => {
    await app.connectGoogle(ATELIER);
    const found = await sources();
    const [ada, atelier] = [ADA, ATELIER].map((name) => found.find((one) => one.name === name));
    app.google.setMode(ADA, "error");
    const [failed, worked] = await Promise.all([
      app.call("GET", at("conversations", ada!.id)),
      app.call("GET", at("conversations", atelier!.id)),
    ]);
    expect(await refusal(failed)).toMatchObject({ status: 503, error: "unavailable" });
    expect(worked.status).toBe(200);
    expect(await sources()).toHaveLength(2);
  });

  it("never sends twice, and says the outcome is not known", async () => {
    const real = app.app.fetch;
    const sends: Array<string> = [];
    vi.spyOn(app.app, "fetch").mockImplementation(async (request) => {
      if (!request.url.endsWith("/messages/send")) return real(request);
      sends.push(request.url);
      throw new TypeError("connection lost");
    });
    const answer = await refusal(
      await app.call("POST", at("send"), { conversationId: VENDOR, text: "Once" }),
    );
    expect(sends).toHaveLength(1);
    expect(answer.message).toContain("may or may not have gone through");
  });

  it("keeps what Google or the mail said out of errors and logs", async () => {
    const real = app.app.fetch;
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(app.app, "fetch").mockImplementation(async (request) =>
      request.url.includes("/gmail/")
        ? Response.json({ error: { code: 400, message: "SECRET-BODY" } }, { status: 400 })
        : real(request),
    );
    const answer = JSON.stringify(
      await refusal(await app.call("GET", at(`messages?conversation=${VENDOR}`))),
    );
    expect(answer + JSON.stringify(logged.mock.calls)).not.toContain("SECRET-BODY");
    logged.mockRestore();
  });

  it("answers for a source that is gone", async () => {
    expect(await refusal(await app.call("GET", at("conversations", "gmail:gone")))).toMatchObject({
      status: 404,
      error: "not_found",
    });
    expect((await app.call("GET", at("conversations", "other:1"))).status).toBe(404);
  });
});
