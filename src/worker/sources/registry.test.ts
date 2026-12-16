import { describe, expect, it, vi } from "vitest";

import type { CommsSource } from "../../shared/comms.ts";
import { makeHarness } from "../testing/harness.ts";
import { callSource, listSources, NETWORKS } from "./registry.ts";
import { SourceError, type NetworkModule } from "./types.ts";

const source: CommsSource = {
  id: "works:1",
  name: "works",
  kind: "slack",
  capabilities: { drafts: false, replyAll: false, threads: true },
  status: "ready",
};
const network = (id: string, list: NetworkModule["listSources"]): NetworkModule => ({
  id,
  routes: [],
  listSources: list,
  openSource: async () => null,
});

describe("the registry", () => {
  it("lists the accounts of working networks when another one fails", async () => {
    const { app } = makeHarness();
    expect(
      await listSources(app, [
        network("broken", () => {
          throw new Error("its own table is missing: SECRET");
        }),
        network("explained", async () => {
          throw new SourceError("disabled", "Set ITS_KEY on the Worker.");
        }),
        network("works", async () => [source]),
      ]),
    ).toEqual({
      sources: [source],
      errors: [
        { network: "broken", message: "These accounts could not be read." },
        { network: "explained", message: "Set ITS_KEY on the Worker." },
      ],
    });
  });

  it("has every v1 network, each under its own id", () => {
    expect(NETWORKS.map((one) => one.id)).toEqual(["gmail", "slack", "matrix"]);
  });
});

describe("callSource", () => {
  it("stops waiting for a slow source and aborts its requests", async () => {
    let aborted = false;
    const call = callSource(
      (signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => {
            aborted = true;
            reject(new Error("aborted"));
          });
        }),
      10,
    );
    await expect(call).rejects.toMatchObject({ reason: "unavailable" });
    expect(aborted).toBe(true);
  });

  it("keeps an unexpected error's own text out of the answer and the log", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const error = await callSource(async () => {
      throw new TypeError("quoting SECRET mail");
    }).catch((cause: unknown) => cause);
    expect(error).toMatchObject({ reason: "upstream_error" });
    expect(String(error) + JSON.stringify(logged.mock.calls)).not.toContain("SECRET");
    logged.mockRestore();
  });
});
