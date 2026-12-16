import { createFakeGoogle, type FakeGoogle } from "../../../scripts/fake/google.ts";
import { accountStore } from "../accounts.ts";
import { handleApi, type SignInDeps } from "../api.ts";
import { parseOwnerEmails } from "../auth.ts";
import type { Env } from "../env.ts";
import type { AppContext } from "../http.ts";
import { openVault } from "../vault.ts";
import { makeTestD1 } from "./sqliteD1.ts";

export const ORIGIN = "https://comms.example";
export const OWNER = "owner@s0-fixture.example";
export const PASSWORD = "a-long-test-password";
export const ADA = "ada@north-fixture.example";
export const ATELIER = "ada@atelier-fixture.example";

const GOOGLE = {
  GOOGLE_CLIENT_ID: "fake-client-id",
  GOOGLE_CLIENT_SECRET: "fake-client-secret",
  GOOGLE_ACCOUNTS_URL: "https://accounts.fake.example",
  GOOGLE_OAUTH_URL: "https://oauth.fake.example",
  GOOGLE_GMAIL_URL: "https://gmail.fake.example",
};

export interface Harness {
  readonly app: AppContext;
  readonly google: FakeGoogle;
  readonly codes: Array<string>;
  readonly clock: { now: number };
  /** A request from the app's own page, with the session cookie once signed in. */
  call(method: string, path: string, body?: unknown, headers?: HeadersInit): Promise<Response>;
  /** The same, as JSON. Fails the test on an error status. */
  read<T>(method: string, path: string, body?: unknown): Promise<T>;
  signIn(): Promise<string>;
  /** Goes through the whole Google sign-in, as a person would. */
  connectGoogle(account: string, accountId?: string): Promise<{ flowId: string; page: Response }>;
}

/** The whole API over the real migrations and the fake Google, without a network. */
export function makeHarness(env: Partial<Env> = {}): Harness {
  const clock = { now: Date.now() };
  const google = createFakeGoogle();
  const codes: Array<string> = [];
  const db = makeTestD1();
  const merged = {
    DB: db,
    ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef",
    ...GOOGLE,
    ...env,
  } as Env;
  const now = () => clock.now;
  const app: AppContext = {
    env: merged,
    db,
    accounts: accountStore(db, () => openVault(merged.ENCRYPTION_KEY), now),
    publicOrigin: ORIGIN,
    owners: parseOwnerEmails(OWNER),
    now,
    fetch: google.fetch,
    waitUntil: () => undefined,
  };
  const deps: SignInDeps = {
    emailEnabled: true,
    adminPassword: PASSWORD,
    sendLoginCode: async (_email, code) => codes.push(code),
  };
  let cookie = "";

  const call: Harness["call"] = (method, path, body, headers = {}) => {
    const all = new Headers(headers);
    if (cookie && !all.has("Cookie")) all.set("Cookie", cookie);
    if (!all.has("Origin") && method !== "GET") all.set("Origin", ORIGIN);
    if (body !== undefined) all.set("Content-Type", "application/json");
    const request = new Request(`${ORIGIN}${path}`, {
      method,
      headers: all,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return handleApi(request, app, deps);
  };

  const read: Harness["read"] = async (method, path, body) => {
    const response = await call(method, path, body);
    if (!response.ok) {
      throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
    }
    return response.json();
  };

  return {
    app,
    google,
    codes,
    clock,
    call,
    read,
    async signIn() {
      const response = await call("POST", "/api/auth/password", { password: PASSWORD });
      cookie = response.headers.get("Set-Cookie")!.split(";")[0]!;
      return cookie;
    },
    async connectGoogle(account, accountId) {
      const { flowId, url } = await read<{ flowId: string; url: string }>(
        "POST",
        "/api/google/start",
        accountId ? { accountId } : {},
      );
      const opened = await call("GET", url.slice(ORIGIN.length), undefined, { Cookie: "none=1" });
      const flowCookie = opened.headers.get("Set-Cookie")!.split(";")[0]!;
      const consent = new URL(opened.headers.get("Location")!);
      consent.searchParams.set("fake_account", account);
      const back = await google.fetch(new Request(consent));
      const page = await call(
        "GET",
        back.headers.get("Location")!.slice(ORIGIN.length),
        undefined,
        { Cookie: flowCookie },
      );
      return { flowId, page };
    },
  };
}
