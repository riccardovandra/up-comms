/**
 * HTML mail as plain text, for agents, previews and the text view. Links become
 * Markdown links, which `shared/mailText.ts` reads back. A single pass over the
 * string: mail is untrusted, so nothing here may take more than linear time.
 */

const NAMED: Readonly<Record<string, string>> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0", copy: "©", reg: "®",
  trade: "™", hellip: "…", mdash: "—", ndash: "–", lsquo: "‘", rsquo: "’", sbquo: "‚",
  ldquo: "“", rdquo: "”", bdquo: "„", laquo: "«", raquo: "»", lsaquo: "‹", rsaquo: "›",
  bull: "•", middot: "·", deg: "°", plusmn: "±", times: "×", divide: "÷", euro: "€",
  pound: "£", yen: "¥", cent: "¢", sect: "§", para: "¶", larr: "←", rarr: "→", uarr: "↑",
  darr: "↓", check: "✓", zwnj: "\u200c", zwj: "\u200d", shy: "\u00ad", ensp: "\u2002",
  emsp: "\u2003", thinsp: "\u2009", frac12: "½", frac14: "¼", frac34: "¾", iexcl: "¡",
  iquest: "¿", agrave: "à", aacute: "á", acirc: "â", atilde: "ã", auml: "ä", aring: "å",
  aelig: "æ", ccedil: "ç", egrave: "è", eacute: "é", ecirc: "ê", euml: "ë", igrave: "ì",
  iacute: "í", icirc: "î", iuml: "ï", ntilde: "ñ", ograve: "ò", oacute: "ó", ocirc: "ô",
  otilde: "õ", ouml: "ö", oslash: "ø", ugrave: "ù", uacute: "ú", ucirc: "û", uuml: "ü",
  yacute: "ý", yuml: "ÿ", szlig: "ß", Agrave: "À", Aacute: "Á", Acirc: "Â", Atilde: "Ã",
  Auml: "Ä", Aring: "Å", AElig: "Æ", Ccedil: "Ç", Egrave: "È", Eacute: "É", Ecirc: "Ê",
  Euml: "Ë", Iacute: "Í", Icirc: "Î", Iuml: "Ï", Ntilde: "Ñ", Oacute: "Ó", Ocirc: "Ô",
  Otilde: "Õ", Ouml: "Ö", Oslash: "Ø", Uacute: "Ú", Ucirc: "Û", Uuml: "Ü",
};

const codePoint = (value: number) =>
  value > 0 && value <= 0x10ffff && !(value >= 0xd800 && value <= 0xdfff)
    ? String.fromCodePoint(value)
    : "\ufffd";

export const decodeEntities = (text: string): string =>
  text.replace(
    /&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z][a-zA-Z0-9]{1,9}));?/g,
    (match, decimal?: string, hex?: string, name?: string) => {
      if (decimal) return codePoint(Number(decimal));
      if (hex) return codePoint(Number.parseInt(hex, 16));
      return Object.hasOwn(NAMED, name!) ? NAMED[name!]! : match;
    },
  );

const SKIPPED = new Set(["style", "script", "head", "title", "template", "svg", "noscript"]);
const BLOCKS = new Set([
  "address", "article", "aside", "div", "dl", "dt", "dd", "fieldset", "figure", "footer",
  "form", "header", "hr", "main", "nav", "ol", "pre", "section", "table", "tbody",
  "thead", "tr", "ul", "center",
]);
const PARAGRAPHS = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote"]);
const MAX_QUOTE_DEPTH = 8;

/** Finds tag ends, skipping `>` inside quoted attributes, without rescanning unclosed quotes. */
function tagScanner(html: string) {
  const exhausted = { '"': false, "'": false };
  return (start: number): number => {
    let at = start + 1;
    for (;;) {
      const close = html.indexOf(">", at);
      if (close === -1) return -1;
      let quoteAt = -1;
      for (let index = at; index < close; index++) {
        const char = html[index];
        // A quote only opens a value right after "="; others are stray text.
        if ((char === '"' || char === "'") && !exhausted[char] && /=\s*$/.test(html.slice(Math.max(at, index - 4), index))) {
          quoteAt = index;
          break;
        }
      }
      if (quoteAt === -1) return close;
      const quote = html[quoteAt] as '"' | "'";
      const end = html.indexOf(quote, quoteAt + 1);
      if (end === -1) exhausted[quote] = true;
      else at = end + 1;
    }
  };
}

function attribute(tag: string, name: string): string | null {
  const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i").exec(tag);
  return match ? decodeEntities(match[1] ?? match[2] ?? match[3] ?? "").trim() : null;
}

const linkTarget = (href: string | null): string | null =>
  href && /^(?:https?:\/\/|mailto:)/i.test(href)
    ? href.replace(/\s/g, "%20").replaceAll("(", "%28").replaceAll(")", "%29")
    : null;

export function htmlToText(html: string): string {
  const endOfTag = tagScanner(html);
  const parts: Array<string> = [];
  let pre = 0;
  let link: { readonly at: number; readonly href: string; alt: string } | null = null;
  const quotes: Array<number> = [];
  const newline = (count: 1 | 2) => parts.push(count === 2 ? "\n\n" : "\n");
  const text = (raw: string) => {
    if (!raw) return;
    const decoded = decodeEntities(raw.replaceAll("\r", ""));
    parts.push(pre > 0 ? decoded : decoded.replace(/[ \t\n\f]+/g, " "));
  };
  const closeLink = () => {
    if (!link) return;
    const label = (parts.splice(link.at).join("") || link.alt)
      .replace(/[[\]]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    const bare = link.href.replace(/^mailto:/i, "");
    parts.push(!label ? "" : label === link.href || label === bare ? label : `[${label}](${link.href})`);
    link = null;
  };
  const closeQuote = () => {
    const at = quotes.pop();
    if (at === undefined) return;
    const quoted = tidy(parts.splice(at).join(""));
    parts.push(quoted ? `\n${quoted.split("\n").map((line) => `> ${line}`.trimEnd()).join("\n")}\n` : "");
  };

  let at = 0;
  while (at < html.length) {
    const open = html.indexOf("<", at);
    if (open === -1) {
      text(html.slice(at));
      break;
    }
    text(html.slice(at, open));
    if (html.startsWith("<!--", open)) {
      const end = html.indexOf("-->", open + 4);
      at = end === -1 ? html.length : end + 3;
      continue;
    }
    const name = /^<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)/.exec(html.slice(open, open + 40));
    if (!name && !/^<[!?/]/.test(html.slice(open, open + 2))) {
      text("<");
      at = open + 1;
      continue;
    }
    const end = endOfTag(open);
    if (end === -1) break;
    at = end + 1;
    if (!name) continue;
    const closing = name[1] === "/";
    const tag = name[2]!.toLowerCase();
    if (SKIPPED.has(tag) && !closing) {
      const close = new RegExp(`</${tag}\\s*>`, "gi");
      close.lastIndex = at;
      const found = close.exec(html);
      // An unclosed <head> must not swallow the message; the rest of these hold no text.
      if (found) at = found.index + found[0].length;
      else if (tag !== "head") break;
      continue;
    }
    if (tag === "br") newline(1);
    else if (tag === "a") {
      closeLink();
      const href = closing ? null : linkTarget(attribute(html.slice(open, end), "href"));
      if (href) link = { at: parts.length, href, alt: "" };
    } else if (tag === "img") {
      if (link) link.alt ||= attribute(html.slice(open, end), "alt") ?? "";
    } else if (tag === "blockquote" && !closing && quotes.length < MAX_QUOTE_DEPTH) {
      closeLink();
      newline(2);
      quotes.push(parts.length);
    } else if (tag === "blockquote" && closing) {
      closeLink();
      closeQuote();
    } else if (tag === "pre") {
      pre = Math.max(0, pre + (closing ? -1 : 1));
      newline(1);
    } else if (PARAGRAPHS.has(tag)) newline(2);
    else if (tag === "li") parts.push(closing ? "" : "\n- ");
    else if (tag === "td" || tag === "th") parts.push(closing ? " " : "");
    else if (BLOCKS.has(tag)) newline(1);
  }
  closeLink();
  while (quotes.length > 0) closeQuote();
  return tidy(parts.join(""));
}

const tidy = (text: string): string =>
  text
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/, "").replace(/^ +/, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
