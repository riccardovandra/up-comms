/** The box's rooms as conversations, kept up to date from `/sync` answers. */
import type { CommsConversation } from "../../../shared/comms.ts";
import { isBridgedNetwork, type BridgedNetwork } from "../../../shared/bridge.ts";
import {
  bridgeUser,
  editedId,
  isVisible,
  MESSAGE_TYPES,
  readableText,
  type MatrixEvent,
} from "./events.ts";

export interface Room {
  readonly id: string;
  readonly network: BridgedNetwork;
  readonly kind: "dm" | "group";
  readonly name: string;
  readonly unread: number;
  readonly last: { readonly id: string; readonly time: number; readonly text: string | null } | null;
}

/** A value, never changed in place: several requests can work from the same one. */
export interface RoomList {
  /** Where the next `/sync` continues. */
  readonly since: string;
  readonly rooms: ReadonlyMap<string, Room>;
}

interface JoinedRoom {
  readonly state?: { readonly events?: ReadonlyArray<MatrixEvent> };
  readonly timeline?: { readonly events?: ReadonlyArray<MatrixEvent> };
  readonly ephemeral?: { readonly events?: ReadonlyArray<MatrixEvent> };
  readonly unread_notifications?: { readonly notification_count?: number };
}

export interface SyncAnswer {
  readonly next_batch: string;
  readonly rooms?: {
    readonly join?: Readonly<Record<string, JoinedRoom>>;
    readonly invite?: Readonly<
      Record<string, { readonly invite_state?: { readonly events?: ReadonlyArray<MatrixEvent> } }>
    >;
    readonly leave?: Readonly<Record<string, unknown>>;
  };
}

const ROOM_STATE = ["m.room.name", "m.bridge", "m.room.create"];
const TIMELINE = [...MESSAGE_TYPES, "m.room.redaction", "m.room.name", "m.bridge"];
const NONE = { types: [] };

/** Enough of each room for its row. A few messages, as the latest may be one that is not shown. */
export const LIST_FILTER = JSON.stringify({
  presence: NONE,
  account_data: NONE,
  room: {
    account_data: NONE,
    // Reading on the phone changes the unread count, and arrives as a receipt.
    ephemeral: { types: ["m.receipt"] },
    state: { types: ROOM_STATE, lazy_load_members: true },
    timeline: { types: TIMELINE, limit: 5 },
  },
});

/**
 * For the live connection, which only needs to know that a room changed and in
 * which network. `event_fields` has the box leave out what messages say.
 */
export const LIVE_FILTER = JSON.stringify({
  event_fields: ["type", "sender", "content.protocol.id"],
  presence: NONE,
  account_data: NONE,
  room: {
    account_data: NONE,
    ephemeral: { types: ["m.receipt"] },
    state: { types: ["m.bridge"] },
    timeline: { types: TIMELINE, limit: 1 },
  },
});

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const field = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>)[name] : undefined;

/** The network a bridge says this room belongs to. The word of its own bot only. */
export function bridgedNetwork(event: MatrixEvent, ownId: string): BridgedNetwork | null {
  if (event.type !== "m.bridge") return null;
  const network = field(event.content?.protocol, "id");
  const sender = bridgeUser(event.sender, ownId);
  return isBridgedNetwork(network) && sender?.bot && sender.network === network ? network : null;
}

function updateRoom(
  id: string,
  before: Room | null,
  change: JoinedRoom,
  ownId: string,
): Room | null {
  const timeline = change.timeline?.events ?? [];
  let network = before?.network ?? null;
  let kind = before?.kind ?? "group";
  let name = before?.name ?? "";
  let fallback = "";
  let last = before?.last ?? null;
  for (const event of [...(change.state?.events ?? []), ...timeline]) {
    if (event.type === "m.room.create" && event.content?.type === "m.space") return null;
    if (event.type === "m.room.name") name = text(event.content?.name) || name;
    const bridged = bridgedNetwork(event, ownId);
    if (bridged) {
      const type =
        event.content?.["com.beeper.room_type.v2"] || event.content?.["com.beeper.room_type"];
      if (type === "space") return null;
      network = bridged;
      kind = type === "dm" ? "dm" : "group";
      fallback = text(field(event.content?.channel, "displayname"));
    }
  }
  // The bridge bots' own rooms have no network.
  if (!network) return null;
  for (const event of timeline) {
    if (isVisible(event, ownId)) {
      last = {
        id: event.event_id!,
        time: event.origin_server_ts ?? 0,
        text: readableText(event),
      };
    } else if (last && editedId(event) === last.id) {
      last = { ...last, text: readableText(event) };
    } else if (
      last &&
      event.type === "m.room.redaction" &&
      (event.redacts ?? event.content?.redacts) === last.id
    ) {
      last = { ...last, text: null };
    }
  }
  return {
    id,
    network,
    kind,
    name: name || fallback || "Unnamed chat",
    unread: change.unread_notifications?.notification_count ?? before?.unread ?? 0,
    last,
  };
}

/** The list after one `/sync` answer. `before` is null for the first. */
export function applySync(before: RoomList | null, answer: SyncAnswer, ownId: string): RoomList {
  const rooms = new Map(before?.rooms);
  for (const [id, change] of Object.entries(answer.rooms?.join ?? {})) {
    const room = updateRoom(id, rooms.get(id) ?? null, change, ownId);
    if (room) rooms.set(id, room);
  }
  for (const id of Object.keys(answer.rooms?.leave ?? {})) rooms.delete(id);
  return { since: answer.next_batch, rooms };
}

/** Rooms a bridge on this box invited its user to. An invite from anyone else is left alone. */
export const bridgeInvites = (answer: SyncAnswer, ownId: string): ReadonlyArray<string> =>
  Object.entries(answer.rooms?.invite ?? {}).flatMap(([id, { invite_state }]) => {
    const invite = invite_state?.events?.find(
      (event) => event.type === "m.room.member" && event.state_key === ownId,
    );
    return invite && bridgeUser(invite.sender, ownId) ? [id] : [];
  });

/** Whether a receipt says that the box's own user read something, on the phone or here. */
const readByOwner = (event: MatrixEvent, ownId: string) =>
  event.type === "m.receipt" &&
  Object.values(event.content ?? {}).some((kinds) =>
    ["m.read", "m.read.private"].some((kind) => field(field(kinds, kind), ownId) !== undefined),
  );

/** Which networks one live `/sync` answer touches, and the network of each room so far. */
export function changedNetworks(
  before: ReadonlyMap<string, BridgedNetwork>,
  answer: SyncAnswer,
  ownId: string,
): {
  readonly networks: ReadonlyArray<BridgedNetwork>;
  readonly rooms: ReadonlyMap<string, BridgedNetwork>;
} {
  const rooms = new Map(before);
  const networks = new Set<BridgedNetwork>();
  for (const [id, change] of Object.entries(answer.rooms?.join ?? {})) {
    const timeline = change.timeline?.events ?? [];
    for (const event of [...(change.state?.events ?? []), ...timeline]) {
      const network = bridgedNetwork(event, ownId);
      if (network) rooms.set(id, network);
    }
    const network = rooms.get(id);
    const touched =
      timeline.length > 0 ||
      change.ephemeral?.events?.some((event) => readByOwner(event, ownId)) === true;
    if (network && touched) networks.add(network);
  }
  for (const id of Object.keys(answer.rooms?.leave ?? {})) {
    const network = rooms.get(id);
    if (network) networks.add(network);
    rooms.delete(id);
  }
  // Reading the list accepts a bridge's invite.
  for (const { invite_state } of Object.values(answer.rooms?.invite ?? {})) {
    for (const event of invite_state?.events ?? []) {
      const network = bridgeUser(event.sender, ownId)?.network;
      if (network && event.state_key === ownId) networks.add(network);
    }
  }
  return { networks: [...networks], rooms };
}

export const toConversation = (room: Room): CommsConversation => ({
  id: room.id,
  name: room.name,
  kind: room.kind,
  unreadCount: room.unread,
  lastActivity: room.last ? new Date(room.last.time).toISOString() : null,
  preview: room.last?.text ?? null,
});

/** One network's rooms, newest first. The id settles ties, so pages never overlap. */
export const roomsOf = (list: RoomList, network: BridgedNetwork): Array<Room> =>
  [...list.rooms.values()]
    .filter((room) => room.network === network)
    .sort((a, b) => (b.last?.time ?? 0) - (a.last?.time ?? 0) || (a.id < b.id ? -1 : 1));
