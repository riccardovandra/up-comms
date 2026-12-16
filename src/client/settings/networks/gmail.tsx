import { useEffect, useRef, useState, type ReactNode } from "react";

import {
  GOOGLE_FLOW_ERRORS,
  type GoogleAccount,
  type GoogleConnectStart,
  type GoogleStatus,
} from "../../../shared/account.ts";
import { api, ApiError } from "../../api.ts";
import { loadQuery, useQuery, type QuerySpec } from "../../query.ts";
import { toast } from "../../toast.tsx";
import { refreshSources } from "../refreshSources.ts";
import { SettingsSection } from "../SettingsSection.tsx";

const statusQuery: QuerySpec<GoogleStatus> = { key: "google status", load: api.googleStatus };

/** A sign-in link lasts 10 minutes, so it is renewed before that. */
const RENEW_MS = 8 * 60 * 1000;
const POLL_MS = 3_000;

const messageOf = (cause: unknown) =>
  cause instanceof ApiError ? cause.message : "Something went wrong. Try again.";

/**
 * A link that opens Google's sign-in in its own window. The link is ready
 * before the click: a browser lets a real link open a window from inside
 * another app's iframe, but may block one opened later by a script. This page
 * then asks the server until the sign-in finishes, as the other window cannot
 * reach back to it.
 */
function ConnectGoogle(props: {
  readonly accountId?: string;
  readonly className: string;
  readonly children: ReactNode;
}) {
  const { accountId } = props;
  const [link, setLink] = useState<GoogleConnectStart | null>(null);
  const [waitingFor, setWaitingFor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);

  useEffect(() => {
    let live = true;
    api.googleStart(accountId).then(
      (next) => live && setLink(next),
      (cause: unknown) => {
        if (!live) return;
        setLink(null);
        setError(messageOf(cause));
      },
    );
    const timer = setTimeout(() => setRound((current) => current + 1), RENEW_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [accountId, round]);

  useEffect(() => {
    if (!waitingFor) return;
    let live = true;
    const check = async () => {
      try {
        const flow = await api.googleFlow(waitingFor);
        if (!live || flow.status === "waiting") return;
        setWaitingFor(null);
        if (flow.status === "failed") {
          setError(GOOGLE_FLOW_ERRORS[flow.error ?? "exchange_failed"]);
          return;
        }
        toast("Gmail connected.");
        void loadQuery(statusQuery, { force: true });
        void refreshSources();
      } catch (cause) {
        // Offline for a moment: the next check tries again.
        if (!live || (cause instanceof ApiError && cause.status === 0)) return;
        setWaitingFor(null);
        setError(messageOf(cause));
      }
    };
    const timer = setInterval(() => void check(), POLL_MS);
    const onFocus = () => void check();
    window.addEventListener("focus", onFocus);
    return () => {
      live = false;
      clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [waitingFor]);

  const opened = () => {
    if (!link) return;
    setError(null);
    setWaitingFor(link.flowId);
    // Each link works once. Renewed after the browser has followed this one.
    setTimeout(() => setRound((current) => current + 1), 1_000);
  };

  return (
    <>
      {link ? (
        <a
          className={props.className}
          href={link.url}
          target="_blank"
          rel="noopener"
          onClick={opened}
          onAuxClick={opened}
        >
          {props.children}
        </a>
      ) : (
        <button
          type="button"
          className={props.className}
          disabled={!error}
          onClick={() => {
            setError(null);
            setRound((current) => current + 1);
          }}
        >
          {error ? "Try again" : props.children}
        </button>
      )}
      {waitingFor ? (
        <span role="status" className="muted">
          Waiting for Google. Finish in the window that opened.{" "}
          <button type="button" className="link" onClick={() => setWaitingFor(null)}>
            Cancel
          </button>
        </span>
      ) : null}
      {error ? (
        <span role="alert" className="error">
          {error}
        </span>
      ) : null}
    </>
  );
}

function AccountRow(props: { readonly account: GoogleAccount; readonly canConnect: boolean }) {
  const { account } = props;
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const signedOut = account.status === "needs_sign_in";
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (confirming) cancel.current?.focus();
  }, [confirming]);

  const disconnect = async () => {
    setBusy(true);
    try {
      await api.googleDisconnect(account.id);
      toast(`${account.email} disconnected.`);
    } catch (cause) {
      toast(messageOf(cause));
    }
    setBusy(false);
    setConfirming(false);
    void loadQuery(statusQuery, { force: true });
    void refreshSources();
  };

  return (
    <li>
      <span className="account">
        <b>{account.email}</b>
        <span className={signedOut ? "error" : "muted"}>
          {signedOut ? "Google ended this sign-in" : "Connected"}
        </span>
      </span>
      {confirming ? (
        <>
          <span className="muted">Disconnect? Your mail stays in Gmail.</span>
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
            onClick={() => void disconnect()}
          >
            Disconnect
          </button>
        </>
      ) : (
        <>
          {signedOut && props.canConnect ? (
            <ConnectGoogle accountId={account.id} className="btn primary">
              Reconnect
            </ConnectGoogle>
          ) : null}
          <button type="button" className="btn outline" onClick={() => setConfirming(true)}>
            Disconnect
          </button>
        </>
      )}
    </li>
  );
}

const SETTING_HELP: Readonly<Record<string, string>> = {
  GOOGLE_CLIENT_ID: "the client ID of your Google OAuth client",
  GOOGLE_CLIENT_SECRET: "the same client's secret",
  ENCRYPTION_KEY: "at least 32 random characters, which encrypt the saved sign-ins",
};

export function GmailSettings() {
  const { data, error } = useQuery(statusQuery);
  return (
    <SettingsSection title="Gmail">
      {error ? (
        <p role="alert" className="error">
          {error.message}{" "}
          <button
            type="button"
            className="link"
            onClick={() => void loadQuery(statusQuery, { force: true })}
          >
            Try again
          </button>
        </p>
      ) : null}
      {!data && !error ? <p className="muted">Loading…</p> : null}
      {data ? (
        <>
          {data.accounts.length > 0 ? (
            <ul className="accounts">
              {data.accounts.map((account) => (
                <AccountRow
                  key={account.id}
                  account={account}
                  canConnect={data.missing.length === 0}
                />
              ))}
            </ul>
          ) : (
            <p className="muted">No Gmail account is connected yet.</p>
          )}
          {data.missing.length > 0 ? (
            <div className="missing">
              <p>Gmail needs these set on your Worker in Cloudflare:</p>
              <ul>
                {data.missing.map((name) => (
                  <li key={name}>
                    <code>{name}</code>
                    {SETTING_HELP[name] ? `: ${SETTING_HELP[name]}` : ""}
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <div className="connect">
              <ConnectGoogle
                className={data.accounts.length > 0 ? "btn outline" : "btn primary"}
              >
                {data.accounts.length > 0 ? "Connect another account" : "Connect Gmail"}
              </ConnectGoogle>
            </div>
          )}
          <p className="muted">
            Your Google OAuth client must list this redirect URL, exactly as it is here:
          </p>
          <div className="copy">
            <code>{data.redirectUri}</code>
            <button
              type="button"
              className="btn outline"
              onClick={() =>
                void navigator.clipboard.writeText(data.redirectUri).then(
                  () => toast("Copied."),
                  () => toast("Could not copy. Select the URL and copy it."),
                )
              }
            >
              Copy
            </button>
          </div>
        </>
      ) : null}
    </SettingsSection>
  );
}
