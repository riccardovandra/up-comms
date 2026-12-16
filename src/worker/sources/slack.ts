/**
 * OWNER: slice S1 (Slack). A stub: it lists no accounts and has no routes.
 *
 * Fill in this file (and add files under `src/worker/sources/slack/`). It is
 * already registered in `registry.ts`, and its settings section is
 * `src/client/settings/networks/slack.tsx`. Migrations: 0010 to 0019.
 * Declare vars and secrets in `SlackEnv`, which `Env` already extends.
 * Routes go under `/api/slack/`. `gmail.ts` is the worked example.
 */
import type { NetworkModule } from "./types.ts";

export interface SlackEnv {}

export const slack: NetworkModule = {
  id: "slack",
  routes: [],
  listSources: async () => [],
  openSource: async () => null,
};
