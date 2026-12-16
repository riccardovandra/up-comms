import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createFakeBox, FAKE_KEY, FAKE_OWNER, type FakeBox } from "../../../scripts/fake/bridge-box.ts";
import { LIVE_NOT_NOW, type LiveMessage } from "../../shared/live.ts";
import { MATRIX_NETWORK, matrixClient, sealBoxKey } from "../sources/matrix/client.ts";
import { makeHarness, type Harness } from "../testing/harness.ts";
import { LiveFeed, type FeedSocket } from "./feed.ts";

const BOX = "https://box.s2-fixture.example";

class Tab implements FeedSocket {
  readonly heard: Array<LiveMessage> = [];
  closed: number | null = null;
  raw = "";
  send(message: string) {
    this.raw += message;
    this.heard.push(JSON.parse(message) as LiveMessage);
  }
  close(code: number) {
    this.closed = code;
  }
  get kinds() {
    return this.heard.map((message) =>
      message.type === "changed" ? `changed ${message.sources.join()}` : message.type,
    );
  }
}

let box: FakeBox;
let h: Harness;
let account: string;
let feed: LiveFeed;

beforeEach(async () => {
  box = createFakeBox();
  h = makeHarness();
  Object.assign(h.app, { fetch: box.fetch });
  const save = { network: MATRIX_NETWORK, externalId: BOX, name: "box" };
  const secret = sealBoxKey({ key: FAKE_KEY, userId: FAKE_OWNER });
  account = (await h.app.accounts.save({ ...save, secret })).id;
  feed = new LiveFeed({
    async open() {
      const found = await h.app.accounts.get(MATRIX_NETWORK, account);
      return found?.status === "ready" ? matrixClient(h.app, found) : null;
    },
    sourceId: (network) => network,
    wait: () => new Promise((resolve) => setTimeout(resolve, 1)),
  });
});

const tabs: Array<Tab> = [];
const open = () => {
  const tab = new Tab();
  tabs.push(tab);
  void feed.add(tab);
  return tab;
};
afterEach(() => {
  for (const tab of tabs.splice(0)) feed.remove(tab);
});
const listening = () => vi.waitFor(() => expect(box.state.openSyncs).toBe(1));

describe("LiveFeed", () => {
  it("asks the box nothing until a tab is open, and stops with the last one", async () => {
    expect(box.calls).toEqual([]);
    const first = open();
    await listening();
    const second = open();
    expect(second.kinds).toEqual(["ready"]);
    expect(box.state.openSyncs).toBe(1);
    feed.remove(first);
    expect(box.state.openSyncs).toBe(1);
    feed.remove(second);
    await vi.waitFor(() => expect(box.state.openSyncs).toBe(0));
    expect(feed.running).toBe(false);
    const { syncs } = box.state;
    box.say(box.room("whatsapp", "Marta Olsen"), box.person("whatsapp", "marta", "Marta"), "Hi");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(box.state.syncs).toBe(syncs);
  });

  it("starts again for a tab that comes back at once", async () => {
    const first = open();
    await listening();
    feed.remove(first);
    const second = open();
    await vi.waitFor(() => expect(second.kinds).toContain("ready"));
    expect(feed.running).toBe(true);
    await listening();
  });

  it("says which source changed and never what was written", async () => {
    const marta = box.person("whatsapp", "marta", "Marta Olsen");
    const dm = box.room("whatsapp", "Marta Olsen");
    const ravi = box.room("signal", "Ravi Menon");
    const tab = open();
    await listening();
    box.say(dm, marta, "The secret recipe");
    await vi.waitFor(() => expect(tab.kinds).toContain("changed whatsapp"));
    await listening();
    box.say(ravi, FAKE_OWNER, "Sent from the phone");
    await vi.waitFor(() => expect(tab.kinds).toContain("changed signal"));
    expect(tab.raw).not.toMatch(/secret|phone|Marta/);
  });

  it("notices new chats and what was read on the phone, not the bridge's own rooms", async () => {
    const dm = box.room("whatsapp", "Marta Olsen");
    const management = box.room("signal", "Signal", { bridged: false });
    const tab = open();
    await listening();
    box.say(management, box.bot("signal"), "Notice");
    await vi.waitFor(() => expect(tab.kinds).toContain("alive"));
    expect(tab.kinds.filter((kind) => kind.startsWith("changed"))).toEqual([]);
    await listening();
    box.room("telegram", "Ines Duarte");
    await vi.waitFor(() => expect(tab.kinds).toContain("changed telegram"));
    await listening();
    const receipt = { "$s2-fixture": { "m.read": { [FAKE_OWNER]: { ts: 1 } } } };
    box.add(dm, { type: "m.receipt", sender: FAKE_OWNER, content: receipt });
    await vi.waitFor(() => expect(tab.kinds).toContain("changed whatsapp"));
  });

  it("goes on from where it was after the box was away", async () => {
    const dm = box.room("whatsapp", "Marta Olsen");
    const tab = open();
    await listening();
    box.state.mode = "down";
    box.drop();
    await vi.waitFor(() => expect(box.state.openSyncs).toBe(0));
    box.say(dm, box.person("whatsapp", "marta", "Marta"), "While you were away");
    box.state.mode = "ok";
    await vi.waitFor(() => expect(tab.kinds).toContain("changed whatsapp"));
    expect(tab.closed).toBeNull();
  });

  it("closes the tabs when the key no longer works or the box was disconnected", async () => {
    const tab = open();
    await listening();
    box.state.key = "s2-fixture-new-key";
    box.drop();
    await vi.waitFor(() => expect(tab.closed).toBe(LIVE_NOT_NOW));
    await vi.waitFor(() => expect(feed.running).toBe(false));
    expect((await h.app.accounts.get(MATRIX_NETWORK, account))?.status).toBe("needs_sign_in");

    await h.app.accounts.remove(MATRIX_NETWORK, account);
    const late = open();
    await vi.waitFor(() => expect(late.closed).toBe(LIVE_NOT_NOW));
  });
});

describe("/api/live", () => {
  const started: Array<string> = [];
  beforeEach(() => {
    started.length = 0;
    Object.assign(h.app.env, {
      LIVE_ROOM: {
        idFromName: (name: string) => name,
        get: (id: string) => ({
          fetch: async () => (started.push(id), new Response("socket")),
        }),
      },
    });
  });
  const socket = (id: string, headers: HeadersInit = {}) =>
    h.call("GET", `/api/live/${id}`, undefined, { Upgrade: "websocket", ...headers });

  it("opens a socket for a connected account only, from this app only", async () => {
    const own = { Origin: "https://comms.example" };
    expect((await socket(account, own)).status).toBe(401);
    await h.signIn();
    expect(await h.read("GET", "/api/live")).toEqual({ accounts: [account] });
    expect((await socket(account, { Origin: "https://evil.example" })).status).toBe(403);
    expect((await socket(account)).status).toBe(403);
    expect((await socket("made-up", own)).status).toBe(404);
    expect((await h.call("GET", `/api/live/${account}`)).status).toBe(426);
    expect(started).toEqual([]);
    expect((await socket(account, own)).status).toBe(200);
    expect(started).toEqual([account]);
  });

  it("offers nothing without the binding", async () => {
    await h.signIn();
    Object.assign(h.app.env, { LIVE_ROOM: undefined });
    expect(await h.read("GET", "/api/live")).toEqual({ accounts: [] });
  });
});
