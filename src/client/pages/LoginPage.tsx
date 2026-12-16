import { useEffect, useState, type FormEvent } from "react";

import type { AuthConfig, Me } from "../../shared/account.ts";
import { api, ApiError } from "../api.ts";

const ERROR_TEXT: Readonly<Record<string, string>> = {
  invalid_password: "That password is not correct.",
  too_many_attempts: "Too many attempts. Try again in 15 minutes.",
  password_not_configured:
    "Password sign-in is off. Set the ADMIN_PASSWORD secret to at least 12 characters.",
  invalid_code: "That code is not valid. Check it or ask for a new one.",
  invalid_email: "That is not an email address.",
  session_blocked:
    "You are signed in, but this browser did not keep the session. Allow cookies for this site, then try again.",
};

/** The text for a sign-in that did not work. */
const errorText = (cause: unknown): string => {
  if (!(cause instanceof ApiError)) return "Could not sign in. Try again.";
  return ERROR_TEXT[cause.code] ?? cause.message;
};

export function LoginPage(props: { readonly onSignedIn: (me: Me) => void }) {
  const [config, setConfig] = useState<AuthConfig | null>(null);
  const [password, setPassword] = useState("");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    api.authConfig().then(
      (result) => live && setConfig(result),
      (cause: unknown) => live && setError(errorText(cause)),
    );
    return () => {
      live = false;
    };
  }, []);

  const submit = (action: () => Promise<void>) => async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  const finish = async () => {
    let me: Me;
    try {
      me = await api.me();
    } catch (cause) {
      // The sign-in worked, so a missing session means the cookie was not kept.
      if (cause instanceof ApiError && cause.status === 401) {
        throw new ApiError(401, "session_blocked", "");
      }
      throw cause;
    }
    props.onSignedIn(me);
  };
  const submitPassword = submit(async () => {
    await api.signInWithPassword(password);
    await finish();
  });
  const submitEmail = submit(async () => {
    await api.requestCode(email);
    setCodeSent(true);
  });
  const submitCode = submit(async () => {
    await api.verifyCode(email, code);
    await finish();
  });

  return (
    <main className="login">
      <h1>UP Comms</h1>
      {config?.passwordEnabled && !codeSent ? (
        <form onSubmit={submitPassword} className="stack">
          <label htmlFor="password">Admin password</label>
          <input
            id="password"
            type="password"
            autoComplete="current-password"
            required
            autoFocus
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
          <button type="submit" className="btn primary" disabled={busy}>
            Sign in
          </button>
        </form>
      ) : null}
      {config?.emailEnabled && !codeSent ? (
        <form onSubmit={submitEmail} className="stack">
          <label htmlFor="email">{config.passwordEnabled ? "Or your email" : "Email"}</label>
          <input
            id="email"
            type="email"
            autoComplete="email"
            required
            autoFocus={!config.passwordEnabled}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
          <button type="submit" className="btn outline" disabled={busy}>
            Send a sign-in code
          </button>
        </form>
      ) : null}
      {codeSent ? (
        <form onSubmit={submitCode} className="stack">
          <p className="muted">If {email} is the owner, a 6-digit code is on its way.</p>
          <label htmlFor="code">Code</label>
          <input
            id="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="\d{6}"
            required
            autoFocus
            value={code}
            onChange={(event) => setCode(event.target.value)}
          />
          <button type="submit" className="btn primary" disabled={busy}>
            Sign in
          </button>
          <button type="button" className="link" onClick={() => setCodeSent(false)}>
            Back
          </button>
        </form>
      ) : null}
      {config && !config.passwordEnabled && !config.emailEnabled ? (
        <p className="muted">
          Sign-in is not set up yet. Set the ADMIN_PASSWORD secret to at least 12 characters, then
          reload this page.
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="error">
          {error}
        </p>
      ) : null}
    </main>
  );
}
