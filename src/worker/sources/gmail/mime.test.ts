import { describe, expect, it } from "vitest";

import { buildReply, encodeHeaderText, formatAddress, rawMessage } from "./mime.ts";
import { decodeEncodedWords, parseAddresses, type MailReply } from "./parse.ts";

const reply: MailReply = {
  to: [{ name: "Dana Ortiz", email: "dana@s0-fixture.example" }],
  cc: [],
  subject: "Re: Plans",
  inReplyTo: "<b@s0-fixture.example>",
  references: ["<a@s0-fixture.example>", "<b@s0-fixture.example>"],
};
const bodyOf = (mime: string) =>
  Buffer.from(mime.slice(mime.indexOf("\r\n\r\n")), "base64").toString("utf8");

describe("a reply's MIME", () => {
  it("is plain UTF-8 text that names its thread", () => {
    const mime = buildReply("me@s0-fixture.example", reply, "Ciao à tutti 🎏\nzweite Zeile");
    expect(mime.slice(0, mime.indexOf("\r\n\r\n")).split("\r\n")).toEqual([
      "From: me@s0-fixture.example",
      "To: Dana Ortiz <dana@s0-fixture.example>",
      "Subject: Re: Plans",
      "In-Reply-To: <b@s0-fixture.example>",
      "References: <a@s0-fixture.example>",
      " <b@s0-fixture.example>",
      "MIME-Version: 1.0",
      'Content-Type: text/plain; charset="UTF-8"',
      "Content-Transfer-Encoding: base64",
    ]);
    expect(bodyOf(mime)).toBe("Ciao à tutti 🎏\r\nzweite Zeile\r\n");
  });

  it("keeps every line short, whatever the text", () => {
    const text = "長い文章".repeat(2_000);
    const mime = buildReply(
      "me@s0-fixture.example",
      { ...reply, subject: `Re: ${"très long ".repeat(60)}` },
      text,
    );
    expect(Math.max(...mime.split("\r\n").map((line) => line.length))).toBeLessThanOrEqual(998);
    expect(bodyOf(mime).trim()).toBe(text);
  });

  it("gives Gmail base64url without padding", () => {
    expect(rawMessage("??>>~~")).toMatch(/^[\w-]+$/);
  });

  it("cannot be given an extra header", () => {
    const hostile = "Hi\r\nBcc: thief@evil.example";
    const mime = buildReply(
      "me@s0-fixture.example",
      {
        to: [{ name: hostile, email: "dana@s0-fixture.example\r\nBcc: thief@evil.example" }],
        cc: [{ name: "", email: "x@y.example\nBcc:thief@evil.example" }],
        subject: hostile,
        inReplyTo: `<a@b>\r\nBcc: thief@evil.example`,
        references: [],
      },
      "text",
    );
    expect(mime.slice(0, mime.indexOf("\r\n\r\n"))).not.toMatch(/^bcc:/im);
  });
});

describe("header text", () => {
  it.each(["Návrh – 東京 🎏", "é".repeat(200), "=?UTF-8?B?ZmFrZQ==?=", "plain"])(
    "survives encoding: %s",
    (text) => {
      const encoded = encodeHeaderText(text);
      expect(encoded).toMatch(/^[\x20-\x7e\r\n]*$/);
      expect(decodeEncodedWords(encoded.replace(/\r\n /g, " "))).toBe(text);
    },
  );

  it.each([
    { name: "Ortiz, Dana (Ops)", email: "dana@s0-fixture.example" },
    { name: 'Dana "DJ" Ortiz', email: "dana@s0-fixture.example" },
    { name: "Žofie Müller", email: "zofie@s0-fixture.example" },
  ])("an address reads back: $name", (address) => {
    expect(parseAddresses(formatAddress(address))[0]!.email).toBe(address.email);
    expect(parseAddresses(formatAddress(address))).toHaveLength(1);
  });
});
