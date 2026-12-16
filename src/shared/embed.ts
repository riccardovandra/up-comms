/**
 * UP COMMS EMBED PROTOCOL, version 1.
 *
 * Another app (T3 Code's Comms tab) shows UP Comms in an iframe and the two talk
 * over `window.postMessage`. This file is the whole contract: the host side can
 * be built from it alone. Every message is a plain object whose `type` starts
 * with `up-comms:`.
 *
 * ## Who may frame the app
 *
 * The Worker's `FRAME_ANCESTORS` var lists the allowed origins. It becomes the
 * CSP `frame-ancestors` header, so a browser refuses any other parent, and the
 * frame checks the origin of every message against the same list. A host must
 * check both of these on every message it receives:
 *
 *   event.source === iframe.contentWindow
 *   event.origin === new URL(upCommsUrl).origin
 *
 * and must post with that origin as the target, never "*".
 *
 * The iframe needs at least:
 *   sandbox="allow-scripts allow-same-origin allow-forms allow-popups
 *            allow-popups-to-escape-sandbox"
 * Popups are how Google sign-in and links in mail open, because Google refuses
 * to show its sign-in page in a frame.
 *
 * ## Handshake
 *
 * 1. The host sends `hello` on every iframe `load` event. Nothing the frame
 *    sends goes out before it, and replies go only to the origin that said it.
 * 2. The frame answers with `location`, and sends it again on each route change.
 * 3. The host sends `theme` after `hello` and whenever its theme changes.
 *
 * ## Parent -> frame
 *
 * `up-comms:hello`
 *     features         string[]  What the host can do. Unknown names are ignored.
 *                                "send-to-agent": it accepts that message. Without
 *                                it the app shows no hand-off buttons.
 *     protocolVersion  number?   The version the host speaks. Absent means 1.
 * `up-comms:navigate`
 *     path             string    An app path, as `location` reports it. Send back
 *                                a saved path to restore where the user was.
 * `up-comms:theme`
 *     appearance       "light" | "dark"
 *     colors           object?   T3 Code colour role -> CSS colour literal, such as
 *                                { canvas: "#0a0a0a" }. Roles used: canvas, text,
 *                                mutedForeground, accentSurface, border, input,
 *                                surface, surfaceOverlay, focus, messageAction,
 *                                messageActionForeground, updateForeground,
 *                                updateSurface, errorForeground. Others are ignored.
 *                                Absent or null: the app's own palette.
 * `up-comms:sent-to-agent`
 *     requestId        string    The `requestId` of the send-to-agent it answers.
 *     error            string | null   Null when it worked, else text for the user.
 *
 * ## Frame -> parent
 *
 * `up-comms:location`
 *     path             string         The route shown now.
 *     sourceId         string | null  The open conversation's source, or the one
 *                                     account the list is limited to.
 *     conversationId   string | null  The open conversation.
 *     protocolVersion  number         The version this app speaks.
 * `up-comms:send-to-agent`  (only to a host whose hello lists "send-to-agent")
 *     requestId        string         Answer it with `sent-to-agent`, always.
 *     target           "composer" | "new-thread"
 *                                     Add to the open conversation's composer, below
 *                                     what is there, or draft a new thread. Neither
 *                                     sends: the user reviews first.
 *     sourceName       string         The account: a mail address or workspace name.
 *     sourceKind       "gmail" | "slack" | "whatsapp" | "telegram" | "signal"
 *     conversationName string         Channel or person; the subject for mail.
 *     inThread         boolean        The messages are from a thread inside it.
 *     permalink        string | null  https link to the source, when known.
 *     messages         object[]       1 to 200, oldest first, each:
 *                                       id, author, text, time (ISO)   required
 *                                       threadId, replyCount, permalink,
 *                                       subject, to                    optional
 *     text             string         The same messages as a ready-made Markdown
 *                                     quote. Append this; `messages` is for hosts
 *                                     that want to show them differently.
 *
 * ## Rules
 *
 * - Parse with `parseFrameMessage` (host) and `parseParentMessage` (frame). They
 *   return null for anything malformed or over a bound below, and drop unknown
 *   fields, so an older peer ignores what a newer one adds.
 * - Wire values never change: the two apps ship separately. Type strings, field
 *   names, feature names and targets are pinned by `embedWire.test.ts`. New
 *   optional fields and new message types are allowed; anything else needs a new
 *   protocol version.
 */
import type { CommsMessage, CommsSourceKind } from "./comms.ts";

export const EMBED_PROTOCOL_VERSION = 1;

export const MAX_EMBED_PATH = 2_000;
export const MAX_EMBED_REQUEST_ID = 100;
export const MAX_EMBED_ERROR = 1_000;
export const MAX_EMBED_NAME = 500;
export const MAX_EMBED_RECIPIENTS = 4_000;
export const MAX_EMBED_SOURCE_ID = 400;
export const MAX_EMBED_ID = 256;
export const MAX_EMBED_TIME = 40;
export const MAX_EMBED_PERMALINK = 2_000;
export const MAX_EMBED_MESSAGES = 200;
export const MAX_EMBED_MESSAGE_TEXT = 40_000;
/** The ready-made quote. */
export const MAX_EMBED_TEXT = 200_000;
const MAX_EMBED_FEATURES = 50;
const MAX_EMBED_COLORS = 200;

export const EMBED_FEATURES = ["send-to-agent"] as const;
export type EmbedFeature = (typeof EMBED_FEATURES)[number];

export const EMBED_SEND_TARGETS = ["composer", "new-thread"] as const;
export type EmbedSendTarget = (typeof EMBED_SEND_TARGETS)[number];

/** Repeated here, not imported, so this file stands alone. `embed.test.ts` keeps them equal. */
const EMBED_SOURCE_KINDS: ReadonlyArray<CommsSourceKind> = [
  "gmail",
  "slack",
  "whatsapp",
  "telegram",
  "signal",
];

export interface EmbedHelloMessage {
  readonly type: "up-comms:hello";
  readonly features: ReadonlyArray<EmbedFeature>;
  readonly protocolVersion?: number;
}

export interface EmbedNavigateMessage {
  readonly type: "up-comms:navigate";
  readonly path: string;
}

/** Colour role -> CSS colour literal. */
export type EmbedThemeColors = Readonly<Record<string, string>>;

export interface EmbedThemeMessage {
  readonly type: "up-comms:theme";
  readonly appearance: "light" | "dark";
  readonly colors: EmbedThemeColors | null;
}

export interface EmbedSentToAgentMessage {
  readonly type: "up-comms:sent-to-agent";
  readonly requestId: string;
  readonly error: string | null;
}

export type EmbedParentMessage =
  | EmbedHelloMessage
  | EmbedNavigateMessage
  | EmbedThemeMessage
  | EmbedSentToAgentMessage;

export interface EmbedLocationMessage {
  readonly type: "up-comms:location";
  readonly path: string;
  readonly sourceId: string | null;
  readonly conversationId: string | null;
  readonly protocolVersion: number;
}

/** A CommsMessage without its HTML, which never leaves the app. */
export type EmbedMessage = Omit<CommsMessage, "html">;

export interface EmbedSendToAgentMessage {
  readonly type: "up-comms:send-to-agent";
  readonly requestId: string;
  readonly target: EmbedSendTarget;
  readonly sourceName: string;
  readonly sourceKind: CommsSourceKind;
  readonly conversationName: string;
  readonly inThread: boolean;
  readonly permalink: string | null;
  readonly messages: ReadonlyArray<EmbedMessage>;
  readonly text: string;
}

export type EmbedFrameMessage = EmbedLocationMessage | EmbedSendToAgentMessage;

type Fields = Readonly<Record<string, unknown>>;

const isObject = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= max;
const isVersion = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) > 0;
const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;

/** A path inside the app: not another origin (`//host`, `/\host`), no control characters. */
export const isEmbedPath = (value: unknown): value is string =>
  isText(value, MAX_EMBED_PATH) && /^\/(?![/\\])[^\\\u0000-\u001f\u007f]*$/.test(value);

/** Permalinks become links the user opens, so only https passes. */
export const isEmbedPermalink = (value: unknown): value is string =>
  isText(value, MAX_EMBED_PERMALINK) && /^https:\/\/[^\s"'<>\\]+$/i.test(value);

/** True when a host's hello states a protocol this app does not know yet. */
export const isNewerEmbedHost = (hello: { readonly protocolVersion?: number }): boolean =>
  (hello.protocolVersion ?? 1) > EMBED_PROTOCOL_VERSION;

// Colours become CSS custom properties, which accept any token stream, so only
// literal colours pass: no url(), var() or anything that could close the rule.
const COLOR =
  /^(?:#[0-9a-f]{3,8}|(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\([0-9a-z.,%/\s+-]{1,80}\))$/i;
const COLOR_ROLE = /^[a-z][a-zA-Z]{0,59}$/;

function parseColors(value: unknown): EmbedThemeColors | null {
  if (!isObject(value)) return null;
  const colors: Record<string, string> = {};
  for (const [role, color] of Object.entries(value).slice(0, MAX_EMBED_COLORS)) {
    if (COLOR_ROLE.test(role) && typeof color === "string" && COLOR.test(color.trim())) {
      colors[role] = color.trim();
    }
  }
  return colors;
}

/**
 * The host's message when it is well formed, else null. The caller checks the
 * origin and source; this guards the shape, since the host is a different app
 * that may be older or newer than this one.
 */
export function parseParentMessage(data: unknown): EmbedParentMessage | null {
  if (!isObject(data)) return null;
  switch (data.type) {
    case "up-comms:hello": {
      const listed: ReadonlyArray<unknown> = Array.isArray(data.features)
        ? data.features.slice(0, MAX_EMBED_FEATURES)
        : [];
      return {
        type: data.type,
        features: EMBED_FEATURES.filter((feature) => listed.includes(feature)),
        ...(isVersion(data.protocolVersion) ? { protocolVersion: data.protocolVersion } : {}),
      };
    }
    case "up-comms:navigate":
      return isEmbedPath(data.path) ? { type: data.type, path: data.path } : null;
    case "up-comms:theme":
      return data.appearance === "light" || data.appearance === "dark"
        ? { type: data.type, appearance: data.appearance, colors: parseColors(data.colors) }
        : null;
    case "up-comms:sent-to-agent":
      return isText(data.requestId, MAX_EMBED_REQUEST_ID) &&
        (data.error === null || isText(data.error, MAX_EMBED_ERROR))
        ? { type: data.type, requestId: data.requestId, error: data.error }
        : null;
    default:
      return null;
  }
}

function parseMessage(value: unknown): EmbedMessage | null {
  if (!isObject(value)) return null;
  const { id, author, text, time, threadId, replyCount, permalink, subject, to } = value;
  if (
    !isText(id, MAX_EMBED_ID) ||
    !isText(author, MAX_EMBED_NAME) ||
    typeof text !== "string" ||
    text.length > MAX_EMBED_MESSAGE_TEXT ||
    typeof time !== "string" ||
    time.length > MAX_EMBED_TIME
  ) {
    return null;
  }
  // A malformed optional field is dropped; the message itself still reads.
  return {
    id,
    author,
    text,
    time,
    ...(isText(threadId, MAX_EMBED_ID) ? { threadId } : {}),
    ...(isCount(replyCount) ? { replyCount } : {}),
    ...(isEmbedPermalink(permalink) ? { permalink } : {}),
    ...(isText(subject, MAX_EMBED_NAME) ? { subject } : {}),
    ...(isText(to, MAX_EMBED_RECIPIENTS) ? { to } : {}),
  };
}

/** The app's message when it is well formed, else null. For the host side. */
export function parseFrameMessage(data: unknown): EmbedFrameMessage | null {
  if (!isObject(data)) return null;
  switch (data.type) {
    case "up-comms:location":
      return isEmbedPath(data.path) &&
        (data.sourceId === null || isText(data.sourceId, MAX_EMBED_SOURCE_ID)) &&
        (data.conversationId === null || isText(data.conversationId, MAX_EMBED_ID)) &&
        isVersion(data.protocolVersion)
        ? {
            type: data.type,
            path: data.path,
            sourceId: data.sourceId,
            conversationId: data.conversationId,
            protocolVersion: data.protocolVersion,
          }
        : null;
    case "up-comms:send-to-agent": {
      const target = EMBED_SEND_TARGETS.find((known) => known === data.target);
      const sourceKind = EMBED_SOURCE_KINDS.find((known) => known === data.sourceKind);
      if (
        !target ||
        !sourceKind ||
        !isText(data.requestId, MAX_EMBED_REQUEST_ID) ||
        !isText(data.sourceName, MAX_EMBED_NAME) ||
        !isText(data.conversationName, MAX_EMBED_NAME) ||
        typeof data.inThread !== "boolean" ||
        (data.permalink !== null && !isEmbedPermalink(data.permalink)) ||
        !isText(data.text, MAX_EMBED_TEXT) ||
        !Array.isArray(data.messages) ||
        data.messages.length > MAX_EMBED_MESSAGES
      ) {
        return null;
      }
      const messages = data.messages.flatMap((message) => parseMessage(message) ?? []);
      if (messages.length === 0) return null;
      return {
        type: data.type,
        requestId: data.requestId,
        target,
        sourceName: data.sourceName,
        sourceKind,
        conversationName: data.conversationName,
        inThread: data.inThread,
        permalink: data.permalink,
        messages,
        text: data.text,
      };
    }
    default:
      return null;
  }
}

/** The page's copy of FRAME_ANCESTORS, for checking message origins. */
export const EMBED_ORIGINS_META = "up-comms-embed-origins";

const SOURCE = /^([a-z][a-z0-9+.-]*):\/\/(\*\.)?([a-z0-9.-]+)(?::(\d+|\*))?$/i;
const ORIGIN = /^([a-z][a-z0-9+.-]*):\/\/([a-z0-9.-]+)(?::(\d+))?$/i;
const DEFAULT_PORTS: Readonly<Record<string, string>> = { http: "80", https: "443" };

/** Splits the FRAME_ANCESTORS var into CSP host-sources, dropping anything that is not one. */
export function parseEmbedOrigins(value: string | undefined): ReadonlyArray<string> {
  return (value ?? "").split(/[\s,]+/).filter((source) => SOURCE.test(source));
}

export function frameAncestorsPolicy(sources: ReadonlyArray<string>): string {
  return `frame-ancestors ${sources.length > 0 ? sources.join(" ") : "'none'"}`;
}

/**
 * Matches an origin against CSP host-sources the way the browser does for
 * frame-ancestors. Parsed by hand because `URL#origin` is opaque for custom
 * schemes such as the desktop app's `t3code://app`.
 */
export function isAllowedEmbedOrigin(origin: string, sources: ReadonlyArray<string>): boolean {
  const parsed = ORIGIN.exec(origin);
  if (!parsed) return false;
  const scheme = parsed[1]!.toLowerCase();
  const hostname = parsed[2]!.toLowerCase();
  const port = parsed[3] ?? DEFAULT_PORTS[scheme];
  return sources.some((source) => {
    const match = SOURCE.exec(source);
    if (!match || match[1]!.toLowerCase() !== scheme) return false;
    const host = match[3]!.toLowerCase();
    if (match[2] ? !hostname.endsWith(`.${host}`) : hostname !== host) return false;
    return match[4] === "*" || (match[4] ?? DEFAULT_PORTS[scheme]) === port;
  });
}
