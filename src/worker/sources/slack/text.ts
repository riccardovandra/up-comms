/**
 * Slack messages as readable text. The result is still Slack's own markup for
 * links, mentions, channels and bold, with every name filled in: the inbox and
 * the hand-off resolve that (`src/shared/commsText.ts`). No calls happen here.
 */
import { splitCommsText } from "../../../shared/commsText.ts";
import { EMOJI } from "./emoji.ts";
import type { Names } from "./names.ts";

type Fields = Readonly<Record<string, unknown>>;

export interface SlackFile {
  readonly name?: string;
  readonly title?: string;
  readonly mode?: string;
  readonly permalink?: string;
}

export interface SlackAttachment {
  readonly author_name?: string;
  readonly pretext?: string;
  readonly title?: string;
  readonly title_link?: string;
  readonly text?: string;
  readonly fallback?: string;
  readonly image_url?: string;
  readonly from_url?: string;
  readonly is_msg_unfurl?: boolean;
  readonly is_share?: boolean;
  readonly fields?: ReadonlyArray<{ readonly title?: string; readonly value?: string }>;
  readonly blocks?: ReadonlyArray<Fields>;
}

export interface SlackMessage {
  readonly ts: string;
  readonly subtype?: string;
  readonly user?: string;
  readonly username?: string;
  readonly bot_id?: string;
  readonly bot_profile?: { readonly name?: string };
  readonly text?: string;
  readonly thread_ts?: string;
  readonly reply_count?: number;
  readonly edited?: unknown;
  readonly blocks?: ReadonlyArray<Fields>;
  readonly attachments?: ReadonlyArray<SlackAttachment>;
  readonly files?: ReadonlyArray<SlackFile>;
  readonly permalink?: string;
}

const str = (value: unknown): string => (typeof value === "string" ? value : "");
const list = (value: unknown): ReadonlyArray<Fields> =>
  Array.isArray(value)
    ? value.filter((item): item is Fields => typeof item === "object" && item !== null)
    : [];
const field = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null ? (value as Fields)[name] : undefined;
const lines = (parts: ReadonlyArray<string>) => parts.filter((part) => part.trim()).join("\n");

/** Slack escapes these three in text it sends as markup. */
export const escapeSlack = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

const unescape = (text: string) =>
  text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    // Link previews can arrive escaped twice.
    .replace(/&amp;#(\d{1,6});|&#(\d{1,6});/g, (whole, twice?: string, once?: string) => {
      const code = Number(twice ?? once);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    })
    .replaceAll("&amp;", "&");

const fromHex = (unicode: string) => {
  const codes = unicode.split("-").map((part) => Number.parseInt(part, 16));
  return codes.every((code) => code > 0 && code <= 0x10ffff) ? String.fromCodePoint(...codes) : "";
};

/** The emoji a message uses: its blocks carry the character beside each name. */
function emojiIn(value: unknown, found: Map<string, string>): void {
  if (Array.isArray(value)) {
    for (const item of value) emojiIn(item, found);
    return;
  }
  if (typeof value !== "object" || value === null) return;
  const { type, name, unicode } = value as Fields;
  if (type === "emoji" && typeof name === "string" && typeof unicode === "string") {
    const character = fromHex(unicode);
    if (character) found.set(name, character);
  }
  for (const item of Object.values(value)) if (typeof item === "object") emojiIn(item, found);
}

const link = (url: string, label: string) =>
  /^(https?:\/\/|mailto:)/.test(url)
    ? `<${escapeSlack(url).replaceAll("|", "%7C")}${label ? `|${escapeSlack(label)}` : ""}>`
    : escapeSlack(label || url);

/** One piece of a rich text block, back to the markup `text` would have had. */
function richLeaf(leaf: Fields): string {
  switch (leaf.type) {
    case "text": {
      const text = escapeSlack(str(leaf.text));
      const bold = field(leaf.style, "bold") === true && /^\S(.*\S)?$/.test(text);
      return bold ? `*${text}*` : text;
    }
    case "link":
      return link(str(leaf.url), str(leaf.text));
    case "user":
      return `<@${str(leaf.user_id)}>`;
    case "usergroup":
      return `<!subteam^${str(leaf.usergroup_id)}>`;
    case "channel":
      return `<#${str(leaf.channel_id)}>`;
    case "broadcast":
      return `<!${str(leaf.range)}>`;
    case "emoji":
      return `:${str(leaf.name)}:`;
    case "date":
      return escapeSlack(str(leaf.fallback));
    default:
      return escapeSlack(str(leaf.text) || str(leaf.value));
  }
}

function richText(elements: ReadonlyArray<Fields>): string {
  return lines(
    elements.map((element) => {
      const parts = list(element.elements);
      switch (element.type) {
        case "rich_text_list": {
          const indent = "  ".repeat(Math.min(Number(element.indent) || 0, 8));
          return parts
            .map((item, at) => {
              const mark = element.style === "ordered" ? `${at + 1}.` : "•";
              return `${indent}${mark} ${list(item.elements).map(richLeaf).join("")}`;
            })
            .join("\n");
        }
        case "rich_text_quote":
          return parts
            .map(richLeaf)
            .join("")
            .split("\n")
            .map((line) => `&gt; ${line}`)
            .join("\n");
        default:
          return parts.map(richLeaf).join("").trimEnd();
      }
    }),
  );
}

/** A Block Kit text object: `mrkdwn` is markup already, `plain_text` is not. */
const textObject = (value: unknown): string =>
  field(value, "type") === "plain_text"
    ? escapeSlack(str(field(value, "text")))
    : str(field(value, "text"));

const image = (label: string) => `[image${label ? `: ${label}` : ""}]`;

function tableCell(cell: Fields): string {
  if (cell.type === "rich_text") return richText(list(cell.elements)).replaceAll("\n", " ");
  return escapeSlack(str(cell.text));
}

function blockText(block: Fields): string {
  switch (block.type) {
    case "rich_text":
      return richText(list(block.elements));
    case "header":
    case "section":
      return lines([
        textObject(block.text),
        ...list(block.fields).map((one) => textObject(one).replaceAll("\n", " ")),
      ]);
    case "markdown":
      return escapeSlack(str(block.text));
    case "context":
      return list(block.elements)
        .map((one) => (one.type === "image" ? "" : textObject(one)))
        .filter(Boolean)
        .join(" ");
    case "image":
      return image(textObject(block.title) || escapeSlack(str(block.alt_text)));
    case "video":
      return link(str(block.title_url), str(field(block.title, "text")) || "[video]");
    case "actions":
      // Buttons do nothing here, but one that only opens a page can be followed.
      return list(block.elements)
        .filter((one) => str(one.url))
        .map((one) => link(str(one.url), str(field(one.text, "text"))))
        .join(" ");
    case "table":
      return (Array.isArray(block.rows) ? block.rows : [])
        .map((row) => list(row).map(tableCell).join(" | "))
        .join("\n");
    default:
      return "";
  }
}

const blocksText = (blocks: ReadonlyArray<Fields>) => lines(blocks.map(blockText));

function attachmentText(attachment: SlackAttachment): string {
  const title = attachment.title
    ? attachment.title_link
      ? `<${attachment.title_link}|${attachment.title}>`
      : attachment.title
    : "";
  const body =
    lines([
      attachment.pretext ?? "",
      title,
      attachment.text || blocksText(attachment.blocks ?? []),
      ...(attachment.fields ?? []).map((one) =>
        [one.title, one.value].filter(Boolean).join(": "),
      ),
    ]) ||
    (attachment.image_url
      ? image("")
      : attachment.fallback && attachment.fallback !== "[no preview available]"
        ? attachment.fallback
        : "");
  if (!body) return "";
  // A message shared from elsewhere: whose words these are matters.
  return attachment.is_msg_unfurl || attachment.is_share
    ? `${attachment.author_name ? `${attachment.author_name}:\n` : ""}${body
        .split("\n")
        .map((line) => `&gt; ${line}`)
        .join("\n")}`
    : body;
}

function fileText(file: SlackFile): string {
  if (file.mode === "tombstone") return "[file deleted]";
  const name = file.name || file.title;
  if (!name) return "[file]";
  return file.permalink ? link(file.permalink, `[file: ${name}]`) : `[file: ${escapeSlack(name)}]`;
}

/** The whole message in Slack's markup, with names still missing. Never empty. */
export function rawText(message: SlackMessage): string {
  if (message.subtype === "tombstone") return "This message was deleted.";
  const blocks = message.blocks ?? [];
  const text = message.text ?? "";
  const fromBlocks =
    !text || blocks.some((block) => block.type !== "rich_text") ? blocksText(blocks) : "";
  // An app's `text` is often only the notification for what its blocks say in full.
  const body = fromBlocks.length > text.length ? fromBlocks : text;
  const attachments = (message.attachments ?? [])
    // The preview of a link in the text repeats what the link already says.
    .filter((one) => !body || !one.from_url || one.is_msg_unfurl || one.is_share)
    .map(attachmentText);
  const whole = lines([body, ...attachments, ...(message.files ?? []).map(fileText)]);
  if (!whole) return message.subtype === "huddle_thread" ? "[huddle]" : "[message without text]";
  return message.edited ? `${whole} (edited)` : whole;
}

/** The people, channels and groups named in raw text. */
export const idsIn = (text: string): ReadonlyArray<string> =>
  [...text.matchAll(/<(?:@|#|!subteam\^)([A-Z0-9]+)(?:\|[^>]*)?>/g)].map((match) => match[1]!);

/** A name or label that cannot end its own token early. */
const inToken = (text: string) => text.replaceAll("<", "‹").replaceAll(">", "›").replaceAll("|", "¦");

/** One `<…>` token as the inbox reads it: named, or as plain text when it knows no such form. */
function token(inner: string, names: Names): string {
  const bar = inner.indexOf("|");
  const head = unescape(bar < 0 ? inner : inner.slice(0, bar));
  const label = bar < 0 ? "" : inToken(unescape(inner.slice(bar + 1)));
  const person = /^([@#])([A-Z0-9]+)$/.exec(head);
  if (person) {
    const name = names.get(person[2]!);
    const shown = name ? inToken(name) : label;
    return shown ? `<${head}|${shown}>` : `<${head}>`;
  }
  const group = /^!subteam\^([A-Z0-9]+)$/.exec(head);
  if (group) {
    const name = names.get(group[1]!);
    return `<${head}|${name ? `@${inToken(name)}` : label || "@group"}>`;
  }
  if (/^!(here|channel|everyone)$/.test(head)) return `<${head}>`;
  if (head.startsWith("!date^")) return label ? `<${inToken(head)}|${label}>` : "";
  if (/^(https?:\/\/|mailto:)/.test(head)) {
    const url = head.replaceAll("<", "%3C").replaceAll(">", "%3E").replace(/\s/g, "%20");
    return label ? `<${url}|${label}>` : `<${url}>`;
  }
  return label || inToken(head);
}

/**
 * Text someone typed that only looks like markup, such as `<https://a|b>`, must
 * not turn into a link with another label once the escapes are gone.
 */
const guard = (text: string) => text.replace(/<(?=https?:|mailto:|[@#!])/g, "<​");

/** Fills in names and emoji, and takes Slack's escapes out. */
export function readableText(raw: string, names: Names, emoji: ReadonlyMap<string, string>): string {
  return raw
    .split(/(<[^<>]*>)/)
    .map((part, at) => {
      if (at % 2 === 1) return token(part.slice(1, -1), names);
      return guard(unescape(part)).replace(
        /:([a-z0-9_+'-]+):(?::skin-tone-[2-6]:)?/g,
        // The tone needs no look-up: the character from the blocks has it already.
        (whole, name: string) => emoji.get(name) ?? EMOJI[name] ?? whole,
      );
    })
    .join("")
    .trim();
}

export const messageText = (message: SlackMessage, names: Names): string => {
  const emoji = new Map<string, string>();
  emojiIn(message.blocks, emoji);
  emojiIn(message.attachments, emoji);
  return readableText(rawText(message), names, emoji);
};

const PREVIEW_LENGTH = 160;

/** The message's first words on one line, without markup. */
export const previewText = (text: string): string => {
  const line = splitCommsText(text)
    .map((part) => part.text)
    .join("")
    .replace(/\s+/g, " ")
    .trim();
  return line.length > PREVIEW_LENGTH ? `${line.slice(0, PREVIEW_LENGTH - 1).trimEnd()}…` : line;
};
