import { describe, expect, it } from "vitest";

import { openVault } from "./vault.ts";

const KEY = "0123456789abcdef0123456789abcdef";

describe("the vault", () => {
  it("opens what it sealed, and seals the same text differently each time", async () => {
    const vault = (await openVault(KEY))!;
    const first = await vault.seal("a token", "accounts/1/secret");
    expect(first).not.toContain("a token");
    expect(await vault.seal("a token", "accounts/1/secret")).not.toBe(first);
    expect(await vault.open(first, "accounts/1/secret")).toBe("a token");
  });

  it("refuses another key, another place and a changed value", async () => {
    const vault = (await openVault(KEY))!;
    const sealed = await vault.seal("a token", "accounts/1/secret");
    const other = (await openVault(`${KEY}x`))!;
    await expect(other.open(sealed, "accounts/1/secret")).rejects.toThrow();
    await expect(vault.open(sealed, "accounts/2/secret")).rejects.toThrow();
    const changed = sealed.slice(0, -2) + (sealed.endsWith("AA") ? "BB" : "AA");
    await expect(vault.open(changed, "accounts/1/secret")).rejects.toThrow();
  });

  it("is missing without a long enough key", async () => {
    expect(await openVault(undefined)).toBeNull();
    expect(await openVault("too short")).toBeNull();
  });
});
