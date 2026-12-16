import type { AuthConfig, GoogleConnectStart, GoogleFlow, GoogleStatus, Me } from "../shared/account.ts";
import type {
  CommsConversationsResult,
  CommsMarkReadInput,
  CommsMessagesResult,
  CommsSaveDraftResult,
  CommsSearchResult,
  CommsSendInput,
  CommsSendResult,
  CommsSourcesResult,
} from "../shared/comms.ts";

export class ApiError extends Error {
  readonly status: number;
  /** The stable code, such as `needs_sign_in`. */
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

let onSignedOut: () => void = () => undefined;

/** Called when the server no longer knows the session. */
export function setSignedOutHandler(handler: () => void): void {
  onSignedOut = handler;
}

/** One JSON call to the API. A refusal throws ApiError with text for the user. */
export async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      credentials: "same-origin",
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiError(0, "offline", "Could not reach UP Comms. Check your connection.");
  }
  const data = (await response.json().catch(() => ({}))) as { error?: string; message?: string };
  if (response.ok) return data as T;
  const code = data.error ?? "unknown";
  if (response.status === 401 && code === "unauthorized") onSignedOut();
  throw new ApiError(response.status, code, data.message ?? "Something went wrong. Try again.");
}

const query = (fields: Readonly<Record<string, string | undefined>>) => {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(fields)) if (value) params.set(name, value);
  return params.size > 0 ? `?${params}` : "";
};

const source = (sourceId: string) => `/api/sources/${encodeURIComponent(sourceId)}`;

export const api = {
  authConfig: () => request<AuthConfig>("GET", "/api/auth/config"),
  signInWithPassword: (password: string) => request("POST", "/api/auth/password", { password }),
  requestCode: (email: string) => request("POST", "/api/auth/request-code", { email }),
  verifyCode: (email: string, code: string) =>
    request("POST", "/api/auth/verify", { email, code }),
  signOut: () => request("POST", "/api/auth/logout", {}),
  me: () => request<Me>("GET", "/api/me"),

  sources: () => request<CommsSourcesResult>("GET", "/api/sources"),
  conversations: (sourceId: string, cursor?: string) =>
    request<CommsConversationsResult>("GET", `${source(sourceId)}/conversations${query({ cursor })}`),
  unread: (sourceId: string) =>
    request<CommsConversationsResult>("GET", `${source(sourceId)}/conversations?unread=1`),
  messages: (
    sourceId: string,
    input: { conversationId: string; threadId?: string | undefined; cursor?: string | undefined },
  ) =>
    request<CommsMessagesResult>(
      "GET",
      `${source(sourceId)}/messages${query({
        conversation: input.conversationId,
        thread: input.threadId,
        cursor: input.cursor,
      })}`,
    ),
  search: (sourceId: string, text: string) =>
    request<CommsSearchResult>("GET", `${source(sourceId)}/search${query({ q: text })}`),
  send: (sourceId: string, input: CommsSendInput) =>
    request<CommsSendResult>("POST", `${source(sourceId)}/send`, input),
  saveDraft: (sourceId: string, input: CommsSendInput) =>
    request<CommsSaveDraftResult>("POST", `${source(sourceId)}/drafts`, input),
  markRead: (sourceId: string, input: CommsMarkReadInput) =>
    request("POST", `${source(sourceId)}/read`, input),

  googleStatus: () => request<GoogleStatus>("GET", "/api/google/status"),
  googleStart: (accountId?: string) =>
    request<GoogleConnectStart>("POST", "/api/google/start", accountId ? { accountId } : {}),
  googleFlow: (flowId: string) =>
    request<GoogleFlow>("GET", `/api/google/flows/${encodeURIComponent(flowId)}`),
  googleDisconnect: (accountId: string) =>
    request("DELETE", `/api/google/accounts/${encodeURIComponent(accountId)}`),
};
