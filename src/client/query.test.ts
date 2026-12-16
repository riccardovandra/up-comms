import { afterEach, describe, expect, it } from "vitest";

import { ApiError } from "./api.ts";
import { clearQueries, loadQuery, readQuery, updateQuery } from "./query.ts";

afterEach(clearQueries);

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

describe("the query cache", () => {
  it("keeps the last answer when a later load fails", async () => {
    await loadQuery({ key: "a", load: async () => 1 });
    const error = new ApiError(503, "unavailable", "Try again.");
    await loadQuery({ key: "a", load: () => Promise.reject(error) });
    expect(readQuery("a")).toEqual({ data: 1, error, loading: false });
  });

  it("never lets a slow older answer replace a newer one", async () => {
    const slow = deferred<string>();
    const first = loadQuery({ key: "a", load: () => slow.promise });
    await loadQuery({ key: "a", load: async () => "new" }, { force: true });
    slow.resolve("old");
    await first;
    expect(readQuery("a").data).toBe("new");
  });

  it("forgets answers that arrive after signing out", async () => {
    const slow = deferred<string>();
    const load = loadQuery({ key: "a", load: () => slow.promise });
    clearQueries();
    slow.resolve("private");
    await load;
    expect(readQuery("a").data).toBeUndefined();
  });

  it("shows a local change at once", async () => {
    await loadQuery({ key: "a", load: async () => 1 });
    updateQuery<number>("a", (value) => value + 1);
    expect(readQuery("a").data).toBe(2);
  });
});
