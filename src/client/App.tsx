import { useCallback, useEffect, useState } from "react";

import type { Me } from "../shared/account.ts";
import { api, ApiError, setSignedOutHandler } from "./api.ts";
import { useEmbedHost } from "./embedBridge.ts";
import { useFocusMode } from "./focus.ts";
import { Inbox } from "./inbox/Inbox.tsx";
import { clearUnsent } from "./inbox/ReplyBox.tsx";
import { FocusPage } from "./pages/FocusPage.tsx";
import { LoginPage } from "./pages/LoginPage.tsx";
import { clearQueries } from "./query.ts";
import { parseRoute, usePathname } from "./router.ts";
import { SettingsPage } from "./settings/SettingsPage.tsx";
import { Toasts } from "./toast.tsx";

type SignIn =
  | { readonly state: "checking" | "out" }
  | { readonly state: "in"; readonly me: Me }
  | { readonly state: "failed"; readonly message: string };

export function App() {
  const [signIn, setSignIn] = useState<SignIn>({ state: "checking" });
  const host = useEmbedHost();

  const check = useCallback(() => {
    setSignIn({ state: "checking" });
    api.me().then(
      (me) => setSignIn({ state: "in", me }),
      (cause: unknown) => {
        if (cause instanceof ApiError && cause.status === 401) return;
        setSignIn({
          state: "failed",
          message: cause instanceof ApiError ? cause.message : "Something went wrong.",
        });
      },
    );
  }, []);

  useEffect(() => {
    setSignedOutHandler(() => {
      // The next person at this screen must not find the mail still in memory.
      clearQueries();
      clearUnsent();
      setSignIn({ state: "out" });
    });
    check();
  }, [check]);

  const signOut = async () => {
    try {
      await api.signOut();
    } finally {
      clearQueries();
      clearUnsent();
      setSignIn({ state: "out" });
    }
  };

  return (
    <div className="app">
      {host?.newer ? (
        <div role="status" className="notice">
          The app showing this page expects a newer UP Comms. Update your deployment for all of its
          features.
        </div>
      ) : null}
      {signIn.state === "in" ? (
        <Pages me={signIn.me} onSignOut={() => void signOut()} />
      ) : signIn.state === "out" ? (
        <LoginPage onSignedIn={(me) => setSignIn({ state: "in", me })} />
      ) : signIn.state === "failed" ? (
        <main className="login">
          <p role="alert" className="error">
            {signIn.message}
          </p>
          <button type="button" className="btn outline" onClick={check}>
            Try again
          </button>
        </main>
      ) : null}
      <Toasts />
    </div>
  );
}

function Pages(props: { readonly me: Me; readonly onSignOut: () => void }) {
  const route = parseRoute(usePathname());
  if (useFocusMode()) return <FocusPage />;
  return route.name === "settings" ? (
    <SettingsPage {...props} />
  ) : (
    <Inbox view={route.view} open={route.open} />
  );
}
