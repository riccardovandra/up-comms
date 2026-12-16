import { isAllowedEmbedOrigin, type EmbedFrameMessage } from "../shared/embed.ts";

/** The parts of `window` the bridge uses, so it can be tested without a DOM. */
export interface EmbedWindow {
  readonly parent: unknown;
  readonly addEventListener: (type: string, listener: (event: Event) => void) => void;
}

export interface EmbedTransport {
  /** Calls `onMessage` with each message from the parent at an allowed origin. */
  readonly listen: (onMessage: (data: unknown, origin: string) => void) => void;
  readonly post: (message: EmbedFrameMessage, origin: string) => void;
}

/**
 * Null in a plain browser tab. The browser already refuses framing by origins
 * outside FRAME_ANCESTORS; messages are still checked against the same list,
 * and replies go only to the origin that said hello.
 */
export function embedTransport(
  win: EmbedWindow,
  sources: ReadonlyArray<string>,
): EmbedTransport | null {
  if (win.parent === win) return null;
  const parent = win.parent as { postMessage: (message: unknown, origin: string) => void };
  return {
    listen: (onMessage) =>
      win.addEventListener("message", (event) => {
        const { source, origin, data } = event as MessageEvent;
        if (source !== parent || !isAllowedEmbedOrigin(origin, sources)) return;
        onMessage(data, origin);
      }),
    post: (message, origin) => parent.postMessage(message, origin),
  };
}
