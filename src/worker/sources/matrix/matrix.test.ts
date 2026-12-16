import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createFakeBox,
  FAKE_CODE,
  FAKE_KEY,
  FAKE_OWNER,
  FAKE_PASSWORD,
  type FakeBox,
} from "../../../../scripts/fake/bridge-box.ts";
import type { BridgeStatus, LinkStep } from "../../../shared/bridge.ts";
import type {
  CommsConversationsResult,
  CommsMessagesResult,
  CommsSearchResult,
  CommsSourcesResult,
} from "../../../shared/comms.ts";
import { ADA, makeHarness, type Harness } from "../../testing/harness.ts";
import { forgetBoxes } from "./adapter.ts";

const BOX = "https://box.s2-fixture.example";

let box: FakeBox;
let h: Harness;
let account: string;

const source = (network: string) => `/api/sources/${encodeURIComponent(`matrix:${account}:${network}`)}`;
const network = (name: string) => `/api/matrix/accounts/${account}/networks/${name}`;
const rows = (name = "whatsapp") =>
  h.read<CommsConversationsResult>("GET", `${source(name)}/conversations`);
const messages = (room: string, cursor = "") =>
  h.read<CommsMessagesResult>(
    "GET",
    `${source("whatsapp")}/messages?conversation=${encodeURIComponent(room)}${cursor && `&cursor=${cursor}`}`,
  );
const send = (room: string, text = "On my way") =>
  h.call("POST", `${source("whatsapp")}/send`, { conversationId: room, text });
const sources = async () =>
  (await h.read<CommsSourcesResult>("GET", "/api/sources")).sources.map(
    ({ name, status }) => `${name} ${status}`,
  );
const link = (name: string, body: unknown) => h.read<LinkStep>("POST", `${network(name)}/link`, body);
const step = (name: string, from: LinkStep, values?: Record<string, string>) =>
  h.read<LinkStep>("POST", `${network(name)}/link/step`, {
    ...("processId" in from
      ? { processId: from.processId, stepId: from.stepId, txnId: from.txnId }
      : {}),
    ...(values ? { values } : {}),
  });

async function connect(): Promise<BridgeStatus> {
  const status = await h.read<BridgeStatus>("POST", "/api/matrix/connect", {
    address: BOX,
    key: FAKE_KEY,
  });
  account = status.box!.id;
  return status;
}

/** Links WhatsApp as its phone would, so its chats are a source. */
async function linkWhatsApp(): Promise<void> {
  const shown = await link("whatsapp", { method: "qr" });
  box.linking.scan("whatsapp");
  expect((await step("whatsapp", shown)).type).toBe("done");
}

beforeEach(async () => {
  forgetBoxes();
  box = createFakeBox();
  box.linking.setWait(20);
  h = makeHarness();
  const google = h.app.fetch;
  Object.assign(h.app, {
    fetch: (request: Request) =>
      request.url.startsWith(`${BOX}/`) ? box.fetch(request) : google(request),
  });
  await h.signIn();
  await connect();
});
afterEach(() => vi.restoreAllMocks());

describe("connecting a box", () => {
  it("keeps the key sealed and says what the box can link", async () => {
    box.linking.unconfigured.add("telegram");
    const status = await h.read<BridgeStatus>("GET", "/api/matrix/status");
    expect(status.box).toMatchObject({ address: BOX, status: "ready", error: null });
    expect(status.box!.networks.map(({ network: name, state }) => `${name} ${state}`)).toEqual([
      "whatsapp ready",
      "signal ready",
      "telegram not_configured",
    ]);
    const row = await h.app.db.prepare("SELECT * FROM accounts").first<Record<string, unknown>>();
    expect(JSON.stringify(row)).not.toContain(FAKE_KEY);
    expect(JSON.stringify(status)).not.toContain(FAKE_KEY);
    expect(await sources()).toEqual([]);
  });

  it.each([
    [{ address: "http://box.s2-fixture.example", key: FAKE_KEY }, 400, "https://"],
    [{ address: "https://me:pw@box.s2-fixture.example", key: FAKE_KEY }, 400, "https://"],
    [{ address: "file:///etc/hosts", key: FAKE_KEY }, 400, "https://"],
    [{ address: BOX, key: "two words" }, 400, "without spaces"],
    [{ address: BOX, key: "another-key" }, 502, "does not accept that key"],
    [{ address: "https://other.s2-fixture.example", key: FAKE_KEY }, 409, "Disconnect it first"],
  ])("refuses %j", async (body, status, words) => {
    const response = await h.call("POST", "/api/matrix/connect", body);
    expect(response.status).toBe(status);
    expect(((await response.json()) as { message: string }).message).toContain(words);
  });

  it("does not take another site for a box, and never follows a redirect", async () => {
    const requests: Array<Request> = [];
    Object.assign(h.app, {
      fetch: async (request: Request) => {
        requests.push(request);
        return new Response("<h1>Hello</h1>");
      },
    });
    const response = await h.call("POST", "/api/matrix/connect", { address: BOX, key: FAKE_KEY });
    expect(((await response.json()) as { message: string }).message).toContain("not a UP Comms");
    expect(requests.map((request) => request.redirect)).toEqual(["manual"]);
  });

  it("asks for the key again once the box has a new one", async () => {
    await linkWhatsApp();
    box.state.key = "s2-fixture-new-key";
    const refused = await h.call("GET", `${source("whatsapp")}/conversations`);
    // Never 401: that would sign the owner out of the app.
    expect(refused.status).toBe(409);
    expect(await sources()).toEqual(["WhatsApp needs_sign_in"]);
    const status = await h.read<BridgeStatus>("GET", "/api/matrix/status");
    expect(status.box).toMatchObject({ status: "needs_sign_in", networks: [] });
    await h.read("POST", "/api/matrix/connect", { address: BOX, key: "s2-fixture-new-key" });
    expect(await sources()).toEqual(["WhatsApp ready"]);
  });

  it("forgets the box and its networks when disconnected", async () => {
    await linkWhatsApp();
    await h.read("DELETE", `/api/matrix/accounts/${account}`);
    expect(await sources()).toEqual([]);
    const left = await h.app.db.prepare("SELECT COUNT(*) AS n FROM matrix_networks").first<{ n: number }>();
    expect(left?.n).toBe(0);
    expect(box.linking.logins.get("whatsapp")).toHaveLength(1);
  });

  it("needs a session", async () => {
    for (const path of ["/api/matrix/status", `/api/matrix/accounts/${account}/media/x`]) {
      expect((await h.call("GET", path, undefined, { Cookie: "none=1" })).status).toBe(401);
    }
  });
});

describe("linking", () => {
  it("shows a QR code, its replacement, and then that it worked", async () => {
    const first = await link("whatsapp", { method: "qr" });
    expect(first).toMatchObject({ type: "qr", data: expect.stringContaining("s2-fixture-qr") });
    expect(await step("whatsapp", first)).toEqual({ type: "waiting" });
    box.linking.renew("whatsapp");
    const second = await step("whatsapp", first);
    expect(second.type).toBe("qr");
    expect(second).not.toEqual(first);
    box.linking.scan("whatsapp");
    expect(await step("whatsapp", second)).toEqual({ type: "done" });
    expect(await sources()).toEqual(["WhatsApp ready"]);
  });

  it("takes a phone number, a code and a password, and says when one is wrong", async () => {
    const phone = await link("telegram", { method: "phone" });
    expect(phone).toMatchObject({ type: "input", refused: false, fields: [{ kind: "phone" }] });
    const code = await step("telegram", phone, { phone: "+999 000 0000" });
    expect(code).toMatchObject({ refused: false, fields: [{ kind: "code" }] });
    const again = await step("telegram", code, { code: "00000" });
    expect(again).toMatchObject({ refused: true, fields: [{ kind: "code" }] });
    const password = await step("telegram", again, { code: FAKE_CODE });
    expect(password).toMatchObject({ refused: false, fields: [{ kind: "password" }] });
    const wrong = await step("telegram", password, { password: "no" });
    expect(wrong).toMatchObject({ refused: true, fields: [{ kind: "password" }] });
    expect(await step("telegram", wrong, { password: FAKE_PASSWORD })).toEqual({ type: "done" });
    expect(await sources()).toEqual(["Telegram ready"]);
  });

  it("says in its own words why it stopped", async () => {
    const refused = async (response: Promise<Response>) => {
      const answer = await response;
      expect(answer.status).not.toBe(401);
      const { message } = (await answer.json()) as { message: string };
      expect(message).not.toContain("fake box text");
      return message;
    };
    const shown = await link("signal", { method: "qr" });
    box.linking.expire("signal");
    const body = { ...shown, type: undefined, data: undefined };
    expect(await refused(h.call("POST", `${network("signal")}/link/step`, body))).toContain("Start again");
    const phone = await link("telegram", { method: "phone" });
    const number = { ...phone, values: { phone: "12" } };
    expect(await refused(h.call("POST", `${network("telegram")}/link/step`, number))).toContain("country code");
    box.linking.stopped.add("signal");
    expect(await refused(h.call("POST", `${network("signal")}/link`, { method: "qr" }))).toContain(
      "Signal bridge did not answer",
    );
    box.linking.unconfigured.add("telegram");
    expect(await refused(h.call("POST", `${network("telegram")}/link`, { method: "phone" }))).toContain(
      "not set up",
    );
  });

  it("only starts what a network offers", async () => {
    expect((await h.call("POST", `${network("signal")}/link`, { method: "phone" })).status).toBe(502);
    expect((await h.call("POST", `${network("irc")}/link`, { method: "qr" })).status).toBe(400);
    expect((await h.call("POST", `${network("signal")}/link`, { method: "../logout" })).status).toBe(502);
  });

  it("notices that the phone ended the link, keeps its chats, and links it again", async () => {
    const room = box.room("whatsapp", "Marta Olsen");
    await linkWhatsApp();
    box.linking.signOut("whatsapp");
    h.clock.now += 61_000;
    await rows();
    await vi.waitFor(async () => expect(await sources()).toEqual(["WhatsApp needs_sign_in"]));
    expect((await rows()).conversations).toHaveLength(1);
    const refused = await send(room);
    expect(refused.status).toBe(409);
    expect(box.calls.some((call) => call.path.includes("/send/"))).toBe(false);

    const status = await h.read<BridgeStatus>("GET", "/api/matrix/status");
    const login = status.box!.networks[0]!.logins[0]!;
    expect(login.state).toBe("logged_out");
    const shown = await link("whatsapp", { method: "qr", loginId: login.id });
    box.linking.scan("whatsapp");
    await step("whatsapp", shown);
    expect(await sources()).toEqual(["WhatsApp ready"]);
    expect(box.linking.logins.get("whatsapp")).toHaveLength(1);
  });

  it("unlinks", async () => {
    await linkWhatsApp();
    await h.read("DELETE", `${network("whatsapp")}/logins/s2-fixture-whatsapp`);
    expect(box.linking.logins.get("whatsapp")).toEqual([]);
    expect(await sources()).toEqual([]);
  });
});

describe("chats", () => {
  let marta: string;
  let dm: string;

  beforeEach(async () => {
    await linkWhatsApp();
    marta = box.person("whatsapp", "marta", "Marta Olsen");
    dm = box.room("whatsapp", "Marta Olsen");
  });

  it("lists each network's own chats, newest first, with real unread counts", async () => {
    const club = box.room("whatsapp", "Harbour Book Club", { type: "default" });
    box.say(club, marta, "Chapter nine?");
    box.say(dm, marta, "Did the lamp arrive?");
    box.say(dm, FAKE_OWNER, "It did");
    box.say(box.room("signal", "Ravi Menon"), box.person("signal", "ravi", "Ravi"), "Hi");
    const { conversations, unreadKnown } = await rows();
    expect(unreadKnown).toBe(true);
    expect(conversations).toMatchObject([
      { name: "Marta Olsen", kind: "dm", unreadCount: 1, preview: "It did" },
      { name: "Harbour Book Club", kind: "group", unreadCount: 1, preview: "Chapter nine?" },
    ]);
  });

  it("hides bridge rooms, communities and rooms whose bridge is made up", async () => {
    box.say(dm, marta, "Hi");
    const management = box.room("whatsapp", "WhatsApp", { bridged: false });
    box.say(management, box.bot("whatsapp"), "Login successful");
    box.room("whatsapp", "Community", { type: "space" });
    const forged = box.room("whatsapp", "Forged", { bridged: false });
    box.add(forged, {
      type: "m.bridge",
      state_key: "x",
      sender: marta,
      content: { protocol: { id: "whatsapp" } },
    });
    expect((await rows()).conversations.map(({ name }) => name)).toEqual(["Marta Olsen"]);
    const hidden = `${source("whatsapp")}/messages?conversation=${encodeURIComponent(management)}`;
    expect((await h.call("GET", hidden)).status).toBe(404);
    expect((await send(management)).status).toBe(404);
  });

  it("says who wrote each message, also from the phone", async () => {
    const asked = box.say(dm, marta, "Did the lamp arrive?");
    box.say(dm, FAKE_OWNER, "It did, this morning", { "fi.mau.double_puppet_source": "mautrix-whatsapp" });
    box.say(dm, box.bot("whatsapp"), "Bridge notice");
    box.say(dm, marta, "The green one?", { "m.relates_to": { "m.in_reply_to": { event_id: asked } } });
    const page = await messages(dm);
    expect(page.messages.map(({ author, text }) => [author, text])).toEqual([
      ["Marta Olsen", "Did the lamp arrive?"],
      ["You", "It did, this morning"],
      ["Marta Olsen", "↪ Marta Olsen: Did the lamp arrive?\nThe green one?"],
    ]);
    expect(page.conversation?.name).toBe("Marta Olsen");
  });

  it("shows edits in place and leaves deleted messages out", async () => {
    const typo = box.say(dm, marta, "See you at sevn");
    const gone = box.say(dm, marta, "Wrong chat");
    expect((await rows()).conversations[0]!.preview).toBe("Wrong chat");
    box.edit(dm, marta, typo, "See you at seven");
    box.remove(dm, marta, gone);
    // Someone else's edit of this message is not one.
    box.edit(dm, box.person("whatsapp", "joel", "Joel"), typo, "Forged");
    const { messages: shown } = await messages(dm);
    expect(shown.map(({ id }) => id)).toEqual([typo]);
    expect((await rows()).conversations[0]!.preview).not.toBe("Wrong chat");
  });

  it("describes media, and shows a picture through its own route only", async () => {
    const file = (msgtype: string, content: object) =>
      box.add(dm, { type: "m.room.message", sender: marta, content: { msgtype, ...content } });
    file("m.image", {
      body: "The lamp",
      filename: "a.png",
      url: "mxc://up-comms.internal/pic1",
      info: { mimetype: "image/png", w: 20, h: 10 },
    });
    file("m.image", { body: "b.svg", url: "mxc://up-comms.internal/pic2", info: { mimetype: "image/svg+xml" } });
    file("m.image", { body: "c.png", url: "mxc://elsewhere.example/pic3", info: { mimetype: "image/png" } });
    file("m.audio", { body: "v.ogg", "org.matrix.msc3245.voice": {} });
    file("m.file", { body: "plan.pdf" });
    const { messages: shown } = await messages(dm);
    expect(shown.map(({ text }) => text)).toEqual([
      "[photo] The lamp",
      "[photo]",
      "[photo]",
      "[voice message]",
      "[file] plan.pdf",
    ]);
    expect(shown.map(({ image }) => image)).toEqual([
      { url: `/api/matrix/accounts/${account}/media/pic1`, width: 20, height: 10 },
      ...Array(4).fill(undefined),
    ]);
    box.media.set("pic1", { type: "image/png", body: "png" });
    box.media.set("page", { type: "text/html", body: "<script>alert(1)</script>" });
    const picture = await h.call("GET", shown[0]!.image!.url);
    expect(picture.headers.get("Content-Type")).toBe("image/png");
    expect(picture.headers.get("Content-Security-Policy")).toContain("sandbox");
    expect((await h.call("GET", `/api/matrix/accounts/${account}/media/page`)).status).toBe(415);
    expect((await h.call("GET", `/api/matrix/accounts/${account}/media/..%2Fx`)).status).toBe(404);
  });

  it("reads older pages to the start", async () => {
    for (let at = 0; at < 60; at++) box.say(dm, marta, `Message ${at}`);
    const newest = await messages(dm);
    expect(newest.messages.at(-1)!.text).toBe("Message 59");
    const older = await messages(dm, newest.nextCursor!);
    expect(older.messages.at(-1)!.text).toBe(`Message ${59 - newest.messages.length}`);
    expect(older.messages[0]!.text).toBe("Message 0");
  });

  it("continues from the last sync, and starts over when the box is a new one", async () => {
    box.say(dm, marta, "One");
    await rows();
    const syncs = () => box.calls.filter((call) => call.path.endsWith("/sync"));
    expect(syncs().at(-1)!.query.get("since")).toBeNull();
    box.say(dm, marta, "Two");
    expect((await rows()).conversations[0]).toMatchObject({ preview: "Two", unreadCount: 2 });
    expect(syncs().at(-1)!.query.get("since")).toMatch(/^s\d+$/);

    const { linking } = box;
    box = createFakeBox();
    box.linking.logins.set("whatsapp", linking.logins.get("whatsapp")!);
    expect((await rows()).conversations).toEqual([]);
    expect(syncs().map((call) => call.query.get("since") !== null)).toEqual([true, false]);
  });

  it("accepts an invite from a bridge, and from no one else", async () => {
    const invited = box.room("whatsapp", "New chat", { invitedBy: box.bot("whatsapp") });
    const stranger = box.room("whatsapp", "Stranger", { invitedBy: "@eve:up-comms.internal" });
    expect((await rows()).conversations.map(({ name }) => name)).toContain("New chat");
    const joined = box.calls.filter((call) => call.path.endsWith("/join"));
    expect(joined.map((call) => decodeURIComponent(call.path))).toEqual([
      expect.stringContaining(invited),
    ]);
    expect(decodeURIComponent(joined[0]!.path)).not.toContain(stranger);
  });

  it("marks read up to the message that was seen", async () => {
    const seen = box.say(dm, marta, "One");
    box.say(dm, marta, "Two");
    await h.read("POST", `${source("whatsapp")}/read`, { conversationId: dm, upToMessageId: seen });
    expect((await rows()).conversations[0]!.unreadCount).toBe(1);
    await h.read("POST", `${source("whatsapp")}/read`, { conversationId: dm });
    expect((await rows()).conversations[0]!.unreadCount).toBe(0);
  });

  it("finds chats by name and messages by text, edits included", async () => {
    const typo = box.say(dm, marta, "Meet at the peir");
    box.edit(dm, marta, typo, "Meet at the pier");
    const other = box.room("signal", "Ravi Menon");
    box.say(other, box.person("signal", "ravi", "Ravi"), "pier two");
    const find = (q: string) =>
      h.read<CommsSearchResult>("GET", `${source("whatsapp")}/search?q=${q}`);
    expect((await find("pier")).hits).toMatchObject([
      { conversation: { id: dm }, message: { id: typo, author: "Marta Olsen", text: "Meet at the pier" } },
    ]);
    expect((await find("marta")).hits).toMatchObject([{ conversation: { id: dm }, message: null }]);
  });
});

describe("sending", () => {
  let dm: string;
  beforeEach(async () => {
    await linkWhatsApp();
    dm = box.room("whatsapp", "Marta Olsen");
    box.say(dm, box.person("whatsapp", "marta", "Marta Olsen"), "Hi");
  });
  const sent = () => box.calls.filter((call) => call.path.includes("/send/"));

  it("sends once and shows it as ours", async () => {
    box.state.sendStatus = "SUCCESS";
    const response = await send(dm);
    expect(response.status).toBe(200);
    expect((await messages(dm)).messages.at(-1)).toMatchObject({ author: "You", text: "On my way" });
    expect(sent()).toHaveLength(1);
  });

  it.each([
    ["FAIL_PERMANENT", "was not delivered", "[Not delivered to WhatsApp]"],
    ["FAIL_RETRIABLE", "may not have reached WhatsApp", "[May not have reached WhatsApp]"],
  ])("says what the bridge reports: %s", async (report, words, mark) => {
    box.state.sendStatus = report;
    const response = await send(dm);
    expect(response.status).toBe(502);
    expect(((await response.json()) as { message: string }).message).toContain(words);
    expect((await messages(dm)).messages.at(-1)!.text).toBe(`On my way\n${mark}`);
    expect(sent()).toHaveLength(1);
  });

  it("never sends again when the answer is lost", async () => {
    box.state.loseAnswer = true;
    const response = await send(dm);
    expect(response.status).toBe(503);
    expect(((await response.json()) as { message: string }).message).toContain("may or may not");
    expect(sent()).toHaveLength(1);
  });
});

describe("a box that does not answer", () => {
  it.each(["down", "starting"] as const)("leaves Gmail working while it is %s", async (mode) => {
    await h.connectGoogle(ADA);
    await linkWhatsApp();
    box.state.mode = mode;
    const response = await h.call("GET", `${source("whatsapp")}/conversations`);
    expect(response.status).toBe(503);
    expect(((await response.json()) as { message: string }).message).toContain("bridge box did not answer");
    const all = await h.read<CommsSourcesResult>("GET", "/api/sources");
    expect(all.sources.map(({ kind, status }) => `${kind} ${status}`)).toEqual([
      "gmail ready",
      "whatsapp ready",
    ]);
    const mail = `/api/sources/${encodeURIComponent(all.sources[0]!.id)}/conversations`;
    expect((await h.call("GET", mail)).status).toBe(200);
    const status = await h.read<BridgeStatus>("GET", "/api/matrix/status");
    expect(status.box).toMatchObject({ status: "ready", networks: [] });
    expect(status.box!.error).toContain("did not answer");
  });
});
