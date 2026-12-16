import { useEffect, useLayoutEffect, useRef, useState } from "react";

import type { CommsConversation, CommsSource } from "../../shared/comms.ts";
import { api, ApiError } from "../api.ts";
import { CONVERSATION_ICONS, Icon } from "../icons.tsx";
import { loadQuery, useQuery } from "../query.ts";
import type { OpenConversation } from "../router.ts";
import { EmptyState } from "./ConversationRow.tsx";
import { NO_SUBJECT } from "./inboxModel.ts";
import { mergeLatest, prependOlder, type History } from "./history.ts";
import { ChatMessage, MailMessage } from "./Messages.tsx";
import { messagesQuery, readOlder, refreshLists, showAsRead } from "./queries.ts";
import { ReplyBox } from "./ReplyBox.tsx";
import { SendToAgent } from "./SendToAgent.tsx";

/** One open conversation, or one thread in it. Give it a `key` per conversation and thread. */
export function ReadingPane(props: {
  readonly source: CommsSource;
  readonly open: OpenConversation;
  /** Its row in the list, when the list has one. */
  readonly row: CommsConversation | null;
  readonly now: number;
  readonly onBack: () => void;
  readonly onOpenThread: (threadId: string) => void;
}) {
  const { source, open, row, now } = props;
  const spec = messagesQuery(open);
  const latest = useQuery(spec);
  const [history, setHistory] = useState<History | null>(() => latest.data ?? null);
  const [older, setOlder] = useState<"idle" | "loading" | string>("idle");
  const scroller = useRef<HTMLDivElement>(null);

  const page = latest.data;
  useEffect(() => {
    if (page) setHistory((shown) => mergeLatest(shown, page));
  }, [page]);

  const conversation = row ?? page?.conversation ?? null;
  const messages = history?.messages ?? [];
  const mail = conversation?.kind === "mail-thread";

  // Looking at a conversation marks it read up to its newest message, once for each.
  const marked = useRef<string | null>(null);
  const unread = (row?.unreadCount ?? 0) > 0 || (page?.conversation?.unreadCount ?? 0) > 0;
  useEffect(() => {
    const newest = page?.messages.at(-1)?.id;
    if (!newest || !unread || open.threadId || marked.current === newest) return;
    if (document.visibilityState !== "visible") return;
    marked.current = newest;
    showAsRead(open);
    void api
      .markRead(open.sourceId, { conversationId: open.conversationId, upToMessageId: newest })
      .catch(() => undefined)
      .then(() => refreshLists(open.sourceId, true));
  }, [page, unread]);

  // Chat opens at its newest message and stays there; loading older ones keeps the place.
  const newestId = messages.at(-1)?.id;
  const oldestId = messages[0]?.id;
  const before = useRef({ height: 0, newestId, oldestId, atEnd: true });
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element || mail) return;
    const last = before.current;
    if (last.newestId !== newestId && last.atEnd) element.scrollTop = element.scrollHeight;
    else if (last.oldestId !== oldestId) element.scrollTop += element.scrollHeight - last.height;
    before.current = { ...last, height: element.scrollHeight, newestId, oldestId };
  }, [newestId, oldestId, mail]);

  const loadOlder = async () => {
    if (!history?.nextCursor || older === "loading") return;
    setOlder("loading");
    try {
      const more = await readOlder(open, history.nextCursor);
      setHistory((shown) => (shown ? prependOlder(shown, more) : shown));
      setOlder("idle");
    } catch (cause) {
      setOlder(cause instanceof ApiError ? cause.message : "Something went wrong. Try again.");
    }
  };

  const refresh = () => void loadQuery(spec, { force: true });
  // A mail thread reads by its subject; the list names it by sender.
  const name = mail
    ? messages[0]?.subject || conversation.preview || NO_SUBJECT
    : (conversation?.name ?? "");
  const agent = { source, conversationName: name, inThread: open.threadId !== null };

  return (
    <>
      <header className="hdr rhdr">
        <button
          type="button"
          className={open.threadId ? "icon-btn" : "icon-btn only-narrow"}
          aria-label="Back"
          onClick={props.onBack}
        >
          <Icon name="back" />
        </button>
        {conversation ? (
          <span className="kind">
            <Icon name={CONVERSATION_ICONS[conversation.kind]} />
          </span>
        ) : null}
        <h2>{open.threadId && !mail ? `Thread in ${name}` : name}</h2>
        <span className="src">{source.name}</span>
        <button
          type="button"
          className="icon-btn"
          aria-label="Refresh conversation"
          disabled={latest.loading}
          onClick={refresh}
        >
          <Icon name="refresh" className={latest.loading ? "spin" : ""} />
        </button>
      </header>
      {latest.error && latest.error.code === "not_found" ? (
        <EmptyState title="Conversation not found">
          It is no longer in this account. Pick another from the list.
        </EmptyState>
      ) : (
        <>
          <div
            className="msgs"
            ref={scroller}
            onScroll={({ currentTarget: at }) => {
              before.current.atEnd = at.scrollHeight - at.scrollTop - at.clientHeight < 40;
            }}
          >
            {latest.error ? (
              <div role="alert" className="note err">
                {latest.error.message}{" "}
                <button type="button" className="link" onClick={refresh}>
                  Try again
                </button>
              </div>
            ) : null}
            {!history && !latest.error ? <MessagesSkeleton /> : null}
            {history && messages.length === 0 ? <div className="note">No messages here.</div> : null}
            {history?.nextCursor ? (
              <div className="more">
                <button
                  type="button"
                  className="btn outline"
                  disabled={older === "loading"}
                  onClick={() => void loadOlder()}
                >
                  {older === "loading" ? "Loading…" : "Load older"}
                </button>
                {older !== "idle" && older !== "loading" ? (
                  <div role="alert" className="note err">
                    {older}
                  </div>
                ) : null}
              </div>
            ) : null}
            {messages.map((message) => {
              const actions = <SendToAgent scope="message" {...agent} messages={[message]} />;
              return mail ? (
                <MailMessage key={message.id} message={message} now={now} actions={actions} />
              ) : (
                <ChatMessage
                  key={message.id}
                  message={message}
                  now={now}
                  actions={actions}
                  onOpenThread={
                    source.capabilities.threads && !open.threadId ? props.onOpenThread : null
                  }
                />
              );
            })}
            {messages.length > 0 && (mail || open.threadId) ? (
              <div className="whole">
                <SendToAgent
                  scope="thread"
                  {...agent}
                  messages={messages}
                  earlierNotLoaded={Boolean(history?.nextCursor)}
                />
              </div>
            ) : null}
          </div>
          {conversation ? (
            <ReplyBox
              source={source}
              open={open}
              mail={mail ? (page ? (page.replyTargets ?? "nobody") : "loading") : null}
              placeholder={open.threadId ? "Reply in thread…" : `Message ${conversation.name}`}
              onSent={() => {
                refresh();
                refreshLists(source.id, true);
              }}
            />
          ) : null}
        </>
      )}
    </>
  );
}

const MessagesSkeleton = () => (
  <div aria-hidden className="sk">
    {[64, 88, 72].map((width) => (
      <div key={width} className="lines message">
        <div className="b" style={{ height: 12, width: 120 }} />
        <div className="b" style={{ height: 10, width: `${width}%` }} />
        <div className="b" style={{ height: 10, width: "48%" }} />
      </div>
    ))}
  </div>
);
