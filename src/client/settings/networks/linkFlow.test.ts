import { describe, expect, it } from "vitest";

import type { LinkStep } from "../../../shared/bridge.ts";
import { ApiError } from "../../api.ts";
import { LinkFlow, type LinkApi, type LinkView } from "./linkFlow.ts";

const at = (stepId: string) => ({ processId: "s2-fixture-process", stepId, txnId: stepId });
const qr = (data: string): LinkStep => ({ ...at(data), type: "qr", data });
const phone: LinkStep = {
  ...at("phone"),
  type: "input",
  refused: false,
  fields: [{ id: "phone", kind: "phone" }],
};

/** A flow whose bridge gives these answers in turn. */
function run(answers: ReadonlyArray<LinkStep | Error>) {
  const left = [...answers];
  const asked: Array<string> = [];
  const views: Array<LinkView> = [];
  const next = async () => {
    const answer = left.shift();
    if (!answer) return new Promise<never>(() => undefined);
    if (answer instanceof Error) throw answer;
    return answer;
  };
  const api: LinkApi = {
    start: (method) => (asked.push(`start ${method}`), next()),
    step: (from, values) => (
      asked.push(`step ${"stepId" in from ? from.stepId : ""}${values ? ` ${JSON.stringify(values)}` : ""}`),
      next()
    ),
    cancel: async (id) => asked.push(`cancel ${id}`),
  };
  const flow = new LinkFlow(api, (view) => views.push(view), async () => undefined);
  const shown = () =>
    views.map((view) => {
      if (view.at !== "step") return view.at === "failed" ? `failed: ${view.message}` : view.at;
      return "data" in view.step ? view.step.data : `${"stepId" in view.step && view.step.stepId}${view.busy ? " busy" : ""}`;
    });
  return { flow, asked, shown };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("LinkFlow", () => {
  it("shows each new QR code until the phone has scanned one", async () => {
    const { flow, asked, shown } = run([
      qr("one"),
      { type: "waiting" },
      new ApiError(0, "offline", "Offline."),
      qr("two"),
      { type: "done" },
    ]);
    await flow.start("qr");
    expect(shown()).toEqual(["busy", "one", "two", "done"]);
    expect(asked).toEqual(["start qr", "step one", "step one", "step one", "step two"]);
    flow.end();
    expect(asked).not.toContain("cancel s2-fixture-process");
  });

  it("waits for what the user types", async () => {
    const { flow, asked, shown } = run([phone, { type: "done" }]);
    await flow.start("phone");
    expect(shown()).toEqual(["busy", "phone"]);
    await flow.submit(phone, { phone: "+999" });
    expect(shown()).toEqual(["busy", "phone", "phone busy", "done"]);
    expect(asked.at(-1)).toBe('step phone {"phone":"+999"}');
  });

  it("says why it failed", async () => {
    const { flow, shown } = run([qr("one"), new ApiError(502, "upstream_error", "Start again.")]);
    await flow.start("qr");
    expect(shown().at(-1)).toBe("failed: Start again.");
  });

  it("cancels when the panel closes, also while it is still starting", async () => {
    const waiting = run([qr("one")]);
    void waiting.flow.start("qr");
    await settle();
    waiting.flow.end();
    expect(waiting.asked.at(-1)).toBe("cancel s2-fixture-process");

    const starting = run([qr("one")]);
    const started = starting.flow.start("qr");
    starting.flow.end();
    await started;
    expect(starting.asked).toEqual(["start qr", "cancel s2-fixture-process"]);
    expect(starting.shown()).toEqual(["busy"]);
  });
});
