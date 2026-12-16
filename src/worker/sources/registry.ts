/**
 * Every network the app knows. All v1 networks are registered already: a slice
 * fills in its own module and does not edit this file.
 */
import type { CommsSourcesResult } from "../../shared/comms.ts";
import type { AppContext } from "../http.ts";
import { gmail } from "./gmail.ts";
import { matrix } from "./matrix.ts";
import { slack } from "./slack.ts";
import { networkIdOf, SourceError, type NetworkModule, type SourceAdapter } from "./types.ts";

export const NETWORKS: ReadonlyArray<NetworkModule> = [gmail, slack, matrix];

/** Every connected account. A network that cannot be listed is reported, not thrown. */
export async function listSources(
  app: AppContext,
  networks: ReadonlyArray<NetworkModule> = NETWORKS,
): Promise<CommsSourcesResult> {
  const listed = await Promise.allSettled(networks.map(async (network) => network.listSources(app)));
  return {
    sources: listed.flatMap((result) => (result.status === "fulfilled" ? result.value : [])),
    errors: listed.flatMap((result, index) =>
      result.status === "rejected"
        ? [
            {
              network: networks[index]!.id,
              message:
                result.reason instanceof SourceError
                  ? result.reason.message
                  : "These accounts could not be read.",
            },
          ]
        : [],
    ),
  };
}

/** The adapter for a source id. Throws `not_found` when no connected account has it. */
export async function openSource(
  app: AppContext,
  sourceId: string,
  networks: ReadonlyArray<NetworkModule> = NETWORKS,
): Promise<SourceAdapter> {
  const network = networks.find((known) => known.id === networkIdOf(sourceId));
  const adapter = await network?.openSource(app, sourceId);
  if (!adapter) throw new SourceError("not_found", "That account is no longer connected.");
  return adapter;
}

/** Long enough for a slow network, short enough that the UI says so. */
export const SOURCE_TIMEOUT_MS = 20_000;

/**
 * Runs one adapter call under a deadline and turns every failure into a
 * SourceError. Use it for each source on its own, never around several, so one
 * slow account cannot hold up the rest.
 */
export async function callSource<T>(
  call: (signal: AbortSignal) => Promise<T>,
  timeoutMs = SOURCE_TIMEOUT_MS,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      // Rejects first: the aborted call may fail with its own, less clear error.
      reject(new SourceError("unavailable", "This account is taking too long to answer. Try again."));
      controller.abort();
    }, timeoutMs);
  });
  try {
    return await Promise.race([call(controller.signal), deadline]);
  } catch (cause) {
    if (cause instanceof SourceError) throw cause;
    // The name only: a message can quote what was being read.
    console.error(`[up-comms] source call failed: ${cause instanceof Error ? cause.name : "unknown"}`);
    throw new SourceError("upstream_error");
  } finally {
    clearTimeout(timer);
  }
}
