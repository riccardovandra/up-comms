/**
 * OWNER: slice S3 (agents). A stub: it renders nothing.
 *
 * It is mounted in two places, as the approved prototype shows:
 * - `scope="message"`, in the toolbar over each message: "Add to composer" and
 *   "New thread", with that one message.
 * - `scope="thread"`, below a thread or mail conversation: "Add whole thread to
 *   composer" (or "Add whole email thread to composer"), with every message.
 *
 * Show the buttons only when `useEmbedHost()?.features` includes
 * "send-to-agent" (`../embedBridge.ts`). Build the message with
 * `sendToAgentMessage` (`../../shared/handoff.ts`), send it with
 * `postToEmbedParent`, and wait for the matching `up-comms:sent-to-agent` with
 * `subscribeParentMessages`. `toast` (`../toast.tsx`) reports the result.
 * Both containers hide themselves while this renders nothing. Plain `<button>`s
 * in the toolbar and `<button className="btn outline">` below are already styled.
 */
import type { CommsMessage, CommsSource } from "../../shared/comms.ts";

export interface SendToAgentProps {
  readonly scope: "message" | "thread";
  readonly source: CommsSource;
  /** The channel or person, or the subject for mail. */
  readonly conversationName: string;
  readonly inThread: boolean;
  readonly messages: ReadonlyArray<CommsMessage>;
}

export function SendToAgent(_props: SendToAgentProps) {
  return null;
}
