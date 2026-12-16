import { describe, expect, it } from "vitest";

import type { CommsConversation, CommsMessage } from "../../shared/comms.ts";
import { pageOfConversations, pageOfHits, pageOfMessages, startAt } from "./paging.ts";

const at = (minute: number) => new Date(Date.UTC(2026, 11, 4, 10, minute)).toISOString();
const row = (id: string, minute: number): CommsConversation => ({
  id,
  name: id,
  kind: "channel",
  unreadCount: 1,
  lastActivity: at(minute),
  preview: null,
});
const said = (minute: number): CommsMessage => ({ id: `m${minute}`, author: "A", text: "x", time: at(minute) });

describe("a page of conversations", () => {
  const read = (rows: ReadonlyArray<CommsConversation>) => async () => ({
    conversations: rows,
    nextCursor: null,
    unreadKnown: true,
  });
  const ids = (page: { rows: ReadonlyArray<CommsConversation> }) => page.rows.map((one) => one.id);

  it("skips none when rows before it were marked read, moved up or arrived", async () => {
    const rows = [row("a", 50), row("b", 40), row("c", 30), row("d", 20)];
    const first = await pageOfConversations(read(rows), {}, 2);
    expect(ids(first)).toEqual(["a", "b"]);
    const next = async (now: ReadonlyArray<CommsConversation>) =>
      ids(await pageOfConversations(read(now), startAt(first.nextCursor!), 2));
    expect(await next(rows)).toEqual(["c", "d"]);
    expect(await next(rows.slice(2))).toEqual(["c", "d"]);
    expect(await next([row("b", 59), row("new", 55), rows[0]!, rows[2]!, rows[3]!])).toEqual(["c", "d"]);
  });

  it("goes on to the network's next page, past one with nothing to show", async () => {
    const pages: Record<string, ReadonlyArray<CommsConversation>> = { "": [row("a", 9)], p2: [], p3: [row("b", 1)] };
    const follow: Record<string, string | null> = { "": "p2", p2: "p3", p3: null };
    const read = async ({ cursor = "" }: { cursor?: string }) => ({
      conversations: pages[cursor]!,
      nextCursor: follow[cursor]!,
      unreadKnown: true,
    });
    const first = await pageOfConversations(read, {}, 5);
    const second = await pageOfConversations(read, startAt(first.nextCursor!), 5);
    expect([ids(first), ids(second), second.nextCursor]).toEqual([["a"], ["b"], null]);
  });
});

describe("a page of messages", () => {
  /** Newest page first, five to a page, as chat networks do. */
  const network = (all: ReadonlyArray<CommsMessage>) => async ({ cursor }: { cursor?: string }) => {
    const end = cursor ? all.findIndex((one) => one.id === cursor) : all.length;
    const start = Math.max(0, end - 5);
    return { messages: all.slice(start, end), nextCursor: start > 0 ? all[start]!.id : null, conversation: null };
  };
  const three = () => 3;

  it("has no gaps or repeats, also when messages arrive between two pages", async () => {
    let all = Array.from({ length: 12 }, (_, minute) => said(minute));
    const seen: Array<string> = [];
    let cursor: string | undefined;
    for (let turn = 0; turn < 10; turn++) {
      const page = await pageOfMessages(network(all), startAt(cursor), three);
      seen.unshift(...page.messages.map((one) => one.id));
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
      // Pushes what was shown onto older pages of the network.
      if (turn === 0) all = [...all, ...[20, 21, 22, 23].map(said)];
    }
    expect(seen).toEqual(Array.from({ length: 12 }, (_, minute) => `m${minute}`));
  });
});

describe("a page of hits", () => {
  it("shows every hit of a long page once", async () => {
    const hits = Array.from({ length: 5 }, (_, index) => ({ conversation: row(`c${index}`, index), message: null }));
    const read = async () => ({ hits, nextCursor: null });
    const seen: Array<string> = [];
    let cursor: string | undefined;
    do {
      const page = await pageOfHits(read, startAt(cursor), 2);
      seen.push(...page.hits.map((hit) => hit.conversation.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(seen).toEqual(["c0", "c1", "c2", "c3", "c4"]);
  });
});
