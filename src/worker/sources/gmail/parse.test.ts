import { describe, expect, it } from "vitest";

import { htmlToText } from "./htmlText.ts";
import {
  decodeBody,
  messageBody,
  parseAddresses,
  replyTargets,
  replyTo,
  toConversation,
  toMessage,
  type GmailMessage,
  type GmailPart,
} from "./parse.ts";

const ME = "me@s0-fixture.example";
const data = (text: string) => Buffer.from(text).toString("base64url");
const part = (mimeType: string, text: string): GmailPart => ({
  mimeType,
  filename: "",
  headers: [{ name: "Content-Type", value: `${mimeType}; charset=UTF-8` }],
  body: { data: data(text) },
});
const mail = (
  headers: Readonly<Record<string, string>>,
  extra: Partial<GmailMessage> = {},
): GmailMessage => ({
  id: "m1",
  threadId: "t1",
  labelIds: ["INBOX"],
  internalDate: "1765000000000",
  payload: { headers: Object.entries(headers).map(([name, value]) => ({ name, value })) },
  ...extra,
});

describe("addresses", () => {
  it("splits only between addresses", () => {
    expect(
      parseAddresses(
        '"Pinto, Ana" <ana@x.example>, bo@x.example, =?UTF-8?Q?Ren=C3=A9?= <rene@x.example>, undisclosed-recipients:;',
      ),
    ).toEqual([
      { name: "Ana Pinto", email: "ana@x.example" },
      { name: "bo@x.example", email: "bo@x.example" },
      { name: "René", email: "rene@x.example" },
    ]);
  });
});

describe("a message body", () => {
  it("prefers the plain part, keeps the HTML, and names attachments", () => {
    expect(
      messageBody({
        mimeType: "multipart/mixed",
        parts: [
          {
            mimeType: "multipart/alternative",
            parts: [part("text/plain", "Hi"), part("text/html", "<p>Hi</p>")],
          },
          { mimeType: "application/pdf", filename: "offer.pdf", body: { attachmentId: "a" } },
          {
            mimeType: "image/png",
            filename: "logo.png",
            headers: [{ name: "Content-ID", value: "<logo>" }],
            body: { attachmentId: "b" },
          },
        ],
      }),
    ).toEqual({ text: "Hi", html: "<p>Hi</p>", attachments: ["offer.pdf"] });
  });

  it("reads HTML as text when there is no plain part", () => {
    const body = messageBody(part("text/html", "<p>A &amp; B</p><a href='https://x.example'>go</a>"));
    expect(body.text).toBe("A & B\n\n[go](https://x.example)");
  });

  it("uses the declared charset only when the bytes are not UTF-8", () => {
    const latin1 = Buffer.from("réservé", "latin1").toString("base64url");
    expect(decodeBody(latin1, "text/plain; charset=ISO-8859-1")).toBe("réservé");
    expect(decodeBody(data("réservé"), "text/plain; charset=ISO-8859-1")).toBe("réservé");
    expect(decodeBody(latin1, "text/plain; charset=made-up")).toBe("réservé");
  });

  it("is empty, not an error, for a message with no readable part", () => {
    expect(messageBody(undefined)).toEqual({ text: "", html: null, attachments: [] });
    let nested: GmailPart = part("text/plain", "deep");
    for (let depth = 0; depth < 100; depth++) nested = { mimeType: "multipart/mixed", parts: [nested] };
    expect(messageBody(nested).text).toBe("");
  });
});

describe("HTML as text", () => {
  it("leaves out what is not shown and keeps the structure", () => {
    expect(
      htmlToText(
        "<head><title>t</title><style>p{}</style></head><body><h1>Title</h1><script>x()</script>" +
          "<ul><li>one</li><li>two</li></ul><blockquote>before<br>that</blockquote></body>",
      ),
    ).toBe("Title\n\n- one\n- two\n\n> before\n> that");
  });

  it("never makes a script link", () => {
    expect(htmlToText('<a href="javascript:alert(1)">click</a>')).toBe("click");
  });

  it("takes linear time on hostile input", () => {
    const started = performance.now();
    for (const piece of ["<", '<a b="', "<!--", "<blockquote>", "&#", "<p "]) {
      htmlToText(piece.repeat(150_000));
    }
    expect(performance.now() - started).toBeLessThan(3_000);
  });
});

describe("a thread's row", () => {
  const theirs = mail({ From: "Dana <dana@x.example>", To: ME, Subject: "Plans" });
  const mine = mail(
    { From: ME, To: "Dana <dana@x.example>", Subject: "Re: Plans" },
    { id: "m2", labelIds: ["SENT"] },
  );

  it("is named by the other person, also after the account answered", () => {
    expect(toConversation({ id: "t1", messages: [theirs, mine] }, ME)).toMatchObject({
      name: "Dana",
      preview: "Re: Plans",
    });
    expect(toConversation({ id: "t1", messages: [mine] }, ME)!.name).toBe("To: Dana");
  });

  it("leaves drafts and deleted messages out", () => {
    const draft = mail({ From: ME }, { id: "m3", labelIds: ["DRAFT"] });
    const gone = mail({ From: ME }, { id: "m4", labelIds: ["TRASH", "UNREAD"] });
    expect(toConversation({ id: "t1", messages: [theirs, draft, gone] }, ME)).toMatchObject({
      unreadCount: 0,
      preview: "Plans",
    });
    expect(toConversation({ id: "t1", messages: [draft] }, ME)).toBeNull();
  });

  it("reads a message with nothing in its headers", () => {
    expect(toMessage({ id: "m", threadId: "t" }, ME)).toMatchObject({
      author: "Unknown sender",
      text: "",
      time: "",
    });
  });
});

describe("who a reply goes to", () => {
  const thread = (headers: Readonly<Record<string, string>>) => ({
    id: "t1",
    messages: [mail({ Subject: "Plans", ...headers })],
  });
  const emails = (list: ReadonlyArray<{ readonly email: string }>) => list.map((one) => one.email);

  it("is the Reply-To address, and everyone else only for reply all", () => {
    const given = thread({
      From: "dana@x.example",
      "Reply-To": "desk@x.example",
      To: `${ME}, lee@x.example`,
      Cc: "desk@x.example, LEE@x.example, kim@x.example",
    });
    const one = replyTo(given, ME, false)!;
    expect([emails(one.to), emails(one.cc)]).toEqual([["desk@x.example"], []]);
    const all = replyTo(given, ME, true)!;
    expect([emails(all.to), emails(all.cc)]).toEqual([
      ["desk@x.example"],
      ["lee@x.example", "kim@x.example"],
    ]);
  });

  it("is the recipients again when the account wrote last", () => {
    const again = replyTo(thread({ From: ME, To: "dana@x.example, lee@x.example" }), ME, false)!;
    expect(emails(again.to)).toEqual(["dana@x.example", "lee@x.example"]);
  });

  it("continues the thread", () => {
    expect(
      replyTo(
        thread({
          From: "dana@x.example",
          Subject: "RE: Plans",
          "Message-ID": "<b@x>",
          References: "<a@x>",
        }),
        ME,
        false,
      ),
    ).toMatchObject({ subject: "RE: Plans", inReplyTo: "<b@x>", references: ["<a@x>", "<b@x>"] });
  });

  it("is shown exactly as it is sent", () => {
    const given = thread({
      From: "Dana <dana@x.example>",
      "Reply-To": "Vendor Desk <desk@x.example>",
      To: ME,
      Cc: "lee@x.example",
    });
    expect(replyTargets(given, ME)).toEqual({
      messageId: "m1",
      reply: { to: ["Vendor Desk <desk@x.example>"], cc: [] },
      replyAll: { to: ["Vendor Desk <desk@x.example>"], cc: ["lee@x.example"] },
    });
    expect(replyTargets(thread({}), ME)).toBeNull();
  });

  it("answers the message it names, not one that came later", () => {
    const { messages } = thread({ From: "dana@x.example" });
    const later = mail({ From: "kim@x.example" }, { id: "m2" });
    const both = { id: "t1", messages: [...messages, later] };
    expect(emails(replyTo(both, ME, false, "m1")!.to)).toEqual(["dana@x.example"]);
    expect(emails(replyTo(both, ME, false)!.to)).toEqual(["kim@x.example"]);
    expect(replyTo(both, ME, false, "gone")).toBeNull();
  });

  it("is nobody when there is no sender", () => {
    expect(replyTo(thread({}), ME, true)).toBeNull();
  });
});
