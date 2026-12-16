/** What the live-update socket (`/api/live/:account`) sends. It never carries message content. */
export type LiveMessage =
  /** It is listening. Anything that happened before this needs a refresh to be seen. */
  | { readonly type: "ready" }
  /** These sources have something new. */
  | { readonly type: "changed"; readonly sources: ReadonlyArray<string> }
  /** Nothing new. Sent every half minute, so that a dead connection is noticed. */
  | { readonly type: "alive" };

/** The server sends something at least this often. */
export const LIVE_BEAT_MS = 30_000;
/** Close code for an account that has to be fixed in Settings first. */
export const LIVE_NOT_NOW = 4001;

export interface LiveAccounts {
  /** The accounts that have a live connection to offer. */
  readonly accounts: ReadonlyArray<string>;
}
