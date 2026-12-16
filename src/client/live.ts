/**
 * Live updates: a WebSocket per account that has them (`src/worker/live/`). It
 * only says which source changed; the inbox then reads it again. Everything
 * still works without it, as the inbox also refreshes on focus and on a short
 * poll (`useLiveRefresh.ts`).
 */
import { LIVE_BEAT_MS, LIVE_NOT_NOW, type LiveAccounts, type LiveMessage } from "../shared/live.ts";
import { request } from "./api.ts";

/** A tab nobody looks at lets go of its connection after this, and takes it up again when shown. */
const HIDDEN_MS = 60_000;
/** Twice the beat and some: the connection is dead. */
const SILENCE_MS = LIVE_BEAT_MS * 2 + 15_000;
const MAX_RETRY_MS = 60_000;
/** A source that changes all the time, as just after linking, is read again this often at most. */
const GAP_MS = 3_000;

/** Calls `run` at once, then at most every `GAP_MS`, never losing the last change. */
export function coalesce(run: (key: string) => void): { call(key: string): void; stop(): void } {
  const timers = new Map<string, { timer: ReturnType<typeof setTimeout>; again: boolean }>();
  const open = (key: string) => {
    run(key);
    const entry = {
      again: false,
      timer: setTimeout(() => {
        timers.delete(key);
        if (entry.again) open(key);
      }, GAP_MS),
    };
    timers.set(key, entry);
  };
  return {
    call(key) {
      const entry = timers.get(key);
      if (entry) entry.again = true;
      else open(key);
    },
    stop() {
      for (const { timer } of timers.values()) clearTimeout(timer);
      timers.clear();
    },
  };
}

/** Keeps one account's socket open until stopped. */
function connect(accountId: string, onChange: (sourceId: string) => void): () => void {
  let socket: WebSocket | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;
  let stopped = false;
  const changes = coalesce(onChange);
  const url = new URL(`/api/live/${encodeURIComponent(accountId)}`, window.location.href);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";

  const open = () => {
    const opened = new WebSocket(url);
    socket = opened;
    const watch = () => {
      clearTimeout(timer);
      timer = setTimeout(() => opened.close(), SILENCE_MS);
    };
    watch();
    opened.onmessage = (event: MessageEvent<string>) => {
      watch();
      failures = 0;
      const message = JSON.parse(event.data) as LiveMessage;
      if (message.type === "changed") for (const source of message.sources) changes.call(source);
    };
    opened.onclose = (event) => {
      if (socket !== opened) return;
      socket = null;
      clearTimeout(timer);
      if (stopped || event.code === LIVE_NOT_NOW) return;
      failures += 1;
      // Spread out, so that tabs do not all come back at the same moment.
      const wait = Math.min(1_000 * 2 ** failures, MAX_RETRY_MS) * (0.5 + Math.random() / 2);
      timer = setTimeout(open, wait);
    };
  };
  open();
  return () => {
    stopped = true;
    clearTimeout(timer);
    changes.stop();
    socket?.close(1000);
    socket = null;
  };
}

/**
 * Calls `onChange` with the id of each source that changes, while the page is
 * visible. Returns the function that ends it.
 */
export function startLive(onChange: (sourceId: string) => void): () => void {
  let close: Array<() => void> | null = null;
  let hiding: ReturnType<typeof setTimeout> | undefined;

  const start = async () => {
    if (close) return;
    const mine: Array<() => void> = [];
    close = mine;
    const accounts = await request<LiveAccounts>("GET", "/api/live").then(
      (answer) => answer.accounts,
      // The next time the page is shown, it asks again.
      () => null,
    );
    if (close !== mine) return;
    if (!accounts) close = null;
    else for (const id of accounts) mine.push(connect(id, onChange));
  };
  const stop = () => {
    for (const end of close ?? []) end();
    close = null;
  };
  const onVisibility = () => {
    clearTimeout(hiding);
    if (document.visibilityState === "visible") void start();
    else hiding = setTimeout(stop, HIDDEN_MS);
  };

  document.addEventListener("visibilitychange", onVisibility);
  if (document.visibilityState === "visible") void start();
  return () => {
    clearTimeout(hiding);
    document.removeEventListener("visibilitychange", onVisibility);
    stop();
  };
}
