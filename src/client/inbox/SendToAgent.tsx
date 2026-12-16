import { useRef, useState } from "react";

import type { CommsMessage, CommsSource } from "../../shared/comms.ts";
import type {
  EmbedFrameMessage,
  EmbedParentMessage,
  EmbedSendTarget,
  EmbedSendToAgentMessage,
} from "../../shared/embed.ts";
import { fitHandoff, sendToAgentMessage } from "../../shared/handoff.ts";
import { postToEmbedParent, subscribeParentMessages, useEmbedHost } from "../embedBridge.ts";
import { toast } from "../toast.tsx";

export interface SendToAgentProps {
  readonly scope: "message" | "thread";
  readonly source: CommsSource;
  /** The channel or person, or the subject for mail. */
  readonly conversationName: string;
  readonly inThread: boolean;
  readonly messages: ReadonlyArray<CommsMessage>;
  /** With `scope="thread"`: "Load older" is still there. */
  readonly earlierNotLoaded?: boolean;
}

/** Opening a new thread can take the host a few seconds. */
const ANSWER_TIMEOUT_MS = 15_000;

interface Bridge {
  readonly post: (message: EmbedFrameMessage) => void;
  readonly subscribe: (listener: (message: EmbedParentMessage) => void) => () => void;
}

/**
 * Sends one hand-off and waits for the host's answer to it. Resolves to null
 * when it worked, else to text for the user: the host's own, or ours when it
 * stays silent. Never sends it again.
 */
export function handOff(
  message: EmbedSendToAgentMessage,
  bridge: Bridge = { post: postToEmbedParent, subscribe: subscribeParentMessages },
  timeoutMs = ANSWER_TIMEOUT_MS,
): Promise<string | null> {
  return new Promise((resolve) => {
    const finish = (error: string | null) => {
      clearTimeout(timer);
      stop();
      resolve(error);
    };
    const stop = bridge.subscribe((answer) => {
      if (answer.type === "up-comms:sent-to-agent" && answer.requestId === message.requestId) {
        finish(answer.error);
      }
    });
    const timer = setTimeout(
      () => finish("The app around UP Comms did not answer. Look whether the text arrived before you try again."),
      timeoutMs,
    );
    bridge.post(message);
  });
}

const DONE: Readonly<Record<EmbedSendTarget, string>> = {
  composer: "Added to composer. Review and send.",
  "new-thread": "New thread drafted. Review and send.",
};

/**
 * Hands one message, or a whole thread, to an agent in the app around this one.
 * Renders nothing unless that app said it can take them, and its containers
 * hide themselves then.
 */
export function SendToAgent(props: SendToAgentProps) {
  const host = useEmbedHost();
  const [busy, setBusy] = useState(false);
  // State is a render late for the second click of a double click.
  const waiting = useRef(false);
  if (!host?.features.includes("send-to-agent")) return null;

  const { scope, source } = props;
  const send = async (target: EmbedSendTarget) => {
    if (waiting.current) return;
    waiting.current = true;
    setBusy(true);
    const handoff = {
      sourceKind: source.kind,
      sourceName: source.name,
      conversationName: props.conversationName,
      inThread: props.inThread,
      messages: props.messages,
      earlierNotLoaded: props.earlierNotLoaded ?? false,
    };
    const error = await handOff(
      sendToAgentMessage({ ...handoff, requestId: crypto.randomUUID(), target }),
    );
    const { note } = fitHandoff(handoff);
    toast(error ?? [DONE[target], note].filter(Boolean).join(" "));
    waiting.current = false;
    setBusy(false);
  };

  const whole = source.kind === "gmail" ? "Add whole email thread to composer" : "Add whole thread to composer";
  const buttons: ReadonlyArray<readonly [EmbedSendTarget, string]> = [
    ["composer", scope === "message" ? "Add to composer" : whole],
    ["new-thread", "New thread"],
  ];
  return buttons.map(([target, label]) => (
    <button
      key={target}
      type="button"
      className={scope === "thread" ? "btn outline" : undefined}
      // Not `disabled`, which would take the keyboard's place away.
      aria-disabled={busy}
      onClick={() => void send(target)}
    >
      {label}
    </button>
  ));
}
