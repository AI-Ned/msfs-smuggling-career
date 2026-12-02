-- M9 item 3a: multiplayer crews (deep dive §14). Additive only: new tables
-- and indexes; nothing in 0001 changes. Times: Unix epoch ms (UTC). Money:
-- whole cents. player_id: the 16-hex public id (identity.ts).
--
-- Concurrency: every rule a race could break is enforced by the database in
-- one statement or one batch (D1 runs a batch as a transaction):
-- - one load in progress per player: the partial unique index mp_loads_active;
-- - one fresh haul per crew lane: the partial unique index mp_hauls_fresh;
-- - the 50% cap and the crates left: checked inside the INSERT of a load;
-- - pay, bonuses and purchases: gated by a per-request `txn` token, so only
--   the request whose conditional UPDATE won writes the money rows.

-- The separate MP profile: its own wallet, XP (rank) and stats.
CREATE TABLE mp_profiles (
  player_id     TEXT    PRIMARY KEY REFERENCES players (player_id),
  wallet_cents  INTEGER NOT NULL DEFAULT 0,
  xp            INTEGER NOT NULL DEFAULT 0,
  earned_cents  INTEGER NOT NULL DEFAULT 0,
  distance_nm   INTEGER NOT NULL DEFAULT 0,
  delivered_kg  INTEGER NOT NULL DEFAULT 0,
  runs          INTEGER NOT NULL DEFAULT 0,
  air_time_s    INTEGER NOT NULL DEFAULT 0,
  -- Anti-cheat: refused deliveries; flagged once strikes reach MP_CREWS.plausibility.strikesToFlag.
  strikes       INTEGER NOT NULL DEFAULT 0,
  flagged_at    INTEGER,
  flag_reason   TEXT,
  txn           TEXT,
  created_at    INTEGER NOT NULL
);

-- Planes the player owns in MP: the free starter and planes bought from the wallet.
CREATE TABLE mp_hangar (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  player_id    TEXT    NOT NULL,
  aircraft_id  TEXT    NOT NULL,
  source       TEXT    NOT NULL, -- 'starter' | 'bought'
  price_cents  INTEGER NOT NULL,
  acquired_at  INTEGER NOT NULL,
  sold_at      INTEGER,
  txn          TEXT
);
CREATE INDEX mp_hangar_player ON mp_hangar (player_id);

CREATE TABLE mp_crews (
  crew_id      TEXT    PRIMARY KEY,
  name         TEXT    NOT NULL,
  tag          TEXT    NOT NULL, -- upper case
  colour       TEXT    NOT NULL, -- '#rrggbb'
  home_base    TEXT    NOT NULL,
  invite_code  TEXT    NOT NULL,
  boss_id      TEXT    NOT NULL,
  stash_cents  INTEGER NOT NULL DEFAULT 0,
  txn          TEXT,
  created_at   INTEGER NOT NULL
);
CREATE UNIQUE INDEX mp_crews_tag ON mp_crews (tag);
CREATE UNIQUE INDEX mp_crews_invite ON mp_crews (invite_code);

-- One crew per player (the primary key). Seniority: joined_at, then rowid.
CREATE TABLE mp_members (
  player_id  TEXT    PRIMARY KEY,
  crew_id    TEXT    NOT NULL,
  joined_at  INTEGER NOT NULL
);
CREATE INDEX mp_members_crew ON mp_members (crew_id, joined_at);

-- Shared hauls on the crew board. status: 'fresh' (the lane's newest),
-- 'finishing' (fully claimed, loads still out or put back), 'done', 'swapped'.
CREATE TABLE mp_hauls (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  crew_id             TEXT    NOT NULL,
  lane                TEXT    NOT NULL,
  seq                 INTEGER NOT NULL,
  seed                INTEGER NOT NULL,
  status              TEXT    NOT NULL,
  crate_kg            INTEGER NOT NULL,
  total_crates        INTEGER NOT NULL,
  max_load_crates     INTEGER NOT NULL,
  drop_code           TEXT,
  drop_lat            REAL,
  drop_lon            REAL,
  distance_nm         REAL,
  pay_per_crate_cents INTEGER,
  created_at          INTEGER NOT NULL,
  completed_at        INTEGER,
  bonus_cents         INTEGER,
  bonus_txn           TEXT
);
CREATE UNIQUE INDEX mp_hauls_seq ON mp_hauls (crew_id, lane, seq);
CREATE UNIQUE INDEX mp_hauls_fresh ON mp_hauls (crew_id, lane) WHERE status = 'fresh';
CREATE INDEX mp_hauls_crew_status ON mp_hauls (crew_id, status);

-- Loads taken from a haul. state: 'claimed' → 'loaded' (landed at the base)
-- → 'delivered', or 'returned' (dropped, crashed, put back). player_id is
-- NULL once a player removed themselves (DELETE /v1/me): the crates they
-- delivered stay delivered.
CREATE TABLE mp_loads (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  crew_id        TEXT    NOT NULL,
  haul_id        INTEGER NOT NULL,
  player_id      TEXT,
  aircraft_id    TEXT    NOT NULL,
  crates         INTEGER NOT NULL,
  state          TEXT    NOT NULL,
  claimed_at     INTEGER NOT NULL,
  loaded_at      INTEGER,
  ended_at       INTEGER,
  return_reason  TEXT,
  wallet_cents   INTEGER,
  stash_cents    INTEGER,
  air_time_s     INTEGER,
  txn            TEXT
);
CREATE INDEX mp_loads_haul ON mp_loads (haul_id, state);
CREATE UNIQUE INDEX mp_loads_active ON mp_loads (player_id) WHERE state IN ('claimed', 'loaded');

-- Planes the boss bought for the crew with the stash.
CREATE TABLE mp_garage (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  crew_id      TEXT    NOT NULL,
  aircraft_id  TEXT    NOT NULL,
  price_cents  INTEGER NOT NULL,
  bought_at    INTEGER NOT NULL,
  txn          TEXT
);
CREATE INDEX mp_garage_crew ON mp_garage (crew_id);

-- MP territory: delivered kg through an airport (the base and the drop), faded on read.
CREATE TABLE mp_territory_work (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  airport_code  TEXT    NOT NULL,
  crew_id       TEXT    NOT NULL,
  kg            INTEGER NOT NULL,
  at            INTEGER NOT NULL
);
CREATE INDEX mp_territory_airport ON mp_territory_work (airport_code, at);
CREATE INDEX mp_territory_crew ON mp_territory_work (crew_id);

-- Every MP cash movement. owner_kind: 'player' (wallet) | 'crew' (stash).
CREATE TABLE mp_ledger (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_kind    TEXT    NOT NULL,
  owner_id      TEXT    NOT NULL,
  category      TEXT    NOT NULL,
  amount_cents  INTEGER NOT NULL,
  ref           TEXT,
  at            INTEGER NOT NULL
);
CREATE INDEX mp_ledger_owner ON mp_ledger (owner_kind, owner_id);
