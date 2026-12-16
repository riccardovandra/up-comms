-- Sign-in. One owner, so there are no users: a session is either valid or not.
-- Migration numbers are reserved per slice, see AGENTS.md.

-- One pending code per email; a new request replaces the old one.
CREATE TABLE login_codes (
  email TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

-- `email` is NULL for a session opened with ADMIN_PASSWORD.
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  email TEXT,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

-- The budget for ADMIN_PASSWORD guesses. One global row, because password
-- sign-in has no account to key on: `attempts` counts since `window_started_at`.
CREATE TABLE admin_login_attempts (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  attempts INTEGER NOT NULL,
  window_started_at INTEGER NOT NULL
);
