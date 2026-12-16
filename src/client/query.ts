import { useEffect, useSyncExternalStore } from "react";

import { ApiError } from "./api.ts";

/**
 * A small cache of API answers, shared by every component that asks for the
 * same key. It lives in this page's memory only: mail is never written to
 * browser storage.
 */
export interface QueryState<T> {
  readonly data: T | undefined;
  /** The last attempt's error. `data` keeps what was there before it. */
  readonly error: ApiError | null;
  readonly loading: boolean;
}

export interface QuerySpec<T> {
  readonly key: string;
  readonly load: () => Promise<T>;
}

interface Entry {
  state: QueryState<unknown>;
  /** Counts loads, so a slow older answer never replaces a newer one. */
  latest: number;
  loadedAt: number;
}

const IDLE: QueryState<never> = { data: undefined, error: null, loading: false };
/** Shown again within this time, an answer is not asked for again. */
const FRESH_MS = 15_000;
const MAX_ENTRIES = 300;

const entries = new Map<string, Entry>();
const listeners = new Map<string, Set<() => void>>();

const notify = (key: string) => {
  for (const listener of listeners.get(key) ?? []) listener();
};

function put(key: string, entry: Entry, state: QueryState<unknown>): void {
  entry.state = state;
  notify(key);
}

function prune(): void {
  if (entries.size <= MAX_ENTRIES) return;
  for (const key of entries.keys()) {
    if (entries.size <= MAX_ENTRIES) return;
    if (!listeners.get(key)?.size) entries.delete(key);
  }
}

export const readQuery = <T>(key: string): QueryState<T> =>
  (entries.get(key)?.state ?? IDLE) as QueryState<T>;

/**
 * Loads the key. While one load is running, another is skipped unless `force`,
 * which a change made here needs: the running one may have read the old state.
 */
export async function loadQuery<T>(
  spec: QuerySpec<T>,
  options: { readonly force?: boolean } = {},
): Promise<void> {
  let entry = entries.get(spec.key);
  if (!entry) {
    entry = { state: IDLE, latest: 0, loadedAt: 0 };
    entries.set(spec.key, entry);
    prune();
  }
  if (entry.state.loading && !options.force) return;
  const turn = (entry.latest += 1);
  put(spec.key, entry, { ...entry.state, loading: true });
  let next: QueryState<unknown>;
  try {
    next = { data: await spec.load(), error: null, loading: false };
  } catch (cause) {
    const error =
      cause instanceof ApiError ? cause : new ApiError(0, "unknown", "Something went wrong.");
    next = { data: entry.state.data, error, loading: false };
  }
  // A newer load started, or the cache was cleared by signing out.
  if (entry.latest !== turn || entries.get(spec.key) !== entry) return;
  entry.loadedAt = Date.now();
  put(spec.key, entry, next);
}

/** Changes a loaded answer in place, for what the app itself just changed. */
export function updateQuery<T>(key: string, change: (data: T) => T): void {
  const entry = entries.get(key);
  if (entry?.state.data === undefined) return;
  put(key, entry, { ...entry.state, data: change(entry.state.data as T) });
}

export function clearQueries(): void {
  const keys = [...entries.keys()];
  entries.clear();
  for (const key of keys) notify(key);
}

/** Several answers side by side, each arriving and failing on its own. */
export function useQueries<T>(specs: ReadonlyArray<QuerySpec<T>>): ReadonlyArray<QueryState<T>> {
  const keys = specs.map((spec) => spec.key);
  const joined = keys.join("\n");
  const subscribe = (listener: () => void) => {
    for (const key of keys) {
      const known = listeners.get(key) ?? new Set();
      listeners.set(key, known.add(listener));
    }
    return () => {
      for (const key of keys) {
        const known = listeners.get(key);
        known?.delete(listener);
        if (known?.size === 0) listeners.delete(key);
      }
    };
  };
  useSyncExternalStore(
    stableSubscribe(joined, subscribe),
    () => stateToken(keys),
    () => "",
  );
  useEffect(() => {
    for (const spec of specs) {
      const entry = entries.get(spec.key);
      if (!entry || Date.now() - entry.loadedAt > FRESH_MS) void loadQuery(spec);
    }
    // The keys say what the specs load.
  }, [joined]);
  return keys.map((key) => readQuery<T>(key));
}

export function useQuery<T>(spec: QuerySpec<T> | null): QueryState<T> {
  return useQueries(spec ? [spec] : [])[0] ?? IDLE;
}

// useSyncExternalStore compares snapshots by identity, so the states get a number each.
const stateIds = new WeakMap<QueryState<unknown>, number>();
let nextStateId = 1;
const stateToken = (keys: ReadonlyArray<string>) =>
  keys
    .map((key) => {
      const state = entries.get(key)?.state;
      if (!state) return 0;
      let id = stateIds.get(state);
      if (id === undefined) stateIds.set(state, (id = nextStateId++));
      return id;
    })
    .join(",");

const subscribers = new Map<string, (listener: () => void) => () => void>();

/** The same function for the same keys, so React does not resubscribe on every render. */
function stableSubscribe(
  joined: string,
  subscribe: (listener: () => void) => () => void,
): (listener: () => void) => () => void {
  const known = subscribers.get(joined);
  if (known) return known;
  if (subscribers.size > MAX_ENTRIES) subscribers.clear();
  subscribers.set(joined, subscribe);
  return subscribe;
}
