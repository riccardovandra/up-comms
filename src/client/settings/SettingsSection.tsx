import type { ReactNode } from "react";

/** One titled block of the settings page. */
export function SettingsSection(props: {
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <section className="settings-section">
      <h2>{props.title}</h2>
      {props.children}
    </section>
  );
}
