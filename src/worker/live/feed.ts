/**
 * Holds one long request to a bridge box while tabs are open, and tells them
 * which network changed. It stops with the last tab, so an app nobody looks at
 * costs nothing. Nothing is stored, and it never asks for what messages say.
 */
import type { BridgedNetwork } from "../../shared/bridge.ts";
import { LIVE_BEAT_MS, LIVE_NOT_NOW, type LiveMessage } from "../../shared/live.ts";
import { BoxError, type MatrixClient } from "../sources/matrix/client.ts";
import { changedNetworks, LIVE_FILTER, type SyncAnswer } from "../sources/matrix/rooms.ts";
import { SourceError } from "../sources/types.ts";

/** The part of a WebSocket the feed uses. */
export interface FeedSocket {
  send(message: string): void;
  close(code: number, reason: string): void;
}

export interface FeedDeps {
  /** Opened again for each round: a new key, or a box that was disconnected, counts at once. */
  readonly open: () => Promise<MatrixClient | null>;
  readonly sourceId: (network: BridgedNetwork) => string;
  readonly wait: (ms: number, signal: AbortSignal) => Promise<void>;
}

/** A burst, such as the first chats after linking, becomes one message per round. */
const ROUND_GAP_MS = 1_500;
const MAX_BACKOFF_MS = 60_000;
/** Longer than the box holds the request. */
const ROUND_TIMEOUT_MS = LIVE_BEAT_MS + 20_000;

export class LiveFeed {
  readonly #deps: FeedDeps;
  readonly #sockets = new Set<FeedSocket>();
  #running: AbortController | null = null;
  /** The loop has read where the box is now, so nothing from here on is missed. */
  #listening = false;

  constructor(deps: FeedDeps) {
    this.#deps = deps;
  }

  get running(): boolean {
    return this.#running !== null;
  }

  /** Adds a tab. The returned promise ends when the feed does; a running feed returns none. */
  add(socket: FeedSocket): Promise<void> | null {
    this.#sockets.add(socket);
    if (this.#listening) this.#tell(socket, { type: "ready" });
    if (this.#running) return null;
    const controller = new AbortController();
    this.#running = controller;
    return this.#run(controller.signal).finally(() => {
      // A tab that came right after the last one left has its own loop by now.
      if (this.#running !== controller) return;
      this.#running = null;
      this.#listening = false;
    });
  }

  remove(socket: FeedSocket): void {
    this.#sockets.delete(socket);
    if (this.#sockets.size > 0) return;
    this.#running?.abort();
    this.#running = null;
    this.#listening = false;
  }

  #tell(socket: FeedSocket, message: LiveMessage): void {
    try {
      socket.send(JSON.stringify(message));
    } catch {
      this.remove(socket);
    }
  }

  #tellAll(message: LiveMessage): void {
    for (const socket of [...this.#sockets]) this.#tell(socket, message);
  }

  /** Ends every tab's connection. Each one decides when to try again. */
  #closeAll(): void {
    for (const socket of [...this.#sockets]) {
      this.#sockets.delete(socket);
      try {
        socket.close(LIVE_NOT_NOW, "account needs attention");
      } catch {
        // It is gone already.
      }
    }
  }

  async #run(signal: AbortSignal): Promise<void> {
    let since: string | undefined;
    let rooms: ReadonlyMap<string, BridgedNetwork> = new Map();
    let failures = 0;
    while (!signal.aborted) {
      try {
        const client = await this.#deps.open();
        if (!client) return this.#closeAll();
        const answer = await client.get<SyncAnswer>(
          "/_matrix/client/v3/sync",
          { filter: LIVE_FILTER, since, timeout: since ? String(LIVE_BEAT_MS) : "0" },
          AbortSignal.any([signal, AbortSignal.timeout(ROUND_TIMEOUT_MS)]),
        );
        if (signal.aborted) return;
        const first = since === undefined;
        const change = changedNetworks(rooms, answer, client.userId);
        rooms = change.rooms;
        since = answer.next_batch;
        // After trouble, what happened meanwhile is in this answer.
        if (first) {
          this.#listening = true;
          this.#tellAll({ type: "ready" });
        } else if (change.networks.length > 0) {
          const sources = change.networks.map(this.#deps.sourceId);
          this.#tellAll({ type: "changed", sources });
        } else {
          this.#tellAll({ type: "alive" });
        }
        failures = 0;
        await this.#deps.wait(ROUND_GAP_MS, signal);
      } catch (cause) {
        if (signal.aborted) return;
        if (cause instanceof SourceError && cause.reason === "needs_sign_in") {
          return this.#closeAll();
        }
        // The box was set up anew: start from where it is now.
        if (cause instanceof BoxError && cause.status === 400) {
          since = undefined;
          rooms = new Map();
        }
        failures += 1;
        this.#tellAll({ type: "alive" });
        await this.#deps.wait(Math.min(1_000 * 2 ** failures, MAX_BACKOFF_MS), signal);
      }
    }
  }
}
