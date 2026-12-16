import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** A browser tab: its own copy of the module over the storage all tabs share. */
async function openTab(storage: Storage) {
  const tab = new EventTarget();
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("window", tab);
  vi.resetModules();
  const focus = await import("./focus.ts");
  const { FocusPage } = await import("./pages/FocusPage.tsx");
  const hear = (key: string | null) =>
    tab.dispatchEvent(Object.assign(new Event("storage"), { key }));
  return { ...focus, FocusPage, hear };
}

const memory = () => {
  const kept = new Map<string, string>();
  return {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  } as Storage;
};

describe("focus mode", () => {
  let storage: Storage;
  beforeEach(() => {
    storage = memory();
  });
  afterEach(() => vi.unstubAllGlobals());

  it("is off at first, and stays on over a reload until turned off", async () => {
    const tab = await openTab(storage);
    expect(tab.isFocusMode()).toBe(false);
    tab.setFocusMode(true);
    const reloaded = await openTab(storage);
    expect(reloaded.isFocusMode()).toBe(true);
    reloaded.setFocusMode(false);
    expect((await openTab(storage)).isFocusMode()).toBe(false);
  });

  it("follows another tab", async () => {
    const tab = await openTab(storage);
    const changed = vi.fn();
    const stop = tab.subscribeFocusMode(changed);
    storage.setItem("up-comms-focus", "on");
    tab.hear("something-else");
    expect(tab.isFocusMode()).toBe(false);
    tab.hear("up-comms-focus");
    expect(tab.isFocusMode()).toBe(true);
    expect(changed).toHaveBeenCalledTimes(1);
    stop();
  });

  it("still works for the page when the browser blocks storage", async () => {
    const refuse = () => {
      throw new Error("blocked");
    };
    const tab = await openTab({ getItem: refuse, setItem: refuse, removeItem: refuse } as never);
    expect(tab.isFocusMode()).toBe(false);
    tab.setFocusMode(true);
    expect(tab.isFocusMode()).toBe(true);
  });

  it("says where the messages went and how to get them back", async () => {
    const { FocusPage } = await openTab(storage);
    const shown = renderToStaticMarkup(<FocusPage />);
    expect(shown).toContain("Focus mode is on");
    expect(shown).toContain("Turn off focus mode");
  });
});
