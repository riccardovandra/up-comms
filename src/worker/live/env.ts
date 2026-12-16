/** The live-update Durable Object, one per connected account (durable.ts). */
export interface LiveEnv {
  /** Without it the app still refreshes on focus and every 30 seconds. */
  readonly LIVE_ROOM?: DurableObjectNamespace;
}
