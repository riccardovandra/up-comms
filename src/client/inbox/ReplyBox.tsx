import { useState, type FormEvent } from "react";

import {
  COMMS_KIND_LABELS,
  MAX_SEND_TEXT,
  type CommsReplyTargets,
  type CommsSource,
} from "../../shared/comms.ts";
import { api, ApiError } from "../api.ts";
import type { OpenConversation } from "../router.ts";
import { toast } from "../toast.tsx";

/** Text not sent yet, by conversation, so looking elsewhere does not lose it. In memory only. */
const unsent = new Map<string, string>();

export const clearUnsent = () => unsent.clear();

export function ReplyBox(props: {
  readonly source: CommsSource;
  readonly open: OpenConversation;
  /** Who a mail goes to, as the account itself works it out. Null for a chat. */
  readonly mail: CommsReplyTargets | "loading" | "nobody" | null;
  /** For a chat. A mail names its recipients. */
  readonly placeholder: string;
  readonly onSent: () => void;
}) {
  const { source, open, mail } = props;
  const key = `${source.id}\n${open.conversationId}\n${open.threadId ?? ""}`;
  const [text, setText] = useState(() => unsent.get(key) ?? "");
  const [replyAll, setReplyAll] = useState(false);
  const [busy, setBusy] = useState<"send" | "draft" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const targets = typeof mail === "object" ? mail : null;
  const recipients = targets && (replyAll ? targets.replyAll : targets.reply);
  // A mail is sent only once the user can see who gets it.
  const blocked = mail !== null && !recipients;
  const placeholder = !mail
    ? props.placeholder
    : replyAll
      ? "Reply all…"
      : recipients?.to.length === 1
        ? `Reply to ${recipients.to[0]!.replace(/ <[^<>]*>$/, "")}…`
        : "Reply…";

  const change = (next: string) => {
    setText(next);
    if (next) unsent.set(key, next);
    else unsent.delete(key);
  };

  const submit = async (action: "send" | "draft") => {
    if (busy || blocked || !text.trim()) return;
    setBusy(action);
    setError(null);
    const input = {
      conversationId: open.conversationId,
      text,
      ...(open.threadId ? { threadId: open.threadId } : {}),
      ...(replyAll ? { replyAll: true } : {}),
      ...(targets ? { replyToMessageId: targets.messageId } : {}),
    };
    try {
      if (action === "send") await api.send(source.id, input);
      else await api.saveDraft(source.id, input);
      change("");
      toast(
        action === "send" ? "Sent." : `Draft saved to ${COMMS_KIND_LABELS[source.kind]}.`,
      );
      if (action === "send") props.onSent();
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : "Something went wrong. Try again.");
    } finally {
      setBusy(null);
    }
  };

  const ready = busy === null && !blocked && text.trim().length > 0;
  const send = (
    <button type="submit" className="btn primary" disabled={!ready}>
      {busy === "send" ? "Sending…" : "Send"}
    </button>
  );
  const { drafts, replyAll: canReplyAll } = source.capabilities;
  return (
    <form
      className="reply"
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        void submit("send");
      }}
    >
      {error ? (
        <div role="alert" className="note err">
          {error}
        </div>
      ) : null}
      {recipients ? (
        <div className="recipients">
          <div>To: {recipients.to.join(", ")}</div>
          {recipients.cc.length > 0 ? <div>Cc: {recipients.cc.join(", ")}</div> : null}
        </div>
      ) : mail === "nobody" ? (
        <div className="recipients">This mail has no one to reply to.</div>
      ) : null}
      <div className="rowr">
        <textarea
          rows={mail ? 3 : 2}
          value={text}
          maxLength={MAX_SEND_TEXT}
          placeholder={placeholder}
          aria-label={placeholder}
          readOnly={busy !== null}
          onChange={(event) => change(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
            event.preventDefault();
            void submit("send");
          }}
        />
        {drafts || canReplyAll ? null : send}
      </div>
      {drafts || canReplyAll ? (
        <div className="rowr actions">
          {canReplyAll ? (
            <div className="seg" role="group" aria-label="Who to answer">
              <button type="button" aria-pressed={!replyAll} onClick={() => setReplyAll(false)}>
                Reply
              </button>
              <button type="button" aria-pressed={replyAll} onClick={() => setReplyAll(true)}>
                Reply all
              </button>
            </div>
          ) : null}
          <span className="grow" />
          {drafts ? (
            <button
              type="button"
              className="btn outline"
              disabled={!ready}
              onClick={() => void submit("draft")}
            >
              {busy === "draft" ? "Saving…" : "Save draft"}
            </button>
          ) : null}
          {send}
        </div>
      ) : null}
    </form>
  );
}
