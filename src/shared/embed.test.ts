import { describe, expect, it } from "vitest";

import { COMMS_SOURCE_KINDS } from "./comms.ts";
import {
  frameAncestorsPolicy,
  isAllowedEmbedOrigin,
  isNewerEmbedHost,
  MAX_EMBED_ERROR,
  MAX_EMBED_MESSAGE_TEXT,
  MAX_EMBED_MESSAGES,
  MAX_EMBED_NAME,
  MAX_EMBED_PATH,
  MAX_EMBED_TEXT,
  parseEmbedOrigins,
  parseFrameMessage,
  parseParentMessage,
  type EmbedSendToAgentMessage,
} from "./embed.ts";
import { sendToAgentMessage } from "./handoff.ts";

const sent: EmbedSendToAgentMessage = {
  type: "up-comms:send-to-agent",
  requestId: "r",
  target: "composer",
  sourceName: "me@x.example",
  sourceKind: "gmail",
  conversationName: "Plans",
  inThread: false,
  permalink: null,
  messages: [{ id: "m", author: "Dana", text: "Hi", time: "2026-12-04T10:00:00.000Z" }],
  text: "> Hi",
};

describe("messages from the host", () => {
  it("drops anything malformed", () => {
    for (const data of [
      null,
      "up-comms:hello",
      [],
      {},
      { type: "up-comms:unknown" },
      { type: "other-app:hello", features: [] },
      { type: "up-comms:navigate" },
      { type: "up-comms:theme", appearance: "blue" },
      { type: "up-comms:sent-to-agent", requestId: "", error: null },
      { type: "up-comms:sent-to-agent", requestId: "r" },
      { type: "up-comms:sent-to-agent", requestId: "r", error: "x".repeat(MAX_EMBED_ERROR + 1) },
    ]) {
      expect(parseParentMessage(data)).toBeNull();
    }
  });

  it("follows only paths inside the app", () => {
    const navigate = (path: unknown) => parseParentMessage({ type: "up-comms:navigate", path });
    expect(navigate("/s/all/gmail%3A1/t1")).not.toBeNull();
    for (const path of [
      "//evil.example",
      "/\\evil.example",
      "https://evil.example",
      "javascript:alert(1)",
      "/a\nb",
      "",
      `/${"a".repeat(MAX_EMBED_PATH)}`,
    ]) {
      expect(navigate(path)).toBeNull();
    }
  });

  it("keeps only literal colours", () => {
    expect(
      parseParentMessage({
        type: "up-comms:theme",
        appearance: "dark",
        colors: {
          canvas: "#0a0a0a",
          text: "oklch(0.9 0.01 250 / 90%)",
          border: "red;} body{display:none",
          input: "url(https://evil.example)",
          "bad role": "#fff",
          focus: 1,
        },
      }),
    ).toMatchObject({ colors: { canvas: "#0a0a0a", text: "oklch(0.9 0.01 250 / 90%)" } });
  });

  it("ignores features and fields it does not know", () => {
    expect(
      parseParentMessage({
        type: "up-comms:hello",
        features: ["send-to-agent", "from-the-future", 3],
        protocolVersion: 9,
        extra: true,
      }),
    ).toEqual({ type: "up-comms:hello", features: ["send-to-agent"], protocolVersion: 9 });
    expect(isNewerEmbedHost({ protocolVersion: 9 })).toBe(true);
    expect(isNewerEmbedHost({})).toBe(false);
  });
});

describe("messages from the app", () => {
  it("drops a hand-off that is malformed or too big", () => {
    expect(parseFrameMessage(sent)).toEqual(sent);
    const message = sent.messages[0]!;
    for (const change of [
      { requestId: "" },
      { target: "send-now" },
      { sourceKind: "fax" },
      { inThread: "no" },
      { permalink: "javascript:alert(1)" },
      { permalink: "http://plain.example" },
      { conversationName: "x".repeat(MAX_EMBED_NAME + 1) },
      { text: "x".repeat(MAX_EMBED_TEXT + 1) },
      { messages: [] },
      { messages: [{ id: "m" }] },
      { messages: Array.from({ length: MAX_EMBED_MESSAGES + 1 }, () => message) },
      { messages: [{ ...message, text: "x".repeat(MAX_EMBED_MESSAGE_TEXT + 1) }] },
    ]) {
      expect(parseFrameMessage({ ...sent, ...change })).toBeNull();
    }
  });

  it("never carries a mail's HTML", () => {
    const parsed = parseFrameMessage({
      ...sent,
      messages: [{ ...sent.messages[0]!, html: "<script>" }],
    });
    expect(JSON.stringify(parsed)).not.toContain("script");
  });

  it("the app builds hand-offs that always pass, however big the thread", () => {
    const built = sendToAgentMessage({
      requestId: "r",
      target: "new-thread",
      sourceKind: "gmail",
      sourceName: "me@x.example",
      conversationName: "",
      inThread: true,
      messages: Array.from({ length: 500 }, (_, at) => ({
        id: `m${at}`,
        author: "a".repeat(2_000),
        text: "long ".repeat(20_000),
        time: "2026-12-04T10:00:00.000Z",
        to: "b".repeat(9_000),
        html: "<p>x</p>",
      })),
    });
    expect(parseFrameMessage(built)).toEqual(built);
    expect(built.messages.at(-1)!.id).toBe("m499");
  });

  it("accepts every kind of source the app has", () => {
    for (const sourceKind of COMMS_SOURCE_KINDS) {
      expect(parseFrameMessage({ ...sent, sourceKind })).not.toBeNull();
    }
  });
});

describe("who may frame the app", () => {
  const sources = parseEmbedOrigins(
    "https://app.host.example http://localhost:* https://*.box.example t3code://app, javascript:alert(1) * 'self'",
  );

  it("keeps only origins from the var, and allows no one when it is empty", () => {
    expect(frameAncestorsPolicy(sources)).toBe(
      "frame-ancestors https://app.host.example http://localhost:* https://*.box.example t3code://app",
    );
    expect(frameAncestorsPolicy(parseEmbedOrigins(undefined))).toBe("frame-ancestors 'none'");
  });

  it("matches a message's origin as the browser matches frame-ancestors", () => {
    for (const origin of [
      "https://app.host.example",
      "https://app.host.example:443",
      "http://localhost:5733",
      "https://one.box.example",
      "t3code://app",
    ]) {
      expect(isAllowedEmbedOrigin(origin, sources)).toBe(true);
    }
    for (const origin of [
      "http://app.host.example",
      "https://app.host.example:8443",
      "https://app.host.example.evil.example",
      "https://box.example",
      "https://evil-box.example",
      "t3code-dev://app",
      "null",
      "",
    ]) {
      expect(isAllowedEmbedOrigin(origin, sources)).toBe(false);
    }
  });
});
