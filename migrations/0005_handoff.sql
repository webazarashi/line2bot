-- Migration number: 0005 	 2026-12-10T00:00:00.000Z

-- The relay address has to exist before the Muse connection is saved, because the
-- prompt the owner hands to Muse contains it and Muse mails the verification code
-- straight away. users has a row as soon as the name is saved, so it holds the
-- address now. connections.relay_local stays for the rows that already have one.
ALTER TABLE users ADD COLUMN relay_local TEXT;
CREATE UNIQUE INDEX users_relay_local ON users (relay_local);
UPDATE users SET relay_local = (SELECT c.relay_local FROM connections c WHERE c.user_id = users.user_id) WHERE relay_local IS NULL;

-- An MCP bearer is issued for one agent, before that agent's connection is saved.
-- Checking the agent at authentication time means switching agents cuts the old
-- bearer off without deleting the one the owner has just pasted into the new agent.
-- NULL means a bearer issued before this migration: valid for whichever agent is set.
ALTER TABLE mcp_tokens ADD COLUMN agent TEXT CHECK (agent IN ('grok', 'muse'));
