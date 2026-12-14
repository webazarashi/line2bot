-- Migration number: 0007 	 2026-12-14T00:00:00.000Z

-- Muse is no longer woken by mail. Its hook reads a watch URL every 30 seconds and wakes
-- the agent only when a request_id it has not seen is waiting, so the URL has to answer
-- "which of this owner's requests still wait for an answer" from D1 alone, in one query.

-- 1 from the moment a request is handed to the agent until line2bot accepts an answer or
-- the request fails. Expired rows are deleted as before. Rows from before this migration
-- belong to requests Muse was already mailed about, so they start at 0.
ALTER TABLE job_refs ADD COLUMN awaiting_answer INTEGER NOT NULL DEFAULT 0;
CREATE INDEX job_refs_awaiting ON job_refs (owner_id, created_at) WHERE awaiting_answer = 1;

-- One watch key per owner, issued with the Muse handoff prompt. Only its SHA-256 is
-- kept, as with mcp_tokens: the key itself lives in the owner's Muse hook.
CREATE TABLE watch_keys (
	key_hash TEXT PRIMARY KEY,
	user_id TEXT NOT NULL UNIQUE REFERENCES users (user_id) ON DELETE CASCADE,
	created_at INTEGER NOT NULL
);
