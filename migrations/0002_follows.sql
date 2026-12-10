-- Migration number: 0002 	 2026-12-09T06:00:00.000Z
CREATE TABLE follows (
	user_id TEXT PRIMARY KEY,
	status TEXT NOT NULL CHECK (status IN ('active', 'blocked')),
	updated_at INTEGER NOT NULL
);

INSERT INTO follows (user_id, status, updated_at) SELECT user_id, status, updated_at FROM users WHERE status = 'blocked';

ALTER TABLE users DROP COLUMN status;
