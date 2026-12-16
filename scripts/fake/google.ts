#!/usr/bin/env bun
/**
 * A pretend Google for local development and tests: sign-in, tokens and the
 * Gmail endpoints the app calls, with the invented mail in `mail.ts`. It checks
 * what Google checks (client, redirect URL, PKCE, scopes) and keeps everything
 * in memory. Never point a deployment at it.
 *
 *   bun scripts/fake/google.ts            listens on http://localhost:8801
 *
 * Open that address for the accounts, the mode switches and what was sent.
 * The app finds it through GOOGLE_ACCOUNTS_URL, GOOGLE_OAUTH_URL and
 * GOOGLE_GMAIL_URL in `.dev.vars` (see `.dev.vars.example`).
 *
 * Control (all GET, so a browser or curl will do; `account` is an address):
 *   /fake/mode?account=<a>&mode=ok|error|slow[&delay=8000]
 *   /fake/mode?account=<a>&mode=revoked    ends every token; signing in again works
 *   /fake/deliver?account=<a>[&subject=&text=]   a new unread message
 *   /fake/state                            modes, sends and drafts, as JSON
 *   /fake/reset                            back to the start, every token ended
 */
import { createHash, randomUUID } from "node:crypto";

import { FIXTURE_ACCOUNTS, type FixtureMessage } from "./mail.ts";

export type FakeMode = "ok" | "slow" | "error";

/** A message the app sent or saved, with its MIME taken apart so a test can check it. */
export interface RecordedMail {
  readonly kind: "send" | "draft";
  readonly account: string;
  readonly threadId: string | null;
  readonly headers: Readonly<Record<string, string>>;
  readonly text: string;
  readonly raw: string;
}

interface Header {
  readonly name: string;
  readonly value: string;
}

interface StoredMessage {
  readonly id: string;
  readonly headers: ReadonlyArray<Header>;
  readonly payload: Record<string, unknown>;
  readonly text: string;
  readonly time: number;
  labels: Set<string>;
}

interface StoredThread {
  readonly id: string;
  historyId: number;
  readonly messages: Array<StoredMessage>;
}

interface Account {
  readonly email: string;
  readonly name: string;
  readonly threads: Map<string, StoredThread>;
  mode: FakeMode;
  delayMs: number;
}

interface Grant {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly challenge: string;
  readonly scope: string;
  readonly account: string;
}

const base64Url = (text: string | Uint8Array) => Buffer.from(text).toString("base64url");
const json = (body: unknown, status = 200) => Response.json(body, { status });
const googleError = (status: number, reason: string, message: string) =>
  json({ error: { code: status, message, errors: [{ reason, message }] } }, status);

const escapeHtml = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");

const page = (title: string, body: string) =>
  new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(title)}</title><style>body{font:15px/1.6 system-ui;max-width:46rem;margin:6vh auto;padding:0 1rem}a{display:inline-block;margin-right:1rem}</style><h1>${escapeHtml(title)}</h1>${body}`,
    { headers: { "Content-Type": "text/html; charset=utf-8" } },
  );

function payloadOf(message: FixtureMessage, headers: ReadonlyArray<Header>) {
  const part = (mimeType: string, text: string) => ({
    mimeType,
    filename: "",
    headers: [
      { name: "Content-Type", value: `${mimeType}; charset="${message.charset ?? "UTF-8"}"` },
    ],
    body: {
      size: text.length,
      data: base64Url(message.charset ? Buffer.from(text, "latin1") : text),
    },
  });
  const bodies = [
    ...(message.text === undefined ? [] : [part("text/plain", message.text)]),
    ...(message.html === undefined ? [] : [part("text/html", message.html)]),
  ];
  const body =
    bodies.length === 1
      ? bodies[0]!
      : { mimeType: "multipart/alternative", filename: "", headers: [], parts: bodies };
  const root = message.attachments
    ? {
        mimeType: "multipart/mixed",
        filename: "",
        headers: [],
        parts: [
          body,
          ...message.attachments.map((filename) => ({
            mimeType: "application/octet-stream",
            filename,
            headers: [
              { name: "Content-Disposition", value: `attachment; filename="${filename}"` },
            ],
            body: { attachmentId: `s0-fixture-${filename}`, size: 1_024 },
          })),
        ],
      }
    : body;
  return { ...root, headers: [...headers, ...root.headers] };
}

const snippetOf = (message: StoredMessage) =>
  escapeHtml(message.text.replace(/\s+/g, " ").slice(0, 160));

/** Takes apart the one shape of MIME the app builds, failing loudly on anything else. */
function readMime(raw: string): { headers: Record<string, string>; text: string } {
  const mime = Buffer.from(raw, "base64url").toString("utf8");
  const split = mime.indexOf("\r\n\r\n");
  if (split === -1) throw new Error("no header end");
  const headers: Record<string, string> = {};
  for (const line of mime.slice(0, split).replace(/\r\n[ \t]+/g, " ").split("\r\n")) {
    const at = line.indexOf(":");
    if (at <= 0) throw new Error("bad header line");
    const value = line
      .slice(at + 1)
      .trim()
      .replace(/\?=\s+=\?/g, "?==?")
      .replace(/=\?UTF-8\?B\?([^?]*)\?=/g, (_word, data: string) =>
        Buffer.from(data, "base64").toString("utf8"),
      );
    headers[line.slice(0, at).toLowerCase()] = value;
  }
  return { headers, text: Buffer.from(mime.slice(split + 4), "base64").toString("utf8") };
}

export interface FakeGoogle {
  readonly fetch: (request: Request) => Promise<Response>;
  readonly mail: ReadonlyArray<RecordedMail>;
  /** Every Gmail API call, as `METHOD /path`. */
  readonly calls: ReadonlyArray<string>;
  setMode(account: string, mode: FakeMode | "revoked", delayMs?: number): void;
  deliver(account: string, message?: Partial<FixtureMessage>): string;
  /** Ends access tokens only, so the next call has to refresh. */
  expireAccessTokens(): void;
  reset(): void;
}

export function createFakeGoogle(
  options: { readonly clientId?: string; readonly clientSecret?: string } = {},
): FakeGoogle {
  const clientId = options.clientId ?? "fake-client-id";
  const clientSecret = options.clientSecret ?? "fake-client-secret";
  const accounts = new Map<string, Account>();
  const codes = new Map<string, Grant>();
  const refreshTokens = new Map<string, string>();
  const accessTokens = new Map<string, string>();
  const mail: Array<RecordedMail> = [];
  const calls: Array<string> = [];
  let counter = 0;

  function store(account: Account, threadId: string, message: FixtureMessage): StoredMessage {
    counter += 1;
    const thread = account.threads.get(threadId) ?? { id: threadId, historyId: 0, messages: [] };
    account.threads.set(threadId, thread);
    const id = `${threadId}-m${thread.messages.length + 1}`;
    const time = Date.now() - message.minutesAgo * 60_000;
    const earlier = thread.messages.map((one) => `<${one.id}@s0-fixture.example>`);
    const headers: Array<Header> = [
      { name: "From", value: message.from },
      { name: "To", value: message.to },
      ...(message.cc ? [{ name: "Cc", value: message.cc }] : []),
      ...(message.replyTo ? [{ name: "Reply-To", value: message.replyTo }] : []),
      { name: "Subject", value: message.subject },
      { name: "Date", value: new Date(time).toUTCString() },
      { name: "Message-ID", value: `<${id}@s0-fixture.example>` },
      ...(earlier.length > 0
        ? [
            { name: "In-Reply-To", value: earlier.at(-1)! },
            { name: "References", value: earlier.join(" ") },
          ]
        : []),
    ];
    const stored: StoredMessage = {
      id,
      headers,
      payload: payloadOf(message, headers),
      text: message.text ?? (message.html ?? "").replace(/<[^>]*>/g, " "),
      time,
      labels: new Set(["INBOX", ...(message.unread ? ["UNREAD"] : [])]),
    };
    thread.messages.push(stored);
    thread.historyId = counter;
    return stored;
  }

  function reset(): void {
    accounts.clear();
    codes.clear();
    refreshTokens.clear();
    accessTokens.clear();
    mail.length = 0;
    calls.length = 0;
    for (const fixture of FIXTURE_ACCOUNTS) {
      const account: Account = {
        email: fixture.email,
        name: fixture.name,
        threads: new Map(),
        mode: "ok",
        delayMs: 8_000,
      };
      accounts.set(fixture.email, account);
      for (const thread of fixture.threads) {
        for (const message of thread.messages) store(account, thread.id, message);
      }
    }
  }
  reset();

  const dropTokens = (tokens: Map<string, string>, email: string) => {
    for (const [token, owner] of tokens) if (owner === email) tokens.delete(token);
  };

  function setMode(email: string, mode: FakeMode | "revoked", delayMs = 8_000): void {
    const account = accounts.get(email);
    if (!account) throw new Error(`no such account: ${email}`);
    if (mode === "revoked") {
      dropTokens(refreshTokens, email);
      dropTokens(accessTokens, email);
      account.mode = "ok";
      return;
    }
    account.mode = mode;
    account.delayMs = delayMs;
  }

  function deliver(email: string, message: Partial<FixtureMessage> = {}): string {
    const account = accounts.get(email);
    if (!account) throw new Error(`no such account: ${email}`);
    const threadId = `s0-fixture-new-${counter + 1}`;
    store(account, threadId, {
      from: "Robin Vale <robin@new-fixture.example>",
      to: `${account.name} <${email}>`,
      subject: "A new message",
      text: "This one just arrived.",
      minutesAgo: 0,
      unread: true,
      ...message,
    });
    return threadId;
  }

  function authorize(url: URL): Response {
    const params = url.searchParams;
    const problem =
      params.get("client_id") !== clientId
        ? "invalid_client: unknown client_id"
        : params.get("response_type") !== "code"
          ? "invalid_request: response_type"
          : params.get("code_challenge_method") !== "S256" || !params.get("code_challenge")
            ? "invalid_request: PKCE"
            : !URL.canParse(params.get("redirect_uri") ?? "") ||
                !new URL(params.get("redirect_uri")!).pathname.endsWith("/api/google/callback")
              ? "redirect_uri_mismatch"
              : !params.get("state")
                ? "invalid_request: state"
                : params.get("access_type") !== "offline" || params.get("prompt") !== "consent"
                  ? "no refresh token would be returned"
                  : null;
    if (problem) return new Response(`Error 400: ${problem}`, { status: 400 });

    const back = (answer: Record<string, string>) => {
      const target = new URL(params.get("redirect_uri")!);
      target.search = new URLSearchParams({ state: params.get("state")!, ...answer }).toString();
      return new Response(null, { status: 302, headers: { Location: target.toString() } });
    };
    const choice = params.get("fake_account");
    if (choice === "deny") return back({ error: "access_denied" });
    if (choice) {
      if (!accounts.has(choice)) return new Response("Error 400: no such account", { status: 400 });
      const code = `fake-code-${randomUUID()}`;
      const scope =
        params.get("fake_scope") === "none" ? "openid email" : (params.get("scope") ?? "");
      codes.set(code, {
        clientId,
        redirectUri: params.get("redirect_uri")!,
        challenge: params.get("code_challenge")!,
        scope,
        account: choice,
      });
      return back({ code, scope });
    }
    const link = (extra: Record<string, string>, label: string) => {
      const next = new URL(url);
      for (const [name, value] of Object.entries(extra)) next.searchParams.set(name, value);
      return `<p><a href="${escapeHtml(next.pathname + next.search)}">${escapeHtml(label)}</a></p>`;
    };
    const hint = params.get("login_hint");
    return page(
      "Fake Google sign-in",
      `<p>Choose an account${hint ? ` (asked for ${escapeHtml(hint)})` : ""}. Nothing here is real.</p>` +
        [...accounts.keys()].map((email) => link({ fake_account: email }, email)).join("") +
        link({ fake_account: [...accounts.keys()][0]!, fake_scope: "none" }, "Sign in without giving mail access") +
        link({ fake_account: "deny" }, "Cancel"),
    );
  }

  async function token(request: Request): Promise<Response> {
    const form = new URLSearchParams(await request.text());
    if (form.get("client_id") !== clientId || form.get("client_secret") !== clientSecret) {
      return json({ error: "invalid_client" }, 401);
    }
    const access = (email: string) => {
      const value = `fake-access-${randomUUID()}`;
      accessTokens.set(value, email);
      return { access_token: value, expires_in: 3_599, token_type: "Bearer" };
    };
    if (form.get("grant_type") === "refresh_token") {
      const email = refreshTokens.get(form.get("refresh_token") ?? "");
      return email ? json(access(email)) : json({ error: "invalid_grant" }, 400);
    }
    const grant = codes.get(form.get("code") ?? "");
    codes.delete(form.get("code") ?? "");
    const challenge = createHash("sha256")
      .update(form.get("code_verifier") ?? "")
      .digest("base64url");
    if (
      !grant ||
      grant.redirectUri !== form.get("redirect_uri") ||
      grant.challenge !== challenge
    ) {
      return json({ error: "invalid_grant" }, 400);
    }
    const refresh = `fake-refresh-${randomUUID()}`;
    refreshTokens.set(refresh, grant.account);
    const claims = {
      iss: "https://accounts.google.com",
      aud: clientId,
      sub: `s0-fixture-${grant.account}`,
      email: grant.account,
    };
    return json({
      ...access(grant.account),
      refresh_token: refresh,
      scope: grant.scope,
      id_token: `${base64Url('{"alg":"none"}')}.${base64Url(JSON.stringify(claims))}.fake`,
    });
  }

  const threadJson = (thread: StoredThread, params: URLSearchParams) => {
    const format = params.get("format") ?? "full";
    const wanted = params.getAll("metadataHeaders").map((name) => name.toLowerCase());
    return {
      id: thread.id,
      historyId: String(thread.historyId),
      messages: thread.messages.map((message) => ({
        id: message.id,
        threadId: thread.id,
        labelIds: [...message.labels],
        internalDate: String(message.time),
        snippet: snippetOf(message),
        ...(format === "full" ? { payload: message.payload } : {}),
        ...(format === "metadata"
          ? {
              payload: {
                headers: message.headers.filter((header) =>
                  wanted.includes(header.name.toLowerCase()),
                ),
              },
            }
          : {}),
      })),
    };
  };

  const latest = (thread: StoredThread) => thread.messages.at(-1)?.time ?? 0;
  const pageOf = <T>(items: ReadonlyArray<T>, params: URLSearchParams) => {
    const start = Number(params.get("pageToken") ?? 0);
    const end = start + Number(params.get("maxResults") ?? 100);
    return {
      items: items.slice(start, end),
      next: end < items.length ? { nextPageToken: String(end) } : {},
    };
  };

  function record(account: Account, kind: RecordedMail["kind"], message: unknown): Response {
    const { raw, threadId } = message as { raw?: string; threadId?: string };
    if (!raw) return googleError(400, "invalidArgument", "raw is missing");
    const { headers, text } = readMime(raw);
    if (!headers.to?.includes("@")) return googleError(400, "invalidArgument", "Recipient required");
    mail.push({ kind, account: account.email, threadId: threadId ?? null, headers, text, raw });
    const target = threadId ?? `s0-fixture-sent-${counter + 1}`;
    if (threadId && !account.threads.has(threadId)) {
      return googleError(404, "notFound", "Requested entity was not found.");
    }
    const stored = store(account, target, {
      from: `${account.name} <${account.email}>`,
      to: headers.to,
      ...(headers.cc ? { cc: headers.cc } : {}),
      subject: headers.subject ?? "",
      text,
      minutesAgo: 0,
    });
    stored.labels = new Set([kind === "draft" ? "DRAFT" : "SENT"]);
    return kind === "draft"
      ? json({ id: `draft-${stored.id}`, message: { id: stored.id, threadId: target } })
      : json({ id: stored.id, threadId: target, labelIds: ["SENT"] });
  }

  async function gmail(request: Request, url: URL): Promise<Response> {
    const path = url.pathname.replace("/gmail/v1/users/me", "");
    calls.push(`${request.method} ${path}`);
    const bearer = (request.headers.get("Authorization") ?? "").replace("Bearer ", "");
    const account = accounts.get(accessTokens.get(bearer) ?? "");
    if (!account) return googleError(401, "authError", "Invalid Credentials");
    if (account.mode === "slow") {
      await new Promise((resolve) => setTimeout(resolve, account.delayMs));
    }
    if (account.mode === "error") return googleError(503, "backendError", "Backend Error");
    const params = url.searchParams;
    const threads = [...account.threads.values()].sort((a, b) => latest(b) - latest(a));

    if (request.method === "GET" && path === "/threads") {
      const labels = params.getAll("labelIds");
      const found = threads.filter((thread) =>
        thread.messages.some((message) => labels.every((label) => message.labels.has(label))),
      );
      const { items, next } = pageOf(found, params);
      return json({
        threads: items.map((thread) => ({ id: thread.id, historyId: String(thread.historyId) })),
        ...next,
      });
    }
    if (request.method === "GET" && path === "/messages") {
      const words = (params.get("q") ?? "").toLowerCase().split(/\s+/).filter(Boolean);
      const found = threads
        .flatMap((thread) => thread.messages.map((message) => ({ thread, message })))
        .filter(({ message }) => {
          const text = [...message.headers.map((header) => header.value), message.text]
            .join("\n")
            .toLowerCase();
          return words.every((word) =>
            word === "is:unread" ? message.labels.has("UNREAD") : text.includes(word),
          );
        })
        .sort((a, b) => b.message.time - a.message.time);
      const { items, next } = pageOf(found, params);
      return json({
        messages: items.map(({ thread, message }) => ({ id: message.id, threadId: thread.id })),
        ...next,
      });
    }
    if (request.method === "POST" && path === "/messages/batchModify") {
      const body = (await request.json()) as { ids: Array<string>; removeLabelIds: Array<string> };
      for (const thread of threads) {
        for (const message of thread.messages) {
          if (!body.ids.includes(message.id)) continue;
          for (const label of body.removeLabelIds) message.labels.delete(label);
          thread.historyId = counter += 1;
        }
      }
      return new Response(null, { status: 204 });
    }
    if (request.method === "POST" && path === "/messages/send") {
      return record(account, "send", await request.json());
    }
    if (request.method === "POST" && path === "/drafts") {
      return record(account, "draft", ((await request.json()) as { message: unknown }).message);
    }
    const match = /^\/threads\/([^/]+)(\/modify)?$/.exec(path);
    const thread = match ? account.threads.get(decodeURIComponent(match[1]!)) : undefined;
    if (!thread) return googleError(404, "notFound", "Requested entity was not found.");
    if (match![2]) {
      const body = (await request.json()) as { removeLabelIds?: Array<string> };
      for (const message of thread.messages) {
        for (const label of body.removeLabelIds ?? []) message.labels.delete(label);
      }
      thread.historyId = counter += 1;
    }
    return json(threadJson(thread, params));
  }

  function control(url: URL): Response {
    const account = url.searchParams.get("account") ?? "";
    const known = accounts.has(account);
    switch (url.pathname) {
      case "/fake/mode": {
        const mode = url.searchParams.get("mode") ?? "";
        if (!known || !["ok", "slow", "error", "revoked"].includes(mode)) {
          return json({ error: "account and mode=ok|slow|error|revoked are needed" }, 400);
        }
        setMode(account, mode as FakeMode, Number(url.searchParams.get("delay") ?? 8_000));
        return json({ ok: true, account, mode });
      }
      case "/fake/deliver": {
        if (!known) return json({ error: "account is needed" }, 400);
        const subject = url.searchParams.get("subject");
        const text = url.searchParams.get("text");
        const threadId = deliver(account, { ...(subject ? { subject } : {}), ...(text ? { text } : {}) });
        return json({ ok: true, threadId });
      }
      case "/fake/state":
        return json({
          accounts: [...accounts.values()].map(({ email, mode, delayMs }) => ({ email, mode, delayMs })),
          mail,
          calls: calls.slice(-200),
        });
      case "/fake/reset":
        reset();
        return json({ ok: true });
      default:
        return page(
          "Fake Google",
          [...accounts.values()]
            .map(({ email, mode }) => {
              const query = `account=${encodeURIComponent(email)}`;
              return `<h2>${escapeHtml(email)}</h2><p>Mode: ${mode}</p><p>${["ok", "slow", "error", "revoked"]
                .map((next) => `<a href="/fake/mode?${query}&mode=${next}">${next}</a>`)
                .join("")}<a href="/fake/deliver?${query}">deliver a message</a></p>`;
            })
            .join("") +
            `<p><a href="/fake/state">What was sent</a><a href="/fake/reset">Reset</a></p>`,
        );
    }
  }

  return {
    mail,
    calls,
    setMode,
    deliver,
    reset,
    expireAccessTokens: () => accessTokens.clear(),
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/o/oauth2/v2/auth") return authorize(url);
      if (url.pathname === "/token" && request.method === "POST") return token(request);
      if (url.pathname === "/revoke" && request.method === "POST") {
        const revoked = new URLSearchParams(await request.text()).get("token") ?? "";
        const email = refreshTokens.get(revoked);
        if (email) setMode(email, "revoked");
        return json({});
      }
      if (url.pathname.startsWith("/gmail/v1/users/me/")) return gmail(request, url);
      return control(url);
    },
  };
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
  const fake = createFakeGoogle();
  const port = Number(process.env.FAKE_GOOGLE_PORT ?? 8801);
  // Local only: this hands a sign-in to whoever asks.
  Bun.serve({ port, hostname: "localhost", idleTimeout: 60, fetch: (request) => fake.fetch(request) });
  console.log(`Fake Google on http://localhost:${port}`);
}
