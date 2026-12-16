import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { coalesce } from "./live.ts";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it("passes on the first change at once, and a burst as one more at its end", () => {
  const seen: Array<string> = [];
  const changes = coalesce((key) => seen.push(key));
  changes.call("a");
  changes.call("b");
  expect(seen).toEqual(["a", "b"]);
  for (let at = 0; at < 5; at++) changes.call("a");
  expect(seen).toEqual(["a", "b"]);
  vi.advanceTimersByTime(3_000);
  expect(seen).toEqual(["a", "b", "a"]);
  vi.advanceTimersByTime(60_000);
  changes.call("a");
  expect(seen).toEqual(["a", "b", "a", "a"]);
  changes.call("a");
  changes.stop();
  vi.advanceTimersByTime(60_000);
  expect(seen).toHaveLength(4);
});
