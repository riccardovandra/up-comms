import { describe, expect, it } from "vitest";

import type { CommsMessage } from "../../shared/comms.ts";
import { mergeLatest, prependOlder, type History } from "./history.ts";

const history = (ids: string, nextCursor: string | null = null): History => ({
  messages: [...ids].map((id): CommsMessage => ({ id, author: "a", text: id, time: "" })),
  nextCursor,
});
const ids = (shown: History) => shown.messages.map((message) => message.id).join("");

describe("message history", () => {
  it("keeps older messages that new ones push off the latest page", () => {
    const shown = prependOlder(history("cde", "1"), history("ab", "2"));
    expect([ids(shown), shown.nextCursor]).toEqual(["abcde", "2"]);
    const next = mergeLatest(shown, history("efg", "3"));
    expect([ids(next), next.nextCursor]).toEqual(["abcdefg", "2"]);
  });

  it("drops a message that was deleted from the latest page", () => {
    expect(ids(mergeLatest(history("abcd"), history("abd")))).toBe("abd");
  });

  it("starts over rather than hide a gap", () => {
    const next = mergeLatest(history("abc", "1"), history("xyz", "9"));
    expect([ids(next), next.nextCursor]).toEqual(["xyz", "9"]);
  });

  it("does not repeat a message both pages hold", () => {
    expect(ids(prependOlder(history("cd"), history("abc")))).toBe("abcd");
  });
});
