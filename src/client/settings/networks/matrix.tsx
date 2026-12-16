/** WhatsApp, Signal and Telegram: the bridge box, and linking a phone to each network. */
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";

import {
  LINK_METHODS,
  type BridgeBox,
  type BridgedLogin,
  type BridgedLoginState,
  type BridgedNetwork,
  type BridgedNetworkStatus,
  type BridgeStatus,
  type LinkFieldKind,
  type LinkMethod,
  type LinkStep,
} from "../../../shared/bridge.ts";
import { COMMS_KIND_LABELS } from "../../../shared/comms.ts";
import { ApiError, request } from "../../api.ts";
import { loadQuery, useQuery, type QuerySpec } from "../../query.ts";
import { toast } from "../../toast.tsx";
import { refreshSources } from "../refreshSources.ts";
import { SettingsSection } from "../SettingsSection.tsx";
import { LinkFlow, type LinkView } from "./linkFlow.ts";
import { qrCode, qrPath } from "./qr.ts";

const GUIDE = "https://github.com/riccardovandra/up-comms/blob/main/bridge-box/README.md";
const SETTLE_MS = 5_000;

const statusQuery: QuerySpec<BridgeStatus> = {
  key: "matrix status",
  load: () => request<BridgeStatus>("GET", "/api/matrix/status"),
};

const messageOf = (cause: unknown) =>
  cause instanceof ApiError ? cause.message : "Something went wrong. Try again.";

const refresh = () => {
  void loadQuery(statusQuery, { force: true });
  void refreshSources();
};

const networkPath = (boxId: string, network: BridgedNetwork) =>
  `/api/matrix/accounts/${encodeURIComponent(boxId)}/networks/${network}`;

const Guide = (props: { readonly children: ReactNode }) => (
  <a href={GUIDE} target="_blank" rel="noopener noreferrer">
    {props.children}
  </a>
);

/** The address and key of a box. With `address`, only a new key for the one that is connected. */
function ConnectBox(props: { readonly address?: string }) {
  const [address, setAddress] = useState(props.address ?? "");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await request("POST", "/api/matrix/connect", { address, key });
      toast("Bridge box connected.");
      refresh();
    } catch (cause) {
      setError(messageOf(cause));
    }
    setBusy(false);
  };

  return (
    <form className="stack narrow" onSubmit={(event) => void submit(event)}>
      {props.address ? null : (
        <>
          <label htmlFor="box-address">Address of your bridge box</label>
          <input
            id="box-address"
            inputMode="url"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            required
            placeholder="https://bridge.example.com"
            value={address}
            onChange={(event) => setAddress(event.target.value)}
          />
        </>
      )}
      <label htmlFor="box-key">Its key</label>
      <input
        id="box-key"
        type="password"
        autoComplete="off"
        required
        value={key}
        onChange={(event) => setKey(event.target.value.trim())}
      />
      <button type="submit" className="btn primary" disabled={busy}>
        {busy ? "Connecting…" : props.address ? "Reconnect" : "Connect"}
      </button>
      {error ? (
        <p role="alert" className="error">
          {error}
        </p>
      ) : null}
    </form>
  );
}

/** A button that asks once more before it runs. Focus goes to Cancel, as Enter must not confirm. */
function Confirm(props: {
  readonly label: string;
  readonly question: string;
  readonly run: () => Promise<unknown>;
}) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (asking) cancel.current?.focus();
  }, [asking]);
  const run = async () => {
    setBusy(true);
    try {
      await props.run();
    } catch (cause) {
      toast(messageOf(cause));
    }
    setBusy(false);
    setAsking(false);
    refresh();
  };
  if (!asking) {
    return (
      <button type="button" className="btn outline" onClick={() => setAsking(true)}>
        {props.label}
      </button>
    );
  }
  return (
    <>
      <span className="muted">{props.question}</span>
      <button
        ref={cancel}
        type="button"
        className="btn outline"
        disabled={busy}
        onClick={() => setAsking(false)}
      >
        Cancel
      </button>
      <button type="button" className="btn danger" disabled={busy} onClick={() => void run()}>
        {props.label}
      </button>
    </>
  );
}

const ON_PHONE: Readonly<Record<BridgedNetwork, string>> = {
  whatsapp: "On your phone, open WhatsApp, then Settings, Linked devices, Link a device.",
  signal: "On your phone, open Signal, then Settings, Linked devices, and link a new device.",
  telegram: "On your phone, open Telegram, then Settings, Devices, Link Desktop Device.",
};
const METHOD_LABELS: Readonly<Record<LinkMethod, string>> = {
  qr: "Scan a QR code instead",
  phone: "Use my phone number instead",
};

const FIELDS: Readonly<
  Record<LinkFieldKind, { readonly label: string; readonly help: string; readonly wrong: string }>
> = {
  phone: {
    label: "Phone number",
    help: "The full number, with + and the country code.",
    wrong: "That number was not accepted.",
  },
  code: {
    label: "Login code",
    help: "Telegram just sent you a code, in its app on your other devices or by SMS.",
    wrong: "That code is not right. Check it and try again.",
  },
  password: {
    label: "Password",
    help: "This account has two-step verification. Enter the password you set for it. It is used once and not kept.",
    wrong: "That password is not right. Try again.",
  },
  text: { label: "Answer", help: "", wrong: "That was not accepted. Try again." },
};

/** A QR code on white with its margin, whatever the theme: a camera needs both. */
export function QrCode(props: { readonly data: string; readonly label: string }) {
  const grid = useMemo(() => qrCode(props.data), [props.data]);
  const size = grid.length + 8;
  return (
    <svg
      className="qr"
      role="img"
      aria-label={props.label}
      viewBox={`-4 -4 ${size} ${size}`}
      shapeRendering="crispEdges"
    >
      <rect x="-4" y="-4" width={size} height={size} fill="#fff" />
      <path d={qrPath(grid)} fill="#000" />
    </svg>
  );
}

function StepForm(props: {
  readonly step: Extract<LinkStep, { readonly type: "input" }>;
  readonly busy: boolean;
  readonly onSubmit: (values: Readonly<Record<string, string>>) => void;
}) {
  const { step } = props;
  const [values, setValues] = useState<Readonly<Record<string, string>>>({});
  return (
    <form
      className="stack narrow"
      onSubmit={(event) => {
        event.preventDefault();
        props.onSubmit(
          Object.fromEntries(step.fields.map(({ id }) => [id, (values[id] ?? "").trim()])),
        );
      }}
    >
      {step.fields.map(({ id, kind }, at) => (
        <div key={id} className="stack">
          <label htmlFor={`link-${id}`}>{FIELDS[kind].label}</label>
          <input
            id={`link-${id}`}
            type={kind === "password" ? "password" : kind === "phone" ? "tel" : "text"}
            inputMode={kind === "code" ? "numeric" : undefined}
            autoComplete={kind === "code" ? "one-time-code" : kind === "phone" ? "tel" : "off"}
            required
            autoFocus={at === 0}
            value={values[id] ?? ""}
            onChange={(event) => setValues({ ...values, [id]: event.target.value })}
          />
          {step.refused ? (
            <p role="alert" className="error">
              {FIELDS[kind].wrong}
            </p>
          ) : FIELDS[kind].help ? (
            <p className="muted">{FIELDS[kind].help}</p>
          ) : null}
        </div>
      ))}
      <button type="submit" className="btn primary" disabled={props.busy}>
        {props.busy ? "Checking…" : "Continue"}
      </button>
    </form>
  );
}

/** Linking one account, from the first code to the end. */
function LinkPanel(props: {
  readonly boxId: string;
  readonly network: BridgedNetwork;
  /** The account to link again. */
  readonly loginId: string | null;
  readonly onClose: () => void;
}) {
  const { boxId, network, loginId, onClose } = props;
  const label = COMMS_KIND_LABELS[network];
  const methods = LINK_METHODS[network];
  const [method, setMethod] = useState<LinkMethod>(methods[0]!);
  const [round, setRound] = useState(0);
  const [view, setView] = useState<LinkView>({ at: "busy" });
  const flow = useRef<LinkFlow | null>(null);

  useEffect(() => {
    let live = true;
    const path = `${networkPath(boxId, network)}/link`;
    const current = new LinkFlow(
      {
        start: (way) =>
          request("POST", path, { method: way, ...(loginId ? { loginId } : {}) }),
        step: (from, values) =>
          request("POST", `${path}/step`, {
            ...("processId" in from
              ? { processId: from.processId, stepId: from.stepId, txnId: from.txnId }
              : {}),
            ...(values ? { values } : {}),
          }),
        cancel: (processId) => request("POST", `${path}/cancel`, { processId }),
      },
      (next) => live && setView(next),
    );
    flow.current = current;
    void current.start(method);
    return () => {
      live = false;
      current.end();
    };
  }, [boxId, network, loginId, method, round]);

  useEffect(() => {
    if (view.at !== "done") return;
    toast(`${label} linked. Your chats appear in the inbox over the next minutes.`);
    refresh();
    onClose();
  }, [view.at]);

  const step = view.at === "step" ? view.step : null;
  const other = methods.find((one) => one !== method);
  return (
    <div className="link-panel" role="group" aria-label={`Link ${label}`}>
      {view.at === "busy" || view.at === "done" ? (
        <p role="status" className="muted">
          Asking {label}…
        </p>
      ) : null}
      {step?.type === "qr" ? (
        <>
          <p>{ON_PHONE[network]} Then scan this code.</p>
          <QrCode data={step.data} label={`QR code to scan with ${label}`} />
          <p role="status" className="muted">
            Waiting for your phone. The code changes by itself.
          </p>
        </>
      ) : null}
      {step?.type === "code" ? (
        <>
          <p>{ON_PHONE[network]} Choose to link with your phone number, and enter this code:</p>
          <p className="pairing">{step.data}</p>
          <p role="status" className="muted">
            Waiting for your phone.
          </p>
        </>
      ) : null}
      {step?.type === "input" ? (
        <StepForm
          // A new step, or the same one refused, starts empty.
          key={step.txnId || step.stepId}
          step={step}
          busy={view.at === "step" && view.busy}
          onSubmit={(values) => void flow.current?.submit(step, values)}
        />
      ) : null}
      {view.at === "failed" ? (
        <p role="alert" className="error">
          {view.message}
        </p>
      ) : null}
      <div className="connect">
        {view.at === "failed" ? (
          <button
            type="button"
            className="btn primary"
            onClick={() => setRound((current) => current + 1)}
          >
            Start again
          </button>
        ) : null}
        <button type="button" className="btn outline" onClick={onClose}>
          Cancel
        </button>
        {other ? (
          <button type="button" className="link" onClick={() => setMethod(other)}>
            {METHOD_LABELS[other]}
          </button>
        ) : null}
      </div>
    </div>
  );
}

const STATE_LABELS: Readonly<Record<BridgedLoginState, string>> = {
  linked: "Linked",
  connecting: "Connecting…",
  logged_out: "No longer linked. The phone or the network ended it.",
  trouble: "The network reports a problem. The bridge box keeps trying.",
};

function Login(props: {
  readonly boxId: string;
  readonly network: BridgedNetwork;
  readonly login: BridgedLogin;
  readonly onRelink: () => void;
}) {
  const { login, network } = props;
  const label = COMMS_KIND_LABELS[network];
  const bad = login.state === "logged_out" || login.state === "trouble";
  return (
    <li>
      <NetworkName network={network} detail={login.name}>
        <span className={bad ? "error" : "muted"}>{STATE_LABELS[login.state]}</span>
      </NetworkName>
      {login.state === "logged_out" ? (
        <button type="button" className="btn primary" onClick={props.onRelink}>
          Link again
        </button>
      ) : null}
      <Confirm
        label="Unlink"
        question={`Unlink? Its chats leave UP Comms and the bridge box. They stay in ${label}.`}
        run={async () => {
          const path = `${networkPath(props.boxId, network)}/logins/${encodeURIComponent(login.id)}`;
          await request("DELETE", path);
          toast(`${label} unlinked.`);
        }}
      />
    </li>
  );
}

const NetworkName = (props: {
  readonly network: BridgedNetwork;
  readonly detail?: string;
  readonly children: ReactNode;
}) => (
  <span className="account">
    <b>
      {COMMS_KIND_LABELS[props.network]}
      {props.detail ? ` ${props.detail}` : ""}
    </b>
    {props.children}
  </span>
);

/** One network: its linked accounts, or how to link one. */
function Network(props: { readonly boxId: string; readonly status: BridgedNetworkStatus }) {
  const { boxId, status } = props;
  const { network, logins } = status;
  // The account to link again, `new`, or nothing open.
  const [linking, setLinking] = useState<string | null>(null);
  const panel = linking ? (
    <li>
      <LinkPanel
        key={linking}
        boxId={boxId}
        network={network}
        loginId={linking === "new" ? null : linking}
        onClose={() => setLinking(null)}
      />
    </li>
  ) : null;
  if (status.state === "ready" && logins.length > 0) {
    return (
      <>
        {logins.map((login) => (
          <Login
            key={login.id}
            boxId={boxId}
            network={network}
            login={login}
            onRelink={() => setLinking(login.id)}
          />
        ))}
        {panel}
      </>
    );
  }
  return (
    <>
      <li>
        <NetworkName network={network}>
          {status.state === "ready" ? (
            <span className="muted">Not linked</span>
          ) : status.state === "down" ? (
            <span className="error">
              This bridge does not answer. Check that it is running on the bridge box.
            </span>
          ) : (
            <span className="muted">
              Needs <code>TELEGRAM_API_ID</code> and <code>TELEGRAM_API_HASH</code> on the bridge
              box. Telegram gives you both for free: <Guide>how to get them</Guide>.
            </span>
          )}
        </NetworkName>
        {status.state === "ready" && !linking ? (
          <button type="button" className="btn primary" onClick={() => setLinking("new")}>
            Link
          </button>
        ) : null}
      </li>
      {panel}
    </>
  );
}

const Warning = () => (
  <div className="caution">
    <p>
      <b>Read this before you link an account.</b> WhatsApp, Signal and Telegram do not offer this
      and do not support it. Meta’s terms forbid unofficial WhatsApp clients. Your account could be
      restricted or banned. A spare number is safer for a first try.
    </p>
  </div>
);

function Box(props: { readonly box: BridgeBox }) {
  const { box } = props;
  const signedOut = box.status === "needs_sign_in";
  const settling = box.networks.some(({ logins }) =>
    logins.some((login) => login.state === "connecting"),
  );
  useEffect(() => {
    if (!settling) return;
    const timer = setInterval(() => void loadQuery(statusQuery, { force: true }), SETTLE_MS);
    return () => clearInterval(timer);
  }, [settling]);
  return (
    <>
      <ul className="accounts">
        <li>
          <span className="account">
            <b>Bridge box</b>
            <span className="muted">{box.address}</span>
            {box.error ? (
              <span role="alert" className="error">
                {box.error}{" "}
                {signedOut ? null : (
                  <button
                    type="button"
                    className="link"
                    onClick={() => void loadQuery(statusQuery, { force: true })}
                  >
                    Check again
                  </button>
                )}
              </span>
            ) : null}
          </span>
          <Confirm
            label="Disconnect"
            question="Disconnect? Phones stay linked to the bridge box until you unlink them."
            run={async () => {
              await request("DELETE", `/api/matrix/accounts/${encodeURIComponent(box.id)}`);
              toast("Bridge box disconnected.");
            }}
          />
        </li>
        {box.networks.map((status) => (
          <Network key={status.network} boxId={box.id} status={status} />
        ))}
      </ul>
      {signedOut ? <ConnectBox address={box.address} /> : null}
    </>
  );
}

export function MatrixSettings() {
  const { data, error } = useQuery(statusQuery);
  return (
    <SettingsSection title="WhatsApp, Signal and Telegram">
      <p className="muted">
        These come in through a bridge box: a small server of your own that your phone links to,
        like WhatsApp Web. <Guide>How to start one</Guide>.
      </p>
      <Warning />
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
      {data?.box ? <Box key={data.box.id} box={data.box} /> : null}
      {data && !data.box && data.missing.length > 0 ? (
        <p className="missing">
          Set <code>ENCRYPTION_KEY</code> on your Worker in Cloudflare first: at least 32 random
          characters, which encrypt the key of the bridge box.
        </p>
      ) : null}
      {data && !data.box && data.missing.length === 0 ? <ConnectBox /> : null}
    </SettingsSection>
  );
}
