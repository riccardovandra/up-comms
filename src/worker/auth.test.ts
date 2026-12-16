import { describe, expect, it } from "vitest";

import {
  ADMIN_LOGIN_MAX_ATTEMPTS,
  ADMIN_LOGIN_WINDOW_MS,
  LOGIN_CODE_MAX_ATTEMPTS,
  LOGIN_CODE_RESEND_INTERVAL_MS,
  LOGIN_CODE_TTL_MS,
  SESSION_TTL_MS,
  isUsableAdminPassword,
} from "./auth.ts";
import { makeHarness, OWNER, PASSWORD } from "./testing/harness.ts";

const password = (value: string) => ["POST", "/api/auth/password", { password: value }] as const;

describe("the admin password", () => {
  it("signs in with a cookie that works inside another site's iframe", async () => {
    const app = makeHarness();
    expect((await app.call("GET", "/api/me")).status).toBe(401);
    const response = await app.call(...password(PASSWORD));
    const cookie = response.headers.get("Set-Cookie")!;
    for (const part of ["HttpOnly", "Secure", "SameSite=None", "Partitioned", "Path=/"]) {
      expect(cookie).toContain(part);
    }
    await app.signIn();
    expect(await app.read("GET", "/api/me")).toEqual({ email: null });
  });

  it("locks every guess out once the budget is spent, and recovers after the window", async () => {
    const app = makeHarness();
    for (let guess = 0; guess < ADMIN_LOGIN_MAX_ATTEMPTS; guess++) {
      expect((await app.call(...password("wrong-password"))).status).toBe(401);
    }
    expect((await app.call(...password(PASSWORD))).status).toBe(429);
    app.clock.now += ADMIN_LOGIN_WINDOW_MS;
    expect((await app.call(...password(PASSWORD))).status).toBe(200);
  });

  it("counts guesses made at the same time", async () => {
    const app = makeHarness();
    const statuses = await Promise.all(
      Array.from({ length: 15 }, async () => (await app.call(...password("wrong"))).status),
    );
    expect(statuses.filter((status) => status === 401)).toHaveLength(ADMIN_LOGIN_MAX_ATTEMPTS);
  });

  it("is off when it is missing or short", () => {
    expect(isUsableAdminPassword(undefined)).toBe(false);
    expect(isUsableAdminPassword("short")).toBe(false);
    expect(isUsableAdminPassword(" ".repeat(20))).toBe(false);
    expect(isUsableAdminPassword(PASSWORD)).toBe(true);
  });
});

describe("email codes", () => {
  const ask = (email: string) => ["POST", "/api/auth/request-code", { email }] as const;
  const verify = (code: string, email = OWNER) =>
    ["POST", "/api/auth/verify", { email, code }] as const;

  it("signs the owner in once per code", async () => {
    const app = makeHarness();
    await app.call(...ask(` ${OWNER.toUpperCase()} `));
    expect((await app.call(...verify(app.codes[0]!))).status).toBe(200);
    expect((await app.call(...verify(app.codes[0]!))).status).toBe(401);
  });

  it("answers the same for a stranger, and sends nothing", async () => {
    const app = makeHarness();
    const [owner, stranger] = [
      await app.call(...ask(OWNER)),
      await app.call(...ask("stranger@s0-fixture.example")),
    ];
    expect([stranger.status, await stranger.text()]).toEqual([owner.status, await owner.text()]);
    expect(app.codes).toHaveLength(1);
  });

  it("burns a code after too many guesses or too long", async () => {
    const app = makeHarness();
    await app.call(...ask(OWNER));
    const wrong = app.codes[0] === "000000" ? "111111" : "000000";
    for (let guess = 0; guess < LOGIN_CODE_MAX_ATTEMPTS; guess++) await app.call(...verify(wrong));
    expect((await app.call(...verify(app.codes[0]!))).status).toBe(401);
    app.clock.now += LOGIN_CODE_RESEND_INTERVAL_MS;
    await app.call(...ask(OWNER));
    app.clock.now += LOGIN_CODE_TTL_MS;
    expect((await app.call(...verify(app.codes[1]!))).status).toBe(401);
  });
});

describe("a session", () => {
  it("ends on sign-out and when it expires", async () => {
    const app = makeHarness();
    const cookie = await app.signIn();
    await app.call("POST", "/api/auth/logout", {});
    expect((await app.call("GET", "/api/me", undefined, { Cookie: cookie })).status).toBe(401);
    await app.signIn();
    app.clock.now += SESSION_TTL_MS;
    expect((await app.call("GET", "/api/me")).status).toBe(401);
  });

  it("cannot be used by another site's page", async () => {
    const app = makeHarness();
    await app.signIn();
    const path = "/api/google/start";
    expect(
      (await app.call("POST", path, {}, { Origin: "https://evil.example" })).status,
    ).toBe(403);
    // A form needs no CORS preflight, so anything that is not JSON is refused.
    expect((await app.call("POST", path)).status).toBe(403);
    expect((await app.call("POST", path, {})).status).toBe(201);
  });

  it("is needed for every route but sign-in and the two Google redirects", async () => {
    const app = makeHarness();
    for (const path of ["/api/sources", "/api/google/status", "/api/nothing"]) {
      expect((await app.call("GET", path)).status).toBe(401);
    }
  });
});
