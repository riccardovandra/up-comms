/**
 * The bridge box's HTTP API for one account: Synapse's client-server API, and
 * the gateway to the bridges that `bridge-box/synapse/up_comms_box.py` adds.
 * Errors come out in our words.
 */
import type { Account, AccountStore, Secret } from "../../accounts.ts";
import { SourceError } from "../types.ts";

export const MATRIX_NETWORK = "matrix";
export const GATEWAY = "/_synapse/client/up_comms/v1";
export const BOX_VERSION = 1;

export const RECONNECT_BOX =
  "The bridge box no longer accepts its key. Enter the key again in Settings.";
const BOX_DOWN = "The bridge box did not answer. Check that it is running, then try again.";
const SEND_UNKNOWN =
  "The bridge box did not answer, so this may or may not have gone through. Check the chat before you try again.";

/** What the box needs from each call. The address is the account's external id. */
export interface BoxKey {
  readonly key: string;
  /** The box's one user, whose chats these are. */
  readonly userId: string;
}

export const sealBoxKey = (value: BoxKey) => JSON.stringify(value);
export function openBoxKey(secret: Secret): BoxKey | null {
  try {
    const value = JSON.parse(secret.value) as Partial<BoxKey>;
    return value.key && value.userId ? { key: value.key, userId: value.userId } : null;
  } catch {
    return null;
  }
}

export interface MatrixDeps {
  readonly accounts: AccountStore;
  readonly fetch: (request: Request) => Promise<Response>;
}

/** The box refused a call. `errcode` is its code; its message is never kept. */
export class BoxError extends SourceError {
  readonly status: number;
  readonly errcode: string | null;

  constructor(status: number, errcode: string | null) {
    // Synapse answers 403 for a chat its user is not in, whether or not it exists.
    if ((status === 404 && errcode) || (status === 403 && errcode === "M_FORBIDDEN")) {
      super("not_found", "That is no longer on the bridge box.");
    }
    else if (status === 429) super("unavailable", "The bridge box is busy. Try again in a minute.");
    // A host answers 404 in its own words when the box behind it is gone.
    else if (status >= 500 || status === 404) super("unavailable", BOX_DOWN);
    else super("upstream_error", `The bridge box refused the request (${status}).`);
    this.name = "BoxError";
    this.status = status;
    this.errcode = errcode;
  }
}

export type Query = Readonly<Record<string, string | undefined>>;

/** One request. Never follows a redirect: it would carry the key elsewhere. */
export async function boxRequest(
  deps: Pick<MatrixDeps, "fetch">,
  input: {
    readonly address: string;
    readonly key: string;
    readonly method: "GET" | "POST" | "PUT";
    readonly path: string;
    readonly query?: Query;
    readonly body?: unknown;
    readonly signal: AbortSignal;
  },
): Promise<Response> {
  const url = new URL(input.path, input.address);
  for (const [name, value] of Object.entries(input.query ?? {})) {
    if (value !== undefined) url.searchParams.set(name, value);
  }
  return deps.fetch(
    new Request(url, {
      method: input.method,
      headers: {
        Authorization: `Bearer ${input.key}`,
        ...(input.body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(input.body === undefined ? {} : { body: JSON.stringify(input.body) }),
      redirect: "manual",
      signal: input.signal,
    }),
  );
}

export interface MatrixClient {
  readonly userId: string;
  /** Changes when the key is entered again. Names what may be kept in memory for this box. */
  readonly version: string;
  get<T>(path: string, query: Query, signal: AbortSignal): Promise<T>;
  post<T>(path: string, body: unknown, signal: AbortSignal, query?: Query): Promise<T>;
  /** For a message: says when the outcome is unknown. Never tried twice. */
  send<T>(path: string, body: unknown, signal: AbortSignal): Promise<T>;
  /** The answer as it is, for media. */
  open(path: string, query: Query, signal: AbortSignal): Promise<Response>;
}

/** Null when the account has no key that opens, which also marks it signed out. */
export async function matrixClient(deps: MatrixDeps, account: Account): Promise<MatrixClient> {
  const secret = await deps.accounts.secret(account);
  const box = secret && openBoxKey(secret);
  if (!secret || !box) {
    await deps.accounts.markSignedOut(account, secret);
    throw new SourceError("needs_sign_in", RECONNECT_BOX);
  }

  async function call(
    method: "GET" | "POST" | "PUT",
    path: string,
    query: Query,
    body: unknown,
    signal: AbortSignal,
    silence: string,
  ): Promise<Response> {
    let response: Response;
    try {
      response = await boxRequest(deps, {
        address: account.externalId,
        key: box!.key,
        method,
        path,
        // The key belongs to the app, and acts as the box's user only when told to.
        query: { ...query, user_id: box!.userId },
        body,
        signal,
      });
    } catch {
      throw new SourceError("unavailable", silence);
    }
    if (response.ok) return response;
    const { errcode = null } = (await response.json().catch(() => ({}))) as { errcode?: string };
    if (response.status === 401 && errcode) {
      await deps.accounts.markSignedOut(account, secret);
      throw new SourceError("needs_sign_in", RECONNECT_BOX);
    }
    const error = new BoxError(response.status, errcode);
    if (silence !== BOX_DOWN && error.reason === "unavailable" && response.status !== 429) {
      throw new SourceError("unavailable", silence);
    }
    throw error;
  }

  const read = async <T>(response: Promise<Response>): Promise<T> => {
    const answer = await response;
    try {
      return (await answer.json()) as T;
    } catch {
      throw new SourceError("unavailable", BOX_DOWN);
    }
  };

  return {
    userId: box.userId,
    version: secret.sealed,
    get: (path, query, signal) => read(call("GET", path, query, undefined, signal, BOX_DOWN)),
    post: (path, body, signal, query = {}) =>
      read(call("POST", path, query, body, signal, BOX_DOWN)),
    send: (path, body, signal) => read(call("PUT", path, {}, body, signal, SEND_UNKNOWN)),
    open: (path, query, signal) => call("GET", path, query, undefined, signal, BOX_DOWN),
  };
}

export const roomPath = (roomId: string) => `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}`;
