/**
 * Every network's settings section, in the order the page shows them. A new
 * network lists its own here.
 */
import type { ComponentType } from "react";

import { GmailSettings } from "./gmail.tsx";
import { MatrixSettings } from "./matrix.tsx";
import { SlackSettings } from "./slack.tsx";

export const NETWORK_SETTINGS: ReadonlyArray<ComponentType> = [
  GmailSettings,
  SlackSettings,
  MatrixSettings,
];
