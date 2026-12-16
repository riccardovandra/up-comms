import { useEffect, useState, type ReactNode } from "react";

import {
  MAX_QUERY,
  type CommsConversation,
  type CommsConversationsResult,
  type CommsSearchResult,
  type CommsSource,
} from "../../shared/comms.ts";
import type { ApiError } from "../api.ts";
import { setFocusMode } from "../focus.ts";
import { Icon } from "../icons.tsx";
import { useQueries, type QueryState } from "../query.ts";
import { ALL_SOURCES, navigate, type OpenConversation } from "../router.ts";
import { ConversationRow, ListSkeleton } from "./ConversationRow.tsx";
import {
  matchesFilter,
  mergeInbox,
  missingIsRead,
  sourceHints,
  sourceSections,
  withUnreadCounts,
  type InboxEntry,
} from "./inboxModel.ts";
import {
  conversationsQuery,
  loadMoreConversations,
  refreshLists,
  searchQuery,
  unreadQuery,
} from "./queries.ts";
import { ViewPicker } from "./ViewPicker.tsx";

const SEARCH_MIN = 2;
const SEARCH_DELAY_MS = 400;

interface ListProps {
  readonly sources: ReadonlyArray<CommsSource>;
  /** Networks whose accounts could not be listed. */
  readonly sourceErrors: ReadonlyArray<string>;
  readonly view: string;
  readonly open: OpenConversation | null;
  readonly now: number;
  readonly onView: (view: string) => void;
  readonly onSelect: (entry: InboxEntry) => void;
}

/** The list pane: which inbox, the filter, then its conversations as each account answers. */
export function ConversationList(props: ListProps) {
  const { sources, view } = props;
  const [filter, setFilter] = useState("");
  const shown = view === ALL_SOURCES ? sources : sources.filter((source) => source.id === view);
  const listed = useQueries(shown.map((source) => conversationsQuery(source.id)));
  // Every account's, for the counts in the picker. They can take longer than the lists.
  const unreadStates = useQueries(sources.map((source) => unreadQuery(source.id)));
  const unread = new Map(sources.map((source, at) => [source.id, unreadStates[at]!]));

  const counts = new Map(
    sources.map((source) => [
      source.id,
      (unread.get(source.id)?.data?.conversations ?? []).reduce(
        (sum, conversation) => sum + conversation.unreadCount,
        0,
      ),
    ]),
  );
  const refreshing = listed.some((state) => state.loading);
  const search = useSearch(shown, filter);
  const body = { ...props, filter, listed, unread, search };

  return (
    <>
      <header className="hdr">
        <ViewPicker sources={sources} view={view} unread={counts} onView={props.onView} />
        <button
          type="button"
          className="icon-btn"
          aria-label="Refresh"
          disabled={refreshing}
          onClick={() => shown.forEach((source) => refreshLists(source.id, true))}
        >
          <Icon name="refresh" className={refreshing ? "spin" : ""} />
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label="Turn on focus mode"
          title="Focus mode: hide everything"
          onClick={() => setFocusMode(true)}
        >
          <Icon name="focus" />
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label="Settings"
          onClick={() => navigate("/settings")}
        >
          <Icon name="settings" />
        </button>
      </header>
      <div className="filter">
        <input
          type="search"
          value={filter}
          maxLength={MAX_QUERY}
          placeholder="Filter or search…"
          aria-label="Filter or search conversations"
          onChange={(event) => setFilter(event.target.value)}
        />
      </div>
      {props.sourceErrors.map((message) => (
        <div key={message} role="alert" className="note err">
          {message}
        </div>
      ))}
      {view === ALL_SOURCES ? (
        <EveryInbox {...body} />
      ) : shown[0] ? (
        <OneInbox {...body} source={shown[0]} />
      ) : null}
    </>
  );
}

interface BodyProps extends ListProps {
  readonly filter: string;
  readonly listed: ReadonlyArray<QueryState<CommsConversationsResult>>;
  readonly unread: ReadonlyMap<string, QueryState<CommsConversationsResult>>;
  readonly search: Search;
}

/** Every account merged: unread first, then recent. */
function EveryInbox(props: BodyProps) {
  const { sources, listed, unread, filter } = props;
  const hints = sourceHints(sources);
  const inbox = mergeInbox(
    sources.map((source, at) => ({
      source,
      listed: listed[at]?.data?.conversations ?? null,
      unread: unread.get(source.id)?.data?.conversations ?? null,
      missingRead: missingIsRead(listed[at]?.data, unread.get(source.id)),
    })),
  );
  const sections = [
    { title: "Unread", items: inbox.unread },
    { title: "Recent", items: inbox.recent },
  ].map((section) => ({
    ...section,
    items: section.items.filter((entry) => matchesFilter(entry.conversation, filter)),
  }));
  const waiting = sources.filter((_source, at) => !listed[at]?.data && !listed[at]?.error);
  const empty = inbox.unread.length + inbox.recent.length === 0;
  return (
    <>
      {sources.map((source, at) => {
        const error = listed[at]?.error ?? unread.get(source.id)?.error;
        if (error) return <SourceError key={source.id} name={source.name} error={error} />;
        return source.status === "needs_sign_in" && listed[at]?.data ? (
          <SignedOut key={source.id} source={source} />
        ) : null;
      })}
      {waiting.length > 0 && !empty ? (
        <div role="status" className="note clip">
          Loading {waiting.map((source) => source.name).join(", ")}…
        </div>
      ) : null}
      <div className="rows">
        {waiting.length > 0 && empty ? (
          <ListSkeleton />
        ) : (
          <>
            {sections.map((section) => (
              <RowSection key={section.title} {...props} {...section} hints={hints} />
            ))}
            <SearchRows {...props} hints={hints} local={sections.flatMap(({ items }) => items)}>
              {filter.trim() ? "No conversations match." : "Nothing new."}
            </SearchRows>
          </>
        )}
      </div>
    </>
  );
}

function OneInbox(props: BodyProps & { readonly source: CommsSource }) {
  const { source, filter } = props;
  const listed = props.listed[0]!;
  const unread = props.unread.get(source.id);
  const conversations = withUnreadCounts(
    listed.data?.conversations ?? [],
    unread?.data?.conversations ?? [],
    missingIsRead(listed.data, unread),
  ).filter((conversation) => matchesFilter(conversation, filter));
  const sections = sourceSections(conversations);
  const error = listed.error ?? unread?.error;
  const waiting = !listed.data && !listed.error;
  return (
    <>
      {error ? (
        <SourceError error={error} />
      ) : source.status === "needs_sign_in" && listed.data ? (
        <SignedOut source={source} />
      ) : null}
      {listed.data && unread && !unread.data && !unread.error ? (
        <div role="status" className="note">
          Checking for unread messages…
        </div>
      ) : unread?.data && !unread.data.unreadKnown ? (
        <div className="note">Unread counts are not available right now.</div>
      ) : null}
      <div className="rows">
        {waiting && conversations.length === 0 ? (
          <ListSkeleton />
        ) : (
          <>
            {sections.map((section) => (
              <RowSection
                key={section.title}
                {...props}
                title={section.title}
                items={section.items.map((conversation) => ({ source, conversation }))}
              />
            ))}
            <SearchRows
              {...props}
              local={conversations.map((conversation) => ({ source, conversation }))}
            >
              {error ? null : filter.trim() ? "No conversations match." : "Nothing here yet."}
            </SearchRows>
            {listed.data?.nextCursor && !filter.trim() ? (
              <div className="more">
                <button
                  type="button"
                  className="btn outline"
                  disabled={listed.loading}
                  onClick={() => loadMoreConversations(source.id)}
                >
                  {listed.loading ? "Loading…" : "Load more"}
                </button>
              </div>
            ) : null}
          </>
        )}
      </div>
    </>
  );
}

function RowSection(
  props: ListProps & {
    readonly title: string;
    readonly items: ReadonlyArray<InboxEntry>;
    readonly hints?: ReadonlyMap<string, string>;
  },
) {
  if (props.items.length === 0) return null;
  return (
    <section aria-label={props.title}>
      <h3>{props.title}</h3>
      {props.items.map((entry) => (
        <ConversationRow
          key={`${entry.source.id}\n${entry.conversation.id}`}
          conversation={entry.conversation}
          selected={
            props.open?.sourceId === entry.source.id &&
            props.open.conversationId === entry.conversation.id
          }
          hint={props.hints?.get(entry.source.id)}
          now={props.now}
          onSelect={() => props.onSelect(entry)}
        />
      ))}
    </section>
  );
}

const Reconnect = () => (
  <button type="button" className="link" onClick={() => navigate("/settings")}>
    Reconnect
  </button>
);

/** An account that can still be read but gets nothing new, such as chats kept on a bridge box. */
const SignedOut = (props: { readonly source: CommsSource }) => (
  <div role="alert" className="note err">
    {props.source.name} is no longer connected, so nothing new arrives. <Reconnect />
  </div>
);

function SourceError(props: { readonly name?: string; readonly error: ApiError }) {
  const { name, error } = props;
  return (
    <div role="alert" className="note err">
      {name ? `${name}: ` : ""}
      {error.message}
      {error.code === "needs_sign_in" ? (
        <>
          {" "}
          <Reconnect />
        </>
      ) : null}
    </div>
  );
}

interface Search {
  readonly active: boolean;
  readonly sources: ReadonlyArray<CommsSource>;
  readonly states: ReadonlyArray<QueryState<CommsSearchResult>>;
}

/** Searches each account itself once typing pauses, for what the lists do not hold. */
function useSearch(sources: ReadonlyArray<CommsSource>, filter: string): Search {
  const wanted = filter.trim();
  const [text, setText] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setText(wanted), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [wanted]);
  const active = wanted.length >= SEARCH_MIN;
  const ready = active && text === wanted;
  const searched = ready ? sources.filter((source) => source.status === "ready") : [];
  const states = useQueries(searched.map((source) => searchQuery(source.id, text)));
  return { active, sources: searched, states };
}

/** What each account's own search found beyond the rows above, or `children` when there is nothing. */
function SearchRows(
  props: BodyProps & {
    readonly local: ReadonlyArray<InboxEntry>;
    readonly hints?: ReadonlyMap<string, string>;
    readonly children: ReactNode;
  },
) {
  const { search, local } = props;
  const seen = new Set(local.map((entry) => `${entry.source.id}\n${entry.conversation.id}`));
  const found: Array<InboxEntry> = [];
  for (const [at, source] of search.sources.entries()) {
    for (const { conversation, message } of search.states[at]?.data?.hits ?? []) {
      const key = `${source.id}\n${conversation.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      // A chat's row says which message matched; a mail's already has its subject.
      const row: CommsConversation =
        message && conversation.kind !== "mail-thread"
          ? { ...conversation, preview: message.text, lastActivity: message.time }
          : conversation;
      found.push({ source, conversation: row });
    }
  }
  found.sort((a, b) =>
    (b.conversation.lastActivity ?? "").localeCompare(a.conversation.lastActivity ?? ""),
  );
  const waiting =
    search.active &&
    (search.sources.length === 0
      ? props.sources.some((source) => source.status === "ready")
      : search.states.some((state) => !state.data && !state.error));
  return (
    <>
      <RowSection {...props} title="Search results" items={found} />
      {search.sources.map((source, at) => {
        const error = search.states[at]?.error;
        return error ? (
          <SourceError key={source.id} name={`Search in ${source.name}`} error={error} />
        ) : null;
      })}
      {waiting ? (
        <div role="status" className="note">
          Searching…
        </div>
      ) : local.length + found.length === 0 && props.children ? (
        <div className="note">{props.children}</div>
      ) : null}
    </>
  );
}
