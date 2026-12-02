-- M9 3c: any airport can be a crew base (user decision 2026-12-02). Additive
-- only: three nullable columns on mp_crews; nothing else changes.
--
-- The server holds no airport table: the client sends the base's name and
-- position from its airports.db with the code, and the server checks their
-- shapes and ranges. Crews made before this migration have NULLs here and use
-- the content suggestion of their home_base code (MP_CREWS.homeBases).
ALTER TABLE mp_crews ADD COLUMN home_name TEXT;
ALTER TABLE mp_crews ADD COLUMN home_lat REAL;
ALTER TABLE mp_crews ADD COLUMN home_lon REAL;
