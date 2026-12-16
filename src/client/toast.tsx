import { useSyncExternalStore } from "react";

const SHOWN_MS = 3_000;

let current: string | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

const set = (text: string | null) => {
  current = text;
  for (const listener of listeners) listener();
};

/** A short note at the bottom of the window. */
export function toast(text: string): void {
  set(text);
  clearTimeout(timer);
  timer = setTimeout(() => set(null), SHOWN_MS);
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export function Toasts() {
  const text = useSyncExternalStore(subscribe, () => current);
  return (
    <div role="status" className={text ? "toast on" : "toast"}>
      {text}
    </div>
  );
}
