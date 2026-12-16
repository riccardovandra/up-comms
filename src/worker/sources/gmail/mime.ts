/** Builds the RFC 5322 message Gmail sends: plain text, any language, threaded. */
import { base64Encode, base64UrlEncode } from "../../crypto.ts";
import type { MailAddress, MailReply } from "./parse.ts";

const encoder = new TextEncoder();
/** An encoded word may be 75 characters, of which `=?UTF-8?B??=` takes 12. */
const WORD_BYTES = 45;
const BODY_LINE = 76;
/** Enough for threading; a long-running thread's header must not grow for ever. */
const MAX_REFERENCES = 30;
const MAX_PLAIN_HEADER = 400;

// No header value may hold a line break: it would start a header of its own.
const oneLine = (value: string) => value.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();

function encodedWords(value: string): string {
  const words: Array<string> = [];
  let current = "";
  let bytes = 0;
  for (const char of value) {
    const size = encoder.encode(char).length;
    if (bytes + size > WORD_BYTES) {
      words.push(current);
      current = "";
      bytes = 0;
    }
    current += char;
    bytes += size;
  }
  if (current) words.push(current);
  return words.map((word) => `=?UTF-8?B?${base64Encode(encoder.encode(word))}?=`).join("\r\n ");
}

export function encodeHeaderText(value: string): string {
  const text = oneLine(value);
  return /^[\x20-\x7e]*$/.test(text) && !text.includes("=?") && text.length <= MAX_PLAIN_HEADER
    ? text
    : encodedWords(text);
}

export function formatAddress(address: MailAddress): string {
  const email = oneLine(address.email).replace(/[\s<>,;"]/g, "");
  const name = oneLine(address.name);
  if (!name || name.toLowerCase() === email.toLowerCase()) return email;
  const shown = /^[A-Za-z0-9 !#$%&'*+/=?^_`{|}~-]+$/.test(name) && !name.includes("=?")
    ? name
    : /^[\x20-\x7e]+$/.test(name) && !name.includes("=?")
      ? `"${name.replace(/(["\\])/g, "\\$1")}"`
      : encodedWords(name);
  return `${shown} <${email}>`;
}

const addressList = (addresses: ReadonlyArray<MailAddress>) =>
  addresses.map(formatAddress).join(",\r\n ");

export function buildReply(from: string, reply: MailReply, text: string): string {
  // The first reference anchors the thread for other clients, so it stays.
  const references =
    reply.references.length > MAX_REFERENCES
      ? [reply.references[0]!, ...reply.references.slice(1 - MAX_REFERENCES)]
      : reply.references;
  const headers = [
    `From: ${formatAddress({ name: "", email: from })}`,
    `To: ${addressList(reply.to)}`,
    ...(reply.cc.length > 0 ? [`Cc: ${addressList(reply.cc)}`] : []),
    `Subject: ${encodeHeaderText(reply.subject)}`,
    ...(reply.inReplyTo ? [`In-Reply-To: ${oneLine(reply.inReplyTo)}`] : []),
    ...(references.length > 0 ? [`References: ${references.map(oneLine).join("\r\n ")}`] : []),
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
  ];
  const body = base64Encode(encoder.encode(`${text.replace(/\r\n?|\n/g, "\r\n")}\r\n`));
  const lines = body.match(new RegExp(`.{1,${BODY_LINE}}`, "g")) ?? [];
  return `${headers.join("\r\n")}\r\n\r\n${lines.join("\r\n")}\r\n`;
}

/** The message as the Gmail API takes it. */
export const rawMessage = (mime: string): string => base64UrlEncode(encoder.encode(mime));
