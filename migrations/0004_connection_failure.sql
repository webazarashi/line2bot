-- Migration number: 0004 	 2026-12-09T09:30:00.000Z
ALTER TABLE connections ADD COLUMN last_failure TEXT CHECK (last_failure IN ('agent_key_invalid', 'agent_paused'));
ALTER TABLE connections ADD COLUMN last_failure_at INTEGER;
