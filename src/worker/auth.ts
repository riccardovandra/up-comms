import {
  randomSixDigitCode,
  randomToken,
  sha256Hex,
  timingSafeEqual,
} from "./crypto.ts";

export const LOGIN_CODE_TTL_MS = 10 * 60 * 1000;
export const LOGIN_CODE_MAX_ATTEMPTS = 5;
/** A repeat request inside this window keeps the code already sent. */
export const LOGIN_CODE_RESEND_INTERVAL_MS = 30 * 1000;
export const ADMIN_PASSWORD_MIN_LENGTH = 12;
export const ADMIN_LOGIN_MAX_ATTEMPTS = 10;
export const ADMIN_LOGIN_WINDOW_MS = 15 * 60 * 1000;
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const SESSION_COOKIE = "comms_session";

/** A signed-in browser. There is one owner, so it carries no user id. */
export interface Session {
  /** SHA-256 of the session token: names the session without being able to open it. */
  readonly hash: string;
  /** The address that signed in by code, or null for ADMIN_PASSWORD. */
  readonly email: string | null;
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function parseOwnerEmails(value = ""): ReadonlySet<string> {
  return new Set(value.split(",").map(normalizeEmail).filter(Boolean));
}

const codeHash = (email: string, code: string) => sha256Hex(`${email}:${code}`);

/**
 * Issues a code for an owner's email. Returns the code to deliver, or null when
 * nothing should be sent; callers must answer identically either way so the
 * response never reveals who the owner is.
 */
export async function issueLoginCode(
  db: D1Database,
  input: { readonly email: string; readonly owners: ReadonlySet<string>; readonly now: number },
): Promise<string | null> {
  const email = normalizeEmail(input.email);
  if (!input.owners.has(email)) return null;
  const existing = await db
    .prepare("SELECT created_at FROM login_codes WHERE email = ?")
    .bind(email)
    .first<{ created_at: number }>();
  if (existing && input.now - existing.created_at < LOGIN_CODE_RESEND_INTERVAL_MS) return null;
  const code = randomSixDigitCode();
  await db
    .prepare(
      `INSERT INTO login_codes (email, code_hash, expires_at, attempts, created_at)
       VALUES (?, ?, ?, 0, ?)
       ON CONFLICT(email) DO UPDATE SET code_hash = excluded.code_hash,
         expires_at = excluded.expires_at, attempts = 0, created_at = excluded.created_at`,
    )
    .bind(email, await codeHash(email, code), input.now + LOGIN_CODE_TTL_MS, input.now)
    .run();
  return code;
}

/** Returns a new session token when the code is valid, otherwise null. */
export async function verifyLoginCode(
  db: D1Database,
  input: {
    readonly email: string;
    readonly code: string;
    readonly owners: ReadonlySet<string>;
    readonly now: number;
  },
): Promise<string | null> {
  const email = normalizeEmail(input.email);
  if (!input.owners.has(email)) return null;
  // Spend an attempt before comparing, so parallel guesses cannot all read the
  // same attempt count and slip past the limit.
  const row = await db
    .prepare(
      `UPDATE login_codes SET attempts = attempts + 1
       WHERE email = ? AND attempts < ? AND expires_at > ?
       RETURNING code_hash`,
    )
    .bind(email, LOGIN_CODE_MAX_ATTEMPTS, input.now)
    .first<{ code_hash: string }>();
  if (!row) return null;
  const candidate = await codeHash(email, input.code.trim());
  if (!timingSafeEqual(candidate, row.code_hash)) return null;
  // Single use: only the request that deletes the row gets a session.
  const consumed = await db
    .prepare("DELETE FROM login_codes WHERE email = ? AND code_hash = ?")
    .bind(email, row.code_hash)
    .run();
  if (consumed.meta.changes !== 1) return null;
  return createSession(db, email, input.now);
}

/** Too short counts as not configured, so a weak value can never sign anyone in. */
export const isUsableAdminPassword = (password: string | undefined): password is string =>
  password !== undefined && password.trim().length >= ADMIN_PASSWORD_MIN_LENGTH;

/**
 * Spends one guess from the global budget. Returns false when it is used up.
 * The window restarts once it has passed, which is how a lockout recovers.
 */
async function spendAdminLoginAttempt(db: D1Database, now: number): Promise<boolean> {
  const windowExpired = now - ADMIN_LOGIN_WINDOW_MS;
  const row = await db
    .prepare(
      `INSERT INTO admin_login_attempts (id, attempts, window_started_at) VALUES (1, 1, ?)
       ON CONFLICT(id) DO UPDATE SET
         attempts = CASE WHEN window_started_at <= ? THEN 1 ELSE attempts + 1 END,
         window_started_at = CASE WHEN window_started_at <= ? THEN ? ELSE window_started_at END
       WHERE window_started_at <= ? OR attempts < ?
       RETURNING attempts`,
    )
    .bind(now, windowExpired, windowExpired, now, windowExpired, ADMIN_LOGIN_MAX_ATTEMPTS)
    .first<{ attempts: number }>();
  return row !== null;
}

/** Signs the owner in. `password` must already have passed `isUsableAdminPassword`. */
export async function verifyAdminPassword(
  db: D1Database,
  input: { readonly password: string; readonly candidate: string; readonly now: number },
): Promise<
  { readonly ok: true; readonly token: string } | { readonly ok: false; readonly locked: boolean }
> {
  // Spend before comparing, as verifyLoginCode does, so parallel guesses all count.
  if (!(await spendAdminLoginAttempt(db, input.now))) return { ok: false, locked: true };
  const [candidate, expected] = await Promise.all([
    sha256Hex(input.candidate),
    sha256Hex(input.password),
  ]);
  if (!timingSafeEqual(candidate, expected)) return { ok: false, locked: false };
  await db.prepare("DELETE FROM admin_login_attempts").run();
  return { ok: true, token: await createSession(db, null, input.now) };
}

async function createSession(db: D1Database, email: string | null, now: number): Promise<string> {
  const token = randomToken();
  await db.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(now).run();
  await db
    .prepare("INSERT INTO sessions (token_hash, email, expires_at, created_at) VALUES (?, ?, ?, ?)")
    .bind(await sha256Hex(token), email, now + SESSION_TTL_MS, now)
    .run();
  return token;
}

export async function deleteSession(db: D1Database, hash: string): Promise<void> {
  await db.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(hash).run();
}

/** The session with this hash, while it lasts. An address taken off OWNER_EMAILS loses its sessions. */
export async function sessionByHash(
  db: D1Database,
  hash: string,
  input: { readonly owners: ReadonlySet<string>; readonly now: number },
): Promise<Session | null> {
  const row = await db
    .prepare("SELECT email FROM sessions WHERE token_hash = ? AND expires_at > ?")
    .bind(hash, input.now)
    .first<{ email: string | null }>();
  if (!row || (row.email !== null && !input.owners.has(row.email))) return null;
  return { hash, email: row.email };
}

export function readCookie(request: Request, name: string): string | null {
  for (const part of (request.headers.get("Cookie") ?? "").split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=") || null;
  }
  return null;
}

// SameSite=None + Partitioned lets the session work inside an allowed app's iframe.
export function sessionCookie(token: string, maxAgeMs: number): string {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=${Math.floor(maxAgeMs / 1000)}`;
}

export async function authenticate(
  db: D1Database,
  request: Request,
  input: { readonly owners: ReadonlySet<string>; readonly now: number },
): Promise<Session | null> {
  const cookie = readCookie(request, SESSION_COOKIE);
  return cookie ? sessionByHash(db, await sha256Hex(cookie), input) : null;
}
