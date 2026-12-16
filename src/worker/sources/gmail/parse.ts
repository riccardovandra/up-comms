/** Gmail API messages to the app's shapes. Pure functions, so the tests need no server. */
import type {
  CommsConversation,
  CommsMessage,
  CommsRecipients,
  CommsReplyTargets,
} from "../../../shared/comms.ts";
import { base64UrlDecode } from "../../crypto.ts";
import { htmlToText } from "./htmlText.ts";

export interface GmailHeader {
  readonly name: string;
  readonly value: string;
}

export interface GmailPart {
  readonly mimeType?: string;
  readonly filename?: string;
  readonly headers?: ReadonlyArray<GmailHeader>;
  readonly body?: { readonly data?: string; readonly attachmentId?: string; readonly size?: number };
  readonly parts?: ReadonlyArray<GmailPart>;
}

export interface GmailMessage {
  readonly id: string;
  readonly threadId: string;
  readonly labelIds?: ReadonlyArray<string>;
  /** Milliseconds since 1970, as a string. */
  readonly internalDate?: string;
  /** The first words, with HTML entities. */
  readonly snippet?: string;
  readonly payload?: GmailPart;
}

export interface GmailThread {
  readonly id: string;
  readonly messages?: ReadonlyArray<GmailMessage>;
}

export interface MailAddress {
  readonly name: string;
  readonly email: string;
}

/** A message can be megabytes of HTML; past these the text is cut and the HTML left out. */
const MAX_TEXT = 200_000;
const MAX_HTML = 1_500_000;
const MAX_PART_DEPTH = 30;

const ENCODED_WORD = /=\?([^?\s]+)\?([bBqQ])\?([^?\s]*)\?=/g;

/** RFC 2047 words. Gmail mostly decodes headers already; this covers what it leaves. */
export function decodeEncodedWords(value: string): string {
  if (!value.includes("=?")) return value;
  return value
    .replace(/(\?=)\s+(?==\?)/g, "$1")
    .replace(ENCODED_WORD, (match, charset: string, encoding: string, data: string) => {
      try {
        const bytes =
          encoding.toLowerCase() === "b"
            ? base64UrlDecode(data)
            : Uint8Array.from(
                data
                  .replaceAll("_", " ")
                  .replace(/=([0-9a-fA-F]{2})/g, (_hex, code: string) =>
                    String.fromCharCode(Number.parseInt(code, 16)),
                  ),
                (char) => char.charCodeAt(0),
              );
        return new TextDecoder(charset.split("*")[0]).decode(bytes);
      } catch {
        return match;
      }
    });
}

export const headerOf = (part: GmailPart | undefined, name: string): string | undefined =>
  part?.headers?.find((header) => header.name.toLowerCase() === name.toLowerCase())?.value;

/** `Pinto, Ana` reads as `Ana Pinto`, as mail clients show it. */
const readableName = (name: string): string => {
  const reversed = /^([^,\s]+),\s*([^,]+)$/.exec(name);
  return reversed ? `${reversed[2]} ${reversed[1]}` : name;
};

function parseAddress(part: string): MailAddress | null {
  const trimmed = part.trim();
  const angled = /^(.*?)<([^<>]+)>\s*$/s.exec(trimmed);
  const email = (angled ? angled[2]! : trimmed).trim();
  // Also drops group syntax such as `undisclosed-recipients:;`.
  if (!/^[^\s@<>,;:"()[\]\\]+@[^\s@<>,;:"()[\]\\]+$/.test(email)) return null;
  const name = decodeEncodedWords(
    (angled?.[1] ?? "")
      .trim()
      .replace(/^"(.*)"$/s, "$1")
      .replace(/\\(.)/g, "$1")
      .trim(),
  ).trim();
  return { name: name ? readableName(name) : email, email };
}

/** Splits a header on the commas between addresses, not those inside quotes. */
export function parseAddresses(header: string | undefined): Array<MailAddress> {
  if (!header) return [];
  const parts: Array<string> = [];
  let start = 0;
  let quoted = false;
  let angled = false;
  for (let at = 0; at < header.length; at++) {
    const char = header[at];
    if (quoted && char === "\\") at++;
    else if (char === '"') quoted = !quoted;
    else if (quoted) continue;
    else if (char === "<") angled = true;
    else if (char === ">") angled = false;
    else if (char === "," && !angled) {
      parts.push(header.slice(start, at));
      start = at + 1;
    }
  }
  parts.push(header.slice(start));
  return parts.flatMap((part) => parseAddress(part) ?? []);
}

const ESC = 0x1b;

/**
 * Gmail hands text parts over as UTF-8 whatever their header says, so UTF-8 is
 * tried first and the declared charset only when the bytes are not UTF-8.
 */
export function decodeBody(data: string, contentType: string | undefined): string {
  let bytes: Uint8Array;
  try {
    bytes = base64UrlDecode(data);
  } catch {
    return "";
  }
  const charset = /charset\s*=\s*"?([^\s";]+)/i.exec(contentType ?? "")?.[1]?.toLowerCase();
  // ISO-2022-JP is all ASCII bytes, so it would pass as UTF-8.
  const escaped = charset?.startsWith("iso-2022-") && bytes.includes(ESC);
  if (!escaped) {
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      // Not UTF-8: the declared charset decides.
    }
  }
  try {
    return new TextDecoder(charset && charset !== "utf-8" ? charset : "windows-1252").decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

interface Body {
  readonly text: string | null;
  readonly html: string | null;
  readonly attachments: ReadonlyArray<string>;
}

const EMPTY_BODY: Body = { text: null, html: null, attachments: [] };

const escapeHtml = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

function readPart(part: GmailPart, depth = 0): Body {
  if (depth > MAX_PART_DEPTH) return EMPTY_BODY;
  const type = (part.mimeType ?? "").toLowerCase();
  const disposition = headerOf(part, "Content-Disposition") ?? "";
  if (part.filename) {
    // Images placed in the text by Content-ID are part of the HTML, not attachments.
    const inlineImage =
      type.startsWith("image/") && (/^inline/i.test(disposition) || headerOf(part, "Content-ID"));
    return inlineImage && !/^attachment/i.test(disposition)
      ? EMPTY_BODY
      : { ...EMPTY_BODY, attachments: [decodeEncodedWords(part.filename)] };
  }
  if (type.startsWith("multipart/")) {
    const children = (part.parts ?? []).map((child) => readPart(child, depth + 1));
    const attachments = children.flatMap((child) => child.attachments);
    if (type === "multipart/alternative") {
      return {
        text: children.find((child) => child.text !== null)?.text ?? null,
        html: children.findLast((child) => child.html !== null)?.html ?? null,
        attachments,
      };
    }
    const bodies = children.filter((child) => child.text !== null || child.html !== null);
    if (bodies.length === 0) return { ...EMPTY_BODY, attachments };
    return {
      text: bodies.map((body) => body.text ?? htmlToText(body.html!)).join("\n\n"),
      html: bodies.some((body) => body.html !== null)
        ? bodies
            .map((body) => body.html ?? `<pre style="white-space:pre-wrap">${escapeHtml(body.text!)}</pre>`)
            .join("")
        : null,
      attachments,
    };
  }
  if (type !== "text/plain" && type !== "text/html") return EMPTY_BODY;
  const data = part.body?.data ? decodeBody(part.body.data, headerOf(part, "Content-Type")) : "";
  return type === "text/html"
    ? { ...EMPTY_BODY, html: data }
    : { ...EMPTY_BODY, text: data.replaceAll("\r\n", "\n") };
}

export function messageBody(payload: GmailPart | undefined): {
  readonly text: string;
  readonly html: string | null;
  readonly attachments: ReadonlyArray<string>;
} {
  const body = payload ? readPart(payload) : EMPTY_BODY;
  // Some senders put a placeholder in the plain part; the HTML then says more.
  const text = body.text?.trim() || (body.html ? htmlToText(body.html) : "");
  return {
    text: text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}\n\n[message shortened]` : text,
    html: body.html && body.html.trim() && body.html.length <= MAX_HTML ? body.html : null,
    attachments: body.attachments,
  };
}

const sameEmail = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const isoTime = (message: GmailMessage): string => {
  const time = Number(message.internalDate);
  return Number.isFinite(time) && time > 0 ? new Date(time).toISOString() : "";
};

const hasLabel = (message: GmailMessage, label: string) => message.labelIds?.includes(label) ?? false;

/** What Gmail shows in a thread: no unsent drafts, and nothing thrown away. */
export const visibleMessages = (thread: GmailThread): ReadonlyArray<GmailMessage> =>
  (thread.messages ?? []).filter(
    (message) => !hasLabel(message, "DRAFT") && !hasLabel(message, "TRASH"),
  );

const subjectOf = (message: GmailMessage): string =>
  decodeEncodedWords(headerOf(message.payload, "Subject") ?? "")
    .replace(/\s+/g, " ")
    .trim();

const names = (addresses: ReadonlyArray<MailAddress>) =>
  addresses.map((address) => address.name).join(", ");

/** One row for a thread, or null when nothing in it is visible. */
export function toConversation(thread: GmailThread, account: string): CommsConversation | null {
  const messages = visibleMessages(thread);
  const latest = messages.at(-1);
  if (!latest) return null;
  const from = (message: GmailMessage) => parseAddresses(headerOf(message.payload, "From"))[0];
  // Named by who you talk to, so a thread you answered last keeps its name.
  const other = messages.findLast((message) => {
    const sender = from(message);
    return sender && !sameEmail(sender.email, account);
  });
  const sentTo = names(parseAddresses(headerOf(latest.payload, "To")));
  return {
    id: thread.id,
    name: other ? from(other)!.name : sentTo ? `To: ${sentTo}` : "Unknown sender",
    kind: "mail-thread",
    unreadCount: messages.filter((message) => hasLabel(message, "UNREAD")).length,
    lastActivity: isoTime(latest) || null,
    preview: subjectOf(latest) || null,
  };
}

export const threadPermalink = (account: string, threadId: string) =>
  `https://mail.google.com/mail/?authuser=${encodeURIComponent(account)}#all/${encodeURIComponent(threadId)}`;

export function toMessage(message: GmailMessage, account: string): CommsMessage {
  const { text, html, attachments } = messageBody(message.payload);
  const sender = parseAddresses(headerOf(message.payload, "From"))[0];
  const to = names([
    ...parseAddresses(headerOf(message.payload, "To")),
    ...parseAddresses(headerOf(message.payload, "Cc")),
  ]);
  const subject = subjectOf(message);
  return {
    id: message.id,
    author: sender?.name ?? "Unknown sender",
    text: [text, ...attachments.map((name) => `[attachment: ${name.replace(/[\]\r\n]/g, " ")}]`)]
      .filter(Boolean)
      .join("\n\n"),
    time: isoTime(message),
    permalink: threadPermalink(account, message.threadId),
    ...(subject ? { subject } : {}),
    ...(to ? { to } : {}),
    ...(html ? { html } : {}),
  };
}

export interface MailReply {
  readonly to: ReadonlyArray<MailAddress>;
  readonly cc: ReadonlyArray<MailAddress>;
  readonly subject: string;
  readonly inReplyTo: string | null;
  readonly references: ReadonlyArray<string>;
}

const messageIds = (value: string | undefined): Array<string> => value?.match(/<[^<>\s]+>/g) ?? [];

const withoutRepeats = (addresses: ReadonlyArray<MailAddress>) =>
  addresses.filter(
    (address, at) => addresses.findIndex((other) => sameEmail(other.email, address.email)) === at,
  );

/**
 * Who a reply goes to: the Reply-To or sender of the message it answers (the
 * latest, unless `messageId` names another), or its recipients when the account
 * sent it. Reply all adds everyone else on that message as Cc. Null when there
 * is no one to answer, or the message is gone.
 */
export function replyTo(
  thread: GmailThread,
  account: string,
  all: boolean,
  messageId?: string,
): MailReply | null {
  const messages = visibleMessages(thread);
  const latest = messageId
    ? messages.find((message) => message.id === messageId)
    : messages.at(-1);
  const sender = parseAddresses(headerOf(latest?.payload, "From"))[0];
  if (!latest || !sender) return null;
  const isMe = (address: MailAddress) => sameEmail(address.email, account);
  const header = (name: string) => parseAddresses(headerOf(latest.payload, name));
  const sentTo = header("To");
  const fromMe = isMe(sender);
  const answered = header("Reply-To");
  const others = sentTo.filter((address) => !isMe(address));
  const to = withoutRepeats(
    fromMe ? (others.length > 0 ? others : [sender]) : answered.length > 0 ? answered : [sender],
  );
  const cc = all
    ? withoutRepeats([...sentTo, ...header("Cc")]).filter(
        (address) => !isMe(address) && !to.some((taken) => sameEmail(taken.email, address.email)),
      )
    : [];
  const subject = subjectOf(latest);
  const inReplyTo = messageIds(headerOf(latest.payload, "Message-ID"))[0] ?? null;
  const earlier = messageIds(headerOf(latest.payload, "References"));
  const before =
    earlier.length > 0 ? earlier : messageIds(headerOf(latest.payload, "In-Reply-To")).slice(0, 1);
  return {
    to,
    cc,
    subject: /^re:/i.test(subject) ? subject : `Re: ${subject}`.trim(),
    inReplyTo,
    references: [...before, ...(inReplyTo ? [inReplyTo] : [])],
  };
}

const shownAddress = ({ name, email }: MailAddress) =>
  sameEmail(name, email) ? email : `${name} <${email}>`;

/** The people `replyTo` gives, for the user to see before sending. */
export function replyTargets(thread: GmailThread, account: string): CommsReplyTargets | null {
  const latest = visibleMessages(thread).at(-1);
  const recipients = (all: boolean): CommsRecipients | null => {
    const reply = latest ? replyTo(thread, account, all, latest.id) : null;
    return reply && { to: reply.to.map(shownAddress), cc: reply.cc.map(shownAddress) };
  };
  const [reply, replyAll] = [recipients(false), recipients(true)];
  return latest && reply && replyAll ? { messageId: latest.id, reply, replyAll } : null;
}
