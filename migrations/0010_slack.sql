-- What is known about each Slack workspace whose token is set as a Worker
-- secret. Names, ids and read positions only: never a token, never a message.
CREATE TABLE slack_workspaces (
  -- The end of the secret's name, in lower case: SLACK_TOKEN_ACME is `acme`.
  id TEXT PRIMARY KEY,
  -- SHA-256 of the token and cookie in use. A replaced secret no longer matches,
  -- which is what clears `needs_sign_in`.
  fingerprint TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('ready', 'needs_sign_in')),
  -- NULL until Slack has accepted the token once.
  team_id TEXT,
  team_name TEXT,
  team_url TEXT,
  user_id TEXT,
  checked_at INTEGER NOT NULL,
  -- The owner's conversations as JSON (src/worker/sources/slack/directory.ts).
  directory TEXT,
  directory_at INTEGER,
  -- Read positions by conversation id, as JSON (slack/activity.ts). User tokens only.
  marks TEXT
);

-- Names of people, apps, channels and user groups seen in a workspace, by Slack id.
-- An empty name means Slack does not know the id.
CREATE TABLE slack_names (
  workspace TEXT NOT NULL REFERENCES slack_workspaces (id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  fetched_at INTEGER NOT NULL,
  PRIMARY KEY (workspace, id)
);
