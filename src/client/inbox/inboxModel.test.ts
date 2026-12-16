import { describe, expect, it } from "vitest";

import type { CommsConversation, CommsSource } from "../../shared/comms.ts";
import { ApiError } from "../api.ts";
import { mergeInbox, missingIsRead, sourceGroups, sourceHints, sourceSections } from "./inboxModel.ts";

const source = (id: string, kind: CommsSource["kind"], name = id): CommsSource => ({
  id,
  name,
  kind,
  capabilities: { drafts: false, replyAll: false, threads: false },
  status: "ready",
});
const slack = source("slack:work", "slack", "work");
const gmail = source("gmail:1", "gmail", "me@x.example");

const conversation = (
  id: string,
  lastActivity: string | null,
  unreadCount = 0,
  kind: CommsConversation["kind"] = "channel",
): CommsConversation => ({ id, name: id, kind, unreadCount, lastActivity, preview: null });

describe("mergeInbox", () => {
  it("puts unread from every source first, then recent, each newest first", () => {
    const inbox = mergeInbox([
      {
        source: slack,
        listed: [conversation("C1", null), conversation("C2", null)],
        unread: [conversation("C2", "2026-12-04T09:00:00.000Z", 3)],
      },
      {
        source: gmail,
        listed: [
          conversation("t1", "2026-12-04T10:00:00.000Z", 0, "mail-thread"),
          conversation("t2", "2026-12-03T10:00:00.000Z", 0, "mail-thread"),
        ],
        unread: [conversation("t1", "2026-12-04T10:00:00.000Z", 1, "mail-thread")],
      },
    ]);
    expect(inbox.unread.map((entry) => [entry.source.kind, entry.conversation.id])).toEqual([
      ["gmail", "t1"],
      ["slack", "C2"],
    ]);
    // A channel with no known activity is not "recent"; it stays in its own source.
    expect(inbox.recent.map((entry) => entry.conversation.id)).toEqual(["t2"]);
  });

  it("shows a source's rows while another is still loading or has failed", () => {
    const inbox = mergeInbox([
      { source: slack, listed: null, unread: null },
      {
        source: gmail,
        listed: [conversation("t1", "2026-12-04T10:00:00.000Z", 0, "mail-thread")],
        unread: null,
      },
    ]);
    expect(inbox.unread).toEqual([]);
    expect(inbox.recent.map((entry) => entry.source.id)).toEqual([gmail.id]);
  });
});

describe("a conversation read elsewhere", () => {
  const answer = (rows: ReadonlyArray<CommsConversation>, unreadKnown = true, nextCursor: string | null = null) =>
    ({ conversations: rows, unreadKnown, nextCursor });
  const stale = answer([conversation("D1", "2026-12-04T10:00:00.000Z", 1, "dm")], false);
  const failed = new ApiError(503, "unavailable", "Try again.");

  it("is read at once when the list only remembers counts and the unread answer is complete", () => {
    const unread = { data: answer([]), error: null };
    expect(missingIsRead(stale, unread)).toBe(true);
    const inbox = mergeInbox([
      { source: slack, listed: stale.conversations, unread: [], missingRead: true },
    ]);
    expect(inbox.unread).toEqual([]);
    expect(inbox.recent.map((entry) => entry.conversation.unreadCount)).toEqual([0]);
  });

  it("keeps the list's count until every unread conversation is known", () => {
    expect(missingIsRead(stale, { data: undefined, error: null })).toBe(false);
    expect(missingIsRead(stale, { data: answer([]), error: failed })).toBe(false);
    expect(missingIsRead(stale, { data: answer([], false), error: null })).toBe(false);
    expect(missingIsRead(stale, { data: answer([], true, "next"), error: null })).toBe(false);
  });

  it("keeps live counts, as mail has", () => {
    expect(missingIsRead(answer(stale.conversations), { data: answer([]), error: null })).toBe(false);
  });
});

describe("one source's list", () => {
  it("groups by kind, with unread first and empty groups left out", () => {
    const sections = sourceSections([
      conversation("c", null),
      conversation("d", null, 0, "dm"),
      conversation("g", null, 0, "group"),
      conversation("u", "2026-12-04T10:00:00.000Z", 2),
    ]);
    expect(sections.map((section) => [section.title, section.items.map((one) => one.id)])).toEqual([
      ["Unread", ["u"]],
      ["Channels", ["c"]],
      ["Direct messages", ["d", "g"]],
    ]);
  });
});

describe("account names", () => {
  it("names mail by domain, by address when two share one, and others by name", () => {
    expect(
      Object.fromEntries(
        sourceHints([
          source("a", "slack", "north"),
          source("b", "gmail", "me@north.example"),
          source("c", "gmail", "me@mail.example"),
          source("d", "gmail", "you@mail.example"),
        ]),
      ),
    ).toEqual({ a: "north", b: "north.example", c: "me@mail.example", d: "you@mail.example" });
  });

  it("groups the picker by network", () => {
    expect(
      sourceGroups([source("s", "signal"), slack, gmail]).map((group) => group.label),
    ).toEqual(["Mail", "Slack", "Signal"]);
  });
});
