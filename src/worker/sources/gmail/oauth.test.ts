import { beforeEach, describe, expect, it, vi } from "vitest";

import type { GoogleConnectStart, GoogleFlow, GoogleStatus } from "../../../shared/account.ts";
import { ADA, makeHarness, ORIGIN, type Harness } from "../../testing/harness.ts";
import { FLOW_TTL_MS } from "./oauth.ts";

let app: Harness;
beforeEach(async () => {
  app = makeHarness();
  await app.signIn();
});

const start = () => app.read<GoogleConnectStart>("POST", "/api/google/start", {});
const flow = (id: string) => app.read<GoogleFlow>("GET", `/api/google/flows/${id}`);
const status = () => app.read<GoogleStatus>("GET", "/api/google/status");
/** The new tab has no session cookie: it is another partition than the iframe's. */
const visit = (path: string, cookie = "none=1") =>
  app.call("GET", path.replace(ORIGIN, ""), undefined, { Cookie: cookie });

/** Opens the ticket and agrees at the fake Google. Stops before the callback. */
async function agree(url: string, changes: Record<string, string> = { fake_account: ADA }) {
  const opened = await visit(url);
  const consent = new URL(opened.headers.get("Location")!);
  for (const [name, value] of Object.entries(changes)) consent.searchParams.set(name, value);
  const back = await app.google.fetch(new Request(consent));
  return {
    consent,
    cookie: opened.headers.get("Set-Cookie")!.split(";")[0]!,
    callback: back.headers.get("Location")!,
  };
}

describe("connecting Gmail", () => {
  it("works from a tab without the session, and the app sees it finish", async () => {
    const { flowId, url } = await start();
    expect((await flow(flowId)).status).toBe("waiting");
    const { consent, cookie, callback } = await agree(url);
    expect(Object.fromEntries(consent.searchParams)).toMatchObject({
      redirect_uri: `${ORIGIN}/api/google/callback`,
      response_type: "code",
      scope: "openid email https://www.googleapis.com/auth/gmail.modify",
      access_type: "offline",
      prompt: "consent",
      code_challenge_method: "S256",
    });
    const page = await visit(callback, cookie);
    expect(page.status).toBe(200);
    expect(page.headers.get("Content-Security-Policy")).toContain("default-src 'none'");
    expect(await flow(flowId)).toEqual({ status: "connected", error: null });
    expect((await status()).accounts).toMatchObject([{ email: ADA, status: "ready" }]);
  });

  it("stores no token or verifier that can be read", async () => {
    await app.connectGoogle(ADA);
    const rows = await app.app.db.prepare("SELECT * FROM accounts, google_flows").all();
    expect(rows.results).toHaveLength(1);
    expect(JSON.stringify(rows.results)).not.toContain("fake-refresh");
    expect(rows.results[0]).toMatchObject({ verifier: null, state_hash: null, ticket_hash: null });
  });

  it("opens each link and each answer once", async () => {
    const { url } = await start();
    const { cookie, callback } = await agree(url);
    expect((await visit(url)).status).toBe(400);
    expect((await visit(callback, cookie)).status).toBe(200);
    expect((await visit(callback, cookie)).status).toBe(400);
  });

  it("refuses an answer with another state, or in another browser", async () => {
    const { flowId, url } = await start();
    const { cookie, callback } = await agree(url);
    const forged = new URL(callback);
    forged.searchParams.set("state", "guessed");
    expect((await visit(forged.toString(), cookie)).status).toBe(400);
    // Someone lured into opening a callback link has no cookie for its flow.
    expect((await visit(callback)).status).toBe(400);
    expect((await visit(callback, cookie.replace(/=.*/, "=wrong"))).status).toBe(400);
    expect((await flow(flowId)).status).toBe("waiting");
    expect((await status()).accounts).toEqual([]);
  });

  it("sends the code to Google with the verifier of the same flow only", async () => {
    const [first, second] = [await agree((await start()).url), await agree((await start()).url)];
    const swapped = new URL(second.callback);
    swapped.searchParams.set("code", new URL(first.callback).searchParams.get("code")!);
    expect((await visit(swapped.toString(), second.cookie)).status).toBe(400);
    expect((await status()).accounts).toEqual([]);
  });

  it("stops when the session that asked has signed out", async () => {
    const { url } = await start();
    const { cookie, callback } = await agree(url);
    await app.call("POST", "/api/auth/logout", {});
    expect((await visit(callback, cookie)).status).toBe(400);
    await app.signIn();
    expect((await status()).accounts).toEqual([]);
  });

  it("shows a flow only to the session that asked", async () => {
    const { flowId } = await start();
    await app.connectGoogle(ADA);
    await app.signIn();
    expect(await flow(flowId)).toEqual({ status: "failed", error: "expired" });
  });

  it("expires", async () => {
    const { flowId, url } = await start();
    app.clock.now += FLOW_TTL_MS;
    expect((await visit(url)).status).toBe(400);
    expect(await flow(flowId)).toEqual({ status: "failed", error: "expired" });
  });

  it.each([
    [{ fake_account: "deny" }, "access_denied"],
    [{ fake_account: ADA, fake_scope: "none" }, "missing_scope"],
  ])("says why it failed: %o", async (changes, error) => {
    const { flowId, url } = await start();
    const { cookie, callback } = await agree(url, changes as Record<string, string>);
    expect((await visit(callback, cookie)).status).toBe(400);
    expect(await flow(flowId)).toEqual({ status: "failed", error });
    expect((await status()).accounts).toEqual([]);
  });

  it("connects one account twice as one account", async () => {
    await app.connectGoogle(ADA);
    const [before] = (await status()).accounts;
    await app.connectGoogle(ADA, before!.id);
    expect((await status()).accounts).toEqual([before]);
  });

  it("removes an account with its tokens, and tells Google", async () => {
    await app.connectGoogle(ADA);
    const [account] = (await status()).accounts;
    const fetched = vi.spyOn(app.app, "fetch");
    await app.read("DELETE", `/api/google/accounts/${account!.id}`);
    expect((await status()).accounts).toEqual([]);
    const left = await app.app.db.prepare("SELECT * FROM accounts").all();
    expect(left.results).toEqual([]);
    expect(fetched.mock.calls.map(([request]) => request.url)).toEqual([
      "https://oauth.fake.example/revoke",
    ]);
  });
});

describe("a missing setting", () => {
  it.each(["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "ENCRYPTION_KEY"])(
    "%s is named, and connecting is refused",
    async (name) => {
      app = makeHarness({ [name]: "" });
      await app.signIn();
      expect((await status()).missing).toEqual([name]);
      expect((await status()).redirectUri).toBe(`${ORIGIN}/api/google/callback`);
      const response = await app.call("POST", "/api/google/start", {});
      expect(response.status).toBe(503);
      expect(((await response.json()) as { message: string }).message).toContain(name);
    },
  );
});
