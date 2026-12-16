/** What D1 keeps about a workspace, and the check that fills it in. */
import { sha256Hex } from "../../crypto.ts";
import type { AppContext } from "../../http.ts";
import { slackClient, type SlackClient } from "./client.ts";
import type { SlackConfig } from "./config.ts";

/** Who and where the token is, once Slack has accepted it. */
export interface Identity {
  readonly teamId: string;
  readonly teamName: string;
  /** `https://acme.slack.com/`, the start of every permalink. */
  readonly teamUrl: string;
  readonly userId: string;
}

export interface WorkspaceRow {
  readonly id: string;
  readonly fingerprint: string;
  readonly status: "ready" | "needs_sign_in";
  readonly team_id: string | null;
  readonly team_name: string | null;
  readonly team_url: string | null;
  readonly user_id: string | null;
  readonly directory: string | null;
  readonly directory_at: number | null;
  readonly marks: string | null;
}

/** One workspace with its secrets, ready for calls. */
export interface Workspace {
  readonly app: AppContext;
  readonly config: SlackConfig;
  readonly client: SlackClient;
  readonly identity: Identity;
  /** As it was when the call began. */
  readonly row: WorkspaceRow | null;
}

export const fingerprintOf = (config: SlackConfig) =>
  sha256Hex(`${config.token}\n${config.cookie ?? ""}`);

const COLUMNS =
  "id, fingerprint, status, team_id, team_name, team_url, user_id, directory, directory_at, marks";

/** Names and states only: the directories are long and the source list does not need them. */
export async function listWorkspaceRows(
  db: D1Database,
): Promise<ReadonlyMap<string, Pick<WorkspaceRow, "id" | "fingerprint" | "status" | "team_name">>> {
  const { results } = await db
    .prepare("SELECT id, fingerprint, status, team_name FROM slack_workspaces")
    .all<Pick<WorkspaceRow, "id" | "fingerprint" | "status" | "team_name">>();
  return new Map(results.map((row) => [row.id, row]));
}

export const readWorkspaceRow = (db: D1Database, id: string) =>
  db
    .prepare(`SELECT ${COLUMNS} FROM slack_workspaces WHERE id = ?`)
    .bind(id)
    .first<WorkspaceRow>();

const identityOf = (row: WorkspaceRow | null, fingerprint: string): Identity | null =>
  row?.fingerprint === fingerprint && row.team_id && row.team_url && row.user_id
    ? {
        teamId: row.team_id,
        teamName: row.team_name ?? row.id,
        teamUrl: row.team_url,
        userId: row.user_id,
      }
    : null;

interface AuthTest {
  readonly url?: string;
  readonly team?: string;
  readonly team_id?: string;
  readonly user_id?: string;
}

/**
 * Opens a workspace for calls. Slack is asked who the token belongs to only when
 * D1 does not know it yet for exactly these secrets, or with `check`.
 */
export async function openWorkspace(
  app: AppContext,
  config: SlackConfig,
  signal: AbortSignal,
  options: { readonly check?: boolean } = {},
): Promise<Workspace> {
  const fingerprint = await fingerprintOf(config);
  const row = await readWorkspaceRow(app.db, config.id);
  const client = slackClient(app, config, fingerprint, () =>
    markSignedOut(app, config.id, fingerprint),
  );
  const known = identityOf(row, fingerprint);
  if (known && row!.status === "ready" && !options.check) {
    return { app, config, client, identity: known, row };
  }
  const answer = await client.read<AuthTest>("auth.test", {}, signal);
  const identity: Identity = {
    teamId: answer.team_id ?? "",
    teamName: answer.team?.trim() || config.id,
    teamUrl: answer.url && URL.canParse(answer.url) ? answer.url : "https://slack.com/",
    userId: answer.user_id ?? "",
  };
  // The same secret name can be given another workspace's token. Nothing that was
  // kept for the old one may then be shown for the new one.
  const same = row?.team_id === identity.teamId && row.user_id === identity.userId;
  await app.db.batch([
    ...(same ? [] : [app.db.prepare("DELETE FROM slack_workspaces WHERE id = ?").bind(config.id)]),
    app.db
      .prepare(
        `INSERT INTO slack_workspaces
           (id, fingerprint, status, team_id, team_name, team_url, user_id, checked_at)
         VALUES (?, ?, 'ready', ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET fingerprint = excluded.fingerprint, status = 'ready',
           team_name = excluded.team_name, team_url = excluded.team_url,
           checked_at = excluded.checked_at`,
      )
      .bind(
        config.id,
        fingerprint,
        identity.teamId,
        identity.teamName,
        identity.teamUrl,
        identity.userId,
        app.now(),
      ),
  ]);
  return { app, config, client, identity, row: same ? row : null };
}

/** Remembers that Slack refused these secrets, so it is not asked again until they change. */
async function markSignedOut(app: AppContext, id: string, fingerprint: string): Promise<void> {
  await app.db
    .prepare(
      `INSERT INTO slack_workspaces (id, fingerprint, status, checked_at)
       VALUES (?, ?, 'needs_sign_in', ?)
       ON CONFLICT (id) DO UPDATE SET fingerprint = excluded.fingerprint,
         status = 'needs_sign_in', checked_at = excluded.checked_at`,
    )
    .bind(id, fingerprint, app.now())
    .run();
}

/** Drops what was kept for workspaces whose secrets are gone. */
export async function forgetWorkspaces(
  db: D1Database,
  kept: ReadonlyArray<SlackConfig>,
): Promise<void> {
  await db
    .prepare(
      `DELETE FROM slack_workspaces WHERE id NOT IN (SELECT value FROM json_each(?))`,
    )
    .bind(JSON.stringify(kept.map((config) => config.id)))
    .run();
}
