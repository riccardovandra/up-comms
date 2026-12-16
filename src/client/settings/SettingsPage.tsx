import { useState } from "react";

import type { Me } from "../../shared/account.ts";
import { isEmbedded } from "../embedBridge.ts";
import { Icon } from "../icons.tsx";
import { navigate } from "../router.ts";
import { setAppearance, storedAppearance, type Appearance } from "../theme.ts";
import { NETWORK_SETTINGS } from "./networks/index.ts";
import { SettingsSection } from "./SettingsSection.tsx";
import { TokenSettings } from "./tokens.tsx";

const APPEARANCES: ReadonlyArray<readonly [Appearance, string]> = [
  ["system", "System"],
  ["light", "Light"],
  ["dark", "Dark"],
];

export function SettingsPage(props: { readonly me: Me; readonly onSignOut: () => void }) {
  const [appearance, setShown] = useState(storedAppearance);
  return (
    <main className="settings">
      <header className="hdr">
        <button
          type="button"
          className="icon-btn"
          aria-label="Back to the inbox"
          onClick={() => navigate("/")}
        >
          <Icon name="back" />
        </button>
        <h1>Settings</h1>
      </header>
      <div className="settings-body">
        {NETWORK_SETTINGS.map((Section, at) => (
          <Section key={at} />
        ))}
        <TokenSettings />
        {isEmbedded() ? null : (
          <SettingsSection title="Appearance">
            <div className="seg" role="group" aria-label="Appearance">
              {APPEARANCES.map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={appearance === value}
                  onClick={() => {
                    setAppearance(value);
                    setShown(value);
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          </SettingsSection>
        )}
        <SettingsSection title="Your sign-in">
          <p className="muted">
            {props.me.email
              ? `Signed in as ${props.me.email}.`
              : "Signed in with the admin password."}
          </p>
          <div>
            <button type="button" className="btn outline" onClick={props.onSignOut}>
              Sign out
            </button>
          </div>
        </SettingsSection>
      </div>
    </main>
  );
}
