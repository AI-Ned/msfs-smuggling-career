-- M9 phase 1: opt-in leaderboards, route share codes with standings, and
-- per-player rate limits. Additive only: later migrations may add tables,
-- columns and indexes, never drop or rewrite these.
-- Times: Unix epoch ms (UTC), except rate_limits.window_start (epoch seconds).
-- player_id: 16 hex chars, a one-way hash of the client's secret player key
-- (the key itself is never stored). No IP addresses are stored anywhere.

-- The name each player chose; updated on every write that carries it.
CREATE TABLE players (
  player_id    TEXT    PRIMARY KEY,
  display_name TEXT    NOT NULL,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);

-- The latest career summary per player (leaderboards). contraband_kg is NULL
-- while the client doesn't record it (no entry on that board).
CREATE TABLE career_summaries (
  player_id          TEXT    PRIMARY KEY REFERENCES players (player_id),
  level              INTEGER NOT NULL,
  faction_id         TEXT,
  money_earned_cents INTEGER NOT NULL,
  contraband_kg      INTEGER,
  distance_nm        INTEGER NOT NULL,
  air_time_s         INTEGER NOT NULL,
  flights            INTEGER NOT NULL,
  submitted_at       INTEGER NOT NULL
);
CREATE INDEX career_summaries_money ON career_summaries (money_earned_cents DESC);
CREATE INDEX career_summaries_contraband ON career_summaries (contraband_kg DESC);
CREATE INDEX career_summaries_distance ON career_summaries (distance_nm DESC);

-- Shared routes (share codes, deep dive §11). One code per
-- creator and origin -> destination pair.
CREATE TABLE routes (
  code             TEXT    PRIMARY KEY,
  creator_id       TEXT    NOT NULL REFERENCES players (player_id),
  origin_code      TEXT    NOT NULL,
  destination_code TEXT    NOT NULL,
  distance_nm      REAL    NOT NULL,
  created_at       INTEGER NOT NULL
);
CREATE UNIQUE INDEX routes_creator_pair ON routes (creator_id, origin_code, destination_code);

-- Every flight flown against a shared route; standings use each player's best.
CREATE TABLE route_results (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  code         TEXT    NOT NULL REFERENCES routes (code),
  player_id    TEXT    NOT NULL REFERENCES players (player_id),
  air_time_s   INTEGER NOT NULL,
  fuel_used_kg REAL    NOT NULL,
  landing_fpm  REAL    NOT NULL,
  submitted_at INTEGER NOT NULL
);
CREATE INDEX route_results_code ON route_results (code);
CREATE INDEX route_results_player ON route_results (player_id);

-- Fixed-window request counters per bucket ('<action>:<player id>').
-- Rows older than a day are deleted when a new window opens.
CREATE TABLE rate_limits (
  bucket       TEXT    NOT NULL,
  window_start INTEGER NOT NULL,
  count        INTEGER NOT NULL,
  PRIMARY KEY (bucket, window_start)
);
CREATE INDEX rate_limits_window ON rate_limits (window_start);
