/**
 * OWNER: slice S2 (live updates). A stub: it never calls back, and the inbox
 * refreshes on focus and on a short poll (`useLiveRefresh.ts`).
 *
 * The inbox calls this once while it is on screen. Open the WebSocket here and
 * call `onChange` with the source id that changed: its lists and its open
 * conversation are read again. Return the function that closes the socket. The
 * server side is `src/worker/live/`.
 */
export function startLive(_onChange: (sourceId: string) => void): () => void {
  return () => undefined;
}
