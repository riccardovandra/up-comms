import { useSyncExternalStore } from "react";

/** The list of every account together, in place of a source id. */
export const ALL_SOURCES = "all";

export type Route =
  | { readonly name: "inbox"; readonly view: string; readonly open: OpenConversation | null }
  | { readonly name: "settings" };

export interface OpenConversation {
  readonly sourceId: string;
  readonly conversationId: string;
  readonly threadId: string | null;
}

const decode = (part: string): string | null => {
  try {
    return decodeURIComponent(part);
  } catch {
    return null;
  }
};

/**
 * `/` is every inbox. `/s/<view>` is one account, and
 * `/s/<view>/<source>/<conversation>[/<thread>]` also has a conversation open,
 * where `<view>` is the list beside it: a source id or `all`.
 */
export function parseRoute(pathname: string): Route {
  const home: Route = { name: "inbox", view: ALL_SOURCES, open: null };
  const [first, ...rest] = pathname.split("/").filter(Boolean);
  if (first === "settings") return { name: "settings" };
  if (first !== "s") return home;
  const [view, sourceId, conversationId, threadId] = rest.map(decode);
  if (!view) return home;
  return {
    name: "inbox",
    view,
    open: sourceId && conversationId ? { sourceId, conversationId, threadId: threadId ?? null } : null,
  };
}

export function inboxPath(view: string, open: OpenConversation | null = null): string {
  if (!open) return view === ALL_SOURCES ? "/" : `/s/${encodeURIComponent(view)}`;
  const parts = [view, open.sourceId, open.conversationId, open.threadId].filter(
    (part): part is string => part !== null,
  );
  return `/s/${parts.map(encodeURIComponent).join("/")}`;
}

const listeners = new Set<() => void>();

export function subscribePathname(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener("popstate", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("popstate", listener);
  };
}

export function navigate(path: string, options: { readonly replace?: boolean } = {}): void {
  if (path === window.location.pathname) return;
  if (options.replace) window.history.replaceState(null, "", path);
  else window.history.pushState(null, "", path);
  for (const listener of listeners) listener();
}

export const usePathname = (): string =>
  useSyncExternalStore(subscribePathname, () => window.location.pathname);
