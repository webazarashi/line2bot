-- Migration number: 0001 	 2026-12-09T03:36:14.078Z
CREATE TABLE users (
	user_id TEXT PRIMARY KEY,
	bot_name TEXT NOT NULL,
	icon TEXT NOT NULL,
	perm_calendar TEXT NOT NULL CHECK (perm_calendar IN ('none', 'read', 'readwrite')),
	perm_actions TEXT NOT NULL CHECK (perm_actions IN ('none', 'read', 'readwrite')),
	status TEXT NOT NULL CHECK (status IN ('active', 'blocked')),
	agent TEXT CHECK (agent IN ('grok', 'muse')),
	updated_at INTEGER NOT NULL
);

CREATE TABLE connections (
	user_id TEXT PRIMARY KEY REFERENCES users (user_id) ON DELETE CASCADE,
	kind TEXT NOT NULL CHECK (kind IN ('grok', 'muse')),
	sealed TEXT NOT NULL,
	relay_local TEXT UNIQUE,
	updated_at INTEGER NOT NULL
);

CREATE TABLE mcp_tokens (
	token_hash TEXT PRIMARY KEY,
	user_id TEXT NOT NULL UNIQUE REFERENCES users (user_id) ON DELETE CASCADE,
	created_at INTEGER NOT NULL
);

CREATE TABLE group_links (
	group_id TEXT NOT NULL,
	user_id TEXT NOT NULL REFERENCES users (user_id) ON DELETE CASCADE,
	enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
	group_prompt TEXT,
	observed_at INTEGER NOT NULL,
	expires_at INTEGER,
	PRIMARY KEY (group_id, user_id)
);
CREATE INDEX group_links_user ON group_links (user_id);
CREATE INDEX group_links_expiry ON group_links (expires_at);

CREATE TABLE job_refs (
	ref TEXT PRIMARY KEY,
	chat_id TEXT NOT NULL,
	owner_id TEXT,
	created_at INTEGER NOT NULL,
	expires_at INTEGER NOT NULL
);
CREATE INDEX job_refs_owner ON job_refs (owner_id, expires_at);
CREATE INDEX job_refs_expiry ON job_refs (expires_at);

CREATE TABLE relay_inbox (
	user_id TEXT PRIMARY KEY REFERENCES users (user_id) ON DELETE CASCADE,
	subject TEXT NOT NULL,
	text TEXT NOT NULL,
	received_at INTEGER NOT NULL,
	expires_at INTEGER NOT NULL
);
CREATE INDEX relay_inbox_expiry ON relay_inbox (expires_at);
