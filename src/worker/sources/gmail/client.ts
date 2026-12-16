/** Gmail's HTTP API for one account: access tokens, refresh, and errors in our words. */
import type { Account, Secret } from "../../accounts.ts";
import type { AppContext } from "../../http.ts";
import { SourceError } from "../types.ts";
import { googleUrls } from "./env.ts";

export const RECONNECT_GOOGLE =
  "Google access for this account has ended. Reconnect it in Settings.";

/** An access token is renewed this long before it expires. */
const ACCESS_MARGIN_MS = 60_000;
const RETRY_DELAY_MS = 400;

export interface TokenAnswer {
  readonly access_token?: string;
  readonly expires_in?: number;
  readonly refresh_token?: string;
  readonly scope?: string;
  readonly id_token?: string;
  readonly error?: string;
}

/** One call to Google's token endpoint. Its answer holds credentials: never log it. */
export async function postToken(
  app: AppContext,
  fields: Readonly<Record<string, string>>,
  signal?: AbortSignal,
): Promise<{ readonly status: number; readonly answer: TokenAnswer }> {
  const response = await app.fetch(
    new Request(`${googleUrls(app.env).oauth}/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: app.env.GOOGLE_CLIENT_ID?.trim() ?? "",
        client_secret: app.env.GOOGLE_CLIENT_SECRET?.trim() ?? "",
        ...fields,
      }),
      redirect: "manual",
      ...(signal ? { signal } : {}),
    }),
  );
  const answer = (await response.json().catch(() => ({}))) as TokenAnswer;
  return { status: response.status, answer };
}

export type QueryValue = string | ReadonlyArray<string>;

export interface GmailClient {
  get<T>(path: string, query: Readonly<Record<string, QueryValue>>, signal: AbortSignal): Promise<T>;
  post<T>(path: string, body: unknown, signal: AbortSignal): Promise<T>;
}

interface GoogleErrorBody {
  readonly error?: { readonly errors?: ReadonlyArray<{ readonly reason?: string }> };
}

export function gmailClient(app: AppContext, account: Account): GmailClient {
  const base = `${googleUrls(app.env).gmail}/gmail/v1/users/me`;

  async function signedOut(secret: Secret | null): Promise<SourceError> {
    await app.accounts.markSignedOut(account, secret);
    return new SourceError("needs_sign_in", RECONNECT_GOOGLE);
  }

  async function refresh(signal: AbortSignal): Promise<string> {
    const secret = await app.accounts.secret(account);
    if (!secret) throw await signedOut(null);
    const { status, answer } = await postToken(
      app,
      { grant_type: "refresh_token", refresh_token: secret.value },
      signal,
    );
    if (answer.error === "invalid_grant" || answer.error === "unauthorized_client") {
      throw await signedOut(secret);
    }
    if (answer.error === "invalid_client") {
      throw new SourceError(
        "upstream_error",
        "Google refused this app's client. Check GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.",
      );
    }
    if (status !== 200 || !answer.access_token) {
      throw new SourceError("unavailable", "Google did not answer the sign-in check. Try again.");
    }
    await app.accounts.saveAccess(
      account,
      secret,
      answer.access_token,
      app.now() + (answer.expires_in ?? 0) * 1_000,
    );
    if (answer.refresh_token && answer.refresh_token !== secret.value) {
      await app.accounts.rotateSecret(account, secret, answer.refresh_token);
    }
    return answer.access_token;
  }

  // One adapter reads many threads at once, so they share one token lookup.
  let token: Promise<string> | null = null;
  const accessToken = (signal: AbortSignal) =>
    (token ??= app.accounts
      .access(account, ACCESS_MARGIN_MS)
      .then((cached) => cached ?? refresh(signal)));
  const renewedToken = (stale: string, signal: AbortSignal) => {
    const current = token;
    // Several requests can be refused at once; the first renews for all of them.
    return (token = (async () => {
      const value = await current!;
      return value === stale ? refresh(signal) : value;
    })());
  };

  async function call(
    method: "GET" | "POST",
    path: string,
    body: string | undefined,
    signal: AbortSignal,
  ): Promise<Response> {
    const attempt = async (bearer: string) => {
      try {
        return await app.fetch(
          new Request(`${base}${path}`, {
            method,
            headers: {
              Authorization: `Bearer ${bearer}`,
              ...(body === undefined ? {} : { "Content-Type": "application/json" }),
            },
            ...(body === undefined ? {} : { body }),
            redirect: "manual",
            signal,
          }),
        );
      } catch {
        return null;
      }
    };
    const bearer = await accessToken(signal);
    let response = await attempt(bearer);
    if (response?.status === 401) {
      await response.body?.cancel();
      response = await attempt(await renewedToken(bearer, signal));
      // A fresh token that Gmail still refuses: access was taken away.
      if (response?.status === 401) throw await signedOut(await app.accounts.secret(account));
    }
    // Only reads are tried again: a send may have gone through before it failed.
    if (method === "GET" && !signal.aborted && (!response || isTransient(response.status))) {
      await response?.body?.cancel();
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
      response = await attempt(await accessToken(signal));
    }
    if (!response) {
      throw new SourceError(
        "unavailable",
        method === "GET"
          ? "Gmail did not answer. Try again."
          : "Gmail did not answer, so this may or may not have gone through. Check Gmail before you try again.",
      );
    }
    if (!response.ok) throw await refusal(response, signedOut);
    return response;
  }

  return {
    async get<T>(path: string, query: Readonly<Record<string, QueryValue>>, signal: AbortSignal) {
      const params = new URLSearchParams();
      for (const [name, value] of Object.entries(query)) {
        for (const one of typeof value === "string" ? [value] : value) params.append(name, one);
      }
      const search = params.size > 0 ? `?${params}` : "";
      return (await (await call("GET", `${path}${search}`, undefined, signal)).json()) as T;
    },
    async post<T>(path: string, body: unknown, signal: AbortSignal) {
      const response = await call("POST", path, JSON.stringify(body), signal);
      // Some answer 204 with no body.
      return (await response.json().catch(() => ({}))) as T;
    },
  };
}

const isTransient = (status: number) => status === 429 || status >= 500;

/** Reads only Google's reason code. Its message can quote the request, so it is never used. */
async function refusal(
  response: Response,
  signedOut: (secret: null) => Promise<SourceError>,
): Promise<SourceError> {
  const body = (await response.json().catch(() => ({}))) as GoogleErrorBody;
  const reason = body.error?.errors?.[0]?.reason ?? "";
  if (response.status === 404) return new SourceError("not_found", "That is no longer in Gmail.");
  if (response.status === 403 && reason === "insufficientPermissions") return signedOut(null);
  if (response.status === 403 && reason === "accessNotConfigured") {
    return new SourceError(
      "upstream_error",
      "The Gmail API is off in your Google Cloud project. Turn it on there, then try again.",
    );
  }
  if (response.status === 429 || /rateLimit|quota/i.test(reason)) {
    return new SourceError("unavailable", "Gmail is limiting requests. Try again in a minute.");
  }
  if (response.status >= 500) {
    return new SourceError("unavailable", `Gmail is having trouble (${response.status}). Try again.`);
  }
  return new SourceError("upstream_error", `Gmail refused the request (${response.status}).`);
}
