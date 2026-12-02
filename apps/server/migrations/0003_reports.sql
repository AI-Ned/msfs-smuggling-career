-- M9 3c: player reports (user decision 2026-12-02). Additive only: one new
-- table and its indexes; nothing in 0001 or 0002 changes.
--
-- Stored for the operator to read (see wrangler.toml for the query). Nothing
-- acts on a report automatically and there is no admin UI.
-- reporter_id: the reporter's public id (the one-way hash of their key,
-- identity.ts), never the key. Times: Unix epoch ms (UTC).
CREATE TABLE reports (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  reporter_id  TEXT    NOT NULL,
  target_type  TEXT    NOT NULL, -- 'crew' | 'player'
  target_id    TEXT    NOT NULL, -- crew_id or player_id
  -- The reported name as it was when the report came in (names can change later).
  target_name  TEXT    NOT NULL,
  reason       TEXT    NOT NULL, -- 'offensiveName' | 'cheating' | 'other'
  note         TEXT    NOT NULL DEFAULT '',
  day          TEXT    NOT NULL, -- 'YYYY-MM-DD' (UTC): one report per reporter and target per day
  created_at   INTEGER NOT NULL
);
CREATE UNIQUE INDEX reports_once_a_day ON reports (reporter_id, target_type, target_id, day);
CREATE INDEX reports_target ON reports (target_type, target_id);
