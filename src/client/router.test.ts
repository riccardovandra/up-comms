import { describe, expect, it } from "vitest";

import { isEmbedPath } from "../shared/embed.ts";
import { ALL_SOURCES, inboxPath, parseRoute } from "./router.ts";

describe("paths", () => {
  it.each([
    [ALL_SOURCES, null],
    ["gmail:1", null],
    [ALL_SOURCES, { sourceId: "gmail:1", conversationId: "t/1 é", threadId: null }],
    ["matrix:1:!room:host", { sourceId: "slack:1", conversationId: "C1", threadId: "1.2" }],
  ])("%s %o reads back, and may be sent to the host", (view, open) => {
    const path = inboxPath(view, open);
    expect(parseRoute(path)).toEqual({ name: "inbox", view, open });
    expect(isEmbedPath(path)).toBe(true);
  });

  it("falls back to every inbox", () => {
    const home = { name: "inbox", view: ALL_SOURCES, open: null };
    for (const path of ["/", "/nope", "/s", "/s/%E0%A4%A"]) expect(parseRoute(path)).toEqual(home);
    expect(parseRoute("/settings")).toEqual({ name: "settings" });
  });
});
