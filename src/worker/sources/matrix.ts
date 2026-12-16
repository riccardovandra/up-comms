/**
 * OWNER: slice S2 (Matrix: WhatsApp, Telegram and Signal through the bridge box).
 * A stub: it lists no accounts and has no routes.
 *
 * Fill in this file (and add files under `src/worker/sources/matrix/`). It is
 * already registered in `registry.ts`, and its settings section is
 * `src/client/settings/networks/matrix.tsx`. Migrations: 0020 to 0029.
 * Declare vars and secrets in `MatrixEnv`, which `Env` already extends.
 * Routes go under `/api/matrix/`. One module serves three source kinds, so give
 * each bridged network its own source id, such as `matrix:<account>:whatsapp`.
 * Media goes to the optional R2 bucket `env.MEDIA`. Live updates: `../live/`.
 */
import type { NetworkModule } from "./types.ts";

export interface MatrixEnv {}

export const matrix: NetworkModule = {
  id: "matrix",
  routes: [],
  listSources: async () => [],
  openSource: async () => null,
};
