/** Matrix events as the bridges shape them, turned into lines people can read. */
import { COMMS_KIND_LABELS, type CommsMessage } from "../../../shared/comms.ts";
import { isBridgedNetwork, type BridgedNetwork } from "../../../shared/bridge.ts";

type Json = Readonly<Record<string, unknown>>;

export interface MatrixEvent {
  readonly type: string;
  readonly event_id?: string;
  readonly sender: string;
  readonly state_key?: string;
  readonly origin_server_ts?: number;
  readonly content?: Json;
  /** On a deletion, the event it deletes. */
  readonly redacts?: string;
  readonly unsigned?: {
    readonly redacted_because?: unknown;
    readonly "m.relations"?: { readonly "m.replace"?: MatrixEvent };
  };
}

export const MESSAGE_TYPES = ["m.room.message", "m.sticker"];
/** How a bridge says whether a message reached its network. */
export const SEND_STATUS = "com.beeper.message_send_status";

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const object = (value: unknown): Json => (isObject(value) ? value : {});
const string = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 ? value : null;

/** The network whose bridge bot or bridged person this is, on this box. Anyone else: null. */
export function bridgeUser(
  userId: string,
  ownId: string,
): { readonly network: BridgedNetwork; readonly bot: boolean } | null {
  const match = /^@(?<network>[a-z]+)(?:(?<bot>bot)|_[^:]+):(?<domain>.+)$/.exec(userId);
  const { network, bot, domain } = match?.groups ?? {};
  if (!isBridgedNetwork(network) || domain !== ownId.slice(ownId.indexOf(":") + 1)) return null;
  return { network, bot: bot !== undefined };
}

const relation = (event: MatrixEvent) => object(object(event.content)["m.relates_to"]);

/** The message this one changes, when it is an edit. */
export const editedId = (event: MatrixEvent): string | null =>
  relation(event).rel_type === "m.replace" ? string(relation(event).event_id) : null;

/** The message this one answers. In a thread, only a real answer counts, not the fallback. */
export function answeredId(event: MatrixEvent): string | null {
  const related = relation(event);
  if (related.is_falling_back === true) return null;
  return string(object(related["m.in_reply_to"]).event_id);
}

/** What the message says now: its latest edit, when it has one. */
export function currentContent(event: MatrixEvent): Json {
  const edit = event.unsigned?.["m.relations"]?.["m.replace"];
  const source = edit && edit.sender === event.sender ? edit : event;
  const content = object(source.content);
  const replacement = content["m.new_content"];
  return isObject(replacement) ? replacement : content;
}

const MEDIA: Readonly<Record<string, string>> = {
  "m.image": "photo",
  "m.video": "video",
  "m.audio": "audio",
  "m.file": "file",
};

/** A message's text, or a line such as `[photo] On the pier` for media. Null when there is nothing to show. */
export function readableText(event: MatrixEvent): string | null {
  const content = currentContent(event);
  const body = string(content.body)?.trim() || null;
  if (event.type === "m.sticker") return "[sticker]";
  const type = string(content.msgtype);
  if (!type) return null;
  if (type === "m.location") return body ? `[location] ${body}` : "[location]";
  const media = MEDIA[type];
  if (!media) return type === "m.emote" && body ? `* ${body}` : body;
  const info = object(content.info);
  const label =
    "org.matrix.msc3245.voice" in content
      ? "voice message"
      : info["fi.mau.gif"] === true
        ? "GIF"
        : media;
  const filename = string(content.filename);
  // With a file name of its own, the body is a caption. Without, it is the name.
  const caption = filename && filename !== body ? body : null;
  const name = type === "m.file" ? (filename ?? body) : null;
  return [`[${label}]`, name, caption].filter(Boolean).join(" ");
}

/** Not shown: deleted messages, edits (they change the original) and the bridge's own notices. */
export const isVisible = (event: MatrixEvent, ownId: string): boolean =>
  MESSAGE_TYPES.includes(event.type) &&
  event.event_id !== undefined &&
  !event.unsigned?.redacted_because &&
  editedId(event) === null &&
  !bridgeUser(event.sender, ownId)?.bot &&
  readableText(event) !== null;

export const INLINE_IMAGES = ["image/jpeg", "image/png", "image/gif", "image/webp"];
const MEDIA_URI = /^mxc:\/\/(?<server>[^/]+)\/(?<id>[A-Za-z0-9_-]{1,120})$/;

/** The picture in a message, when a browser can show it and it is on the box itself. */
export function pictureOf(
  event: MatrixEvent,
  ownId: string,
): { readonly mediaId: string; readonly width?: number; readonly height?: number } | null {
  const content = currentContent(event);
  const info = object(content.info);
  if (event.type !== "m.sticker" && content.msgtype !== "m.image") return null;
  if (!INLINE_IMAGES.includes(string(info.mimetype) ?? "")) return null;
  const { server, id } = MEDIA_URI.exec(string(content.url) ?? "")?.groups ?? {};
  if (!id || server !== ownId.slice(ownId.indexOf(":") + 1)) return null;
  const size = (value: unknown) =>
    typeof value === "number" && value > 0 && value < 100_000 ? Math.round(value) : null;
  const width = size(info.w);
  const height = size(info.h);
  return { mediaId: id, ...(width && height ? { width, height } : {}) };
}

export interface SendStatus {
  readonly eventId: string;
  readonly outcome: "delivered" | "failed" | "unsure" | "pending";
}

const OUTCOMES: Readonly<Record<string, SendStatus["outcome"]>> = {
  SUCCESS: "delivered",
  PENDING: "pending",
  FAIL_PERMANENT: "failed",
  // The bridge would let its user try again, which is not proof that nothing went out.
  FAIL_RETRIABLE: "unsure",
};

/** A bridge's report on one message we sent. Only the bridge's own bot can make one. */
export function sendStatusOf(event: MatrixEvent, ownId: string): SendStatus | null {
  if (event.type !== SEND_STATUS || !bridgeUser(event.sender, ownId)?.bot) return null;
  const eventId = string(relation(event).event_id);
  const outcome = OUTCOMES[string(object(event.content).status) ?? ""];
  return eventId && outcome ? { eventId, outcome } : null;
}

const QUOTE_LENGTH = 120;
const shorten = (text: string) => {
  const line = text.replace(/\s+/g, " ");
  return line.length > QUOTE_LENGTH ? `${line.slice(0, QUOTE_LENGTH - 1)}…` : line;
};

export interface MessageContext {
  readonly network: BridgedNetwork;
  readonly ownId: string;
  /** Display names by user id. */
  readonly names: ReadonlyMap<string, string>;
  /** The messages that others answer, as far as they are known. */
  readonly answered: ReadonlyMap<string, MatrixEvent>;
  readonly outcomes: ReadonlyMap<string, SendStatus["outcome"]>;
  readonly pictureUrl: (mediaId: string) => string;
}

export const authorOf = (
  userId: string,
  { ownId, names }: Pick<MessageContext, "ownId" | "names">,
): string => (userId === ownId ? "You" : (names.get(userId) ?? "Unknown"));

export function toMessage(event: MatrixEvent, context: MessageContext): CommsMessage {
  const { ownId, network } = context;
  const answered = context.answered.get(answeredId(event) ?? "");
  const quoted = answered && !answered.unsigned?.redacted_because ? readableText(answered) : null;
  const outcome = event.sender === ownId ? context.outcomes.get(event.event_id!) : undefined;
  const picture = pictureOf(event, ownId);
  return {
    id: event.event_id!,
    author: authorOf(event.sender, context),
    text: [
      quoted ? `↪ ${authorOf(answered!.sender, context)}: ${shorten(quoted)}` : null,
      readableText(event),
      outcome === "failed" ? `[Not delivered to ${COMMS_KIND_LABELS[network]}]` : null,
      outcome === "unsure" ? `[May not have reached ${COMMS_KIND_LABELS[network]}]` : null,
    ]
      .filter(Boolean)
      .join("\n"),
    time: new Date(event.origin_server_ts ?? 0).toISOString(),
    ...(picture
      ? {
          image: {
            url: context.pictureUrl(picture.mediaId),
            ...(picture.width && picture.height
              ? { width: picture.width, height: picture.height }
              : {}),
          },
        }
      : {}),
  };
}
