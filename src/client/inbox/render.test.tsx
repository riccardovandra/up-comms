import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";

import type { CommsConversation, CommsMessage, CommsSource } from "../../shared/comms.ts";
import { ApiError } from "../api.ts";
import { clearQueries, loadQuery, type QuerySpec } from "../query.ts";
import { ALL_SOURCES } from "../router.ts";
import { ConversationList } from "./ConversationList.tsx";
import { frameHeight } from "./MailHtml.tsx";
import { conversationsQuery, messagesQuery, unreadQuery } from "./queries.ts";
import { ReadingPane } from "./ReadingPane.tsx";

afterEach(clearQueries);

const NOW = Date.parse("2026-12-04T12:00:00.000Z");
const source = (id: string, kind: CommsSource["kind"], extra: Partial<CommsSource> = {}): CommsSource => ({
  id,
  name: `${id}@x.example`,
  kind,
  capabilities: { drafts: kind === "gmail", replyAll: kind === "gmail", threads: kind !== "gmail" },
  status: "ready",
  ...extra,
});
const mail = source("mail", "gmail");
const chat = source("chat", "slack");
const conversation = (id: string, extra: Partial<CommsConversation> = {}): CommsConversation => ({
  id,
  name: `with ${id}`,
  kind: "mail-thread",
  unreadCount: 0,
  lastActivity: "2026-12-04T10:00:00.000Z",
  preview: `about ${id}`,
  ...extra,
});

/** Puts an answer, or a failure, in the cache as if the API gave it. */
const answer = <T,>(spec: QuerySpec<T>, value: T | ApiError) =>
  loadQuery({
    key: spec.key,
    load: async () => {
      if (value instanceof ApiError) throw value;
      return value;
    },
  });
const lists = (rows: ReadonlyArray<CommsConversation>, nextCursor: string | null = null) => ({
  conversations: rows,
  nextCursor,
  unreadKnown: true,
});
/** The text a person sees, with one space between pieces. */
const text = (element: ReactElement) =>
  renderToStaticMarkup(element)
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const list = (sources: ReadonlyArray<CommsSource>, view: string = ALL_SOURCES) => (
  <ConversationList
    sources={sources}
    sourceErrors={[]}
    view={view}
    open={null}
    now={NOW}
    onView={() => undefined}
    onSelect={() => undefined}
  />
);

describe("the list", () => {
  it("shows the accounts that answered while another is slow", async () => {
    await answer(conversationsQuery("mail"), lists([conversation("t1", { unreadCount: 2 }), conversation("t2")]));
    await answer(unreadQuery("mail"), lists([conversation("t1", { unreadCount: 2 })]));
    const shown = text(list([mail, chat]));
    expect(shown).toContain("Loading chat@x.example…");
    expect(shown).toMatch(/Unread with t1 2h x\.example · about t1 2 Recent with t2/);
  });

  it("names the account that failed, offers to reconnect it, and keeps the rest", async () => {
    await answer(conversationsQuery("mail"), lists([conversation("t1")]));
    await answer(
      conversationsQuery("chat"),
      new ApiError(409, "needs_sign_in", "Reconnect it in Settings."),
    );
    const shown = text(list([mail, chat]));
    expect(shown).toContain("chat@x.example: Reconnect it in Settings. Reconnect");
    expect(shown).toContain("with t1");
  });

  it("says when an account can be read but gets nothing new", async () => {
    const ended = source("chat", "whatsapp", { name: "WhatsApp", status: "needs_sign_in" });
    await answer(conversationsQuery("chat"), lists([conversation("t1")]));
    for (const view of [ALL_SOURCES, "chat"]) {
      const shown = text(list([ended], view));
      expect(shown).toContain("WhatsApp is no longer connected, so nothing new arrives. Reconnect");
      expect(shown).toContain("with t1");
    }
  });

  it("keeps rows on screen when reading them again fails", async () => {
    await answer(conversationsQuery("mail"), lists([conversation("t1")]));
    await answer(conversationsQuery("mail"), new ApiError(503, "unavailable", "Try again."));
    expect(text(list([mail], "mail"))).toMatch(/Try again\. .*with t1/);
  });

  it("shows a chat read elsewhere as read, in both views, while its list still has the old count", async () => {
    const row = conversation("d1", { kind: "dm", unreadCount: 1 });
    await answer(conversationsQuery("chat"), { ...lists([row]), unreadKnown: false });
    expect(text(list([chat]))).toContain("Unread with d1");
    await answer(unreadQuery("chat"), lists([]));
    expect(text(list([chat]))).toMatch(/Recent with d1/);
    expect(text(list([chat], "chat"))).toMatch(/Direct messages with d1/);
    for (const view of [ALL_SOURCES, "chat"]) expect(text(list([chat], view))).not.toContain("Unread with");
  });

  it("offers more in one account's own list", async () => {
    await answer(conversationsQuery("mail"), lists([conversation("t1")], "next"));
    await answer(unreadQuery("mail"), lists([]));
    expect(text(list([mail], "mail"))).toContain("Load more");
  });

  it("says when a mail has no subject", async () => {
    await answer(conversationsQuery("mail"), lists([conversation("t1", { preview: null })]));
    expect(text(list([mail], "mail"))).toContain("with t1 2h (no subject)");
  });
});

describe("a mail's frame", () => {
  it("leaves room for its border and a fraction of a pixel", () => {
    expect(frameHeight({ scrollHeight: 110, height: 110.42 }, 2, 0)).toBe(113);
    expect(frameHeight({ scrollHeight: 90_000, height: 90_000 }, 2, 16)).toBe(10_000);
  });
});

describe("the reading pane", () => {
  const open = { sourceId: "mail", conversationId: "t1", threadId: null };
  const message = (id: string, extra: Partial<CommsMessage> = {}): CommsMessage => ({
    id,
    author: "Dana",
    text: "Hi",
    time: "2026-12-04T10:00:00.000Z",
    ...extra,
  });
  const pane = (from: CommsSource, where = open) => (
    <ReadingPane
      source={from}
      open={where}
      row={null}
      now={NOW}
      onBack={() => undefined}
      onOpenThread={() => undefined}
    />
  );

  it("shows a mail opened by its link, with its subject and quoted history folded", async () => {
    await answer(messagesQuery(open), {
      messages: [
        message("m1", { subject: "Plans", to: "Lee" }),
        message("m2", { text: "Yes\n\nOn Fri Dana <d@x.example> wrote:\n\n> the old text" }),
      ],
      nextCursor: null,
      conversation: conversation("t1"),
      replyTargets: {
        messageId: "m2",
        reply: { to: ["Desk <desk@x.example>"], cc: [] },
        replyAll: { to: ["Desk <desk@x.example>"], cc: ["lee@x.example"] },
      },
    });
    const shown = text(pane(mail));
    // Not the sender the list names: who really gets the reply.
    expect(shown).toContain("To: Desk &lt;desk@x.example&gt;");
    expect(renderToStaticMarkup(pane(mail))).toContain('placeholder="Reply to Desk…"');
    expect(shown).toMatch(/^Plans mail@x\.example/);
    expect(shown).toContain("to Lee");
    expect(shown).toContain("Show quoted text");
    expect(shown).not.toContain("the old text");
    expect(shown).toMatch(/Reply Reply all Save draft Send$/);
  });

  it("shows a chat with its mentions and replies, and only what the account can do", async () => {
    const where = { ...open, sourceId: "chat", conversationId: "C1" };
    await answer(messagesQuery(where), {
      messages: [message("m1", { text: "<@U1AB|Lee> see *this*", replyCount: 3 })],
      nextCursor: "older",
      conversation: conversation("C1", { kind: "channel", name: "general" }),
    });
    const shown = text(pane(chat, where));
    expect(shown).toContain("Load older");
    expect(shown).toContain("@Lee see this 3 replies");
    expect(shown).not.toContain("Save draft");
  });

  it("says why it could not be read, or that it is gone", async () => {
    await answer(messagesQuery(open), new ApiError(503, "unavailable", "Gmail did not answer."));
    expect(text(pane(mail))).toContain("Gmail did not answer. Try again");
    await answer(messagesQuery(open), new ApiError(404, "not_found", "Gone."));
    expect(text(pane(mail))).toContain("Conversation not found");
  });
});
