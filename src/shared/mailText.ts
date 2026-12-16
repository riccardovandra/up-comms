import type { CommsTextPart } from "./commsText.ts";

export interface MailBody {
  /** What the sender wrote, with attachment notes kept at the end. */
  readonly body: string;
  /** Earlier messages the reply quotes, or "" when there are none. */
  readonly quoted: string;
}

const ATTACHMENT_LINE = /^\[attachment: [^\]\n]+\]$/;
// "On Tue, 17 Nov 2026 … <a@b.example>\nwrote:" wraps over up to three lines.
const ATTRIBUTION = /^On [^\n]+(?:\n[^\n]+){0,2}?\s*wrote:[ \t]*$/m;
const FORWARDED = /^-{2,}\s*(?:Original Message|Forwarded message)\s*-{2,}\s*$/im;

// Preheader padding newsletters hide in the HTML (combining grapheme joiner,
// zero-width characters, soft hyphen); the text conversion leaves it visible.
const INVISIBLE = /[\u034f\u00ad\u200b-\u200d\u2060\ufeff]/g;
// HTML mail becomes text with Markdown links, whose labels can wrap lines and
// carry image alt text as `[alt]`: `[\n [Brand]\n](https://…)`.
const MARKDOWN_LINK = /\[((?:[^[\]]|\[[^[\]]*\])*)\]\(((?:https?:\/\/|mailto:)[^\s()]+)\)/g;
const IMAGE_ALT = /\[([^[\]]*)\]/g;
// An image with no link around it leaves its alt text alone on a line.
const IMAGE_LINE = /^\[(?!attachment: )[^[\]]+\]$/;

const linkLabel = (label: string, url: string): string => {
  const alts = [...label.matchAll(IMAGE_ALT)].map((match) => match[1]!.trim()).filter(Boolean);
  const text = label.replace(IMAGE_ALT, " ").replace(/\s+/g, " ").trim();
  if (text) return text;
  if (alts[0]) return alts[0];
  return url.replace(/^mailto:/, "").replace(/^https?:\/\/([^/]+).*$/, "$1");
};

/** Tidies text converted from HTML mail: one-line link labels, no image alts or blank runs. */
export function cleanMailText(text: string): string {
  return text
    .replace(INVISIBLE, "")
    .replaceAll("\u00a0", " ")
    .replace(
      MARKDOWN_LINK,
      (_match, label: string, url: string) => `[${linkLabel(label, url)}](${url})`,
    )
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => !IMAGE_LINE.test(line))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Splits a reply into what the sender wrote and the quoted history below it. */
export function splitQuotedMail(raw: string): MailBody {
  const text = cleanMailText(raw);
  const lines = text.split("\n");
  let end = lines.length;
  while (end > 0 && (ATTACHMENT_LINE.test(lines[end - 1]!) || !lines[end - 1]!.trim())) end -= 1;
  const attachments = lines.slice(end).filter((line) => line.trim());
  const content = lines.slice(0, end).join("\n");

  const cut = [ATTRIBUTION, FORWARDED]
    .map((pattern) => pattern.exec(content)?.index)
    .filter((index): index is number => index !== undefined)
    .reduce((first, index) => Math.min(first, index), content.length);
  const above = content.slice(0, cut).split("\n");
  const kept = above
    .filter((line) => !line.startsWith(">"))
    .join("\n")
    .trim();
  const quoted = [
    ...above.filter((line) => line.startsWith(">")),
    ...(cut < content.length ? [content.slice(cut).trim()] : []),
  ];
  // A message that is all quote shows in full rather than empty.
  if (!kept) return { body: text.trim(), quoted: "" };
  return {
    body: [kept, ...attachments].join("\n\n").trim(),
    quoted: quoted.join("\n").trim(),
  };
}

const MAIL_LINK =
  /\[(?<label>[^[\]\n]+)\]\((?<target>(?:https?:\/\/|mailto:)[^\s()]+)\)|<?(?<url>(?:https?:\/\/|mailto:)[^\s<>"]+[^\s<>".,;:!?)\]'])>?/g;

/** Mail text with its Markdown links and bare URLs as links. */
export function splitMailText(text: string): Array<CommsTextPart> {
  const parts: Array<CommsTextPart> = [];
  let last = 0;
  for (const match of text.matchAll(MAIL_LINK)) {
    const { label, target, url } = match.groups!;
    const href = (target ?? url)!;
    if (match.index > last) parts.push({ start: last, text: text.slice(last, match.index) });
    parts.push({ start: match.index, text: label ?? href.replace(/^mailto:/, ""), href });
    last = match.index + match[0].length;
  }
  if (last < text.length) parts.push({ start: last, text: text.slice(last) });
  return parts;
}
