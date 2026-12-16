import type { ReactNode } from "react";

import type { CommsConversation } from "../../shared/comms.ts";
import { CONVERSATION_ICONS, Icon } from "../icons.tsx";
import { previewOf } from "./inboxModel.ts";
import { shortAge } from "./time.ts";

export function ConversationRow(props: {
  readonly conversation: CommsConversation;
  readonly selected: boolean;
  /** Which account the row is in, for lists across several. */
  readonly hint?: string | undefined;
  readonly now: number;
  readonly onSelect: () => void;
}) {
  const { conversation, hint } = props;
  const preview = previewOf(conversation);
  const unread = conversation.unreadCount > 0;
  const time = conversation.lastActivity ? shortAge(conversation.lastActivity, props.now) : "";
  return (
    <button
      type="button"
      className={unread ? "row unread" : "row"}
      aria-current={props.selected ? "true" : undefined}
      onClick={props.onSelect}
    >
      <Icon name={CONVERSATION_ICONS[conversation.kind]} />
      <span className="main">
        <span className="line">
          <span className="name">{conversation.name}</span>
          {time ? (
            <time className="time" dateTime={conversation.lastActivity!}>
              {time}
            </time>
          ) : null}
        </span>
        {hint || preview || unread ? (
          <span className="line">
            <span className="sub">
              {hint ? <span className="acct">{hint}</span> : null}
              {hint && preview ? " · " : null}
              {preview}
            </span>
            {unread ? (
              <span className="badge" aria-label={`${conversation.unreadCount} unread`}>
                {conversation.unreadCount}
              </span>
            ) : null}
          </span>
        ) : null}
      </span>
    </button>
  );
}

/** Placeholder rows while a source answers, in the shape of the rows that replace them. */
export function ListSkeleton() {
  return (
    <div aria-hidden className="sk">
      {[72, 56, 64, 48, 60].map((width) => (
        <div key={width} className="r">
          <div className="b icon" />
          <div className="lines">
            <div className="b" style={{ height: 12, width: `${width}%` }} />
            <div className="b" style={{ height: 10, width: "92%" }} />
          </div>
        </div>
      ))}
    </div>
  );
}

export function EmptyState(props: {
  readonly title: string;
  readonly children?: ReactNode;
  readonly action?: ReactNode;
}) {
  return (
    <div className="empty">
      <div className="media">
        <Icon name="inbox" />
      </div>
      <div className="t">{props.title}</div>
      <div className="d">{props.children}</div>
      {props.action}
    </div>
  );
}
