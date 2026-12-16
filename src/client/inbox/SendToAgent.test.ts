import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { EmbedParentMessage, EmbedSendToAgentMessage } from "../../shared/embed.ts";
import { handOff } from "./SendToAgent.tsx";

const message: EmbedSendToAgentMessage = {
  type: "up-comms:send-to-agent",
  requestId: "mine",
  target: "composer",
  sourceName: "work",
  sourceKind: "slack",
  conversationName: "general",
  inThread: false,
  permalink: null,
  messages: [{ id: "1", author: "Lee", text: "Hi", time: "" }],
  text: "> Hi",
};

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function host() {
  const listeners = new Set<(message: EmbedParentMessage) => void>();
  const post = vi.fn();
  return {
    post,
    listeners,
    bridge: {
      post,
      subscribe: (listener: (message: EmbedParentMessage) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    answer: (requestId: string, error: string | null) => {
      for (const listener of listeners) listener({ type: "up-comms:sent-to-agent", requestId, error });
    },
  };
}

describe("a hand-off", () => {
  it("is sent once and waits for the answer to its own request", async () => {
    const { bridge, post, answer, listeners } = host();
    const settled = vi.fn();
    const done = handOff(message, bridge).then(settled);
    answer("another", "Not this one.");
    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();
    answer("mine", null);
    await done;
    expect(settled).toHaveBeenCalledWith(null);
    expect(post).toHaveBeenCalledExactlyOnceWith(message);
    expect(listeners.size).toBe(0);
  });

  it("gives the host's error as it is", async () => {
    const { bridge, answer } = host();
    const done = handOff(message, bridge);
    answer("mine", "No thread is open.");
    expect(await done).toBe("No thread is open.");
  });

  it("stops waiting for a host that says nothing, and does not send again", async () => {
    const { bridge, post, listeners } = host();
    const done = handOff(message, bridge, 1_000);
    vi.advanceTimersByTime(1_000);
    expect(await done).toContain("did not answer");
    expect(post).toHaveBeenCalledOnce();
    expect(listeners.size).toBe(0);
  });
});
