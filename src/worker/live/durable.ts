import type { Account } from "../accounts.ts";
import { accountStore } from "../accounts.ts";
import type { Env } from "../env.ts";
import { MATRIX_NETWORK, matrixClient } from "../sources/matrix/client.ts";
import { sourceIdOf } from "../sources/types.ts";
import { openVault } from "../vault.ts";
import { LiveFeed } from "./feed.ts";

/** After this a tab connects again, which checks that its session still stands. */
const SOCKET_LIFE_MS = 60 * 60 * 1000;

/**
 * One per connected account, named by its id. It lives as long as a tab is
 * connected: the sockets are not hibernated, since the request to the box would
 * keep it awake anyway, and with the last one it stops and is evicted.
 *
 * `src/worker/index.ts` re-exports everything here, which is how Workers finds
 * the class. Export nothing else.
 */
export class LiveRoom implements DurableObject {
  readonly #env: Env;
  #feed: LiveFeed | null = null;

  constructor(_state: DurableObjectState, env: Env) {
    this.#env = env;
  }

  /** Only the Worker reaches this, after it checked the session and the account (index.ts). */
  async fetch(request: Request): Promise<Response> {
    const accountId = new URL(request.url).pathname.split("/").at(-1) ?? "";
    this.#feed ??= this.#makeFeed(accountId);
    const feed = this.#feed;
    const { 0: client, 1: server } = new WebSocketPair();
    server.accept();
    const gone = () => {
      clearTimeout(expiry);
      feed.remove(server);
    };
    const expiry = setTimeout(() => {
      // Not left to the tab's answer: it may be gone without a word.
      gone();
      server.close(1000, "connect again");
    }, SOCKET_LIFE_MS);
    server.addEventListener("close", () => {
      gone();
      try {
        // Answers the tab's own close, so that both ends are done at once.
        server.close(1000, "bye");
      } catch {
        // The connection broke instead.
      }
    });
    server.addEventListener("error", gone);
    void feed.add(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  #makeFeed(accountId: string): LiveFeed {
    const accounts = accountStore(
      this.#env.DB,
      () => openVault(this.#env.ENCRYPTION_KEY),
      () => Date.now(),
    );
    return new LiveFeed({
      async open() {
        const account: Account | null = await accounts.get(MATRIX_NETWORK, accountId);
        if (account?.status !== "ready") return null;
        return matrixClient({ accounts, fetch: (request) => fetch(request) }, account);
      },
      sourceId: (network) => sourceIdOf(MATRIX_NETWORK, `${accountId}:${network}`),
      wait: (ms, signal) =>
        new Promise((resolve) => {
          const done = () => {
            clearTimeout(timer);
            signal.removeEventListener("abort", done);
            resolve();
          };
          const timer = setTimeout(done, ms);
          signal.addEventListener("abort", done);
        }),
    });
  }
}
