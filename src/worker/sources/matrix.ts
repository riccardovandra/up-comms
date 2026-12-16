/**
 * WhatsApp, Signal and Telegram, through the owner's bridge box (`bridge-box/`):
 * Synapse with a bridge per network. One connected account is one box, and each
 * network linked on it is a source: `matrix:<account id>:whatsapp`. See
 * `matrix/` for the parts: the HTTP client, events, rooms, linking and routes.
 */
import { isBridgedNetwork } from "../../shared/bridge.ts";
import { matrixAdapter, matrixSource } from "./matrix/adapter.ts";
import { MATRIX_NETWORK } from "./matrix/client.ts";
import { linkedNetworks } from "./matrix/networks.ts";
import { matrixRoutes } from "./matrix/routes.ts";
import { accountIdOf, type NetworkModule } from "./types.ts";

/** It needs no settings of its own: the box's address and key are the account. */
export interface MatrixEnv {}

export const matrix: NetworkModule = {
  id: MATRIX_NETWORK,
  routes: matrixRoutes,

  async listSources(app) {
    const accounts = await app.accounts.list(MATRIX_NETWORK);
    const linked = await Promise.all(
      accounts.map(async (account) =>
        (await linkedNetworks(app.db, account.id)).map((one) => matrixSource(account, one)),
      ),
    );
    return linked.flat();
  },

  async openSource(app, sourceId) {
    const [accountId = "", network] = accountIdOf(sourceId).split(":");
    if (!isBridgedNetwork(network)) return null;
    const account = await app.accounts.get(MATRIX_NETWORK, accountId);
    const linked =
      account && (await linkedNetworks(app.db, accountId)).find((one) => one.network === network);
    return account && linked ? matrixAdapter(app, account, linked) : null;
  },
};
