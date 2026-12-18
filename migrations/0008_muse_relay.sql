-- Migration number: 0008 	 2026-12-18T00:00:00.000Z

-- A request the owner's own relay has already told Muse about stays off the watch URL until
-- this time (ms), so that the hook does not wake a second agent for the same request. 0, as
-- every other request has it, lists the request at once.
ALTER TABLE job_refs ADD COLUMN watch_after INTEGER NOT NULL DEFAULT 0;
