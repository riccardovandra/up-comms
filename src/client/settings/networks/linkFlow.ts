/** One attempt to link a phone: starts it, waits for the phone, and cancels what is left over. */
import type { LinkMethod, LinkStep } from "../../../shared/bridge.ts";
import { ApiError } from "../../api.ts";

/** What the panel shows. `busy` is a request whose answer changes it. */
export type LinkView =
  | { readonly at: "busy" }
  | { readonly at: "step"; readonly step: LinkStep; readonly busy: boolean }
  | { readonly at: "failed"; readonly message: string }
  | { readonly at: "done" };

export interface LinkApi {
  start(method: LinkMethod): Promise<LinkStep>;
  /** Answers a step, or without `values` waits up to 20 seconds for the phone. */
  step(from: LinkStep, values?: Readonly<Record<string, string>>): Promise<LinkStep>;
  cancel(processId: string): Promise<unknown>;
}

const RETRY_MS = 2_000;

export class LinkFlow {
  readonly #api: LinkApi;
  readonly #show: (view: LinkView) => void;
  readonly #wait: (ms: number) => Promise<unknown>;
  #process: string | null = null;
  #ended = false;

  constructor(
    api: LinkApi,
    show: (view: LinkView) => void,
    wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
  ) {
    this.#api = api;
    this.#show = show;
    this.#wait = wait;
  }

  async start(method: LinkMethod): Promise<void> {
    this.#show({ at: "busy" });
    await this.#follow(() => this.#api.start(method));
  }

  /** Sends what was typed for the step on screen. */
  async submit(step: LinkStep, values: Readonly<Record<string, string>>): Promise<void> {
    this.#show({ at: "step", step, busy: true });
    await this.#follow(() => this.#api.step(step, values));
  }

  /** Ends it, for a panel that closes. The bridge stops waiting as well. */
  end(): void {
    this.#ended = true;
    this.#cancel();
  }

  #cancel(): void {
    if (this.#process) void this.#api.cancel(this.#process).catch(() => undefined);
    this.#process = null;
  }

  async #follow(first: () => Promise<LinkStep>): Promise<void> {
    try {
      let step = await first();
      for (;;) {
        if ("processId" in step) this.#process = step.processId;
        // Closed while this was under way: the bridge may have only just begun.
        if (this.#ended) return this.#cancel();
        if (step.type === "done") {
          this.#process = null;
          this.#show({ at: "done" });
          return;
        }
        if (step.type !== "waiting") this.#show({ at: "step", step, busy: false });
        // The next move is the user's.
        if (step.type !== "qr" && step.type !== "code") return;
        step = await this.#phone(step);
      }
    } catch (cause) {
      if (this.#ended) return;
      this.#process = null;
      this.#show({
        at: "failed",
        message: cause instanceof ApiError ? cause.message : "Something went wrong. Start again.",
      });
    }
  }

  /** Waits until the phone did something or the code changed. */
  async #phone(shown: LinkStep): Promise<LinkStep> {
    for (;;) {
      try {
        const step = await this.#api.step(shown);
        if (step.type !== "waiting" || this.#ended) return step;
      } catch (cause) {
        // Offline for a moment, as when a phone switches to the other app.
        if (!(cause instanceof ApiError) || cause.status !== 0 || this.#ended) throw cause;
        await this.#wait(RETRY_MS);
      }
    }
  }
}
