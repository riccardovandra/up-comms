/**
 * The only place that turns a mail's HTML into something to show. Three layers,
 * each enough on its own to stop a script:
 *
 * 1. DOMPurify removes scripts, forms, frames and event handlers.
 * 2. The result is shown in an iframe whose sandbox never allows scripts
 *    (`MailHtml.tsx`), so nothing in it can run or reach the app.
 * 3. The document carries its own Content-Security-Policy, which blocks every
 *    request. Remote images are let through only once the user asks, since
 *    loading one tells the sender that the mail was opened.
 */
import DOMPurify from "dompurify";

export interface MailDocument {
  /** For the iframe's `srcdoc`. */
  readonly html: string;
  /** True when remote images were left out. */
  readonly blockedImages: boolean;
}

const QUOTE_START = /<[^>]+(?:class="[^"]*gmail_quote|type="cite")/i;

/**
 * Whether a mail's own layout matters: it has a table, an image or styles above
 * the history it quotes. Anything else reads better as text in the app's own type.
 */
export function isRichMail(html: string): boolean {
  const quote = html.search(QUOTE_START);
  return /<(?:table|img|style|center)\b/i.test(quote === -1 ? html : html.slice(0, quote));
}

/** The address a link in a mail may open, or null. Relative and script links go nowhere. */
export function safeMailLink(href: string | null): string | null {
  const url = href?.trim() ?? "";
  return /^(?:https?:\/\/|mailto:)/i.test(url) ? url : null;
}

/** What an image may load: `embedded` in the mail, `remote` (over https), or null for neither. */
export function mailImage(
  src: string | null,
): { readonly kind: "embedded" | "remote"; readonly url: string } | null {
  const url = src?.trim() ?? "";
  if (/^data:image\//i.test(url)) return { kind: "embedded", url };
  if (/^(?:https?:)?\/\//i.test(url)) {
    return { kind: "remote", url: url.replace(/^(?:https?:)?\/\//i, "https://") };
  }
  return null;
}

const CSS_REMOTE = /url\(\s*(?:"|'|&quot;)?\s*(?:https?:)?\/\/[^)]*\)/gi;

/** Takes remote images out of CSS. The policy blocks them too; this tells us there were some. */
export function withoutRemoteCss(css: string): { readonly css: string; readonly found: boolean } {
  const cleaned = css.replace(CSS_REMOTE, "none");
  return { css: cleaned, found: cleaned !== css };
}

const VIEWPORT_HEIGHT = /(\d*\.?\d+)(?:[dls]?vh|vmin|vmax)\b/gi;
const ASSUMED_HEIGHT = 600;

/**
 * Heights relative to the window become fixed ones. The frame is made as tall
 * as the mail, so a mail as tall as its frame would otherwise grow for ever.
 */
export const withFixedHeights = (css: string): string =>
  css.replace(
    VIEWPORT_HEIGHT,
    (_match, amount: string) => `${Math.round((Number(amount) * ASSUMED_HEIGHT) / 100)}px`,
  );

const BASE_STYLE = `
html { color-scheme: light; background: #fff; overflow: auto; }
html, body { height: auto !important; min-height: 0 !important; }
body { display: flow-root; margin: 0; padding: 12px; color: #18181b; background: #fff;
  font: 13px/1.55 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
  overflow-wrap: break-word; }
img { max-width: 100%; height: auto; }
a { color: #1d4ed8; }
blockquote { margin: 0 0 0 4px; padding-left: 10px; border-left: 2px solid #e4e4e7; }
details.quoted > summary { margin: 8px 0; color: #6b6b74; font-size: 12px; cursor: pointer; }
`;

/** The mail's document around an already sanitized body. */
export function mailPage(body: string, styles: string, showImages: boolean): string {
  const policy = [
    "default-src 'none'",
    `img-src data:${showImages ? " https:" : ""}`,
    "style-src 'unsafe-inline'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join("; ");
  return (
    `<!doctype html><html><head><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="${policy}">` +
    `<meta name="referrer" content="no-referrer">` +
    `<style>${BASE_STYLE}</style>${styles}</head><body>${body}</body></html>`
  );
}

/** Folds the history a reply quotes, unless the mail is nothing else. */
function foldQuote(body: HTMLElement): void {
  const quote = body.querySelector(".gmail_quote, blockquote[type=cite]");
  if (!quote) return;
  const own = (body.textContent ?? "").length - (quote.textContent ?? "").length;
  const rest = own > 0 ? (body.textContent ?? "").replace(quote.textContent ?? "", "") : "";
  if (!rest.trim()) return;
  const details = body.ownerDocument.createElement("details");
  details.className = "quoted";
  const summary = body.ownerDocument.createElement("summary");
  summary.textContent = "Quoted text";
  quote.replaceWith(details);
  details.append(summary, quote);
}

/** A mail's HTML as a document for the sandboxed frame. */
export function mailDocument(html: string, showImages: boolean): MailDocument {
  const clean = DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true },
    WHOLE_DOCUMENT: true,
    ALLOW_DATA_ATTR: false,
    FORBID_TAGS: [
      ...["form", "input", "button", "select", "option", "textarea", "label", "fieldset"],
      ...["audio", "video", "source", "track", "picture", "dialog", "map", "area"],
    ],
    FORBID_ATTR: ["srcset", "poster", "name"],
  });
  // A parsed document is inert. An image created in the page's own document
  // would load at once, before its address is taken out below.
  const root = new DOMParser().parseFromString(clean, "text/html");
  const { body } = root;
  let blockedImages = false;
  const cleanCss = (css: string): string => {
    const fixed = withFixedHeights(css);
    if (showImages) return fixed;
    const { css: cleaned, found } = withoutRemoteCss(fixed);
    blockedImages ||= found;
    return cleaned;
  };
  for (const image of body.querySelectorAll("img")) {
    const found = mailImage(image.getAttribute("src"));
    if (found && (found.kind === "embedded" || showImages)) {
      image.setAttribute("src", found.url);
    } else {
      blockedImages ||= found !== null;
      image.removeAttribute("src");
    }
  }
  for (const element of root.querySelectorAll("[background]")) {
    const found = mailImage(element.getAttribute("background"));
    if (found && (found.kind === "embedded" || showImages)) {
      element.setAttribute("background", found.url);
    } else {
      blockedImages ||= found !== null;
      element.removeAttribute("background");
    }
  }
  for (const element of root.querySelectorAll("[style]")) {
    element.setAttribute("style", cleanCss(element.getAttribute("style")!));
  }
  for (const link of body.querySelectorAll("a")) {
    const href = safeMailLink(link.getAttribute("href"));
    if (href) {
      link.setAttribute("href", href);
      link.setAttribute("target", "_blank");
      link.setAttribute("rel", "noopener noreferrer");
    } else {
      link.removeAttribute("href");
    }
  }
  let styles = "";
  for (const style of root.querySelectorAll("style")) {
    styles += `<style>${cleanCss(style.textContent ?? "")}</style>`;
    style.remove();
  }
  foldQuote(body);
  // The body tag's own background and font, which the page's replaces.
  const own = body.getAttribute("style");
  const wrapper = root.createElement("div");
  wrapper.className = body.className;
  if (own) wrapper.setAttribute("style", own);
  const color = body.getAttribute("bgcolor");
  if (color && /^#?[\w]+$/.test(color)) wrapper.style.backgroundColor = color;
  wrapper.innerHTML = body.innerHTML;
  return { html: mailPage(wrapper.outerHTML, styles, showImages), blockedImages };
}
