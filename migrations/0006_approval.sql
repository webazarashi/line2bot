-- Migration number: 0006 	 2026-12-10T10:00:00.000Z

-- Which replies the owner wants to confirm before they go to LINE. The confirming
-- happens in the agent (Grok Bot's Auto-review rule, Muse's connector permission), so
-- this column only decides what the mini app asks the owner to set up there, and which
-- send tool the handoff prompt tells them to put behind that confirmation.
--
-- It is not the safety boundary. line2bot always decides who asked, and the send tool
-- named for the owner's own requests rejects anyone else's, whatever this column says.
-- 'others' is the default: the owner's own requests go straight out, everyone else's
-- wait for the owner.
ALTER TABLE users ADD COLUMN approval TEXT NOT NULL DEFAULT 'others' CHECK (approval IN ('always', 'others', 'never'));
