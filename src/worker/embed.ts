import { EMBED_ORIGINS_META, frameAncestorsPolicy } from "../shared/embed.ts";

const escapeAttribute = (value: string) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;");

/**
 * The policy of every page and asset. Only FRAME_ANCESTORS origins may frame the
 * app, and only the app's own scripts run, whatever ends up in the page.
 * `img-src https:` is here for remote images in mail, which load inside a
 * sandboxed frame whose own stricter policy blocks them until the user asks
 * (src/client/inbox/mailHtml.ts). A frame cannot loosen its parent's policy.
 */
export const contentSecurityPolicy = (sources: ReadonlyArray<string>) =>
  [
    frameAncestorsPolicy(sources),
    "script-src 'self'",
    "connect-src 'self'",
    "img-src 'self' data: blob: https:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
  ].join("; ");

/**
 * The HTML also carries the allowed origins, so the embed bridge can check
 * postMessage origins against the same list.
 */
export async function withEmbedPolicy(
  response: Response,
  sources: ReadonlyArray<string>,
): Promise<Response> {
  const headers = new Headers(response.headers);
  headers.set("Content-Security-Policy", contentSecurityPolicy(sources));
  // Nothing to other sites. Not "no-referrer", which can turn the Origin of the
  // app's own writes into "null", and those are then refused (http.ts).
  headers.set("Referrer-Policy", "same-origin");
  headers.set("X-Content-Type-Options", "nosniff");
  const isHtml = (headers.get("Content-Type") ?? "").startsWith("text/html");
  if (!isHtml || !response.body) {
    return new Response(response.body, { status: response.status, headers });
  }
  const meta = `<meta name="${EMBED_ORIGINS_META}" content="${escapeAttribute(sources.join(" "))}">`;
  const html = (await response.text()).replace("</head>", `${meta}</head>`);
  headers.delete("Content-Length");
  headers.delete("ETag");
  return new Response(html, { status: response.status, headers });
}
