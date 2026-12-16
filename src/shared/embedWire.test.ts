import * as NodeFS from "node:fs";
import * as NodeURL from "node:url";
import { describe, expect, it } from "vitest";

import {
  EMBED_FEATURES,
  EMBED_ORIGINS_META,
  EMBED_PROTOCOL_VERSION,
  EMBED_SEND_TARGETS,
  parseFrameMessage,
  parseParentMessage,
  type EmbedFrameMessage,
  type EmbedParentMessage,
} from "./embed.ts";

/**
 * The host app ships separately and matches these values byte for byte. A
 * failure here means deployed apps stop talking to each other: restore the value.
 */
const srcDir = NodeURL.fileURLToPath(new URL("..", import.meta.url));

const sourceText = () =>
  NodeFS.readdirSync(srcDir, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
    .map((file) => NodeFS.readFileSync(`${srcDir}/${file}`, "utf8"))
    .join("\n");

describe("embed wire values", () => {
  it("pins the version, names and targets", () => {
    expect(EMBED_PROTOCOL_VERSION).toBe(1);
    expect(EMBED_ORIGINS_META).toBe("up-comms-embed-origins");
    expect(EMBED_FEATURES).toEqual(["send-to-agent"]);
    expect(EMBED_SEND_TARGETS).toEqual(["composer", "new-thread"]);
  });

  it("uses exactly these message types across the app", () => {
    const used = new Set(sourceText().match(/up-comms:[a-z-]+/g));
    expect([...used].sort()).toEqual([
      "up-comms:hello",
      "up-comms:location",
      "up-comms:navigate",
      "up-comms:send-to-agent",
      "up-comms:sent-to-agent",
      "up-comms:theme",
    ]);
  });

  it("pins every field the host sends", () => {
    // Typed samples: a renamed or new required field fails `bun run typecheck`.
    const messages: ReadonlyArray<EmbedParentMessage> = [
      { type: "up-comms:hello", features: ["send-to-agent"], protocolVersion: 1 },
      { type: "up-comms:hello", features: [] },
      { type: "up-comms:navigate", path: "/settings" },
      { type: "up-comms:theme", appearance: "dark", colors: { canvas: "#000000" } },
      { type: "up-comms:theme", appearance: "light", colors: null },
      { type: "up-comms:sent-to-agent", requestId: "r", error: null },
      { type: "up-comms:sent-to-agent", requestId: "r", error: "No thread is open." },
    ];
    for (const message of messages) expect(parseParentMessage(message)).toEqual(message);
  });

  it("pins every field the app sends", () => {
    const messages: ReadonlyArray<EmbedFrameMessage> = [
      {
        type: "up-comms:location",
        path: "/s/all/gmail%3A1/t1",
        sourceId: "gmail:1",
        conversationId: "t1",
        protocolVersion: 1,
      },
      {
        type: "up-comms:send-to-agent",
        requestId: "r",
        target: "new-thread",
        sourceName: "work",
        sourceKind: "slack",
        conversationName: "general",
        inThread: true,
        permalink: "https://chat.example/p1",
        messages: [
          {
            id: "m",
            threadId: "t",
            author: "Dana",
            text: "Hi",
            time: "2026-12-04T10:00:00.000Z",
            replyCount: 2,
            permalink: "https://chat.example/p1",
            subject: "S",
            to: "Lee",
          },
        ],
        text: "> Hi",
      },
    ];
    for (const message of messages) expect(parseFrameMessage(message)).toEqual(message);
    expect(messages.map((message) => Object.keys(message).sort().join(" "))).toEqual([
      "conversationId path protocolVersion sourceId type",
      "conversationName inThread messages permalink requestId sourceKind sourceName target text type",
    ]);
  });
});
