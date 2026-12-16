import { useState, type ReactNode } from "react";

import type { CommsMessage } from "../../shared/comms.ts";
import { splitCommsText, type CommsTextPart } from "../../shared/commsText.ts";
import { splitMailText, splitQuotedMail } from "../../shared/mailText.ts";
import { MailHtml } from "./MailHtml.tsx";
import { isRichMail } from "./mailHtml.ts";
import { messageTime } from "./time.ts";

function MessageText(props: { readonly parts: ReadonlyArray<CommsTextPart> }) {
  return (
    <p>
      {props.parts.map((part) => {
        if (part.href) {
          return (
            <a key={part.start} href={part.href} target="_blank" rel="noopener noreferrer">
              {part.text}
            </a>
          );
        }
        if (part.mention) {
          return (
            <span key={part.start} className="mention">
              {part.text}
            </span>
          );
        }
        return part.strong ? <strong key={part.start}>{part.text}</strong> : part.text;
      })}
    </p>
  );
}

interface MessageProps {
  readonly message: CommsMessage;
  readonly now: number;
  /** The agent actions. Their toolbar hides itself while they render nothing. */
  readonly actions: ReactNode;
}

const Who = ({ message, now }: Pick<MessageProps, "message" | "now">) => (
  <header className="who">
    <b>{message.author}</b>
    <time dateTime={message.time}>{messageTime(message.time, now)}</time>
  </header>
);

/** A picture from the app's own API. One that cannot be shown leaves the text line above it. */
function Picture(props: { readonly image: NonNullable<CommsMessage["image"]> }) {
  const { url, width, height } = props.image;
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  return (
    <img
      className="picture"
      src={url}
      width={width}
      height={height}
      alt=""
      loading="lazy"
      onError={() => setFailed(true)}
    />
  );
}

export function ChatMessage(
  props: MessageProps & { readonly onOpenThread: ((threadId: string) => void) | null },
) {
  const { message, onOpenThread } = props;
  const replies = message.replyCount ?? 0;
  return (
    <article className="msg">
      <div className="toolbar">
        {onOpenThread ? (
          <button type="button" onClick={() => onOpenThread(message.threadId ?? message.id)}>
            Reply in thread
          </button>
        ) : null}
        {props.actions}
      </div>
      <Who message={message} now={props.now} />
      <MessageText parts={splitCommsText(message.text)} />
      {message.image ? <Picture image={message.image} /> : null}
      {onOpenThread && replies > 0 ? (
        <button
          type="button"
          className="link"
          onClick={() => onOpenThread(message.threadId ?? message.id)}
        >
          {replies === 1 ? "1 reply" : `${replies} replies`}
        </button>
      ) : null}
    </article>
  );
}

export function MailMessage(props: MessageProps) {
  const { message } = props;
  const [original, setOriginal] = useState(() => Boolean(message.html && isRichMail(message.html)));
  const [showQuoted, setShowQuoted] = useState(false);
  const { body, quoted } = splitQuotedMail(message.text);
  return (
    <article className="msg mail">
      <div className="toolbar">{props.actions}</div>
      <Who message={message} now={props.now} />
      {message.to ? <div className="to">to {message.to}</div> : null}
      {original && message.html ? (
        <MailHtml html={message.html} />
      ) : (
        <>
          <MessageText parts={splitMailText(body)} />
          {quoted ? (
            <button
              type="button"
              className="link"
              aria-expanded={showQuoted}
              onClick={() => setShowQuoted((shown) => !shown)}
            >
              {showQuoted ? "Hide quoted text" : "Show quoted text"}
            </button>
          ) : null}
          {showQuoted && quoted ? (
            <div className="quoted">
              <MessageText parts={splitMailText(quoted)} />
            </div>
          ) : null}
        </>
      )}
      {message.html ? (
        <button type="button" className="link" onClick={() => setOriginal((shown) => !shown)}>
          {original ? "Show as text" : "Show original"}
        </button>
      ) : null}
    </article>
  );
}
