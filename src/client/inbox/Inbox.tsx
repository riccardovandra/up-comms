import { useEffect, useRef, useState } from "react";

import type { CommsConversation, CommsConversationsResult } from "../../shared/comms.ts";
import { startLive } from "../live.ts";
import { loadQuery, readQuery, useQuery } from "../query.ts";
import { ALL_SOURCES, inboxPath, navigate, type OpenConversation } from "../router.ts";
import { useLiveRefresh } from "../useLiveRefresh.ts";
import { ConversationList } from "./ConversationList.tsx";
import { EmptyState, ListSkeleton } from "./ConversationRow.tsx";
import { missingIsRead } from "./inboxModel.ts";
import {
  conversationsQuery,
  messagesQuery,
  refreshLists,
  sourcesQuery,
  unreadQuery,
} from "./queries.ts";
import { ReadingPane } from "./ReadingPane.tsx";
import { useNow } from "./time.ts";

const openKey = (open: OpenConversation) =>
  `${open.sourceId}\n${open.conversationId}\n${open.threadId ?? ""}`;

/** The open conversation's row as the lists have it now. The list pane loads and watches them. */
function listedRow(open: OpenConversation): CommsConversation | null {
  const listed = readQuery<CommsConversationsResult>(conversationsQuery(open.sourceId).key).data;
  const unread = readQuery<CommsConversationsResult>(unreadQuery(open.sourceId).key);
  const rowIn = (answer: CommsConversationsResult | undefined) =>
    answer?.conversations.find((conversation) => conversation.id === open.conversationId);
  const counted = rowIn(unread.data);
  if (counted) return counted;
  const row = rowIn(listed);
  return row && missingIsRead(listed, unread) ? { ...row, unreadCount: 0 } : (row ?? null);
}

export function Inbox(props: { readonly view: string; readonly open: OpenConversation | null }) {
  const { open } = props;
  const now = useNow();
  const state = useQuery(sourcesQuery);
  // What was picked, for a search result the lists do not have.
  const [picked, setPicked] = useState<CommsConversation | null>(null);
  // Watched here as well, so the open conversation follows its row.
  useQuery(open ? conversationsQuery(open.sourceId) : null);
  useQuery(open ? unreadQuery(open.sourceId) : null);
  const sources = state.data?.sources ?? [];

  useLiveRefresh(() => {
    void loadQuery(sourcesQuery);
    for (const source of sources) refreshLists(source.id);
    if (open) void loadQuery(messagesQuery(open));
  });
  const latestOpen = useRef(open);
  useEffect(() => {
    latestOpen.current = open;
  });
  useEffect(
    () =>
      startLive((sourceId) => {
        refreshLists(sourceId, true);
        const shown = latestOpen.current;
        if (shown?.sourceId === sourceId) void loadQuery(messagesQuery(shown), { force: true });
      }),
    [],
  );

  const openView = (view: string) => navigate(inboxPath(view));
  const source = open ? sources.find((one) => one.id === open.sourceId) : undefined;

  if (!state.data) {
    return (
      <div className="comms">
        <aside className="list">
          <div className="hdr" />
          {state.error ? (
            <div role="alert" className="note err">
              {state.error.message}{" "}
              <button
                type="button"
                className="link"
                onClick={() => void loadQuery(sourcesQuery, { force: true })}
              >
                Try again
              </button>
            </div>
          ) : (
            <ListSkeleton />
          )}
        </aside>
        <section className="read" />
      </div>
    );
  }
  if (sources.length === 0) {
    return (
      <div className="comms">
        <EmptyState
          title="No accounts connected"
          action={
            <button type="button" className="btn primary" onClick={() => navigate("/settings")}>
              Open Settings
            </button>
          }
        >
          {state.data.errors[0]?.message ??
            "Connect an account in Settings to read and answer your mail and chat here."}
        </EmptyState>
      </div>
    );
  }
  const view =
    sources.length === 1
      ? sources[0]!.id
      : sources.some((one) => one.id === props.view)
        ? props.view
        : ALL_SOURCES;
  return (
    <div className={open ? "comms has-open" : "comms"}>
      <aside className="list" aria-label="Conversations">
        <ConversationList
          key={view}
          sources={sources}
          sourceErrors={state.data.errors.map((error) => error.message)}
          view={view}
          open={open}
          now={now}
          onView={openView}
          onSelect={({ source: from, conversation }) => {
            setPicked(conversation);
            navigate(
              inboxPath(view, {
                sourceId: from.id,
                conversationId: conversation.id,
                threadId: null,
              }),
            );
          }}
        />
      </aside>
      <section className="read" aria-label="Conversation">
        {open && source ? (
          <ReadingPane
            key={openKey(open)}
            source={source}
            open={open}
            row={listedRow(open) ?? (picked?.id === open.conversationId ? picked : null)}
            now={now}
            onBack={() =>
              navigate(inboxPath(view, open.threadId ? { ...open, threadId: null } : null))
            }
            onOpenThread={(threadId) => navigate(inboxPath(view, { ...open, threadId }))}
          />
        ) : open ? (
          <EmptyState
            title="Account not connected"
            action={
              <button type="button" className="btn outline" onClick={() => openView(view)}>
                Back to the list
              </button>
            }
          >
            This conversation is in an account that is no longer connected.
          </EmptyState>
        ) : (
          <EmptyState title="No conversation open">
            Pick a conversation from the list to read and answer it here.
          </EmptyState>
        )}
      </section>
    </div>
  );
}
