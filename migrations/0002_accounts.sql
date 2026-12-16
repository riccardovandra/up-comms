-- Connected accounts of every network. No message content is ever stored here.

-- `secret` is the account's long-lived credential and `access` a short-lived one
-- derived from it, both sealed with AES-GCM under ENCRYPTION_KEY (src/worker/vault.ts).
CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  network TEXT NOT NULL,
  -- The network's own id for the account, so connecting it twice updates one row.
  external_id TEXT NOT NULL,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('ready', 'needs_sign_in')),
  secret TEXT,
  access TEXT,
  access_expires_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (network, external_id)
);

-- Google sign-ins in progress (src/worker/sources/gmail/oauth.ts). Tokens in the
-- URL are stored as hashes, the PKCE verifier sealed. Rows go when they expire.
CREATE TABLE google_flows (
  id TEXT PRIMARY KEY,
  -- The session that asked, which must still be signed in when Google answers.
  session_hash TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('created', 'opened', 'exchanging', 'connected', 'failed')),
  ticket_hash TEXT UNIQUE,
  state_hash TEXT UNIQUE,
  nonce_hash TEXT,
  verifier TEXT,
  redirect_uri TEXT NOT NULL,
  login_hint TEXT,
  error TEXT,
  expires_at INTEGER NOT NULL
);
