/** `/api/matrix/*`: connecting the bridge box, linking phones to it, and its pictures. */
import {
  BRIDGED_NETWORKS,
  isBridgedNetwork,
  LINK_METHODS,
  type BridgeBox,
  type BridgedNetwork,
  type BridgeStatus,
} from "../../../shared/bridge.ts";
import { boundedText } from "../../../shared/comms.ts";
import type { Account } from "../../accounts.ts";
import {
  errorResponse,
  json,
  readJson,
  type ApiRoute,
  type AppContext,
  type RouteRequest,
} from "../../http.ts";
import { isUsableEncryptionKey } from "../../vault.ts";
import { sourceErrorResponse } from "../routes.ts";
import { SourceError } from "../types.ts";
import {
  BOX_VERSION,
  boxRequest,
  GATEWAY,
  MATRIX_NETWORK,
  matrixClient,
  RECONNECT_BOX,
  sealBoxKey,
  type MatrixClient,
} from "./client.ts";
import { INLINE_IMAGES } from "./events.ts";
import { continueLink, linkError, startLink } from "./links.ts";
import { bridgePath, forgetNetwork, networkStatus, readLogins, rememberLogins } from "./networks.ts";

const STATUS_TIMEOUT_MS = 15_000;
/** Starting reaches out to the network, which can take a while. */
const LINK_TIMEOUT_MS = 50_000;
const MAX_PART = 200;

interface BoxAnswer {
  readonly version?: number;
  readonly user_id?: string;
  readonly bridges?: ReadonlyArray<{ readonly network?: string; readonly configured?: boolean }>;
}

const badRequest = () => errorResponse(400, "bad_request", "That request was not understood.");

/** Where a box answers: `https`, or plain `http` on this machine only. Null for anything else. */
export function boxOrigin(value: string): string | null {
  const text = /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`;
  if (!URL.canParse(text)) return null;
  const { protocol, hostname, origin, username, password } = new URL(text);
  const local = protocol === "http:" && ["localhost", "127.0.0.1"].includes(hostname);
  return (protocol === "https:" || local) && hostname && !username && !password ? origin : null;
}

/** Asks an address whether it is a bridge box that takes this key. Throws in words for the user. */
async function askBox(app: AppContext, address: string, key: string): Promise<BoxAnswer> {
  let response: Response;
  try {
    response = await boxRequest(app, {
      address,
      key,
      method: "GET",
      path: `${GATEWAY}/box`,
      signal: AbortSignal.timeout(STATUS_TIMEOUT_MS),
    });
  } catch {
    throw new SourceError(
      "unavailable",
      "Nothing answered at that address. Check it, and that the bridge box is running.",
    );
  }
  const answer = (await response.json().catch(() => null)) as
    | (BoxAnswer & { errcode?: string })
    | null;
  if ((response.status === 401 || response.status === 403) && answer?.errcode) {
    throw new SourceError("upstream_error", "The bridge box does not accept that key.");
  }
  if (response.status >= 500) {
    throw new SourceError(
      "unavailable",
      "The bridge box is not ready. Wait a minute after starting it, then try again.",
    );
  }
  if (!response.ok || typeof answer?.version !== "number" || !answer.user_id?.startsWith("@")) {
    throw new SourceError("upstream_error", "That address is not a UP Comms bridge box.");
  }
  if (answer.version > BOX_VERSION) {
    throw new SourceError(
      "upstream_error",
      "This bridge box is newer than UP Comms. Update UP Comms, then connect it.",
    );
  }
  return answer;
}

async function readBox(app: AppContext, account: Account): Promise<BridgeBox> {
  const box = { id: account.id, address: account.externalId, status: account.status };
  if (account.status !== "ready") return { ...box, error: RECONNECT_BOX, networks: [] };
  const signal = AbortSignal.timeout(STATUS_TIMEOUT_MS);
  try {
    const client = await matrixClient(app, account);
    const { bridges = [] } = await client.get<BoxAnswer>(`${GATEWAY}/box`, {}, signal);
    const networks = await Promise.all(
      BRIDGED_NETWORKS.flatMap((network) => {
        const bridge = bridges.find((one) => one.network === network);
        return bridge
          ? [networkStatus(app, account, client, network, bridge.configured === true, signal)]
          : [];
      }),
    );
    return { ...box, error: null, networks };
  } catch (cause) {
    if (!(cause instanceof SourceError)) throw cause;
    const status = cause.reason === "needs_sign_in" ? "needs_sign_in" : box.status;
    return { ...box, status, error: cause.message, networks: [] };
  }
}

async function readStatus(app: AppContext): Promise<BridgeStatus> {
  const [account] = await app.accounts.list(MATRIX_NETWORK);
  return {
    missing: isUsableEncryptionKey(app.env.ENCRYPTION_KEY) ? [] : ["ENCRYPTION_KEY"],
    box: account ? await readBox(app, account) : null,
  };
}

const notFound = () => errorResponse(404, "not_found", "That bridge box is no longer connected.");

/** Runs one call for an account's network, and answers errors in words for the user. */
async function withNetwork(
  { params }: RouteRequest,
  app: AppContext,
  call: (
    client: MatrixClient,
    network: BridgedNetwork,
    account: Account,
    signal: AbortSignal,
  ) => Promise<unknown>,
): Promise<Response> {
  const { network } = params;
  if (!isBridgedNetwork(network)) return badRequest();
  const account = await app.accounts.get(MATRIX_NETWORK, params.account ?? "");
  if (!account) return notFound();
  try {
    const client = await matrixClient(app, account);
    return json(await call(client, network, account, AbortSignal.timeout(LINK_TIMEOUT_MS)));
  } catch (cause) {
    if (cause instanceof SourceError) return sourceErrorResponse(cause);
    throw cause;
  }
}

const part = (value: unknown) => boundedText(value, MAX_PART);

/** What was typed, by field id: one to four short strings. */
function readValues(value: unknown): Readonly<Record<string, string>> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const entries = Object.entries(value);
  const good = entries.every(
    ([name, text]) => part(name) && typeof text === "string" && text.length <= 500,
  );
  return good && entries.length > 0 && entries.length <= 4 ? Object.fromEntries(entries) : null;
}

const NETWORK = "/api/matrix/accounts/:account/networks/:network";

export const matrixRoutes: ReadonlyArray<ApiRoute> = [
  {
    method: "GET",
    path: "/api/matrix/status",
    handle: async (_route, app) => json(await readStatus(app)),
  },
  {
    // Also for a new key: the same address updates the account it has.
    method: "POST",
    path: "/api/matrix/connect",
    async handle({ request }, app) {
      if (!isUsableEncryptionKey(app.env.ENCRYPTION_KEY)) {
        return errorResponse(409, "not_configured", "Set ENCRYPTION_KEY on your Worker first.");
      }
      const body = await readJson(request);
      const address = boxOrigin(boundedText(body.address, 300) ?? "");
      const key = part(body.key);
      if (!address) {
        return errorResponse(
          400,
          "bad_address",
          "Enter the address of your bridge box. It starts with https://.",
        );
      }
      // A header cannot hold anything else, and a key is never anything else.
      if (!key || !/^[\x21-\x7e]+$/.test(key)) {
        return errorResponse(400, "bad_key", "Enter the key of your bridge box, without spaces.");
      }
      const existing = await app.accounts.list(MATRIX_NETWORK);
      if (existing.some((account) => account.externalId !== address)) {
        return errorResponse(
          409,
          "other_box",
          "Another bridge box is connected. Disconnect it first.",
        );
      }
      try {
        const box = await askBox(app, address, key);
        await app.accounts.save({
          network: MATRIX_NETWORK,
          externalId: address,
          name: new URL(address).host,
          secret: sealBoxKey({ key, userId: box.user_id! }),
        });
      } catch (cause) {
        if (cause instanceof SourceError) return sourceErrorResponse(cause);
        throw cause;
      }
      return json(await readStatus(app));
    },
  },
  {
    method: "DELETE",
    path: "/api/matrix/accounts/:account",
    async handle({ params }, app) {
      // Its networks go with it. The box and the phones linked to it stay as they are.
      const removed = await app.accounts.remove(MATRIX_NETWORK, params.account!);
      return removed ? json({ ok: true }) : notFound();
    },
  },
  {
    method: "POST",
    path: `${NETWORK}/link`,
    async handle(route, app) {
      const body = await readJson(route.request);
      const method = body.method;
      const loginId = body.loginId === undefined ? null : part(body.loginId);
      if (body.loginId !== undefined && !loginId) return badRequest();
      return withNetwork(route, app, async (client, network, account, signal) => {
        const known = LINK_METHODS[network].find((one) => one === method);
        if (!known) throw new SourceError("upstream_error", "That way of linking does not exist.");
        const step = await startLink(client, network, known, loginId, signal);
        if (step.type === "done") await noteLogins(app, account, client, network, signal);
        return step;
      });
    },
  },
  {
    method: "POST",
    path: `${NETWORK}/link/step`,
    async handle(route, app) {
      const body = await readJson(route.request);
      const processId = part(body.processId);
      const stepId = part(body.stepId);
      const txnId = body.txnId === "" ? "" : part(body.txnId);
      const values = body.values === undefined ? null : readValues(body.values);
      if (!processId || !stepId || txnId === null || (body.values !== undefined && !values)) {
        return badRequest();
      }
      return withNetwork(route, app, async (client, network, account, signal) => {
        const answer = { processId, stepId, txnId, values };
        const step = await continueLink(client, network, answer, signal);
        if (step.type === "done") await noteLogins(app, account, client, network, signal);
        return step;
      });
    },
  },
  {
    method: "POST",
    path: `${NETWORK}/link/cancel`,
    async handle(route, app) {
      const processId = part((await readJson(route.request)).processId);
      if (!processId) return badRequest();
      return withNetwork(route, app, async (client, network, _account, signal) => {
        // It is over already when the bridge no longer knows it.
        await client
          .post(bridgePath(network, `login/cancel/${encodeURIComponent(processId)}`), {}, signal)
          .catch(() => undefined);
        return { ok: true };
      });
    },
  },
  {
    method: "DELETE",
    path: `${NETWORK}/logins/:login`,
    handle: (route, app) =>
      withNetwork(route, app, async (client, network, account, signal) => {
        const login = route.params.login!;
        try {
          await client.post(
            bridgePath(network, `logout/${encodeURIComponent(login)}`),
            {},
            signal,
          );
        } catch (cause) {
          throw linkError(cause, network);
        }
        const left = await readLogins(client, network, signal).catch(() => []);
        if (left.length > 0) await rememberLogins(app, account, network, left);
        else await forgetNetwork(app.db, account.id, network);
        return { ok: true };
      }),
  },
  {
    method: "GET",
    path: "/api/matrix/accounts/:account/media/:media",
    async handle({ params, request }, app) {
      const account = await app.accounts.get(MATRIX_NETWORK, params.account!);
      if (!account || !/^[A-Za-z0-9_-]{1,120}$/.test(params.media!)) return notFound();
      try {
        const client = await matrixClient(app, account);
        const domain = client.userId.slice(client.userId.indexOf(":") + 1);
        const media = await client.open(
          `/_matrix/client/v1/media/download/${encodeURIComponent(domain)}/${params.media!}`,
          {},
          request.signal,
        );
        const type = media.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase() ?? "";
        // Someone else sent this file, so only a picture passes, and never as a page.
        if (!INLINE_IMAGES.includes(type)) {
          await media.body?.cancel();
          return errorResponse(415, "not_an_image");
        }
        return new Response(media.body, {
          headers: {
            "Content-Type": type,
            "Content-Security-Policy": "default-src 'none'; sandbox",
            "X-Content-Type-Options": "nosniff",
            "Cross-Origin-Resource-Policy": "same-origin",
            // An id always names the same picture.
            "Cache-Control": "private, max-age=86400, immutable",
          },
        });
      } catch (cause) {
        if (cause instanceof SourceError) return sourceErrorResponse(cause);
        throw cause;
      }
    },
  },
];

/** The phone is linked even if this fails: Settings asks the bridge again. */
const noteLogins = (
  app: AppContext,
  account: Account,
  client: MatrixClient,
  network: BridgedNetwork,
  signal: AbortSignal,
) =>
  readLogins(client, network, signal)
    .then((logins) => rememberLogins(app, account, network, logins))
    .catch(() => undefined);
