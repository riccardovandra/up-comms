/**
 * The frame's side of the embed protocol (`src/shared/embed.ts`). It answers
 * `hello` with `location`, follows `navigate` and `theme`, and passes every
 * other message on, which is how `SendToAgent.tsx` hears `sent-to-agent`.
 */
import { useSyncExternalStore } from "react";

import {
  EMBED_ORIGINS_META,
  EMBED_PROTOCOL_VERSION,
  isNewerEmbedHost,
  parseParentMessage,
  type EmbedFeature,
  type EmbedFrameMessage,
  type EmbedLocationMessage,
  type EmbedParentMessage,
} from "../shared/embed.ts";
import { embedTransport, type EmbedTransport } from "./embedTransport.ts";
import { ALL_SOURCES, navigate, parseRoute, subscribePathname } from "./router.ts";
import { applyHostTheme } from "./theme.ts";

interface Host {
  readonly origin: string;
  readonly features: ReadonlyArray<EmbedFeature>;
  readonly newer: boolean;
}

let transport: EmbedTransport | null = null;
let host: Host | null = null;
const hostListeners = new Set<() => void>();
const messageListeners = new Set<(message: EmbedParentMessage) => void>();

/** True when another app frames this page, known from the start. */
export const isEmbedded = (): boolean => transport !== null;

function subscribeHost(listener: () => void): () => void {
  hostListeners.add(listener);
  return () => hostListeners.delete(listener);
}

const readHost = () => host;

/** The embedding app once it has said hello, else null. */
export const useEmbedHost = (): Host | null =>
  useSyncExternalStore(subscribeHost, readHost, readHost);

/** Sends to the app that said hello; a no-op outside one. */
export function postToEmbedParent(message: EmbedFrameMessage): void {
  if (transport && host) transport.post(message, host.origin);
}

/** Hears the host's messages after its hello. Returns the function that stops it. */
export function subscribeParentMessages(
  listener: (message: EmbedParentMessage) => void,
): () => void {
  messageListeners.add(listener);
  return () => messageListeners.delete(listener);
}

/** What `location` says about a path. */
export function locationMessage(path: string): EmbedLocationMessage {
  const route = parseRoute(path);
  const open = route.name === "inbox" ? route.open : null;
  const view = route.name === "inbox" && route.view !== ALL_SOURCES ? route.view : null;
  return {
    type: "up-comms:location",
    path,
    sourceId: open?.sourceId ?? view,
    conversationId: open?.conversationId ?? null,
    protocolVersion: EMBED_PROTOCOL_VERSION,
  };
}

/** Starts listening. Call once, before the page's `load` event, when the host says hello. */
export function startEmbedBridge(): void {
  const sources = (
    document.querySelector(`meta[name="${EMBED_ORIGINS_META}"]`)?.getAttribute("content") ?? ""
  )
    .split(" ")
    .filter(Boolean);
  transport = embedTransport(window, sources);
  if (!transport) return;
  const postLocation = () => postToEmbedParent(locationMessage(window.location.pathname));

  transport.listen((data, origin) => {
    const message = parseParentMessage(data);
    if (!message) return;
    if (message.type === "up-comms:hello") {
      host = { origin, features: message.features, newer: isNewerEmbedHost(message) };
      for (const listener of hostListeners) listener();
      postLocation();
    } else if (!host || host.origin !== origin) {
      return;
    } else if (message.type === "up-comms:navigate") {
      navigate(message.path);
    } else if (message.type === "up-comms:theme") {
      applyHostTheme(message);
    }
    for (const listener of messageListeners) listener(message);
  });
  subscribePathname(postLocation);
}
