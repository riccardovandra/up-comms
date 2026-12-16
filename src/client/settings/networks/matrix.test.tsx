import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it } from "vitest";

import type { BridgeBox, BridgedLoginState, BridgeStatus } from "../../../shared/bridge.ts";
import { clearQueries, loadQuery } from "../../query.ts";
import { MatrixSettings, QrCode } from "./matrix.tsx";

afterEach(clearQueries);

async function shown(status: BridgeStatus): Promise<string> {
  await loadQuery({ key: "matrix status", load: async () => status });
  return renderToStaticMarkup(<MatrixSettings />)
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ");
}
const box = (extra: Partial<BridgeBox> = {}): BridgeBox => ({
  id: "s2-fixture-box",
  address: "https://box.s2-fixture.example",
  status: "ready",
  error: null,
  networks: [
    { network: "whatsapp", state: "ready", logins: [] },
    { network: "signal", state: "down", logins: [] },
    { network: "telegram", state: "not_configured", logins: [] },
  ],
  ...extra,
});

it("warns before anything is linked, and asks for the box", async () => {
  const text = await shown({ missing: [], box: null });
  expect(text).toContain("Meta’s terms forbid unofficial WhatsApp clients");
  expect(text).toContain("A spare number is safer");
  expect(text).toContain("Address of your bridge box");
});

it("says what the Worker lacks instead of a form that cannot work", async () => {
  const text = await shown({ missing: ["ENCRYPTION_KEY"], box: null });
  expect(text).toContain("ENCRYPTION_KEY");
  expect(text).not.toContain("Address of your bridge box");
});

it("says for each network what it needs", async () => {
  const text = await shown({ missing: [], box: box() });
  expect(text).toMatch(/WhatsApp Not linked Link/);
  expect(text).toMatch(/Signal This bridge does not answer/);
  expect(text).toMatch(/Telegram Needs TELEGRAM_API_ID and TELEGRAM_API_HASH/);
});

it.each<[BridgedLoginState, RegExp]>([
  ["linked", /\+999 000 0000 Linked Unlink/],
  ["logged_out", /No longer linked\..* Link again Unlink/],
  ["trouble", /reports a problem\..* Unlink/],
])("shows an account that is %s", async (state, words) => {
  const logins = [{ id: "s2-fixture-login", name: "+999 000 0000", state }];
  const networks = [{ network: "whatsapp" as const, state: "ready" as const, logins }];
  expect(await shown({ missing: [], box: box({ networks }) })).toMatch(words);
});

it("asks for a new key when the box refuses the old one", async () => {
  const text = await shown({
    missing: [],
    box: box({ status: "needs_sign_in", error: "Enter the key again.", networks: [] }),
  });
  expect(text).toContain("Enter the key again.");
  expect(text).toContain("Its key Reconnect");
  expect(text).not.toContain("Address of your bridge box");
});

it("keeps the QR code's data out of the page's text", () => {
  const html = renderToStaticMarkup(<QrCode data="s2-fixture-secret" label="QR code" />);
  expect(html).toContain('aria-label="QR code"');
  expect(html).not.toContain("s2-fixture-secret");
});
