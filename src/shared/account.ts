/** Shapes of the sign-in and Gmail settings APIs, shared by the Worker and the client. */

export interface AuthConfig {
  readonly emailEnabled: boolean;
  readonly passwordEnabled: boolean;
}

export interface Me {
  /** The address that signed in by email code, or null for the password. */
  readonly email: string | null;
}

export interface GoogleAccount {
  readonly id: string;
  readonly sourceId: string;
  readonly email: string;
  readonly status: "ready" | "needs_sign_in";
}

export interface GoogleStatus {
  /** Names of the vars and secrets that are not set or not usable. Empty means Gmail can be connected. */
  readonly missing: ReadonlyArray<string>;
  /** The exact URL to register on the Google OAuth client. */
  readonly redirectUri: string;
  readonly accounts: ReadonlyArray<GoogleAccount>;
}

export interface GoogleConnectStart {
  readonly flowId: string;
  /** Opens the sign-in, once, in a top-level window. */
  readonly url: string;
}

export const GOOGLE_FLOW_ERRORS = {
  access_denied: "Google sign-in was cancelled.",
  missing_scope:
    "Google did not give access to Gmail. Connect again and tick the box that lets UP Comms read and send mail.",
  no_refresh_token:
    "Google did not return a lasting sign-in. Remove UP Comms at myaccount.google.com/connections, then connect again.",
  client_refused:
    "Google refused this app's client. Check GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.",
  exchange_failed: "Google could not finish the sign-in. Connect again.",
  expired: "That sign-in took too long. Connect again.",
} as const;
export type GoogleFlowError = keyof typeof GOOGLE_FLOW_ERRORS;

export interface GoogleFlow {
  readonly status: "waiting" | "connected" | "failed";
  readonly error: GoogleFlowError | null;
}
