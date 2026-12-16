/**
 * Every network's settings section, in the order the page shows them. All v1
 * networks are here already: a slice fills in its own file and does not edit
 * this one.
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
