import { describe, expect, it } from "vitest";

import {
  isRichMail,
  mailImage,
  mailPage,
  safeMailLink,
  withFixedHeights,
  withoutRemoteCss,
} from "./mailHtml.ts";

/**
 * The parts that need no browser. `mailDocument` itself needs a DOM, and is
 * checked in a browser with the `s0-fixture-hostile` and
 * `s0-fixture-newsletter` mails of the fake Google server.
 */
describe("mail HTML", () => {
  it("blocks every request in the mail's own policy until images are asked for", () => {
    const policy = (images: boolean) => /content="(default-src[^"]*)"/.exec(mailPage("", "", images))![1];
    expect(policy(false)).toBe(
      "default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'",
    );
    expect(policy(true)).toContain("img-src data: https:;");
    expect(policy(true)).not.toContain("script");
  });

  it("puts the policy before anything from the mail", () => {
    const page = mailPage("<p>BODY</p>", "<style>STYLE</style>", false);
    const policy = page.indexOf("Content-Security-Policy");
    expect(policy).toBeLessThan(page.indexOf("STYLE"));
    expect(policy).toBeLessThan(page.indexOf("BODY"));
  });

  it("opens only web and mail links", () => {
    expect(safeMailLink(" https://x.example/a ")).toBe("https://x.example/a");
    expect(safeMailLink("mailto:a@x.example")).toBe("mailto:a@x.example");
    for (const href of [null, "", "/settings", "#top", "javascript:alert(1)", " data:text/html,x", "file:///etc"]) {
      expect(safeMailLink(href)).toBeNull();
    }
  });

  it("tells embedded images from remote ones, and asks for those over https", () => {
    expect(mailImage("data:image/png;base64,AA")!.kind).toBe("embedded");
    expect(mailImage("http://x.example/a.png")).toEqual({
      kind: "remote",
      url: "https://x.example/a.png",
    });
    expect(mailImage("//x.example/a.png")!.url).toBe("https://x.example/a.png");
    for (const src of [null, "cid:logo", "a.png", "data:text/html,x", "javascript:x"]) {
      expect(mailImage(src)).toBeNull();
    }
  });

  it("takes remote addresses out of CSS", () => {
    for (const css of [
      "background:url(https://x.example/a.png)",
      "background: URL( 'http://x.example/a.png' )",
      'background:url("//x.example/a.png") no-repeat',
    ]) {
      expect(withoutRemoteCss(css)).toMatchObject({ found: true });
      expect(withoutRemoteCss(css).css).not.toContain("x.example");
    }
    expect(withoutRemoteCss("color:red")).toEqual({ css: "color:red", found: false });
  });

  it("fixes heights that follow the frame, which would grow without end", () => {
    expect(withFixedHeights("min-height:100vh;height: 50.5dvh;width:50vw")).toBe(
      "min-height:600px;height: 303px;width:50vw",
    );
  });

  it("shows a mail's own layout only when it has one above the quoted history", () => {
    expect(isRichMail("<table><tr><td>News</td></tr></table>")).toBe(true);
    expect(isRichMail('<div dir="ltr">Thanks!</div>')).toBe(false);
    expect(
      isRichMail('<div>Thanks!</div><div class="gmail_quote"><table><tr><td>News</td></tr></table></div>'),
    ).toBe(false);
  });
});
