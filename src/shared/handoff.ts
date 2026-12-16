import { COMMS_KIND_LABELS, type CommsMessage, type CommsSourceKind } from "./comms.ts";

import { plainCommsText } from "./commsText.ts";
import {
  isEmbedPermalink,
  MAX_EMBED_ID,
  MAX_EMBED_MESSAGE_TEXT,
  MAX_EMBED_MESSAGES,
  MAX_EMBED_NAME,
  MAX_EMBED_RECIPIENTS,
  MAX_EMBED_TEXT,
  MAX_EMBED_TIME,
  type EmbedSendTarget,
  type EmbedSendToAgentMessage,
} from "./embed.ts";
import { splitQuotedMail } from "./mailText.ts";

export interface CommsHandoff {
  readonly sourceKind: CommsSourceKind;
  readonly sourceName: string;
  readonly conversationName: string;
  readonly inThread: boolean;
  readonly messages: ReadonlyArray<CommsMessage>;
  /** The thread has messages before these that the app has not loaded. */
  readonly earlierNotLoaded?: boolean;
  /** Defaults to the viewer's own time zone, as the panel shows times. */
  readonly timeZone?: string;
}

const handoffTime = (iso: string, timeZone: string | undefined): string => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      ...(timeZone ? { timeZone } : {}),
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      timeZoneName: "short",
    })
      .formatToParts(date)
      .map((part) => [part.type, part.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute} ${parts.timeZoneName}`;
};

const baseSubject = (subject: string) => subject.replace(/^(?:\s*(?:re|fwd?|aw|sv):\s*)+/i, "");

/**
 * A Markdown quote an agent can read: where it came from, then each message with
 * author and time. Mail names its subject once (again only when it changes),
 * lists recipients, and leaves out the quoted history every reply repeats.
 */
export function formatCommsHandoff(handoff: CommsHandoff, note: string | null = null): string {
  const label = COMMS_KIND_LABELS[handoff.sourceKind];
  const source = handoff.sourceName.startsWith(label)
    ? handoff.sourceName
    : `${label} · ${handoff.sourceName}`;
  const where = `${handoff.inThread ? "Thread in " : ""}${handoff.conversationName}`;
  const lines = [`**${source} · ${where}**`];
  if (note) lines.push(note);
  let subject = handoff.sourceKind === "gmail" ? baseSubject(handoff.conversationName) : "";
  for (const message of handoff.messages) {
    lines.push("", `**${message.author}** · ${handoffTime(message.time, handoff.timeZone)}`);
    if (message.to) lines.push(`To: ${message.to}`);
    if (message.subject && baseSubject(message.subject) !== subject) {
      subject = baseSubject(message.subject);
      lines.push(`Subject: ${message.subject}`);
    }
    const text =
      handoff.sourceKind === "gmail"
        ? splitQuotedMail(message.text).body.replace(/\n{3,}/g, "\n\n")
        : plainCommsText(message.text);
    lines.push(...text.split("\n"));
  }
  return lines.map((line) => (line ? `> ${line}` : ">")).join("\n");
}

/** Room for the heading and the note, which the messages must leave. */
const HEADING_ROOM = 2_000;

/**
 * The newest messages that fit in one hand-off, and what to tell the user and
 * the agent when that is not all of them. Null when nothing is missing.
 */
export function fitHandoff(handoff: CommsHandoff): {
  readonly messages: ReadonlyArray<CommsMessage>;
  readonly note: string | null;
} {
  const { messages, earlierNotLoaded } = handoff;
  let room = MAX_EMBED_TEXT - HEADING_ROOM;
  let kept = 0;
  let shortened = false;
  for (const message of messages.slice(-MAX_EMBED_MESSAGES).reverse()) {
    // Each with a heading of its own, so a little more than it takes in the end.
    room -= formatCommsHandoff({ ...handoff, messages: [message] }).length + 4;
    if (room < 0 && kept > 0) break;
    shortened = room < 0;
    kept += 1;
  }
  const dropped = messages.length - kept;
  const notes = [
    dropped > 0
      ? `${dropped === 1 ? "The earliest message was" : `The ${dropped} earliest messages were`} left out: the thread is too long to hand over at once.`
      : null,
    earlierNotLoaded ? "Messages before these were left out: they are not loaded yet." : null,
    shortened ? "The end of this message was left out: it is too long to hand over whole." : null,
  ].filter((note) => note !== null);
  return { messages: kept > 0 ? messages.slice(-kept) : [], note: notes.join(" ") || null };
}

/** What `send-to-agent` carries, from the app's own shapes, inside the protocol's bounds. */
export function sendToAgentMessage(
  input: CommsHandoff & {
    readonly requestId: string;
    readonly target: EmbedSendTarget;
    readonly permalink?: string | null;
  },
): EmbedSendToAgentMessage {
  const { messages, note } = fitHandoff(input);
  const permalink = input.permalink ?? (messages.length === 1 ? messages[0]!.permalink : null);
  return {
    type: "up-comms:send-to-agent",
    requestId: input.requestId,
    target: input.target,
    sourceName: clip(input.sourceName, MAX_EMBED_NAME) || COMMS_KIND_LABELS[input.sourceKind],
    sourceKind: input.sourceKind,
    conversationName: clip(input.conversationName, MAX_EMBED_NAME) || "(no subject)",
    inThread: input.inThread,
    permalink: isEmbedPermalink(permalink) ? permalink : null,
    messages: messages.map((message) => ({
      id: message.id.slice(0, MAX_EMBED_ID),
      ...(message.threadId ? { threadId: message.threadId.slice(0, MAX_EMBED_ID) } : {}),
      author: clip(message.author, MAX_EMBED_NAME) || "Unknown sender",
      text: clip(message.text, MAX_EMBED_MESSAGE_TEXT),
      time: message.time.slice(0, MAX_EMBED_TIME),
      ...(message.replyCount !== undefined ? { replyCount: message.replyCount } : {}),
      ...(isEmbedPermalink(message.permalink) ? { permalink: message.permalink } : {}),
      ...(message.subject ? { subject: clip(message.subject, MAX_EMBED_NAME) } : {}),
      ...(message.to ? { to: clip(message.to, MAX_EMBED_RECIPIENTS) } : {}),
    })),
    text: clip(formatCommsHandoff({ ...input, messages }, note), MAX_EMBED_TEXT),
  };
}

const clip = (text: string, max: number) =>
  text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
