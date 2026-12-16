/** `/api/sources/*`: the inbox's own API, the same for every network. */
import {
  boundedText,
  MAX_CURSOR,
  MAX_ID,
  MAX_QUERY,
  MAX_SOURCE_ID,
  parseMarkReadInput,
  parseSendInput,
  type CommsErrorReason,
} from "../../shared/comms.ts";
import {
  errorResponse,
  json,
  readJson,
  type ApiRoute,
  type AppContext,
  type RouteRequest,
} from "../http.ts";
import { callSource, listSources, openSource } from "./registry.ts";
import { SourceError, type SourceAdapter } from "./types.ts";

/** Never 401: that means the owner's own session, and signs the app out. */
const STATUS: Readonly<Record<CommsErrorReason, number>> = {
  not_found: 404,
  disabled: 409,
  needs_sign_in: 409,
  send_disabled: 403,
  unavailable: 503,
  upstream_error: 502,
};

export const sourceErrorResponse = (error: SourceError) =>
  errorResponse(STATUS[error.reason], error.reason, error.message);

const badRequest = () => errorResponse(400, "bad_request", "That request was not understood.");

/** Opens the source, runs one call on it under the deadline, and answers with the result. */
async function withSource(
  { params }: RouteRequest,
  app: AppContext,
  call: (source: SourceAdapter, signal: AbortSignal) => Promise<unknown>,
): Promise<Response> {
  const sourceId = boundedText(params.sourceId, MAX_SOURCE_ID);
  if (!sourceId) return badRequest();
  try {
    return json(
      await callSource(async (signal) => call(await openSource(app, sourceId), signal)),
    );
  } catch (cause) {
    if (cause instanceof SourceError) return sourceErrorResponse(cause);
    throw cause;
  }
}

/** A query parameter: undefined when absent, null when malformed. */
function param(url: URL, name: string, max: number): string | undefined | null {
  const value = url.searchParams.get(name);
  return value === null ? undefined : boundedText(value, max);
}

export const sourceRoutes: ReadonlyArray<ApiRoute> = [
  {
    method: "GET",
    path: "/api/sources",
    handle: async (_route, app) => json(await listSources(app)),
  },
  {
    method: "GET",
    path: "/api/sources/:sourceId/conversations",
    async handle(route, app) {
      const cursor = param(route.url, "cursor", MAX_CURSOR);
      if (cursor === null) return badRequest();
      const unread = route.url.searchParams.get("unread") === "1";
      return withSource(route, app, (source, signal) =>
        unread
          ? source.unread(signal)
          : source.listConversations(cursor ? { cursor } : {}, signal),
      );
    },
  },
  {
    method: "GET",
    path: "/api/sources/:sourceId/messages",
    async handle(route, app) {
      const conversationId = param(route.url, "conversation", MAX_ID);
      const threadId = param(route.url, "thread", MAX_ID);
      const cursor = param(route.url, "cursor", MAX_CURSOR);
      if (!conversationId || threadId === null || cursor === null) return badRequest();
      const input = { conversationId, ...(cursor ? { cursor } : {}) };
      return withSource(route, app, (source, signal) =>
        threadId
          ? source.thread({ ...input, threadId }, signal)
          : source.messages(input, signal),
      );
    },
  },
  {
    method: "GET",
    path: "/api/sources/:sourceId/search",
    async handle(route, app) {
      const query = param(route.url, "q", MAX_QUERY);
      const cursor = param(route.url, "cursor", MAX_CURSOR);
      if (!query || cursor === null) return badRequest();
      return withSource(route, app, (source, signal) =>
        source.search({ query, ...(cursor ? { cursor } : {}) }, signal),
      );
    },
  },
  {
    method: "POST",
    path: "/api/sources/:sourceId/send",
    async handle(route, app) {
      const input = parseSendInput(await readJson(route.request));
      if (!input) return badRequest();
      return withSource(route, app, (source, signal) => source.send(input, signal));
    },
  },
  {
    method: "POST",
    path: "/api/sources/:sourceId/drafts",
    async handle(route, app) {
      const input = parseSendInput(await readJson(route.request));
      if (!input) return badRequest();
      return withSource(route, app, (source, signal) => source.draft(input, signal));
    },
  },
  {
    method: "POST",
    path: "/api/sources/:sourceId/read",
    async handle(route, app) {
      const input = parseMarkReadInput(await readJson(route.request));
      if (!input) return badRequest();
      return withSource(route, app, async (source, signal) => {
        await source.markRead(input, signal);
        return { ok: true };
      });
    },
  },
];
