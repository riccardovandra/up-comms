-- Networks linked on a bridge box, so listing the sources needs no call to it.
-- No names or numbers: those stay on the box.
CREATE TABLE matrix_networks (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  network TEXT NOT NULL CHECK (network IN ('whatsapp', 'signal', 'telegram')),
  status TEXT NOT NULL CHECK (status IN ('ready', 'needs_sign_in')),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, network)
);
