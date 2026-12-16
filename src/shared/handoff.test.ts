import { describe, expect, it } from "vitest";

import { MAX_EMBED_MESSAGES, MAX_EMBED_TEXT, parseFrameMessage } from "./embed.ts";
import { fitHandoff, formatCommsHandoff, sendToAgentMessage } from "./handoff.ts";

describe("formatCommsHandoff", () => {
  it("quotes the source, conversation, authors, local times and cleaned text", () => {
    expect(
      formatCommsHandoff({
        sourceKind: "slack",
        sourceName: "slack-work",
        conversationName: "#eng-support",
        inThread: true,
        timeZone: "Europe/Paris",
        messages: [
          {
            id: "1",
            author: "Marco Rossi",
            time: "2026-12-04T09:12:00Z",
            text: "<@U1|Lee Park> CSV export is *missing* rows, see <https://a.test/x|the log>.\nSince Monday. F0000000002",
          },
          { id: "2", author: "Sara Bianchi", time: "2026-12-04T09:20:00Z", text: "Confirmed." },
        ],
      }),
    ).toBe(
      [
        "> **Slack · slack-work · Thread in #eng-support**",
        ">",
        "> **Marco Rossi** · 2026-12-04 10:12 GMT+1",
        "> **@Lee Park** CSV export is missing rows, see the log (https://a.test/x).",
        "> Since Monday. [file]",
        ">",
        "> **Sara Bianchi** · 2026-12-04 10:20 GMT+1",
        "> Confirmed.",
      ].join("\n"),
    );
  });

  it("names a mail thread's subject once, lists recipients and drops quoted history", () => {
    expect(
      formatCommsHandoff({
        sourceKind: "gmail",
        sourceName: "Gmail · sam@desk.example",
        conversationName: "Designing the follow-up process",
        inThread: false,
        timeZone: "Europe/Paris",
        messages: [
          {
            id: "<a@x>",
            author: "Ana Pinto",
            time: "2026-11-17T07:31:57.000Z",
            text: "Two questions.\n\n[attachment: image.png]",
            subject: "Designing the follow-up process",
            to: "Sam Rossi, Bo Chen",
          },
          {
            id: "<b@x>",
            author: "Ana Pinto",
            time: "2026-12-01T23:33:11.000Z",
            text: "Following up.\n\nOn Tue, 17 Nov 2026, Ana Pinto <ana@client.example> wrote:\n\nTwo questions.",
            subject: "Re: Designing the follow-up process",
            to: "sam@desk.example",
          },
        ],
      }),
    ).toBe(
      [
        "> **Gmail · sam@desk.example · Designing the follow-up process**",
        ">",
        "> **Ana Pinto** · 2026-11-17 08:31 GMT+1",
        "> To: Sam Rossi, Bo Chen",
        "> Two questions.",
        ">",
        "> [attachment: image.png]",
        ">",
        "> **Ana Pinto** · 2026-12-02 00:33 GMT+1",
        "> To: sam@desk.example",
        "> Following up.",
      ].join("\n"),
    );
  });
});

describe("a thread too big for one hand-off", () => {
  const thread = (count: number, size: number) => ({
    sourceKind: "slack" as const,
    sourceName: "work",
    conversationName: "general",
    inThread: true,
    messages: Array.from({ length: count }, (_, at) => ({
      id: `m${at}`,
      author: "Lee",
      text: `start${at} ${"x".repeat(size)} end${at}`,
      time: "2026-12-04T10:00:00.000Z",
    })),
  });
  const send = (handoff: Parameters<typeof fitHandoff>[0]) => {
    const message = sendToAgentMessage({ ...handoff, requestId: "r", target: "composer" });
    expect(parseFrameMessage(message)).toEqual(message);
    return message;
  };

  it("leaves nothing out, and says nothing, when all of it fits", () => {
    expect(fitHandoff(thread(MAX_EMBED_MESSAGES, 10))).toMatchObject({ note: null });
    expect(send(thread(3, 10)).messages).toHaveLength(3);
  });

  it("keeps the newest whole messages and says how many are missing", () => {
    for (const [count, size] of [
      [MAX_EMBED_MESSAGES + 1, 10],
      [30, 20_000],
    ] as const) {
      const { messages, text } = send(thread(count, size));
      const missing = count - messages.length;
      expect(missing).toBeGreaterThan(0);
      expect(text.split("\n")[1]).toContain(
        missing === 1 ? "The earliest message was left out" : `The ${missing} earliest messages were left out`,
      );
      expect(text).toContain(`start${missing} `);
      expect(text).not.toContain(`start${missing - 1} `);
      expect(text.endsWith(`end${count - 1}`)).toBe(true);
    }
  });

  it("says when one message is cut, and when earlier ones are not loaded", () => {
    const huge = send(thread(1, MAX_EMBED_TEXT));
    expect(huge.text).toContain("The end of this message was left out");
    expect(send({ ...thread(1, 5), earlierNotLoaded: true }).text).toContain("not loaded yet");
  });
});
