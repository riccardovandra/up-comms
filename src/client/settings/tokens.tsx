import { useEffect, useRef, useState, type FormEvent } from "react";

import {
  MAX_TOKEN_NAME,
  type AgentAction,
  type AgentSettings,
  type AgentToken,
  type CreatedAgentToken,
} from "../../shared/agents.ts";
import type { CommsSource } from "../../shared/comms.ts";
import { ApiError, request } from "../api.ts";
import { sourcesQuery } from "../inbox/queries.ts";
import { messageTime } from "../inbox/time.ts";
import { loadQuery, useQuery, type QuerySpec } from "../query.ts";
import { ALL_SOURCES, inboxPath, navigate } from "../router.ts";
import { toast } from "../toast.tsx";
import { SettingsSection } from "./SettingsSection.tsx";

export const agentSettingsQuery: QuerySpec<AgentSettings> = {
  key: "agent settings",
  load: () => request<AgentSettings>("GET", "/api/tokens"),
};

const reload = () => void loadQuery(agentSettingsQuery, { force: true });
const messageOf = (cause: unknown) =>
  cause instanceof ApiError ? cause.message : "Something went wrong. Try again.";
const timeOf = (at: number) => messageTime(new Date(at).toISOString(), Date.now());

function Copy(props: { readonly label: string; readonly text: string }) {
  return (
    <div>
      <p className="muted">{props.label}</p>
      <div className="copy">
        <code>{props.text}</code>
        <button
          type="button"
          className="btn outline"
          aria-label={`Copy: ${props.label}`}
          onClick={() =>
            void navigator.clipboard.writeText(props.text).then(
              () => toast("Copied."),
              () => toast("Could not copy. Select the text and copy it."),
            )
          }
        >
          Copy
        </button>
      </div>
    </div>
  );
}

/** What an MCP client needs, with the token itself while it can still be shown. */
export function Connection(props: { readonly url: string; readonly secret: string | null }) {
  const header = `Authorization: Bearer ${props.secret ?? "<token>"}`;
  return (
    <>
      <Copy
        label="Claude Code: run this in a terminal"
        text={`claude mcp add --scope user --transport http up-comms ${props.url} --header "${header}"`}
      />
      <Copy label="Any other MCP client: the address (Streamable HTTP)" text={props.url} />
      <Copy label="and this header" text={header} />
    </>
  );
}

function TokenRow(props: { readonly token: AgentToken }) {
  const { token } = props;
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (confirming) cancel.current?.focus();
  }, [confirming]);

  const revoke = async () => {
    setBusy(true);
    try {
      await request("DELETE", `/api/tokens/${encodeURIComponent(token.id)}`);
      toast(`${token.name} can no longer connect.`);
    } catch (cause) {
      toast(messageOf(cause));
    }
    setBusy(false);
    setConfirming(false);
    reload();
  };

  return (
    <li>
      <span className="account">
        <b>{token.name}</b>
        <span className="muted">
          {token.canSend ? "Can send" : "Reads and drafts only"} · created {timeOf(token.createdAt)} ·{" "}
          {token.lastUsedAt ? `last used ${timeOf(token.lastUsedAt)}` : "never used"}
        </span>
      </span>
      {confirming ? (
        <>
          <span className="muted">Revoke? Its agent stops working at once.</span>
          <button
            ref={cancel}
            type="button"
            className="btn outline"
            onClick={() => setConfirming(false)}
          >
            Cancel
          </button>
          <button
            type="button"
            className="btn danger"
            disabled={busy}
            onClick={() => void revoke()}
          >
            Revoke
          </button>
        </>
      ) : (
        <button
          type="button"
          className="btn outline"
          aria-label={`Revoke ${token.name}`}
          onClick={() => setConfirming(true)}
        >
          Revoke
        </button>
      )}
    </li>
  );
}

function CreateToken(props: { readonly onCreated: (created: CreatedAgentToken) => void }) {
  const [name, setName] = useState("");
  const [canSend, setCanSend] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const create = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      props.onCreated(await request<CreatedAgentToken>("POST", "/api/tokens", { name, canSend }));
      setName("");
      setCanSend(false);
      reload();
    } catch (cause) {
      setError(messageOf(cause));
    }
    setBusy(false);
  };

  return (
    <form className="new-token" onSubmit={(event) => void create(event)}>
      <div className="copy">
        <input
          value={name}
          maxLength={MAX_TOKEN_NAME}
          placeholder="Name of the agent, such as Claude Code"
          aria-label="Name of the agent"
          onChange={(event) => setName(event.target.value)}
        />
        <button type="submit" className="btn primary" disabled={busy || !name.trim()}>
          {busy ? "Creating…" : "Create token"}
        </button>
      </div>
      <label className="check">
        <input
          type="checkbox"
          checked={canSend}
          onChange={(event) => setCanSend(event.target.checked)}
        />
        <span>
          Can send messages and mark them read, as you and without asking.{" "}
          <span className="muted">Off, it can read, search and save drafts.</span>
        </span>
      </label>
      {error ? (
        <p role="alert" className="error">
          {error}
        </p>
      ) : null}
    </form>
  );
}

const ACTIONS: Readonly<
  Record<AgentAction["action"], Readonly<Record<AgentAction["outcome"], string>>>
> = {
  send: {
    done: "Sent a message",
    failed: "Could not send a message",
    unknown: "May have sent a message",
  },
  draft: {
    done: "Saved a draft",
    failed: "Could not save a draft",
    unknown: "May have saved a draft",
  },
  mark_read: {
    done: "Marked messages read",
    failed: "Could not mark messages read",
    unknown: "May have marked messages read",
  },
};
const FEW = 5;

function Activity(props: {
  readonly actions: ReadonlyArray<AgentAction>;
  /** Undefined until they are read. */
  readonly sources: ReadonlyArray<CommsSource> | undefined;
}) {
  const [all, setAll] = useState(false);
  const { actions, sources } = props;
  return (
    <>
      <h3>What agents did</h3>
      {actions.length === 0 ? (
        <p className="muted">
          Nothing yet. Drafts, sends and messages marked read are listed here, without their text.
        </p>
      ) : (
        <ul className="accounts">
          {actions.slice(0, all ? undefined : FEW).map((one) => {
            const source = sources?.find((known) => known.id === one.sourceId);
            return (
              <li key={one.id}>
                <span className="account">
                  <b>{ACTIONS[one.action][one.outcome]}</b>
                  <span className="muted">
                    {one.tokenName}
                    {source ? ` · ${source.name}` : sources ? " · an account no longer connected" : ""}
                    {` · ${timeOf(one.at)}`}
                  </span>
                  {one.outcome === "unknown" ? (
                    <span className="error">The account did not confirm it. Look there.</span>
                  ) : null}
                </span>
                {source ? (
                  <button
                    type="button"
                    className="btn outline"
                    onClick={() => navigate(inboxPath(ALL_SOURCES, one))}
                  >
                    Open conversation
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {actions.length > FEW ? (
        <div>
          <button type="button" className="link" onClick={() => setAll((shown) => !shown)}>
            {all ? "Show fewer" : `Show the latest ${actions.length}`}
          </button>
        </div>
      ) : null}
    </>
  );
}

export function TokenSettings() {
  const { data, error } = useQuery(agentSettingsQuery);
  const sources = useQuery(sourcesQuery).data?.sources;
  // In this component only, so leaving the page forgets it.
  const [created, setCreated] = useState<CreatedAgentToken | null>(null);
  const [howTo, setHowTo] = useState(false);
  return (
    <SettingsSection title="Agents">
      <p className="muted">
        An agent with a token can read, search and draft in every account here, over MCP. What it
        reads goes to the AI service it runs on.
      </p>
      {error ? (
        <p role="alert" className="error">
          {error.message}{" "}
          <button type="button" className="link" onClick={reload}>
            Try again
          </button>
        </p>
      ) : null}
      {!data && !error ? <p className="muted">Loading…</p> : null}
      {data ? (
        <>
          {data.tokens.length > 0 ? (
            <ul className="accounts">
              {data.tokens.map((token) => (
                <TokenRow key={token.id} token={token} />
              ))}
            </ul>
          ) : null}
          {created ? (
            <div className="new-token panel" role="group" aria-label="The new token">
              <p>
                <b>Copy the token for {created.token.name} now.</b> It is not shown again.
              </p>
              <Copy label="Token" text={created.secret} />
              <Connection url={data.url} secret={created.secret} />
              <div>
                <button type="button" className="btn primary" onClick={() => setCreated(null)}>
                  Done
                </button>
              </div>
            </div>
          ) : (
            <>
              <CreateToken onCreated={setCreated} />
              <div>
                <button
                  type="button"
                  className="link"
                  aria-expanded={howTo}
                  onClick={() => setHowTo((shown) => !shown)}
                >
                  {howTo ? "Hide how to connect an agent" : "How to connect an agent"}
                </button>
              </div>
              {howTo ? <Connection url={data.url} secret={null} /> : null}
            </>
          )}
          <Activity actions={data.actions} sources={sources} />
        </>
      ) : null}
    </SettingsSection>
  );
}
