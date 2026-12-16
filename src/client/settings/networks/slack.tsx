import { useState } from "react";

import type { SlackStatus, SlackWorkspaceStatus } from "../../../shared/slackSettings.ts";
import { ApiError, request } from "../../api.ts";
import { loadQuery, useQuery, type QuerySpec } from "../../query.ts";
import { toast } from "../../toast.tsx";
import { refreshSources } from "../refreshSources.ts";
import { SettingsSection } from "../SettingsSection.tsx";

export const slackStatusQuery: QuerySpec<SlackStatus> = {
  key: "slack status",
  load: () => request<SlackStatus>("GET", "/api/slack/status"),
};

const README = "https://github.com/riccardovandra/up-comms#connect-slack";

const STATUS: Readonly<Record<SlackWorkspaceStatus["status"], string>> = {
  ready: "Connected",
  needs_sign_in: "Needs a new token",
  unreachable: "Could not be checked",
};

function WorkspaceRow(props: { readonly workspace: SlackWorkspaceStatus }) {
  const { workspace } = props;
  const [busy, setBusy] = useState(false);
  const ready = workspace.status === "ready";

  const check = async () => {
    setBusy(true);
    try {
      const path = `/api/slack/workspaces/${encodeURIComponent(workspace.id)}/check`;
      const next = await request<SlackWorkspaceStatus>("POST", path, {});
      toast(next.status === "ready" ? `${next.name} is connected.` : next.message!);
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : "Something went wrong. Try again.");
    }
    setBusy(false);
    void loadQuery(slackStatusQuery, { force: true });
    void refreshSources();
  };

  return (
    <li>
      <span className="account">
        <b>{workspace.name ?? workspace.tokenSecret}</b>
        <span className={ready ? "muted" : "error"}>{STATUS[workspace.status]}</span>
        <span className="muted">
          {workspace.kind === "session" ? "Browser session" : "User token"} in{" "}
          <code>{workspace.tokenSecret}</code>
          {workspace.kind === "session" ? (
            <>
              {" "}
              and <code>{workspace.cookieSecret}</code>
            </>
          ) : null}
        </span>
        {workspace.message ? <span role="alert">{workspace.message}</span> : null}
      </span>
      {ready ? null : (
        <button type="button" className="btn outline" disabled={busy} onClick={() => void check()}>
          {busy ? "Checking…" : "Check again"}
        </button>
      )}
    </li>
  );
}

/** Where each token comes from and goes. Nothing is typed here: secrets live on the Worker. */
function HowToAdd() {
  return (
    <>
      <p>
        A workspace is connected by adding its token as a secret on your Worker in Cloudflare. Name
        it <code>SLACK_TOKEN_</code> and a short name you choose, such as{" "}
        <code>SLACK_TOKEN_ACME</code>. Use one name for each workspace. To replace a token, set the
        same secret again: the account comes back on its own.
      </p>
      <ul className="steps">
        <li>
          <b>User token</b> (starts with <code>xoxp-</code>): create a Slack app for yourself at{" "}
          <a href="https://api.slack.com/apps" target="_blank" rel="noopener noreferrer">
            api.slack.com/apps
          </a>
          , install it, and copy its User OAuth Token. This is Slack&apos;s own way, and it lasts
          until you remove the app. The workspace may ask an admin to approve it.{" "}
          <a href={README} target="_blank" rel="noopener noreferrer">
            Steps and permissions
          </a>
        </li>
        <li>
          <b>Browser session</b> (starts with <code>xoxc-</code>): the token your browser uses when
          you are signed in to Slack. It needs its cookie too, in a second secret with the same
          ending, such as <code>SLACK_COOKIE_ACME</code>. It ends when you sign out of Slack in that
          browser.{" "}
          <a href={README} target="_blank" rel="noopener noreferrer">
            Where to find both
          </a>
        </li>
      </ul>
      <p className="muted">
        Browser session tokens are unofficial. Using one here may break Slack&apos;s terms or your
        employer&apos;s rules, and anyone who has it can act as you in Slack. Ask first if the
        workspace is not yours.
      </p>
    </>
  );
}

export function SlackSettings() {
  const { data, error } = useQuery(slackStatusQuery);
  const [open, setOpen] = useState(false);
  const none = data?.workspaces.length === 0;
  return (
    <SettingsSection title="Slack">
      {error ? (
        <p role="alert" className="error">
          {error.message}{" "}
          <button
            type="button"
            className="link"
            onClick={() => void loadQuery(slackStatusQuery, { force: true })}
          >
            Try again
          </button>
        </p>
      ) : null}
      {!data && !error ? <p className="muted">Loading…</p> : null}
      {data && !none ? (
        <ul className="accounts">
          {data.workspaces.map((workspace) => (
            <WorkspaceRow key={workspace.id} workspace={workspace} />
          ))}
        </ul>
      ) : null}
      {none ? <p className="muted">No Slack workspace is connected yet.</p> : null}
      {data && !none ? (
        <div>
          <button
            type="button"
            className="link"
            aria-expanded={open}
            onClick={() => setOpen((shown) => !shown)}
          >
            {open ? "Hide how to add a workspace" : "How to add a workspace or replace a token"}
          </button>
        </div>
      ) : null}
      {data && (none || open) ? <HowToAdd /> : null}
    </SettingsSection>
  );
}
