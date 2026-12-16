/** From Slack's messages to the inbox's, with names and links. */
import type { CommsMessage } from "../../../shared/comms.ts";
import { resolveNames, type Names } from "./names.ts";
import { idsIn, messageText, rawText, type SlackMessage } from "./text.ts";
import type { Workspace } from "./workspace.ts";

/** Slack's own message ids are times: `1796374683.685249` is in seconds. */
export const tsToIso = (ts: string | undefined | null): string | null => {
  const seconds = Number(ts);
  return seconds > 0 ? new Date(seconds * 1_000).toISOString() : null;
};

/** Timestamps have the same number of digits, but a missing one is `0000000000.000000` or empty. */
export const isAfter = (a: string | undefined | null, b: string | undefined | null) =>
  Number(a ?? 0) > Number(b ?? 0);

const appName = (message: SlackMessage) => message.username || message.bot_profile?.name;

function authorOf(message: SlackMessage, names: Names): string {
  const person = names.get(message.user ?? "");
  const app = appName(message) || names.get(message.bot_id ?? "");
  const isApp = message.subtype === "bot_message" || message.bot_id !== undefined;
  return (isApp ? app || person : person || app) || "Unknown";
}

function permalink(teamUrl: string, channel: string, message: SlackMessage): string {
  const base = `${teamUrl.replace(/\/+$/, "")}/archives/${channel}/p${message.ts.replace(".", "")}`;
  return message.thread_ts && message.thread_ts !== message.ts
    ? `${base}?thread_ts=${message.thread_ts}&cid=${channel}`
    : base;
}

const idsOf = (message: SlackMessage) => [
  message.user ?? "",
  // Messages of some apps and workflows carry only an id.
  appName(message) ? "" : (message.bot_id ?? ""),
  ...idsIn(rawText(message)),
];

/** The names these messages need, the newest messages' first. */
export const messageNames = (
  workspace: Workspace,
  messages: ReadonlyArray<SlackMessage>,
  signal: AbortSignal,
) => resolveNames(workspace, messages.flatMap(idsOf), signal);

export function toMessage(
  workspace: Workspace,
  channel: string,
  message: SlackMessage,
  names: Names,
): CommsMessage {
  return {
    id: message.ts,
    ...(message.thread_ts ? { threadId: message.thread_ts } : {}),
    author: authorOf(message, names),
    text: messageText(message, names),
    time: tsToIso(message.ts) ?? "",
    ...(message.reply_count ? { replyCount: message.reply_count } : {}),
    permalink: message.permalink ?? permalink(workspace.identity.teamUrl, channel, message),
  };
}
