/** `/api/slack/*`: which workspaces the secrets name, and whether Slack accepts them. */
import type { SlackStatus, SlackWorkspaceStatus } from "../../../shared/slackSettings.ts";
import { errorResponse, json, type ApiRoute, type AppContext } from "../../http.ts";
import { SourceError } from "../types.ts";
import { cookieSecret, problemText, slackConfigs, tokenSecret, type SlackConfig } from "./config.ts";
import { fingerprintOf, forgetWorkspaces, listWorkspaceRows, openWorkspace } from "./workspace.ts";

const CHECK_TIMEOUT_MS = 8_000;

const describe = (
  config: SlackConfig,
  name: string | null,
  status: SlackWorkspaceStatus["status"],
  message: string | null,
): SlackWorkspaceStatus => ({
  id: config.id,
  name,
  kind: config.kind,
  tokenSecret: tokenSecret(config),
  cookieSecret: cookieSecret(config),
  status,
  message,
});

/** Asks Slack whether it accepts these secrets. */
async function check(app: AppContext, config: SlackConfig, name: string | null) {
  try {
    const limit = AbortSignal.timeout(CHECK_TIMEOUT_MS);
    const { identity } = await openWorkspace(app, config, limit, { check: true });
    return describe(config, identity.teamName, "ready", null);
  } catch (cause) {
    if (!(cause instanceof SourceError)) throw cause;
    const over = cause.reason === "needs_sign_in";
    return describe(config, name, over ? "needs_sign_in" : "unreachable", cause.message);
  }
}

export const slackRoutes: ReadonlyArray<ApiRoute> = [
  {
    method: "GET",
    path: "/api/slack/status",
    async handle(_route, app) {
      const configs = slackConfigs(app.env);
      await forgetWorkspaces(app.db, configs);
      const rows = await listWorkspaceRows(app.db);
      const workspaces = await Promise.all(
        configs.map(async (config) => {
          const row = rows.get(config.id);
          const name = row?.team_name ?? null;
          if (config.problem) return describe(config, name, "needs_sign_in", problemText(config));
          // Secrets Slack has not been asked about yet, such as ones just replaced.
          if (row?.fingerprint !== (await fingerprintOf(config))) return check(app, config, name);
          return row.status === "ready"
            ? describe(config, name, "ready", null)
            : describe(config, name, "needs_sign_in", problemText(config));
        }),
      );
      return json({ workspaces } satisfies SlackStatus);
    },
  },
  {
    // For a session Slack refused once and accepts again, with the same secrets.
    method: "POST",
    path: "/api/slack/workspaces/:id/check",
    async handle({ params }, app) {
      const config = slackConfigs(app.env).find((one) => one.id === params.id);
      if (!config) return errorResponse(404, "not_found", "That workspace has no secrets set.");
      const name = (await listWorkspaceRows(app.db)).get(config.id)?.team_name ?? null;
      return json(
        config.problem
          ? describe(config, name, "needs_sign_in", problemText(config))
          : await check(app, config, name),
      );
    },
  },
];
