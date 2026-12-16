import { describe, expect, it } from "vitest";

import { cleanMailText, splitMailText, splitQuotedMail } from "./mailText.ts";

describe("splitQuotedMail", () => {
  it("cuts at a wrapped 'On … wrote:' attribution and keeps attachment notes", () => {
    const text = [
      "Hi Sam,",
      "",
      "Just following up.",
      "",
      "On Tue, 17 Nov 2026 18:31:57 +1100, Ana Pinto <ana@client.example>",
      "wrote:",
      "",
      "Earlier message",
      "",
      "[attachment: brief.pdf]",
    ].join("\n");
    expect(splitQuotedMail(text)).toEqual({
      body: "Hi Sam,\n\nJust following up.\n\n[attachment: brief.pdf]",
      quoted:
        "On Tue, 17 Nov 2026 18:31:57 +1100, Ana Pinto <ana@client.example>\nwrote:\n\nEarlier message",
    });
  });

  it("moves '>' lines into the quote", () => {
    expect(splitQuotedMail("Will do.\n> Can you check?\n> Thanks")).toEqual({
      body: "Will do.",
      quoted: "> Can you check?\n> Thanks",
    });
  });

  it("shows a message that is all quote in full", () => {
    expect(splitQuotedMail("> only a quote")).toEqual({ body: "> only a quote", quoted: "" });
  });
});

describe("splitMailText", () => {
  it("links URLs and mail addresses and leaves stars and ids as text", () => {
    expect(splitMailText("See <https://a.test/x>, FY2026Q1 *draft* mailto:a@b.example.")).toEqual([
      { start: 0, text: "See " },
      { start: 4, text: "https://a.test/x", href: "https://a.test/x" },
      { start: 22, text: ", FY2026Q1 *draft* " },
      { start: 41, text: "a@b.example", href: "mailto:a@b.example" },
      { start: 59, text: "." },
    ]);
  });
});

describe("cleanMailText", () => {
  it("tidies a newsletter converted from HTML", () => {
    const text = [
      "\u034f \u200c \u034f \u200c \u034f",
      "[",
      " [Brand]",
      "](https://click.example/a)",
      "",
      "Weekly updates",
      "",
      "",
      "",
      " \t",
      "",
      " [[Ada] Ada](https://click.example/b)",
      " ",
      "",
      " [Lee]",
      " ",
      "",
      "[",
      "",
      "Go to dashboard",
      " ",
      "](https://click.example/c)",
      "",
      "[attachment: report.pdf]",
    ].join("\n");
    expect(cleanMailText(text)).toBe(
      [
        "[Brand](https://click.example/a)",
        "",
        "Weekly updates",
        "",
        "[Ada](https://click.example/b)",
        "",
        "[Go to dashboard](https://click.example/c)",
        "",
        "[attachment: report.pdf]",
      ].join("\n"),
    );
  });
});

describe("splitMailText Markdown links", () => {
  it("shows a Markdown link by its label", () => {
    expect(splitMailText("Change [notifications](https://a.test/n), or not.")).toEqual([
      { start: 0, text: "Change " },
      { start: 7, text: "notifications", href: "https://a.test/n" },
      { start: 40, text: ", or not." },
    ]);
  });
});
