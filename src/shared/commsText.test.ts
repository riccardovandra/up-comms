import { describe, expect, it } from "vitest";

import { plainCommsText, splitCommsText } from "./commsText.ts";

describe("splitCommsText", () => {
  it("turns Slack links and bare URLs into links and leaves the rest", () => {
    expect(splitCommsText("See <https://a.test/x|the doc> and https://b.test/y. <@U1> hi")).toEqual(
      [
        { start: 0, text: "See " },
        { start: 4, text: "the doc", href: "https://a.test/x" },
        { start: 30, text: " and " },
        { start: 35, text: "https://b.test/y", href: "https://b.test/y" },
        { start: 51, text: ". " },
        { start: 53, text: "@user", mention: true },
        { start: 58, text: " hi" },
      ],
    );
  });

  it("links mailto addresses", () => {
    expect(splitCommsText("<mailto:a@b.test|a@b.test>")).toEqual([
      { start: 0, text: "a@b.test", href: "mailto:a@b.test" },
    ]);
  });

  it("uses the URL when a Slack link has no label", () => {
    expect(splitCommsText("<https://c.test>")).toEqual([
      { start: 0, text: "https://c.test", href: "https://c.test" },
    ]);
  });

  it("resolves mentions, channels, broadcasts, bold and file ids, and leaves emoji", () => {
    expect(
      splitCommsText(
        "<@U0000000001|Robin Vale> <@U1> in <#C123|general> <#C456> <!here> *Kudos!* :tada: F0000000001",
      ).map((part) => [part.text, part.strong ?? false]),
    ).toEqual([
      ["@Robin Vale", false],
      [" ", false],
      ["@user", false],
      [" in ", false],
      ["#general", false],
      [" ", false],
      ["#channel", false],
      [" ", false],
      ["@here", false],
      [" ", false],
      ["Kudos!", true],
      [" :tada: ", false],
      ["[file]", false],
    ]);
  });

  it("leaves lone asterisks and ordinary capitalised words alone", () => {
    expect(plainCommsText("2 * 3 * 4 and FOREVERYOU or file_*name*")).toBe(
      "2 * 3 * 4 and FOREVERYOU or file_*name*",
    );
  });

  it("keeps a labelled link's URL in plain text", () => {
    expect(plainCommsText("See <https://a.test/x|the doc> or <mailto:a@b.test|a@b.test>")).toBe(
      "See the doc (https://a.test/x) or a@b.test",
    );
  });
});
