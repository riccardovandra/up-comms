import { describe, expect, it } from "vitest";

import { splitCommsText } from "../../../shared/commsText.ts";
import { idsIn, messageText, previewText, type SlackMessage } from "./text.ts";

const names = new Map([
  ["U1AB", "Lee Park"],
  ["C1AB", "roadmap"],
  ["S1AB", "dock-team"],
]);
const read = (message: Partial<SlackMessage>) => messageText({ ts: "1.000001", ...message }, names);
/** What the inbox shows for it. */
const shown = (text: string) =>
  splitCommsText(read({ text }))
    .map((part) => (part.href && part.href !== part.text ? `[${part.text}](${part.href})` : part.text))
    .join("");
const rich = (...elements: ReadonlyArray<unknown>) => [
  { type: "rich_text", elements: [{ type: "rich_text_section", elements }] },
];

describe("Slack markup", () => {
  it("is shown with names, labels and links", () => {
    expect(shown("<@U1AB> in <#C1AB> and <#C1AB|> with <!subteam^S1AB>, <!subteam^S9|@old>")).toBe(
      "@Lee Park in #roadmap and #roadmap with @dock-team, @old",
    );
    expect(shown("<@U9ZZ> <#C9ZZ|ops> <!channel> <!date^1700000000^{date}|14 Nov>")).toBe(
      "@user #ops @channel 14 Nov",
    );
    expect(shown("<https://a.example/?x=1&amp;y=2|A &amp; B> <mailto:a@b.example|a@b.example>")).toBe(
      "[A & B](https://a.example/?x=1&y=2) [a@b.example](mailto:a@b.example)",
    );
    expect(shown("Call <tel:+390000|+39 0000>")).toBe("Call +39 0000");
  });

  it("does not turn text that was typed into a link or a mention", () => {
    const parts = splitCommsText(read({ text: "&lt;https://bank.example|click&gt; &lt;@U1AB&gt; 1 &lt; 2" }));
    expect(parts.some((part) => part.mention || part.text === "click")).toBe(false);
    expect(parts.map((part) => part.text).join("").replaceAll("​", "")).toBe(
      "<https://bank.example|click> <@U1AB> 1 < 2",
    );
  });

  it("reads emoji from the message's blocks, then from the common ones, and leaves the rest", () => {
    const blocks = rich(
      { type: "emoji", name: "flag-it", unicode: "1f1ee-1f1f9" },
      { type: "emoji", name: "wave", unicode: "1f44b-1f3fc" },
      { type: "emoji", name: "our-logo" },
    );
    expect(read({ text: ":flag-it: :wave::skin-tone-3: :our-logo: :rocket: 10:30:45", blocks })).toBe(
      "🇮🇹 👋🏼 :our-logo: 🚀 10:30:45",
    );
    expect(read({ text: "<https://a.example/:rocket:> :constructor:" })).toBe(
      "<https://a.example/:rocket:> :constructor:",
    );
  });

  it("names everyone who has to be looked up", () => {
    expect(idsIn("<@U1AB> <@U2AB|x> <#C1AB|> <!subteam^S1AB> <!here> <https://a.example>")).toEqual([
      "U1AB",
      "U2AB",
      "C1AB",
      "S1AB",
    ]);
  });
});

describe("messages without plain text", () => {
  it("reads rich text with lists, quotes and styles", () => {
    expect(
      read({
        blocks: [
          {
            type: "rich_text",
            elements: [
              {
                type: "rich_text_section",
                elements: [
                  { type: "text", text: "Now", style: { bold: true } },
                  { type: "text", text: " a < b " },
                  { type: "link", url: "https://a.example/?q=1&r=2", text: "here" },
                  { type: "user", user_id: "U1AB" },
                ],
              },
              {
                type: "rich_text_list",
                style: "ordered",
                elements: [
                  { type: "rich_text_section", elements: [{ type: "text", text: "one" }] },
                  { type: "rich_text_section", elements: [{ type: "text", text: "two" }] },
                ],
              },
              { type: "rich_text_quote", elements: [{ type: "text", text: "said" }] },
            ],
          },
        ],
      }),
    ).toBe("*Now* a < b <https://a.example/?q=1&r=2|here><@U1AB|Lee Park>\n1. one\n2. two\n> said");
  });

  it("prefers an app's blocks to the short text it notifies with", () => {
    const text = read({
      subtype: "bot_message",
      text: "Failed",
      blocks: [
        { type: "header", text: { type: "plain_text", text: "Check failed: api & web" } },
        {
          type: "section",
          text: { type: "mrkdwn", text: "*Region* eu" },
          fields: [{ type: "mrkdwn", text: "*Since*\n10:00" }],
        },
        { type: "divider" },
        {
          type: "actions",
          elements: [
            { type: "button", text: { type: "plain_text", text: "Open" }, url: "https://s.example" },
            { type: "button", text: { type: "plain_text", text: "Mute" } },
          ],
        },
        { type: "image", alt_text: "graph" },
        { type: "table", rows: [[{ type: "raw_text", text: "a" }, { type: "raw_text", text: "b" }]] },
      ],
    });
    expect(text).toBe(
      "Check failed: api & web\n*Region* eu\n*Since* 10:00\n<https://s.example|Open>\n[image: graph]\na | b",
    );
  });

  it("reads attachments, shared messages and files, and skips previews of links", () => {
    expect(
      read({
        text: "",
        attachments: [
          {
            fallback: "fallback",
            pretext: "New payment",
            title: "Invoice | 1",
            title_link: "https://b.example/1",
            fields: [{ title: "Amount", value: "120" }],
          },
          { fallback: "Only a fallback" },
          { image_url: "https://b.example/i.png" },
        ],
      }),
    ).toBe(
      "New payment\n<https://b.example/1|Invoice ¦ 1>\nAmount: 120\nOnly a fallback\n[image]",
    );
    expect(
      read({
        text: "look <https://a.example>",
        attachments: [
          { from_url: "https://a.example", title: "A page", text: "Its summary" },
          { from_url: "https://s.example", is_msg_unfurl: true, author_name: "Dana", text: "one\ntwo" },
        ],
      }),
    ).toBe("look <https://a.example>\nDana:\n> one\n> two");
    expect(
      read({
        files: [
          { name: "plan <2>.pdf", permalink: "https://f.example/1" },
          { name: "notes.txt" },
          { mode: "tombstone" },
          {},
        ],
      }),
    ).toBe("<https://f.example/1|[file: plan ‹2›.pdf]>\n[file: notes.txt]\n[file deleted]\n[file]");
  });

  it("says when a message was deleted or edited, and is never empty", () => {
    expect(read({ subtype: "tombstone", text: "old words" })).toBe("This message was deleted.");
    expect(read({ text: "Hi", edited: { ts: "2" } })).toBe("Hi (edited)");
    expect(read({})).toBe("[message without text]");
  });
});

describe("a row's preview", () => {
  it("is one short line without markup", () => {
    expect(previewText(read({ text: "<@U1AB> see\n\n<https://a.example|this>  *now*" }))).toBe(
      "@Lee Park see this now",
    );
    expect(previewText("word ".repeat(60))).toHaveLength(160);
  });
});
