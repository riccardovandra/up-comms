import type { CommsSourcesResult } from "../../shared/comms.ts";
import { refreshLists, sourcesQuery } from "../inbox/queries.ts";
import { loadQuery, readQuery } from "../query.ts";

/** Reads the accounts again, and their lists, after one was connected or removed. */
export async function refreshSources(): Promise<void> {
  await loadQuery(sourcesQuery, { force: true });
  for (const source of readQuery<CommsSourcesResult>(sourcesQuery.key).data?.sources ?? []) {
    refreshLists(source.id, true);
  }
}
