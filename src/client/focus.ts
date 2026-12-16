/**
 * Focus mode: the app shows no message, name or count until it is turned off.
 * The choice is kept in this browser, so it survives a reload and holds in
 * every tab. While it is on the inbox is not mounted, so nothing is loaded.
 */
import { useSyncExternalStore } from "react";

const FOCUS_KEY = "up-comms-focus";

const read = (): boolean => {
  try {
    return localStorage.getItem(FOCUS_KEY) === "on";
  } catch {
    return false;
  }
};

let focused = read();
const listeners = new Set<() => void>();

const show = (on: boolean) => {
  focused = on;
  for (const listener of listeners) listener();
};

export function setFocusMode(on: boolean): void {
  try {
    if (on) localStorage.setItem(FOCUS_KEY, "on");
    else localStorage.removeItem(FOCUS_KEY);
  } catch {
    // Storage blocked: the choice lasts for this page only.
  }
  show(on);
}

// Another tab changed it. A null key means its storage was cleared.
const onStorage = (event: StorageEvent) => {
  if (event.key === FOCUS_KEY || event.key === null) show(read());
};

export function subscribeFocusMode(listener: () => void): () => void {
  if (listeners.size === 0) window.addEventListener("storage", onStorage);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener("storage", onStorage);
  };
}

export const isFocusMode = (): boolean => focused;

export const useFocusMode = (): boolean =>
  useSyncExternalStore(subscribeFocusMode, isFocusMode, isFocusMode);
