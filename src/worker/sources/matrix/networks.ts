/** Which networks a box has linked: asked from its bridges, remembered in D1. */
import type {
  BridgedLogin,
  BridgedLoginState,
  BridgedNetwork,
  BridgedNetworkStatus,
} from "../../../shared/bridge.ts";
import { isBridgedNetwork } from "../../../shared/bridge.ts";
import type { Account } from "../../accounts.ts";
import type { AppContext } from "../../http.ts";
import { SourceError } from "../types.ts";
import { BoxError, GATEWAY, type MatrixClient } from "./client.ts";

export interface LinkedNetwork {
  readonly network: BridgedNetwork;
  readonly status: "ready" | "needs_sign_in";
}

export const bridgePath = (network: BridgedNetwork, call: string) =>
  `${GATEWAY}/bridges/${network}/${call}`;

interface Whoami {
  readonly logins?: ReadonlyArray<{
    readonly id?: string;
    readonly name?: string;
    readonly state?: { readonly state_event?: string };
  }>;
}

const LOGIN_STATES: Readonly<Record<string, BridgedLoginState>> = {
  CONNECTED: "linked",
  BACKFILLING: "linked",
  BAD_CREDENTIALS: "logged_out",
  LOGGED_OUT: "logged_out",
  UNKNOWN_ERROR: "trouble",
};

export async function readLogins(
  client: MatrixClient,
  network: BridgedNetwork,
  signal: AbortSignal,
): Promise<ReadonlyArray<BridgedLogin>> {
  const { logins } = await client.get<Whoami>(bridgePath(network, "whoami"), {}, signal);
  return (logins ?? []).flatMap(({ id, name, state }) =>
    id
      ? [
          {
            id,
            name: name?.trim() || "Linked account",
            // Anything else is on its way, such as after a restart of the box.
            state: LOGIN_STATES[state?.state_event ?? ""] ?? "connecting",
          },
        ]
      : [],
  );
}

export async function linkedNetworks(
  db: D1Database,
  accountId: string,
): Promise<ReadonlyArray<LinkedNetwork>> {
  const { results } = await db
    .prepare("SELECT network, status FROM matrix_networks WHERE account_id = ?")
    .bind(accountId)
    .all<{ network: string; status: LinkedNetwork["status"] }>();
  return results.flatMap(({ network, status }) =>
    isBridgedNetwork(network) ? [{ network, status }] : [],
  );
}

/**
 * Remembers what a bridge just said. A network whose login is gone stays, to be
 * linked again: its chats are still on the box. Only unlinking removes it.
 */
export async function rememberLogins(
  app: AppContext,
  account: Account,
  network: BridgedNetwork,
  logins: ReadonlyArray<BridgedLogin>,
): Promise<void> {
  const works = logins.some((login) => login.state !== "logged_out");
  const write =
    logins.length > 0
      ? app.db
          .prepare(
            // Nothing to insert when the box was disconnected meanwhile.
            `INSERT INTO matrix_networks (account_id, network, status, updated_at)
             SELECT id, ?, ?, ? FROM accounts WHERE id = ?
             ON CONFLICT(account_id, network) DO UPDATE SET status = excluded.status,
               updated_at = excluded.updated_at WHERE status <> excluded.status`,
          )
          .bind(network, works ? "ready" : "needs_sign_in", app.now(), account.id)
      : app.db
          .prepare(
            `UPDATE matrix_networks SET status = 'needs_sign_in', updated_at = ?
             WHERE account_id = ? AND network = ? AND status <> 'needs_sign_in'`,
          )
          .bind(app.now(), account.id, network);
  await write.run();
}

export const forgetNetwork = (db: D1Database, accountId: string, network: BridgedNetwork) =>
  db
    .prepare("DELETE FROM matrix_networks WHERE account_id = ? AND network = ?")
    .bind(accountId, network)
    .run();

/** One network as Settings shows it. Throws only when the box itself is the problem. */
export async function networkStatus(
  app: AppContext,
  account: Account,
  client: MatrixClient,
  network: BridgedNetwork,
  configured: boolean,
  signal: AbortSignal,
): Promise<BridgedNetworkStatus> {
  if (!configured) return { network, state: "not_configured", logins: [] };
  try {
    const logins = await readLogins(client, network, signal);
    await rememberLogins(app, account, network, logins);
    return { network, state: "ready", logins };
  } catch (cause) {
    if (cause instanceof SourceError && cause.reason === "needs_sign_in") throw cause;
    if (cause instanceof BoxError) return { network, state: "down", logins: [] };
    throw cause;
  }
}
