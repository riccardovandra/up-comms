import { describe, expect, it } from "vitest";

import { formatCommsHandoff } from "./handoff.ts";

describe("formatCommsHandoff", () => {
  it("quotes the source, conversation, authors, local times and cleaned text", () => {
    expect(
      formatCommsHandoff({
        sourceKind: "slack",
        sourceName: "slack-work",
        conversationName: "#eng-support",
        inThread: true,
        timeZone: "Europe/Rome",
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
        timeZone: "Europe/Rome",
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
