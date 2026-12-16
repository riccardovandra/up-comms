import { randomId } from "./crypto.ts";
import type { Vault } from "./vault.ts";

/** One connected account of any network, without its credentials. */
export interface Account {
  readonly id: string;
  /** The network module that owns it, such as `gmail`. */
  readonly network: string;
  readonly externalId: string;
  /** What people call it: a mail address, a workspace name. */
  readonly name: string;
  readonly status: "ready" | "needs_sign_in";
}

/** Thrown when ENCRYPTION_KEY is missing, so nothing can be sealed or opened. */
export class VaultMissingError extends Error {
  constructor() {
    super("ENCRYPTION_KEY is not set");
  }
}

interface Row {
  id: string;
  network: string;
  external_id: string;
  name: string;
  status: Account["status"];
}

const COLUMNS = "id, network, external_id, name, status";
const toAccount = (row: Row): Account => ({
  id: row.id,
  network: row.network,
  externalId: row.external_id,
  name: row.name,
  status: row.status,
});

export interface Secret {
  readonly value: string;
  /** The stored form, which `markSignedOut` compares so it never undoes a reconnect. */
  readonly sealed: string;
}

/**
 * Accounts in D1, shared by every network. `secret` is the lasting credential
 * (a refresh token, an access token that never expires, a session); `access` is
 * an optional short-lived one cached with its expiry.
 */
export interface AccountStore {
  list(network: string): Promise<ReadonlyArray<Account>>;
  get(network: string, id: string): Promise<Account | null>;
  /** Adds the account, or updates the one with the same external id, and marks it ready. */
  save(input: {
    readonly network: string;
    readonly externalId: string;
    readonly name: string;
    readonly secret: string;
  }): Promise<Account>;
  remove(network: string, id: string): Promise<boolean>;
  /** Null when there is none or it no longer opens, as after ENCRYPTION_KEY changed. */
  secret(account: Account): Promise<Secret | null>;
  /** Replaces the lasting credential in place, unless it changed since `previous` was read. */
  rotateSecret(account: Account, previous: Secret, value: string): Promise<void>;
  /** The cached short-lived credential, if it is still good at `now + marginMs`. */
  access(account: Account, marginMs: number): Promise<string | null>;
  saveAccess(account: Account, previous: Secret, value: string, expiresAt: number): Promise<void>;
  /** Shows "Reconnect" on the account, unless it was reconnected since `secret` was read. */
  markSignedOut(account: Account, secret: Secret | null): Promise<void>;
}

export function accountStore(
  db: D1Database,
  openVault: () => Promise<Vault | null>,
  now: () => number,
): AccountStore {
  const vault = async () => {
    const opened = await openVault();
    if (!opened) throw new VaultMissingError();
    return opened;
  };
  const purpose = (id: string, column: "secret" | "access") => `accounts/${id}/${column}`;

  return {
    async list(network) {
      const { results } = await db
        .prepare(`SELECT ${COLUMNS} FROM accounts WHERE network = ? ORDER BY created_at, id`)
        .bind(network)
        .all<Row>();
      return results.map(toAccount);
    },

    async get(network, id) {
      const row = await db
        .prepare(`SELECT ${COLUMNS} FROM accounts WHERE network = ? AND id = ?`)
        .bind(network, id)
        .first<Row>();
      return row ? toAccount(row) : null;
    },

    async save({ network, externalId, name, secret }) {
      const sealer = await vault();
      const existing = await db
        .prepare("SELECT id FROM accounts WHERE network = ? AND external_id = ?")
        .bind(network, externalId)
        .first<{ id: string }>();
      const id = existing?.id ?? randomId();
      const sealed = await sealer.seal(secret, purpose(id, "secret"));
      const time = now();
      // Two sign-ins for a new account at once: the second finds the first's row
      // by its external id and fails on it, rather than storing a value sealed
      // for an id that was not kept.
      const row = await db
        .prepare(
          `INSERT INTO accounts (id, network, external_id, name, status, secret, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'ready', ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET name = excluded.name, status = 'ready',
             secret = excluded.secret, access = NULL, access_expires_at = NULL,
             updated_at = excluded.updated_at
           RETURNING ${COLUMNS}`,
        )
        .bind(id, network, externalId, name, sealed, time, time)
        .first<Row>();
      return toAccount(row!);
    },

    async remove(network, id) {
      const result = await db
        .prepare("DELETE FROM accounts WHERE network = ? AND id = ?")
        .bind(network, id)
        .run();
      // D1 also counts the rows of other tables that went with it.
      return result.meta.changes > 0;
    },

    async secret(account) {
      const row = await db
        .prepare("SELECT secret FROM accounts WHERE id = ?")
        .bind(account.id)
        .first<{ secret: string | null }>();
      if (!row?.secret) return null;
      const opener = await vault();
      try {
        return {
          value: await opener.open(row.secret, purpose(account.id, "secret")),
          sealed: row.secret,
        };
      } catch {
        return null;
      }
    },

    async rotateSecret(account, previous, value) {
      const sealed = await (await vault()).seal(value, purpose(account.id, "secret"));
      await db
        .prepare("UPDATE accounts SET secret = ?, updated_at = ? WHERE id = ? AND secret = ?")
        .bind(sealed, now(), account.id, previous.sealed)
        .run();
    },

    async access(account, marginMs) {
      const row = await db
        .prepare("SELECT access FROM accounts WHERE id = ? AND access_expires_at > ?")
        .bind(account.id, now() + marginMs)
        .first<{ access: string | null }>();
      if (!row?.access) return null;
      const opener = await vault();
      try {
        return await opener.open(row.access, purpose(account.id, "access"));
      } catch {
        return null;
      }
    },

    async saveAccess(account, previous, value, expiresAt) {
      const sealed = await (await vault()).seal(value, purpose(account.id, "access"));
      await db
        .prepare(
          "UPDATE accounts SET access = ?, access_expires_at = ? WHERE id = ? AND secret = ?",
        )
        .bind(sealed, expiresAt, account.id, previous.sealed)
        .run();
    },

    async markSignedOut(account, secret) {
      await db
        .prepare(
          `UPDATE accounts SET status = 'needs_sign_in', access = NULL, access_expires_at = NULL,
             updated_at = ? WHERE id = ? AND (? IS NULL OR secret = ?)`,
        )
        .bind(now(), account.id, secret?.sealed ?? null, secret?.sealed ?? null)
        .run();
    },
  };
}
