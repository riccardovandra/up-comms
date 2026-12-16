/**
 * A pretend bridge box, for tests and local work. No network, no phone.
 *
 * Tests use `createFakeBox()`: a small Synapse with the shapes the bridges give
 * their rooms, and the gateway that links phones.
 *
 * Run as a server it only pretends to be the phones. Chats come from a real
 * local box, which `bridge-rooms.ts` can fill:
 *
 *   FAKE_BRIDGE_TARGET=http://localhost:8821 bun scripts/fake/bridge-box.ts
 *
 * It listens on http://localhost:8822. Connect UP Comms to that address with the
 * local box's own key, start linking, then act as the phone:
 *   /fake/scan?network=whatsapp      scan the QR code, or enter the pairing code
 *   /fake/renew?network=whatsapp     the QR code changes, as it does every 20 s
 *   /fake/expire?network=whatsapp    the code runs out
 *   /fake/sign-out?network=whatsapp  remove the linked device on the phone
 *   /fake/stop?network=whatsapp      the bridge stops answering; again starts it
 * Telegram takes any phone number that starts with +, then the code 12345, then
 * the password "fixture".
 */
export const FAKE_KEY = "s2-fixture-key-0123456789abcdef0123456789";
export const FAKE_DOMAIN = "up-comms.internal";
export const FAKE_OWNER = `@owner:${FAKE_DOMAIN}`;
export const FAKE_CODE = "12345";
export const FAKE_PASSWORD = "fixture";

type Network = "whatsapp" | "signal" | "telegram";
const NETWORKS: ReadonlyArray<Network> = ["whatsapp", "signal", "telegram"];
type Json = Record<string, unknown>;

export interface FakeEvent {
  readonly type: string;
  readonly event_id: string;
  readonly sender: string;
  readonly origin_server_ts: number;
  readonly state_key?: string;
  readonly redacts?: string;
  readonly content: Json;
}

const answer = (body: unknown, status = 200) => Response.json(body, { status });
const refuse = (status: number, errcode: string) =>
  answer({ errcode, error: "fake box text that must never be shown" }, status);

interface Login {
  readonly id: string;
  readonly name: string;
  state: string;
}

interface Process {
  readonly id: string;
  readonly network: Network;
  readonly relink: string | null;
  step: Json & { step_id: string; txn_id: string };
  previousTxn: string | null;
  over: string | null;
}

/** The bridges' provisioning API, as the box's gateway lets it through. */
export function createFakeLinking() {
  const logins = new Map<Network, Array<Login>>(NETWORKS.map((network) => [network, []]));
  const stopped = new Set<Network>();
  const unconfigured = new Set<Network>();
  const processes = new Map<string, Process>();
  const waiters = new Set<() => void>();
  let count = 0;
  /** How long a waiting step holds on, 20 s on a real box. */
  let waitMs = 20_000;

  const wake = () => {
    for (const waiter of [...waiters]) waiter();
  };
  const next = (process: Process, step: Json & { step_id: string }) => {
    process.previousTxn = process.step?.txn_id ?? null;
    process.step = { ...step, txn_id: `bls_fake${++count}` };
    wake();
  };
  const input = (step_id: string, id: string, type: string) => ({
    type: "user_input",
    step_id,
    user_input: { fields: [{ type, id, name: "fake box text that must never be shown" }] },
  });
  const show = (network: Network, type: "qr" | "code") => ({
    type: "display_and_wait",
    step_id: `fi.mau.${network}.login.${type}`,
    display_and_wait: {
      type,
      data: type === "qr" ? `s2-fixture-qr-${network}-${++count}` : "S2FX-TEST",
    },
  });
  const finish = (process: Process) => {
    const { network } = process;
    const all = logins.get(network)!;
    const id = process.relink ?? `s2-fixture-${network}`;
    const known = all.find((login) => login.id === id);
    if (known) known.state = "CONNECTED";
    else all.push({ id, name: "+999 000 0000", state: "CONNECTED" });
    next(process, { type: "complete", step_id: `fi.mau.${network}.login.complete` });
  };
  const running = (network: Network) =>
    [...processes.values()].filter((one) => one.network === network && !one.over).at(-1);
  const stepAnswer = (process: Process) => answer({ login_id: process.id, ...process.step });

  async function step(process: Process | undefined, parts: Array<string>, request: Request) {
    const [stepId, type] = parts;
    if (!process) return refuse(404, "M_NOT_FOUND");
    const txn = new URL(request.url).searchParams.get("txn_id");
    if (process.over) return refuse(410, process.over);
    if (txn && txn === process.previousTxn) return stepAnswer(process);
    if (process.step.step_id !== stepId || (txn && process.step.txn_id !== txn)) {
      return refuse(400, "M_BAD_STATE");
    }
    if (type === "display_and_wait") {
      const before = process.step;
      const until = Date.now() + waitMs;
      while (process.step === before && !process.over && Date.now() < until) {
        await new Promise<void>((resolve) => {
          const done = () => (clearTimeout(timer), waiters.delete(done), resolve());
          const timer = setTimeout(done, Math.max(1, until - Date.now()));
          waiters.add(done);
        });
      }
      if (process.over) return refuse(410, process.over);
      return process.step === before ? answer({ waiting: true }) : stepAnswer(process);
    }
    const values = (await request.json()) as Record<string, string>;
    const at = `fi.mau.${process.network}.login`;
    if (values.phone !== undefined) {
      if (!/^\+\d{6,}$/.test(values.phone.replace(/[\s()-]/g, ""))) {
        process.over = "FI.MAU.TELEGRAM.PHONE_NUMBER_INVALID";
        return refuse(400, process.over);
      }
      next(
        process,
        process.network === "whatsapp" ? show("whatsapp", "code") : input(`${at}.code`, "code", "2fa_code"),
      );
    } else if (values.code !== undefined) {
      next(
        process,
        values.code === FAKE_CODE
          ? input(`${at}.password`, "password", "password")
          : input(`${at}.code.incorrect`, "code", "2fa_code"),
      );
    } else if (values.password === FAKE_PASSWORD) {
      finish(process);
    } else {
      next(process, input(`${at}.password.incorrect`, "password", "password"));
    }
    return stepAnswer(process);
  }

  return {
    logins,
    stopped,
    unconfigured,
    setWait: (ms: number) => (waitMs = ms),
    box: () =>
      answer({
        version: 1,
        user_id: FAKE_OWNER,
        bridges: NETWORKS.map((network) => ({ network, configured: !unconfigured.has(network) })),
      }),
    scan(network: Network) {
      const process = running(network);
      if (process) finish(process);
      return Boolean(process);
    },
    renew(network: Network) {
      const process = running(network);
      if (process) next(process, show(network, "qr"));
      return Boolean(process);
    },
    expire(network: Network) {
      const process = running(network);
      if (process) process.over = "FI.MAU.BRIDGE.LOGIN_TIMED_OUT";
      wake();
      return Boolean(process);
    },
    signOut(network: Network) {
      for (const login of logins.get(network)!) login.state = "BAD_CREDENTIALS";
      return true;
    },
    /** A path below `/bridges/`. */
    async fetch(request: Request, path: string): Promise<Response> {
      const [network, ...call] = path.split("/") as [Network, ...Array<string>];
      if (!NETWORKS.includes(network)) return refuse(404, "M_UNRECOGNIZED");
      if (unconfigured.has(network)) return refuse(409, "UP_COMMS_NOT_CONFIGURED");
      if (stopped.has(network)) return refuse(503, "UP_COMMS_BRIDGE_DOWN");
      const all = logins.get(network)!;
      const id = decodeURIComponent(call.at(-1) ?? "");
      if (call[0] === "whoami") {
        return answer({
          logins: all.map((login) => ({
            id: login.id,
            name: login.name,
            state: { state_event: login.state },
          })),
        });
      }
      if (call[0] === "logout") {
        const at = all.findIndex((login) => login.id === id);
        if (at < 0) return refuse(404, "M_NOT_FOUND");
        all.splice(at, 1);
        return answer({});
      }
      if (call[1] === "start") {
        const process: Process = {
          id: `s2-fixture-process-${++count}`,
          network,
          relink: new URL(request.url).searchParams.get("login_id"),
          step: null!,
          previousTxn: null,
          over: null,
        };
        processes.set(process.id, process);
        next(
          process,
          call[2] === "qr"
            ? show(network, "qr")
            : input(`fi.mau.${network}.login.phone_number`, "phone", "phone_number"),
        );
        return stepAnswer(process);
      }
      if (call[1] === "cancel") {
        processes.delete(id);
        return answer({});
      }
      if (call[1] === "step") return step(processes.get(call[2]!), call.slice(3), request);
      return refuse(404, "M_UNRECOGNIZED");
    },
  };
}

interface FakeRoom {
  readonly id: string;
  joined: boolean;
  readAt: number;
}

export type FakeBox = ReturnType<typeof createFakeBox>;

/** A whole box in memory. */
export function createFakeBox() {
  const linking = createFakeLinking();
  const rooms = new Map<string, FakeRoom>();
  const names = new Map<string, string>([[FAKE_OWNER, "You"]]);
  /** In the order they arrived. An event's place is its index, plus one. */
  const stream: Array<{ readonly room: string; readonly event: FakeEvent }> = [];
  const waiters = new Set<() => void>();
  const calls: Array<{ readonly method: string; readonly path: string; readonly query: URLSearchParams }> = [];
  const media = new Map<string, { readonly type: string; readonly body: string }>();
  const state = {
    key: FAKE_KEY,
    /** `down`: nothing answers. `starting`: the host answers, the box does not yet. */
    mode: "ok" as "ok" | "down" | "starting",
    /** What the bridge reports on each message the app sends, if anything. */
    sendStatus: null as string | null,
    /** The next message is taken, but the answer is lost. */
    loseAnswer: false,
    syncs: 0,
    openSyncs: 0,
  };
  let count = 0;

  const bot = (network: Network) => `@${network}bot:${FAKE_DOMAIN}`;
  const arrived = () => {
    for (const waiter of [...waiters]) waiter();
  };

  function add(room: string, event: Partial<FakeEvent> & { type: string; sender: string }): string {
    const event_id = `$s2-fixture-event-${++count}`;
    stream.push({
      room,
      event: { origin_server_ts: 1_790_000_000_000 + count * 60_000, content: {}, event_id, ...event },
    });
    arrived();
    return event_id;
  }

  const person = (network: Network, id: string, name: string) => {
    const user = `@${network}_${id}:${FAKE_DOMAIN}`;
    names.set(user, name);
    return user;
  };

  function room(
    network: Network,
    name: string,
    options: {
      readonly type?: "dm" | "default" | "space";
      readonly bridged?: boolean;
      readonly invitedBy?: string;
    } = {},
  ): string {
    const id = `!s2-fixture-room-${++count}`;
    const { type = "dm", bridged = true, invitedBy } = options;
    rooms.set(id, { id, joined: !invitedBy, readAt: 0 });
    const sender = bot(network);
    if (invitedBy) {
      add(id, {
        type: "m.room.member",
        state_key: FAKE_OWNER,
        sender: invitedBy,
        content: { membership: "invite" },
      });
    }
    add(id, {
      type: "m.room.create",
      state_key: "",
      sender,
      content: type === "space" ? { type: "m.space" } : {},
    });
    if (bridged) {
      add(id, {
        type: "m.bridge",
        state_key: "s2-fixture",
        sender,
        content: {
          protocol: { id: network },
          channel: { displayname: name },
          "com.beeper.room_type.v2": type,
        },
      });
    }
    add(id, { type: "m.room.name", state_key: "", sender, content: { name } });
    return id;
  }

  const say = (to: string, sender: string, body: string, extra: Json = {}) =>
    add(to, { type: "m.room.message", sender, content: { msgtype: "m.text", body, ...extra } });
  const edit = (to: string, sender: string, original: string, body: string) =>
    say(to, sender, `* ${body}`, {
      "m.new_content": { msgtype: "m.text", body },
      "m.relates_to": { rel_type: "m.replace", event_id: original },
    });
  const remove = (to: string, sender: string, redacts: string) =>
    add(to, { type: "m.room.redaction", sender, redacts, content: { redacts } });
  const report = (to: string, sender: string, event: string, status: string) =>
    add(to, {
      type: "com.beeper.message_send_status",
      sender,
      content: { status, "m.relates_to": { rel_type: "m.reference", event_id: event } },
    });

  /** An event as Synapse serves it: emptied when deleted, with its latest edit beside it. */
  function served(event: FakeEvent): Json {
    const redaction = stream.find(
      (one) => one.event.type === "m.room.redaction" && one.event.redacts === event.event_id,
    );
    if (redaction) {
      return { ...event, content: {}, unsigned: { redacted_because: redaction.event } };
    }
    const latest = stream.findLast(({ event: other }) => {
      const related = other.content["m.relates_to"] as Json | undefined;
      return related?.rel_type === "m.replace" && related.event_id === event.event_id;
    });
    return latest
      ? { ...event, unsigned: { "m.relations": { "m.replace": latest.event } } }
      : { ...event };
  }

  const isMessage = (event: FakeEvent) =>
    event.type === "m.room.message" &&
    (event.content["m.relates_to"] as Json | undefined)?.rel_type !== "m.replace";
  const unread = (of: FakeRoom) =>
    stream.filter(
      ({ room: id, event }, at) =>
        id === of.id && at + 1 > of.readAt && isMessage(event) && event.sender !== FAKE_OWNER,
    ).length;

  async function sync(url: URL, signal: AbortSignal): Promise<Response> {
    state.syncs += 1;
    const since = url.searchParams.get("since");
    const from = since === null ? 0 : Number(since.replace(/^s/, ""));
    if (from > stream.length || Number.isNaN(from)) return refuse(400, "M_UNKNOWN");
    const timeout = Number(url.searchParams.get("timeout") ?? 0);
    if (since !== null && from === stream.length && timeout > 0) {
      state.openSyncs += 1;
      await new Promise<void>((resolve) => {
        const done = () => (clearTimeout(timer), waiters.delete(done), resolve());
        const timer = setTimeout(done, timeout);
        waiters.add(done);
        signal.addEventListener("abort", done, { once: true });
      });
      state.openSyncs -= 1;
      signal.throwIfAborted();
      if (state.mode === "down") throw new TypeError("fake box is down");
      if (state.key === "") return refuse(401, "M_UNKNOWN_TOKEN");
    }
    const filter = JSON.parse(url.searchParams.get("filter") ?? "{}") as {
      event_fields?: ReadonlyArray<string>;
      room?: { timeline?: { limit?: number; types?: ReadonlyArray<string> } };
    };
    const { limit = 10, types } = filter.room?.timeline ?? {};
    const trim = (event: Json) => (filter.event_fields ? onlyFields(event, filter.event_fields) : event);
    const join: Json = {};
    const invite: Json = {};
    for (const one of rooms.values()) {
      let fresh = stream.slice(from).filter(({ room: id }) => id === one.id);
      if (fresh.length === 0) continue;
      // A room joined since then comes whole.
      const isJoin = ({ event }: { event: FakeEvent }) =>
        event.type === "m.room.member" && event.content.membership === "join";
      if (fresh.some(isJoin)) fresh = stream.filter(({ room: id }) => id === one.id);
      const events = fresh.map(({ event }) => event);
      if (!one.joined) {
        invite[one.id] = { invite_state: { events: events.filter((event) => event.type === "m.room.member") } };
        continue;
      }
      const receipt = events.filter((event) => event.type === "m.receipt");
      join[one.id] = {
        // Synapse puts recent state in the timeline, and only older state here.
        state: {
          events: events
            .filter((event) => event.type === "m.room.create" || event.type === "m.bridge")
            .map((event) => trim({ ...event })),
        },
        timeline: {
          events: events
            .filter((event) => types?.includes(event.type) ?? true)
            .filter((event) => event.type !== "m.bridge")
            .slice(-limit)
            .map((event) => trim(served(event))),
        },
        ephemeral: { events: receipt.map(({ type, content }) => ({ type, content })) },
        unread_notifications: { notification_count: unread(one) },
      };
    }
    return answer({ next_batch: `s${stream.length}`, rooms: { join, invite } });
  }

  const listOf = (room: string) => stream.filter((one) => one.room === room).map(({ event }) => event);

  async function client(request: Request, url: URL): Promise<Response> {
    // The key belongs to the app, not to the box's user, whose name each call must give.
    if (url.searchParams.get("user_id") !== FAKE_OWNER) return refuse(403, "M_EXCLUSIVE");
    const path = url.pathname.replace(/^\/_matrix\/client\/v[13]\//, "");
    if (path === "sync") return sync(url, request.signal);
    if (path === "search") {
      const body = (await request.json()) as {
        search_categories: {
          room_events: { search_term: string; filter: { rooms: ReadonlyArray<string> } };
        };
      };
      const { search_term, filter } = body.search_categories.room_events;
      const results = stream
        .filter(({ room: id, event }) => {
          const text = String(event.content.body ?? "").toLowerCase();
          const deleted = served(event).content !== event.content;
          return filter.rooms.includes(id) && !deleted && text.split(/\W+/).includes(search_term.toLowerCase());
        })
        .reverse()
        .map(({ room: room_id, event }) => ({
          result: { ...served(event), room_id },
          context: { profile_info: { [event.sender]: { displayname: names.get(event.sender) } } },
        }));
      return answer({ search_categories: { room_events: { results } } });
    }
    const [kind, first = "", ...rest] = path.split("/").map(decodeURIComponent);
    if (kind === "profile") {
      const displayname = names.get(first);
      return displayname ? answer({ displayname }) : refuse(404, "M_NOT_FOUND");
    }
    if (kind === "media") {
      const file = media.get(rest.at(-1) ?? "");
      return file
        ? new Response(file.body, { headers: { "Content-Type": file.type } })
        : refuse(404, "M_NOT_FOUND");
    }
    const at = rooms.get(first);
    if (kind !== "rooms" || !at) return refuse(403, "M_FORBIDDEN");
    const [call, ...more] = rest;
    if (call === "join") {
      at.joined = true;
      add(at.id, { type: "m.room.member", sender: FAKE_OWNER, state_key: FAKE_OWNER, content: { membership: "join" } });
      return answer({ room_id: at.id });
    }
    if (!at.joined) return refuse(403, "M_FORBIDDEN");
    if (call === "messages") {
      const limit = Number(url.searchParams.get("limit") ?? 10);
      const { types } = JSON.parse(url.searchParams.get("filter") ?? "{}") as {
        types?: ReadonlyArray<string>;
      };
      const before = Number(url.searchParams.get("from")?.slice(1) ?? stream.length);
      const found = stream
        .map((one, place) => ({ ...one, place }))
        .filter(({ room: id, event, place }) => id === at.id && place < before && (types?.includes(event.type) ?? true))
        .reverse()
        .slice(0, limit);
      const senders = [...new Set(found.map(({ event }) => event.sender))];
      return answer({
        chunk: found.map(({ event }) => served(event)),
        state: senders.map((user) => ({
          type: "m.room.member",
          state_key: user,
          sender: user,
          content: { membership: "join", displayname: names.get(user) },
        })),
        ...(found.length > 0 ? { end: `t${found.at(-1)!.place}` } : {}),
      });
    }
    if (call === "event") {
      const event = listOf(at.id).find((one) => one.event_id === more[0]);
      return event ? answer(served(event)) : refuse(404, "M_NOT_FOUND");
    }
    if (call === "relations") {
      return answer({
        chunk: listOf(at.id)
          .filter(
            (event) =>
              event.type === more[2] &&
              (event.content["m.relates_to"] as Json | undefined)?.event_id === more[0],
          )
          .reverse(),
      });
    }
    if (call === "receipt") {
      const place = stream.findIndex(({ event }) => event.event_id === more[1]);
      at.readAt = Math.max(at.readAt, place + 1);
      add(at.id, { type: "m.receipt", sender: FAKE_OWNER, content: { [more[1]!]: {} } });
      return answer({});
    }
    if (call === "send" && request.method === "PUT") {
      const event_id = add(at.id, {
        type: more[0]!,
        sender: FAKE_OWNER,
        content: (await request.json()) as Json,
      });
      if (state.loseAnswer) {
        state.loseAnswer = false;
        throw new TypeError("fake connection lost");
      }
      const from = listOf(at.id).find((event) => event.type === "m.bridge")?.sender;
      if (state.sendStatus && from) report(at.id, from, event_id, state.sendStatus);
      return answer({ event_id });
    }
    return refuse(404, "M_UNRECOGNIZED");
  }

  return {
    state,
    linking,
    calls,
    media,
    bot,
    person,
    room,
    say,
    edit,
    remove,
    report,
    add,
    /** Ends every open sync, as a box that stops or changes its key does. */
    drop: arrived,
    async fetch(request: Request): Promise<Response> {
      const url = new URL(request.url);
      calls.push({ method: request.method, path: url.pathname, query: url.searchParams });
      if (state.mode === "down") throw new TypeError("fake box is down");
      if (state.mode === "starting") {
        return new Response("<h1>Application failed to respond</h1>", { status: 502 });
      }
      if (request.headers.get("Authorization") !== `Bearer ${state.key}`) {
        return refuse(401, "M_UNKNOWN_TOKEN");
      }
      const gateway = "/_synapse/client/up_comms/v1/";
      if (url.pathname === `${gateway}box`) return linking.box();
      if (url.pathname.startsWith(`${gateway}bridges/`)) {
        return linking.fetch(request, url.pathname.slice(`${gateway}bridges/`.length));
      }
      if (url.pathname.startsWith("/_matrix/client/")) return client(request, url);
      return refuse(404, "M_UNRECOGNIZED");
    },
  };
}

/** What `event_fields` leaves of an event. */
function onlyFields(event: Json, fields: ReadonlyArray<string>): Json {
  const kept: Json = {};
  for (const path of fields) {
    const parts = path.split(".");
    let from: unknown = event;
    for (const part of parts) from = (from as Json | undefined)?.[part];
    if (from === undefined) continue;
    let to = kept;
    for (const part of parts.slice(0, -1)) to = (to[part] ??= {}) as Json;
    to[parts.at(-1)!] = from;
  }
  return kept;
}

declare const Bun: {
  serve(options: {
    port: number;
    hostname: string;
    idleTimeout: number;
    fetch: (request: Request) => Promise<Response>;
  }): { readonly url: URL };
};

if ((import.meta as { main?: boolean }).main) {
  const target = process.env.FAKE_BRIDGE_TARGET ?? "";
  if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(target)) {
    console.error("Set FAKE_BRIDGE_TARGET to a local box, such as http://localhost:8821");
    process.exit(2);
  }
  const linking = createFakeLinking();
  const port = Number(process.env.FAKE_BRIDGE_PORT ?? 8822);
  const prefix = "/_synapse/client/up_comms/v1/bridges/";
  // Local only: whoever asks can act as the phone.
  Bun.serve({
    port,
    hostname: "localhost",
    idleTimeout: 120,
    async fetch(request) {
      const url = new URL(request.url);
      const network = url.searchParams.get("network") as Network;
      const acts: Record<string, (network: Network) => boolean> = {
        "/fake/scan": linking.scan,
        "/fake/renew": linking.renew,
        "/fake/expire": linking.expire,
        "/fake/sign-out": linking.signOut,
        "/fake/stop": (one) => linking.stopped.delete(one) || Boolean(linking.stopped.add(one)),
      };
      const act = acts[url.pathname];
      if (act) {
        if (!NETWORKS.includes(network)) return answer({ error: "Add ?network=" }, 400);
        return answer({ done: act(network) });
      }
      const to = new URL(url.pathname + url.search, target);
      const headers = new Headers(request.headers);
      headers.delete("Host");
      if (url.pathname.startsWith(prefix)) {
        // The real box still says whether the key is good.
        const box = new URL("/_synapse/client/up_comms/v1/box", target);
        const allowed = await fetch(box, { headers: { Authorization: headers.get("Authorization") ?? "" } });
        return allowed.ok ? linking.fetch(request, url.pathname.slice(prefix.length)) : allowed;
      }
      const response = await fetch(to, {
        method: request.method,
        headers,
        signal: request.signal,
        redirect: "manual",
        ...(request.body ? { body: await request.arrayBuffer() } : {}),
      });
      // `fetch` has unpacked the body already.
      const kept = new Headers(response.headers);
      kept.delete("Content-Encoding");
      kept.delete("Content-Length");
      return new Response(response.body, { status: response.status, headers: kept });
    },
  });
  console.log(`Fake phones on http://localhost:${port}, chats from ${target}`);
}
