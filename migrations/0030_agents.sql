-- Agents: the API tokens that open /mcp, and what each one did with them.

-- The token itself is shown once and never stored. Revoking deletes the row.
CREATE TABLE api_tokens (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  can_send INTEGER NOT NULL DEFAULT 0 CHECK (can_send IN (0, 1)),
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);

-- One row per draft, send or mark-read, written before the account is asked, so
-- nothing goes out without a trace. Ids only, never what a message says.
CREATE TABLE agent_actions (
  id TEXT PRIMARY KEY,
  -- Outlives the token, so the name is kept here too.
  token_id TEXT NOT NULL,
  token_name TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('send', 'draft', 'mark_read')),
  source_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  thread_id TEXT,
  -- The sent message, the draft, or the message it marked read up to.
  message_id TEXT,
  -- 'unknown' until the account answers, and after an answer that settles nothing.
  outcome TEXT NOT NULL DEFAULT 'unknown' CHECK (outcome IN ('done', 'failed', 'unknown')),
  created_at INTEGER NOT NULL
);
CREATE INDEX agent_actions_by_time ON agent_actions (created_at);
