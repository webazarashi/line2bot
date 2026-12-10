-- Migration number: 0003 	 2026-12-09T09:00:00.000Z
DROP TABLE relay_inbox;

CREATE TABLE relay_inbox (
	user_id TEXT PRIMARY KEY REFERENCES users (user_id) ON DELETE CASCADE,
	code TEXT NOT NULL,
	received_at INTEGER NOT NULL,
	expires_at INTEGER NOT NULL
);
CREATE INDEX relay_inbox_expiry ON relay_inbox (expires_at);
