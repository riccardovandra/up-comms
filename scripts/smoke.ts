#!/usr/bin/env bun
// End-to-end check of a deployed UP Comms: the page and its policy, sign-in, the
// session rules, the token check on /mcp, the source list and the Gmail settings.
// It reads no mail and leaves nothing behind but an unused sign-in link, which
// expires in 10 minutes.
//   ADMIN_PASSWORD=... bun scripts/smoke.ts https://up-comms.example.workers.dev
// Prints a line per step and never prints the password, the session or a link.

const base = process.argv[2]?.replace(/\/+$/, "");
const password = process.env.ADMIN_PASSWORD;
if (!base || !URL.canParse(base) || !password) {
  console.error("Usage: ADMIN_PASSWORD=<password> bun scripts/smoke.ts <base-url>");
  process.exit(2);
}

class StepFailure extends Error {}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new StepFailure(message);
}

let session = "";
let failures = 0;

const call = (method: string, path: string, body?: unknown, headers: HeadersInit = {}) =>
  fetch(`${base}${path}`, {
    method,
    redirect: "manual",
    headers: {
      Cookie: session,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

/** Calls the API. Failure messages name the status and error code only. */
async function read<T>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await call(method, path, body);
  const data = (await response.json().catch(() => ({}))) as { error?: string };
  check(response.ok, `${method} ${path}: ${response.status} ${data.error ?? ""}`.trim());
  return data as T;
}

async function step(name: string, run: () => Promise<void>): Promise<boolean> {
  try {
    await run();
    console.log(`PASS ${name}`);
    return true;
  } catch (cause) {
    failures += 1;
    console.log(
      `FAIL ${name}: ${cause instanceof StepFailure ? cause.message : "unexpected error"}`,
    );
    return false;
  }
}

await step("the page loads with its framing and script policy", async () => {
  for (const path of ["/", "/settings"]) {
    const response = await call("GET", path);
    const policy = response.headers.get("Content-Security-Policy") ?? "";
    check(response.status === 200, `${path}: ${response.status}`);
    check(policy.startsWith("frame-ancestors "), `${path} has no frame-ancestors`);
    check(policy.includes("script-src 'self'"), `${path} has no script policy`);
    const script = /src="(\/assets\/[^"]+\.js)"/.exec(await response.text())?.[1];
    check(script, `${path} names no script`);
    check((await call("GET", script)).status === 200, "the app's script is missing");
  }
});

await step("the API is closed without a session", async () => {
  for (const path of ["/api/me", "/api/sources", "/api/google/status"]) {
    check((await call("GET", path)).status === 401, `${path} is open`);
  }
});

const signedIn = await step("the admin password signs in", async () => {
  const response = await call("POST", "/api/auth/password", { password });
  check(response.ok, `sign-in: ${response.status}`);
  const cookie = response.headers.get("Set-Cookie") ?? "";
  for (const part of ["HttpOnly", "Secure", "SameSite=None", "Partitioned"]) {
    check(cookie.includes(part), `the session cookie is not ${part}`);
  }
  session = cookie.split(";")[0]!;
  await read("GET", "/api/me");
});

if (signedIn) {
  await step("a write from another site is refused", async () => {
    const response = await call("POST", "/api/google/start", {}, { Origin: "https://example.com" });
    check(response.status === 403, `answered ${response.status}`);
  });

  await step("/mcp wants a token, and the session is not one", async () => {
    const ping = { jsonrpc: "2.0", id: 1, method: "ping" };
    const response = await call("POST", "/mcp", ping);
    check(response.status === 401, `answered ${response.status}`);
    check(response.headers.get("WWW-Authenticate")?.startsWith("Bearer "), "it names no scheme");
    const { url } = await read<{ url: string }>("GET", "/api/tokens");
    console.log(`     agents connect to ${url}`);
  });

  await step("the accounts are listed from the database", async () => {
    const { sources, errors } = await read<{ sources: Array<unknown>; errors: Array<unknown> }>(
      "GET",
      "/api/sources",
    );
    check(Array.isArray(sources) && errors.length === 0, "a network could not be listed");
    console.log(`     ${sources.length} connected`);
  });

  await step("Gmail says what is missing, or starts a sign-in with Google", async () => {
    const { missing, redirectUri } = await read<{ missing: Array<string>; redirectUri: string }>(
      "GET",
      "/api/google/status",
    );
    check(redirectUri.endsWith("/api/google/callback"), "the redirect URL is wrong");
    console.log(`     redirect URL ${redirectUri}`);
    if (missing.length > 0) {
      console.log(`     not set: ${missing.join(", ")}`);
      check((await call("POST", "/api/google/start", {})).status === 503, "it started anyway");
      return;
    }
    const { flowId, url } = await read<{ flowId: string; url: string }>(
      "POST",
      "/api/google/start",
      {},
    );
    const opened = await fetch(url, { redirect: "manual" });
    const target = new URL(opened.headers.get("Location") ?? "about:blank");
    check(opened.status === 302, `the link answered ${opened.status}`);
    check(target.searchParams.get("redirect_uri") === redirectUri, "the redirect URL differs");
    check(target.searchParams.get("code_challenge_method") === "S256", "no PKCE");
    check((await fetch(url, { redirect: "manual" })).status === 400, "the link works twice");
    const flow = await read<{ status: string }>("GET", `/api/google/flows/${flowId}`);
    check(flow.status === "waiting", `the sign-in is ${flow.status}`);
  });

  await step("signing out ends the session", async () => {
    await read("POST", "/api/auth/logout", {});
    check((await call("GET", "/api/me")).status === 401, "the session still works");
  });
}

console.log(failures === 0 ? "All checks passed" : `${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
