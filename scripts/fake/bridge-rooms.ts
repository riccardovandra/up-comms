#!/usr/bin/env bun
/**
 * Fills a LOCAL bridge box with invented chats, shaped the way the bridges shape
 * them, so the app can be worked on without linking a real phone. It acts
 * through the bridges' own registrations: their tokens follow from the box's
 * secrets, as in `bridge-box/bridge/start.sh`.
 *
 *   cd bridge-box && docker compose exec -T synapse cat /secrets/env \
 *     | bun ../scripts/fake/bridge-rooms.ts http://localhost:8821
 *
 * With `say <network> <chat> <text>` after the address it only adds one message
 * from the other side, for checking live updates. Each full run adds new rooms.
 * The chats are not known to the bridges, so a reply to one goes nowhere.
 */
import { createHash } from "node:crypto";
import { text as readText } from "node:stream/consumers";

const DOMAIN = "up-comms.internal";
const OWNER = `@owner:${DOMAIN}`;
const [base = "", action, ...rest] = process.argv.slice(2);
if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(base)) {
  console.error("Give the address of a local box, such as http://localhost:8821");
  process.exit(2);
}
const secrets = Object.fromEntries(
  (await readText(process.stdin))
    .split("\n")
    .filter((line) => line.includes("="))
    .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1).trim()]),
);

type Network = "whatsapp" | "telegram" | "signal";
const NAMES: Readonly<Record<Network, string>> = {
  whatsapp: "WhatsApp",
  telegram: "Telegram",
  signal: "Signal",
};
const derive = (purpose: string, network: Network) =>
  createHash("sha256")
    .update(`${purpose}:${secrets[`${network.toUpperCase()}_SECRET`]}`)
    .digest("hex");

type Json = Record<string, unknown>;

/** One call as a user of a bridge. `ts` back-dates an event, as a backfill does. */
async function as<T = Json>(
  network: Network,
  user: string,
  method: string,
  path: string,
  body?: Json | Uint8Array,
  ts?: number,
): Promise<T> {
  const url = new URL(`${base}/_matrix/${path}`);
  url.searchParams.set("user_id", user);
  if (ts) url.searchParams.set("ts", String(ts));
  const binary = body instanceof Uint8Array;
  const response = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${derive(user === OWNER ? "puppet_token" : "as_token", network)}`,
      "Content-Type": binary ? "image/png" : "application/json",
    },
    ...(body ? { body: binary ? (body as Uint8Array<ArrayBuffer>) : JSON.stringify(body) } : {}),
  });
  const answer = (await response.json()) as T & { errcode?: string };
  if (!response.ok && answer.errcode !== "M_USER_IN_USE") {
    throw new Error(`${method} ${path}: ${response.status} ${answer.errcode}`);
  }
  return answer;
}

const bot = (network: Network) => `@${network}bot:${DOMAIN}`;
const ghost = (network: Network, id: string) => `@${network}_${id}:${DOMAIN}`;

/** Adds a user. One that exists already is fine. */
const register = (network: Network, user: string) =>
  as(network, user, "POST", "client/v3/register", {
    type: "m.login.application_service",
    username: user.slice(1, user.indexOf(":")),
    inhibit_login: true,
  });

async function person(network: Network, id: string, name: string): Promise<string> {
  const user = ghost(network, id);
  await register(network, user);
  await as(network, user, "PUT", `client/v3/profile/${encodeURIComponent(user)}/displayname`, {
    displayname: name,
  });
  return user;
}

const join = (network: Network, user: string, room: string) =>
  as(network, user, "POST", `client/v3/join/${encodeURIComponent(room)}`, {});

async function chat(
  network: Network,
  id: string,
  name: string,
  type: "dm" | "default" | "space",
  people: ReadonlyArray<string>,
): Promise<string> {
  const bridge = {
    bridgebot: bot(network),
    creator: bot(network),
    protocol: { id: network, displayname: NAMES[network] },
    channel: { id, displayname: name },
    "com.beeper.room_type.v2": type,
    ...(type === "dm" ? { "com.beeper.room_type": "dm" } : {}),
  };
  const { room_id } = await as<{ room_id: string }>(
    network,
    bot(network),
    "POST",
    "client/v3/createRoom",
    {
      preset: "private_chat",
      is_direct: type === "dm",
      invite: [OWNER, ...people],
      creation_content: type === "space" ? { type: "m.space" } : {},
      initial_state: [
        { type: "m.bridge", state_key: `s2-fixture-${network}`, content: bridge },
        { type: "uk.half-shot.bridge", state_key: `s2-fixture-${network}`, content: bridge },
        { type: "m.room.name", state_key: "", content: { name } },
        {
          type: "io.element.functional_members",
          state_key: "",
          content: { service_members: [bot(network)] },
        },
      ],
    },
  );
  for (const user of [OWNER, ...people]) await join(network, user, room_id);
  return room_id;
}

let count = 0;
async function send(
  network: Network,
  room: string,
  user: string,
  content: Json,
  minutesAgo: number,
  type = "m.room.message",
): Promise<string> {
  const { event_id } = await as<{ event_id: string }>(
    network,
    user,
    "PUT",
    `client/v3/rooms/${encodeURIComponent(room)}/send/${type}/s2-fixture-${Date.now()}-${count++}`,
    // What a bridge adds to a message its person sent from the phone.
    user === OWNER ? { ...content, "fi.mau.double_puppet_source": `mautrix-${network}` } : content,
    Date.now() - minutesAgo * 60_000,
  );
  return event_id;
}
const text = (body: string, extra: Json = {}) => ({
  msgtype: "m.text",
  body,
  "m.mentions": {},
  ...extra,
});
const reply = (body: string, to: string) =>
  text(body, { "m.relates_to": { "m.in_reply_to": { event_id: to } } });

const redact = (network: Network, room: string, user: string, event: string) =>
  as(
    network,
    user,
    "PUT",
    `client/v3/rooms/${encodeURIComponent(room)}/redact/${encodeURIComponent(event)}/s2-fixture-${Date.now()}`,
    {},
  );

// `docker compose up -d` returns before a new box answers.
for (const start = Date.now(); ; await new Promise((resolve) => setTimeout(resolve, 1000))) {
  const health = await fetch(`${base}/health`).catch(() => null);
  if (health?.ok) break;
  if (Date.now() - start > 120_000) {
    console.error(`No box answers at ${base}. Look at: docker compose logs`);
    process.exit(1);
  }
}

if (action === "say") {
  const [network, name, ...words] = rest as [Network, string, ...Array<string>];
  const { joined_rooms } = await as<{ joined_rooms: Array<string> }>(
    network,
    bot(network),
    "GET",
    "client/v3/joined_rooms",
  );
  for (const room of joined_rooms.toReversed()) {
    const at = `client/v3/rooms/${encodeURIComponent(room)}`;
    const state = await as<{ name?: string }>(network, bot(network), "GET", `${at}/state/m.room.name/`);
    if (state.name !== name) continue;
    const members = await as<{ joined: Json }>(network, bot(network), "GET", `${at}/joined_members`);
    const from = Object.keys(members.joined).find((user) => user.startsWith(`@${network}_`))!;
    console.log(await send(network, room, from, text(words.join(" ")), 0));
    process.exit(0);
  }
  console.error("No chat has that name.");
  process.exit(1);
}

// A bridge registers its own bot when it starts. Telegram's never starts on a box
// without an api_id, so its bot is missing. All come first: a failure adds no chat.
for (const network of Object.keys(NAMES) as Array<Network>) await register(network, bot(network));

// WhatsApp: a direct chat with every shape of message, a group, and what must stay hidden.
const marta = await person("whatsapp", "s2fixture01", "Marta Olsen");
const joel = await person("whatsapp", "s2fixture02", "Joel Brandt");
const dm = await chat("whatsapp", "s2-fixture-dm-marta", "Marta Olsen", "dm", [marta]);
const first = await send("whatsapp", dm, marta, text("Did the lamp arrive?"), 300);
await send("whatsapp", dm, OWNER, text("It did, this morning"), 290);
await send("whatsapp", dm, marta, reply("Great, is it the green one?", first), 280);
const typo = await send("whatsapp", dm, marta, text("See you at sevn"), 60);
await send(
  "whatsapp",
  dm,
  marta,
  {
    ...text("* See you at seven"),
    "m.new_content": text("See you at seven"),
    "m.relates_to": { rel_type: "m.replace", event_id: typo },
  },
  59,
);
const deleted = await send("whatsapp", dm, marta, text("This one gets deleted"), 50);
await redact("whatsapp", dm, marta, deleted);
// A 2 by 2 PNG.
const png = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGNkSPnPwMDAxAADCDZEAAAUIwFlzXgJqQAAAABJRU5ErkJggg==",
  ),
  (char) => char.charCodeAt(0),
);
const { content_uri } = await as<{ content_uri: string }>(
  "whatsapp",
  marta,
  "POST",
  "media/v3/upload",
  png,
);
await send(
  "whatsapp",
  dm,
  marta,
  {
    msgtype: "m.image",
    body: "The lamp in the window",
    filename: "image.png",
    url: content_uri,
    info: { mimetype: "image/png", w: 2, h: 2, size: png.length },
    "m.mentions": {},
  },
  40,
);
await send(
  "whatsapp",
  dm,
  marta,
  {
    msgtype: "m.audio",
    body: "voice.ogg",
    url: content_uri,
    info: { mimetype: "audio/ogg", duration: 4000 },
    "org.matrix.msc3245.voice": {},
  },
  39,
);

const club = await chat("whatsapp", "s2-fixture-group-club", "Harbour Book Club", "default", [
  marta,
  joel,
]);
await send("whatsapp", club, joel, text("Chapter nine by Thursday?"), 200);
await send("whatsapp", club, marta, text("Fine by me"), 190);
await send("whatsapp", club, OWNER, text("I will bring tea"), 180);
await send("whatsapp", club, joel, text("The harbour room is booked"), 20);

await chat("whatsapp", "s2-fixture-community", "Harbour Community", "space", []);
const { room_id: management } = await as<{ room_id: string }>(
  "whatsapp",
  bot("whatsapp"),
  "POST",
  "client/v3/createRoom",
  { preset: "private_chat", is_direct: true, name: "WhatsApp", invite: [OWNER] },
);
await join("whatsapp", OWNER, management);
await send(
  "whatsapp",
  management,
  bot("whatsapp"),
  { msgtype: "m.text", body: "s2-fixture bridge bot chatter, never shown" },
  10,
);
// An invite nobody has accepted yet.
await as("whatsapp", bot("whatsapp"), "POST", "client/v3/createRoom", {
  preset: "private_chat",
  name: "WhatsApp invite",
  invite: [OWNER],
});

const ines = await person("telegram", "s2fixture03", "Ines Duarte");
const tele = await chat("telegram", "s2-fixture-dm-ines", "Ines Duarte", "dm", [ines]);
await send("telegram", tele, ines, text("The *draft* is at https://notes.s2-fixture.example/d/1"), 120);
await send("telegram", tele, OWNER, text("Reading it now"), 110);

const ravi = await person("signal", "s2fixture04", "Ravi Menon");
const sig = await chat("signal", "s2-fixture-dm-ravi", "Ravi Menon", "dm", [ravi]);
await send("signal", sig, ravi, text("Train at 18:40, platform 3"), 30);

console.log("Filled the box with 4 chats, and 3 rooms that must stay hidden.");
