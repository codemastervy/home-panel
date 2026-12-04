-- One account per person, signed in with passkeys only (no passwords, no email).
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);

-- A person can have several passkeys (phone, laptop, security key).
CREATE TABLE credentials (
  id TEXT PRIMARY KEY,              -- credential ID, base64url
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  public_key TEXT NOT NULL,         -- COSE public key, base64url
  counter INTEGER NOT NULL DEFAULT 0,
  transports TEXT,                  -- JSON array
  created_at INTEGER NOT NULL
);
CREATE INDEX credentials_user ON credentials(user_id);

-- Single-use challenges for a sign-up or sign-in in progress (5 minutes).
CREATE TABLE challenges (
  id TEXT PRIMARY KEY,
  challenge TEXT NOT NULL,
  user_id TEXT,                     -- set for sign-up: the account being created
  expires_at INTEGER NOT NULL
);

-- Signed-in devices. Only a SHA-256 of the token is stored.
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);

-- The app's saved data: one JSON document per person, with a version so two
-- devices can't silently overwrite each other.
CREATE TABLE docs (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  data TEXT NOT NULL,
  version INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
