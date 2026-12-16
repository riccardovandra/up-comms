import { describe, expect, it } from "vitest";

import { parseEmbedOrigins } from "../shared/embed.ts";
import { withEmbedPolicy } from "./embed.ts";

describe("the page's policy", () => {
  it("lets only the configured apps frame it, and hands it the same list", async () => {
    const page = new Response("<html><head><title>x</title></head><body></body></html>", {
      headers: { "Content-Type": "text/html; charset=utf-8", ETag: '"x"' },
    });
    const response = await withEmbedPolicy(page, parseEmbedOrigins("https://app.host.example"));
    const policy = response.headers.get("Content-Security-Policy")!;
    expect(policy).toContain("frame-ancestors https://app.host.example;");
    expect(policy).toContain("script-src 'self';");
    expect(policy).not.toContain("unsafe");
    // The HTML was changed, so the file's own ETag no longer names it.
    expect(response.headers.get("ETag")).toBeNull();
    expect(await response.text()).toContain(
      '<meta name="up-comms-embed-origins" content="https://app.host.example"></head>',
    );
  });

  it("refuses every frame when none is configured, on every file", async () => {
    const script = new Response("x", { headers: { "Content-Type": "text/javascript" } });
    const response = await withEmbedPolicy(script, parseEmbedOrigins(undefined));
    expect(response.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none';");
    expect(await response.text()).toBe("x");
  });
});
