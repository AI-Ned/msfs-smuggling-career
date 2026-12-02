import type Database from 'better-sqlite3';

/**
 * Additive-only schema migrations for player.db (BUILD_PLAN §1, §3).
 *
 * Rules:
 * - Versions start at 1 and increase by exactly 1, in array order.
 * - Never edit or remove a shipped migration; append a new one instead.
 * - Additive only: CREATE TABLE / CREATE INDEX / ALTER TABLE ... ADD COLUMN.
 *   No DROP or RENAME (enforced by a test).
 */
export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'meta_and_ledger',
    sql: `
      CREATE TABLE meta (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      -- Append-only record of every cash movement (powers Finances later).
      -- ts: Unix epoch ms (UTC). amount_cents: signed integer, never floats.
      CREATE TABLE ledger (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        ts           INTEGER NOT NULL,
        category     TEXT    NOT NULL,
        amount_cents INTEGER NOT NULL,
        ref          TEXT
      );
      CREATE INDEX ledger_ts ON ledger (ts);
    `,
  },
  {
    version: 2,
    name: 'career_save_and_logbook',
    sql: `
      -- Career totals, one row (id = 1). Cash and crash debt are rebuilt from
      -- the ledger on load; the cents columns here are only a cross-check.
      CREATE TABLE career (
        id               INTEGER PRIMARY KEY CHECK (id = 1),
        total_xp         INTEGER NOT NULL,
        level            INTEGER NOT NULL,
        cash_cents       INTEGER NOT NULL,
        crash_debt_cents INTEGER NOT NULL,
        updated_at       INTEGER NOT NULL
      );
      -- The active run, one row (id = 1): JSON of { active, legs }, NULL when no run is active.
      CREATE TABLE active_run (
        id         INTEGER PRIMARY KEY CHECK (id = 1),
        run_json   TEXT,
        updated_at INTEGER NOT NULL
      );
      -- Where the next mission board starts, one row (id = 1), so the same
      -- deterministic board comes back after a restart.
      CREATE TABLE board_origin (
        id              INTEGER PRIMARY KEY CHECK (id = 1),
        last_stop_ident TEXT,
        arrived_ident   TEXT,
        arrived_lat     REAL,
        arrived_lon     REAL,
        refresh_counter INTEGER NOT NULL,
        updated_at      INTEGER NOT NULL
      );
      -- Append-only: one row per completed, crash-failed or abandoned run.
      -- Times: Unix epoch ms (UTC). Money: whole cents. Distance: nm.
      CREATE TABLE logbook (
        id                  INTEGER PRIMARY KEY AUTOINCREMENT,
        job_id              TEXT    NOT NULL,
        outcome             TEXT    NOT NULL,
        origin_code         TEXT    NOT NULL,
        destination_code    TEXT    NOT NULL,
        tier                INTEGER NOT NULL,
        distance_nm         REAL    NOT NULL,
        accepted_at         INTEGER NOT NULL,
        takeoff_at          INTEGER,
        landing_at          INTEGER,
        stop_at             INTEGER,
        ended_at            INTEGER NOT NULL,
        landing_grade       TEXT,
        time_grade          TEXT,
        fuel_grade          TEXT,
        vs_fpm              REAL,
        xp                  INTEGER NOT NULL,
        payout_cents        INTEGER NOT NULL,
        debt_repaid_cents   INTEGER NOT NULL,
        crash_cause         TEXT,
        crash_penalty_cents INTEGER NOT NULL
      );
    `,
  },
  {
    version: 3,
    name: 'career_identity',
    sql: `
      -- Who the player is (onboarding, M2), one row (id = 1). Written once at
      -- career creation and never updated: the faction is permanent (deep
      -- dive §1). career_id is a random UUID that seeds the career's RNG.
      -- Ids refer to @smuggler/content (FACTIONS, PORTRAITS). created_at: Unix epoch ms (UTC).
      CREATE TABLE career_identity (
        id          INTEGER PRIMARY KEY CHECK (id = 1),
        career_id   TEXT    NOT NULL UNIQUE,
        faction_id  TEXT    NOT NULL,
        pilot_name  TEXT    NOT NULL,
        callsign    TEXT    NOT NULL,
        portrait_id TEXT    NOT NULL,
        created_at  INTEGER NOT NULL
      );
    `,
  },
  {
    version: 4,
    name: 'tutorial_and_pending_grants',
    sql: `
      -- The scripted first flight (M2), one row (id = 1), written at the first
      -- launch on this schema: status pending | active | completed | skipped
      -- (a save that already played is skipped). completed_at: Unix epoch ms (UTC).
      CREATE TABLE tutorial (
        id           INTEGER PRIMARY KEY CHECK (id = 1),
        status       TEXT    NOT NULL,
        attempts     INTEGER NOT NULL,
        completed_at INTEGER,
        updated_at   INTEGER NOT NULL
      );
      -- Things the career is owed that a later system hands over (kind
      -- 'starterAircraft': fulfilled by the aircraft system). Append-only;
      -- fulfilled_at is set once when handed over. Times: Unix epoch ms (UTC).
      CREATE TABLE pending_grants (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        kind         TEXT    NOT NULL,
        created_at   INTEGER NOT NULL,
        fulfilled_at INTEGER
      );
    `,
  },
  {
    version: 5,
    name: 'aircraft_mappings_and_owned',
    sql: `
      -- The player's ASSIGN choices (M2 aircraft system): an MSFS TITLE and
      -- LIVERY NAME, as the sim reported them ('' for no livery), mapped to a
      -- catalogue id (@smuggler/content AIRCRAFT_CATALOGUE). The engine
      -- compares titles in normal form; the store keeps one row per aircraft.
      -- created_at: Unix epoch ms (UTC).
      CREATE TABLE aircraft_catalog_mappings (
        title      TEXT    NOT NULL,
        livery     TEXT    NOT NULL,
        catalog_id TEXT    NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (title, livery)
      );
      -- Aircraft the career owns. location_code: airport code where it is
      -- parked. source: how it was acquired (e.g. 'starterGrant'). Wear
      -- columns arrive with a later additive migration (M2 task 2b).
      -- acquired_at: Unix epoch ms (UTC).
      CREATE TABLE owned_aircraft (
        id            TEXT    PRIMARY KEY,
        catalog_id    TEXT    NOT NULL,
        location_code TEXT    NOT NULL,
        acquired_at   INTEGER NOT NULL,
        source        TEXT    NOT NULL
      );
    `,
  },
  {
    version: 6,
    name: 'owned_aircraft_condition',
    sql: `
      -- Wear of each part of an owned aircraft (M2 task 2b; deep dive §2
      -- "Wear"): 0-100, 100 = new. Aircraft owned before this start at 100.
      ALTER TABLE owned_aircraft ADD COLUMN engine_condition REAL NOT NULL DEFAULT 100;
      ALTER TABLE owned_aircraft ADD COLUMN gear_condition REAL NOT NULL DEFAULT 100;
      ALTER TABLE owned_aircraft ADD COLUMN airframe_condition REAL NOT NULL DEFAULT 100;
    `,
  },
  {
    version: 7,
    name: 'settings_and_sim_failures',
    sql: `
      -- Player settings (M2), one row per key; values are JSON text. A
      -- missing key means its default (e.g. realisticFailures: false).
      -- updated_at: Unix epoch ms (UTC).
      CREATE TABLE settings (
        key        TEXT    PRIMARY KEY,
        value      TEXT    NOT NULL,
        updated_at INTEGER NOT NULL
      );
      -- Every in-sim failure the FailureController set (M2 condition-based
      -- failures), written BEFORE the event is sent. A row is pending until
      -- cleared_at is set; pending rows survive a disconnect or a restart and
      -- are cleared on the next connect. Rows are never deleted.
      -- event: a whitelisted key event; part: engine | gear | airframe, or
      -- NULL (the spike); run_id: '<job id>@<accepted ms>' or NULL;
      -- clear_note: cleared | notActive | unverifiable | probeRestored.
      -- Times: Unix epoch ms (UTC).
      CREATE TABLE sim_failures (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        event      TEXT    NOT NULL,
        part       TEXT,
        run_id     TEXT,
        set_at     INTEGER NOT NULL,
        cleared_at INTEGER,
        clear_note TEXT
      );
      CREATE INDEX sim_failures_pending ON sim_failures (cleared_at);
    `,
  },
  {
    version: 8,
    name: 'custom_aircraft',
    sql: `
      -- Player-made catalogue entries (M2 task 2c; deep dive §2 "Custom
      -- aircraft"; no image until M8). id: 'custom-<base-36 ms>'. msfs_title:
      -- the MSFS TITLE as entered ('' for none). class: 1-6. cargo_kg (kg),
      -- cruise_kt (kt), range_nm (nm); min_runway_ft (ft) NULL = the class
      -- minimum. The price is not stored: it is the class average from the
      -- balance. A row is deleted when the player deletes the entry, which is
      -- only allowed while no copy is owned. created_at: Unix epoch ms (UTC).
      CREATE TABLE custom_aircraft (
        id            TEXT    PRIMARY KEY,
        name          TEXT    NOT NULL,
        msfs_title    TEXT    NOT NULL,
        class         INTEGER NOT NULL,
        cargo_kg      REAL    NOT NULL,
        cruise_kt     REAL    NOT NULL,
        range_nm      REAL    NOT NULL,
        min_runway_ft REAL,
        created_at    INTEGER NOT NULL
      );
    `,
  },
  {
    version: 9,
    name: 'loan',
    sql: `
      -- Loans from the Loan app (M2; deep dive §11 "Loan", §15
      -- loan:{principal,remaining,tier}). One row per loan, never deleted;
      -- at most one is open (closed_at NULL). id: 'loan-<base-36 ms>'.
      -- tier_class: the aircraft class of the tier (1-6). Money in whole
      -- cents: principal (reached cash), interest (charged once up front),
      -- remaining (still owed; 0 once closed). interest_rate: a fraction
      -- (0.15 = 15%). Times: Unix epoch ms (UTC). A save from before this
      -- migration has no rows, so it loads with no loan.
      CREATE TABLE loan (
        id              TEXT    PRIMARY KEY,
        tier_class      INTEGER NOT NULL,
        principal_cents INTEGER NOT NULL,
        interest_rate   REAL    NOT NULL,
        interest_cents  INTEGER NOT NULL,
        remaining_cents INTEGER NOT NULL,
        opened_at       INTEGER NOT NULL,
        closed_at       INTEGER,
        updated_at      INTEGER NOT NULL
      );
      CREATE INDEX loan_open ON loan (closed_at);
    `,
  },
  {
    version: 10,
    name: 'reward_cards',
    sql: `
      -- Reward cards (M2; deep dive §11 "Reward cards"). One row per offer,
      -- never deleted. id: the run it followed ('<job id>@<accepted at ms>').
      -- cards_json: the offered cards with their values fixed at the offer
      -- (so a restart shows the same cards). The open offer has closed_at
      -- NULL; a pick sets picked_card_id and closed_at; an offer replaced by
      -- the next job's closes with picked_card_id NULL.
      CREATE TABLE reward_card_offer (
        id             TEXT    PRIMARY KEY,
        job_id         TEXT    NOT NULL,
        level          INTEGER NOT NULL,
        cards_json     TEXT    NOT NULL,
        offered_at     INTEGER NOT NULL,
        picked_card_id TEXT,
        closed_at      INTEGER
      );
      CREATE INDEX reward_card_offer_open ON reward_card_offer (closed_at);
      -- Held cards (saved, waiting, permanent), never deleted. id: '<offer
      -- id>#<card id>'. kind/effect: from the content card. params_json: the
      -- values bound at the pick (the free aircraft card's class; the debt
      -- and loan id the debt card wipes). used_at: when it was used or fired
      -- (NULL while held); used_ref: what it acted on.
      CREATE TABLE reward_card (
        id          TEXT    PRIMARY KEY,
        card_id     TEXT    NOT NULL,
        kind        TEXT    NOT NULL,
        effect      TEXT    NOT NULL,
        offer_id    TEXT    NOT NULL,
        params_json TEXT    NOT NULL,
        picked_at   INTEGER NOT NULL,
        used_at     INTEGER,
        used_ref    TEXT
      );
      CREATE INDEX reward_card_held ON reward_card (used_at);
    `,
  },
  {
    version: 11,
    name: 'pager',
    sql: `
      -- The handler pager (M2; deep dive §11 "Pager"). One row per message,
      -- rendered at the event (text holds the final wording). AUTOINCREMENT
      -- keeps ids monotonic after the history cap (balance.pager.historyCap)
      -- deletes the oldest rows, so the id also seeds the next message's line.
      -- read: 0 or 1. faction_id: NULL for the generic voice.
      CREATE TABLE pager_message (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        at_ms      INTEGER NOT NULL,
        event      TEXT    NOT NULL,
        faction_id TEXT,
        text       TEXT    NOT NULL,
        read       INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX pager_message_unread ON pager_message (read);
    `,
  },
  {
    version: 12,
    name: 'journey_and_achievements',
    sql: `
      -- The Career tab's Journey timeline (M2; deep dive §1 [S]). One row per
      -- milestone of a career. key is unique within the career ('firstJob',
      -- 'level:7', 'loanTaken:<loan id>', ...), so a replayed event or the
      -- launch-time sync can never add an entry twice (INSERT OR IGNORE).
      -- facts_json: the raw facts the text is rendered from at read time.
      -- level: the career level when it happened; NULL when not known.
      -- approximate: 1 when at_ms is when it was recorded, not when it happened
      -- (a save from before this table). Times: Unix epoch ms (UTC).
      CREATE TABLE journey_entry (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        career_id   TEXT    NOT NULL,
        key         TEXT    NOT NULL,
        kind        TEXT    NOT NULL,
        at_ms       INTEGER NOT NULL,
        level       INTEGER,
        facts_json  TEXT    NOT NULL,
        approximate INTEGER NOT NULL DEFAULT 0
      );
      CREATE UNIQUE INDEX journey_entry_key ON journey_entry (career_id, key);
      -- Achievements a career unlocked (the catalogue lives in content); one
      -- row per achievement, written once. approximate: 1 when unlocked from
      -- an upgraded save's history (unlocked_at is the upgrade's time).
      CREATE TABLE achievement (
        career_id      TEXT    NOT NULL,
        achievement_id TEXT    NOT NULL,
        unlocked_at    INTEGER NOT NULL,
        approximate    INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (career_id, achievement_id)
      );
    `,
  },
  {
    version: 13,
    name: 'logbook_modifier',
    sql: `
      -- Mission modifiers (M3): the job's modifier on its logbook row. All
      -- three are NULL for a job without one and on every row written before.
      -- modifier_id: the modifier's id ('rough', 'lowLevel', ...).
      -- modifier_result: 'passed' | 'failed' (a completed run) | 'notFlown'
      -- (crashed or abandoned). modifier_reason: why it failed, else NULL.
      ALTER TABLE logbook ADD COLUMN modifier_id TEXT;
      ALTER TABLE logbook ADD COLUMN modifier_result TEXT;
      ALTER TABLE logbook ADD COLUMN modifier_reason TEXT;
    `,
  },
  {
    version: 14,
    name: 'modifier_explainer_seen',
    sql: `
      -- Mission modifiers (M3): the modifiers whose explainer this profile
      -- (this player.db) has seen; it shows once per modifier (deep dive §3).
      -- One row per modifier id, written once. seen_at: Unix epoch ms (UTC).
      CREATE TABLE modifier_explainer_seen (
        modifier_id TEXT    PRIMARY KEY,
        seen_at     INTEGER NOT NULL
      );
    `,
  },
  {
    version: 15,
    name: 'logbook_divert',
    sql: `
      -- Mid-flight divert calls (M3): whether the run took one, and the job's
      -- destination before it (destination_code is then the new one).
      -- diverted: 1 when it did, 0 otherwise; NULL on every row written before.
      -- original_destination_code: NULL unless diverted.
      ALTER TABLE logbook ADD COLUMN diverted INTEGER;
      ALTER TABLE logbook ADD COLUMN original_destination_code TEXT;
    `,
  },
  {
    version: 16,
    name: 'logbook_template',
    sql: `
      -- Scripted operations (M3 mission templates): the template a run was
      -- built from and the operation name it is logged under (deep dive §3
      -- "Special missions": logged under the operation name). NULL on every
      -- other row, and on every row written before.
      ALTER TABLE logbook ADD COLUMN template_id TEXT;
      ALTER TABLE logbook ADD COLUMN template_name TEXT;
    `,
  },
  {
    version: 17,
    name: 'special_op',
    sql: `
      -- Patron special operations (M3; deep dive §3 "Special missions"): one
      -- row per operation offered to a career. offered_at: when it was first
      -- offered (the career reached its rung). completed_at: when a run of it
      -- completed, written in that run's own transaction; NULL while it is on
      -- offer. A failed or abandoned run leaves it NULL, so it is offered
      -- again. Times: Unix epoch ms (UTC).
      CREATE TABLE special_op (
        career_id    TEXT    NOT NULL,
        template_id  TEXT    NOT NULL,
        offered_at   INTEGER NOT NULL,
        completed_at INTEGER,
        PRIMARY KEY (career_id, template_id)
      );
    `,
  },
  {
    version: 18,
    name: 'logbook_pickup',
    sql: `
      -- Pickup Runs (M3; deep dive §3 "Pickup Runs (L22+)"): the pickup field
      -- of a run that had one. NULL on every other row, and on every row
      -- written before. A run that reached its destination without the load
      -- is logged with outcome 'pickupMissing' (outcome is free TEXT).
      ALTER TABLE logbook ADD COLUMN pickup_code TEXT;
    `,
  },
  {
    version: 19,
    name: 'career_mode',
    sql: `
      -- The career mode (M3; deep dive §1 step 2, §4): 'normal' or
      -- 'challenging'. Unlike the rest of career_identity it can change
      -- (Settings → Career); a switch applies from the next accepted job
      -- (the active run keeps its own mode in run_json). Careers made
      -- before this column read as 'normal', so their crash rules don't
      -- change (content CAREER_MODE_DEFAULTS.existingCareer).
      ALTER TABLE career_identity ADD COLUMN mode TEXT NOT NULL DEFAULT 'normal';
      -- The mode a logged run was accepted under. NULL on every row written
      -- before (those runs were all flown under the Normal rules).
      ALTER TABLE logbook ADD COLUMN mode TEXT;
    `,
  },
  {
    version: 20,
    name: 'logbook_radar',
    sql: `
      -- Watched runs (M3 task 4c; deep dive §10): the radar site's code and
      -- the result ('spotted' | 'clean' | 'notTracked'). NULL on every other
      -- run and on every row written before.
      ALTER TABLE logbook ADD COLUMN radar_site TEXT;
      ALTER TABLE logbook ADD COLUMN radar_result TEXT;
    `,
  },
  {
    version: 21,
    name: 'logbook_heat_call',
    sql: `
      -- The heat call (M3 task 4d; deep dive §10): the destination under the
      -- radar ring before the run took the handler's alternate field
      -- (destination_code is then the alternate). Its own column, so a run
      -- that took a divert and then the heat call keeps both. NULL on every
      -- other run and on every row written before.
      ALTER TABLE logbook ADD COLUMN heat_call_from TEXT;
    `,
  },
  {
    version: 22,
    name: 'discovered_airport',
    sql: `
      -- Discovery by landing (M4; deep dive §5 "Discovery": "land there in
      -- free flight, or stop there en route"): one row per field a career
      -- landed at and came to a full stop. The other discovery sources (home,
      -- tutorial route, the logbook's origins and destinations) stay derived.
      -- code: the airports.db player-facing code. first_at: the first such
      -- stop, Unix epoch ms (UTC).
      CREATE TABLE discovered_airport (
        career_id TEXT    NOT NULL,
        code      TEXT    NOT NULL,
        first_at  INTEGER NOT NULL,
        PRIMARY KEY (career_id, code)
      );
    `,
  },
  {
    // M6 crew track: renumbered 21 -> 23 after master took 21 (heat call) and 22 (discovered_airport);
    // renumber again at merge if another track (e.g. M5 territory) lands first.
    version: 23,
    name: 'crew',
    sql: `
      -- Crew members (M6; deep dive §8). One row per hire, never deleted:
      -- a member let go keeps the row with fired_at set. id: 'crew-<base-36
      -- ms>-<candidate id>'. rank: 1-3. role: content crew.ts CrewRoleId.
      -- skill 0-100, loyalty whole percent. station_code: where they last
      -- landed (recruits start at the base); station_continent: its
      -- airports.db continent, NULL when unknown. recruit_cost_cents: what the
      -- hire cost (its crewRecruit ledger row). Times: Unix epoch ms (UTC).
      CREATE TABLE crew_member (
        id                 TEXT    PRIMARY KEY,
        career_id          TEXT    NOT NULL,
        rank               INTEGER NOT NULL,
        role               TEXT    NOT NULL,
        name               TEXT    NOT NULL,
        nickname           TEXT    NOT NULL,
        bio                TEXT    NOT NULL,
        skill              INTEGER NOT NULL,
        loyalty            INTEGER NOT NULL,
        station_code       TEXT    NOT NULL,
        station_continent  TEXT,
        recruit_cost_cents INTEGER NOT NULL,
        hired_at           INTEGER NOT NULL,
        fired_at           INTEGER
      );
      CREATE INDEX crew_member_roster ON crew_member (career_id, fired_at);
      -- Each rank's candidate draw counter (FIND NEW CANDIDATES and every
      -- hire move it on), so the same candidates come back after a restart.
      CREATE TABLE crew_draw (
        career_id  TEXT    NOT NULL,
        rank       INTEGER NOT NULL,
        counter    INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (career_id, rank)
      );
    `,
  },
  {
    version: 24,
    name: 'influence',
    sql: `
      -- Territory (M5; deep dive §7): one faction's influence at one airport
      -- for a career. faction_id is a faction id, or 'player' (the player's
      -- own outfit after the break-away at L12). value is the influence
      -- (0-100, REAL: decay takes fractions) as of as_of_ms; it decays lazily
      -- from max(as_of_ms, grace_until_ms) on (engine territory/influence.ts).
      -- Written with the run that moved it, in the run's own transaction.
      CREATE TABLE influence (
        career_id      TEXT    NOT NULL,
        airport_code   TEXT    NOT NULL,
        faction_id     TEXT    NOT NULL,
        value          REAL    NOT NULL,
        as_of_ms       INTEGER NOT NULL,
        grace_until_ms INTEGER NOT NULL,
        PRIMARY KEY (career_id, airport_code, faction_id)
      );
    `,
  },
  {
    version: 25,
    name: 'rivals',
    sql: `
      -- The rival AI (M5 item 3a; deep dive §7 "Rivals", "Attitude", §15 the
      -- 1-minute tick). Rival influence lives in the influence table; these
      -- hold the rest of a career's rival world (engine rivals/tick.ts).
      -- rival_state: one row per rival the career has faced. attitude: the
      -- score (REAL, 0-100; it cools by fractions each tick). active_since_ms:
      -- when the career first faced it (Unix epoch ms, UTC).
      CREATE TABLE rival_state (
        career_id       TEXT    NOT NULL,
        rival_id        TEXT    NOT NULL,
        attitude        REAL    NOT NULL,
        active_since_ms INTEGER NOT NULL,
        PRIMARY KEY (career_id, rival_id)
      );
      -- rival_clock: the last tick processed (floor(ms / tick length)), so a
      -- launch catches up on the ticks missed while the app was closed.
      CREATE TABLE rival_clock (
        career_id        TEXT    PRIMARY KEY,
        last_tick_minute INTEGER NOT NULL,
        saved_at         INTEGER NOT NULL
      );
    `,
  },
  {
    // M4 markets track: renumbered 23 -> 26 at merge (master took 23 crew, 24 influence and 25 rivals).
    version: 26,
    name: 'trade_cargo',
    sql: `
      -- Trade cargo (M4 item 3; deep dive §5 "Buying", §6 Cargo logistics).
      -- cargo_hold: what an owned aircraft's hold carries, one row per good.
      -- cargo_stash: what an airport's stash holds, one row per good (code:
      -- the airports.db player-facing code). units: whole units (> 0; an
      -- emptied line's row is deleted). cost_cents: what those units cost
      -- you (the cost basis for profit), whole cents.
      CREATE TABLE cargo_hold (
        career_id         TEXT    NOT NULL,
        owned_aircraft_id TEXT    NOT NULL,
        commodity_id      TEXT    NOT NULL,
        units             INTEGER NOT NULL,
        cost_cents        INTEGER NOT NULL,
        updated_at        INTEGER NOT NULL,
        PRIMARY KEY (career_id, owned_aircraft_id, commodity_id)
      );
      CREATE TABLE cargo_stash (
        career_id    TEXT    NOT NULL,
        code         TEXT    NOT NULL,
        commodity_id TEXT    NOT NULL,
        units        INTEGER NOT NULL,
        cost_cents   INTEGER NOT NULL,
        updated_at   INTEGER NOT NULL,
        PRIMARY KEY (career_id, code, commodity_id)
      );
      -- Units bought per field, market day (UTC, YYYY-MM-DD) and tier: the
      -- daily per-tier buy caps (they reset at 00:00 UTC by the date).
      CREATE TABLE market_purchase (
        career_id TEXT    NOT NULL,
        code      TEXT    NOT NULL,
        date_utc  TEXT    NOT NULL,
        tier      INTEGER NOT NULL,
        units     INTEGER NOT NULL,
        PRIMARY KEY (career_id, code, date_utc, tier)
      );
      -- Cargo carried per run, kg (the job's cargo, or a trade run's hold at
      -- accept; the contraband leaderboard, M9). NULL on rows written before.
      ALTER TABLE logbook ADD COLUMN cargo_kg REAL;
    `,
  },
  {
    // M5 turf wars track: 27 (master took 26 trade_cargo).
    version: 27,
    name: 'turf_wars',
    sql: `
      -- Turf wars (M5 item 3b; deep dive §7 "Turf wars"; engine rivals/wars.ts).
      -- One row per war a rival started on one of the career's airports, kept
      -- after it ends. outcome: NULL while it runs, then 'won' or 'lost';
      -- resolved_at_ms: when it ended. hardened_until_ms: a won war keeps the
      -- airport safe from attacks until then (NULL otherwise). Written with the
      -- rival tick, in its transaction (with a win's ledger rows). Times: Unix
      -- epoch ms (UTC).
      CREATE TABLE turf_war (
        career_id         TEXT    NOT NULL,
        rival_id          TEXT    NOT NULL,
        airport_code      TEXT    NOT NULL,
        started_at_ms     INTEGER NOT NULL,
        deadline_ms       INTEGER NOT NULL,
        outcome           TEXT,
        resolved_at_ms    INTEGER,
        hardened_until_ms INTEGER,
        PRIMARY KEY (career_id, rival_id, started_at_ms)
      );
      -- Each rival's last attack on the career (started or repelled; the 48 h
      -- cooldown runs from it). NULL before its first.
      ALTER TABLE rival_state ADD COLUMN last_attack_ms INTEGER;
    `,
  },
  {
    // M6 item 3 (markets track): the next free number after master's 27 turf_wars; renumber at merge if master took 28.
    version: 28,
    name: 'crew_runs',
    sql: `
      -- Crew dispatch runs (M6 item 3; deep dive §8 "Dispatch", §15 the
      -- 1-minute tick). One row per run: status 'inFlight' until it lands
      -- (or is recalled), then 'ended' with result_json (the settled
      -- CrewRunResult, shown in the latest runs). The goods ride in the
      -- aircraft's cargo_hold rows. ferry_nm: the member's pickup leg;
      -- route_nm: the aircraft's field to the buyer; cruise_kt: the
      -- aircraft's catalogue cruise; intercept_chance: a fraction (an
      -- informant may raise it in flight). Times: Unix epoch ms (UTC).
      CREATE TABLE crew_run (
        career_id         TEXT    NOT NULL,
        id                TEXT    NOT NULL,
        member_id         TEXT    NOT NULL,
        owned_aircraft_id TEXT    NOT NULL,
        start_code        TEXT    NOT NULL,
        pickup_code       TEXT    NOT NULL,
        dest_code         TEXT    NOT NULL,
        ferry_nm          REAL    NOT NULL,
        route_nm          REAL    NOT NULL,
        cruise_kt         REAL    NOT NULL,
        tier              INTEGER NOT NULL,
        intercept_chance  REAL    NOT NULL,
        depart_at         INTEGER NOT NULL,
        arrive_at         INTEGER NOT NULL,
        status            TEXT    NOT NULL,
        ended_at          INTEGER,
        result_json       TEXT,
        PRIMARY KEY (career_id, id)
      );
      CREATE INDEX crew_run_status ON crew_run (career_id, status, ended_at);
      -- crew_run_clock: the last tick processed (ms), so a launch catches up
      -- (capped at 24 h) on the time the app was closed.
      CREATE TABLE crew_run_clock (
        career_id    TEXT    PRIMARY KEY,
        last_tick_ms INTEGER NOT NULL,
        saved_at     INTEGER NOT NULL
      );
    `,
  },
  {
    // M7 labs track: 29 (master took 28 crew_runs).
    version: 29,
    name: 'labs',
    sql: `
      -- Labs and safehouses (M7 item 1; deep dive §9). Written by commitRun in
      -- the same transaction as the money and the stash they moved.
      -- lab: one production line at one airport (code: the airports.db
      -- player-facing code). line 1-4, tier 1-3, status 'running' | 'paused'.
      -- period_start_ms: start of the current 3 h period (the batch in
      -- progress, or a paused lab's idle-upkeep period; Unix epoch ms, UTC).
      -- carry_units: the fraction of a unit carried to the next batch (REAL,
      -- 0 <= x < 1). invested_cents: build cost + upgrades paid (the demolish
      -- refund's base). A torn-down lab's row is deleted (the ledger keeps the
      -- money).
      CREATE TABLE lab (
        career_id       TEXT    NOT NULL,
        lab_id          TEXT    NOT NULL,
        line            INTEGER NOT NULL,
        tier            INTEGER NOT NULL,
        code            TEXT    NOT NULL,
        status          TEXT    NOT NULL,
        period_start_ms INTEGER NOT NULL,
        carry_units     REAL    NOT NULL,
        invested_cents  INTEGER NOT NULL,
        built_at_ms     INTEGER NOT NULL,
        updated_at      INTEGER NOT NULL,
        PRIMARY KEY (career_id, lab_id)
      );
      -- safehouse: one per country (ISO 3166-1 alpha-2), bought at an airport.
      -- A sold safehouse's row is deleted.
      CREATE TABLE safehouse (
        career_id    TEXT    NOT NULL,
        safehouse_id TEXT    NOT NULL,
        code         TEXT    NOT NULL,
        country      TEXT    NOT NULL,
        price_cents  INTEGER NOT NULL,
        bought_at_ms INTEGER NOT NULL,
        PRIMARY KEY (career_id, safehouse_id)
      );
    `,
  },
  {
    // M5 hits track: 30 (master took 28 crew_runs, 29 labs).
    version: 30,
    name: 'rival_hits',
    sql: `
      -- Hits (M5 item 4; deep dive §7 "Hits"; engine rivals/hits.ts). One row
      -- per rank of a rival's roster the career took out: rank is 'soldier',
      -- 'lieutenant', 'captain' or 'boss'; the next contract on that rival is
      -- the lowest rank without a row. target_name: the person named at the
      -- accept; job_id: the run's job. Written with the completed run's
      -- commit, in its transaction (with the payout and the rival's influence
      -- loss). completed_at_ms: Unix epoch ms (UTC).
      CREATE TABLE rival_hit (
        career_id       TEXT    NOT NULL,
        rival_id        TEXT    NOT NULL,
        rank            TEXT    NOT NULL,
        target_name     TEXT    NOT NULL,
        job_id          TEXT    NOT NULL,
        completed_at_ms INTEGER NOT NULL,
        PRIMARY KEY (career_id, rival_id, rank)
      );
    `,
  },
  {
    // M5 hits nit (the M4/M6 track): 31, the next free number after master's 30.
    version: 31,
    name: 'logbook_hit',
    sql: `
      -- A hit's logbook row (M5 item 4): the contract as accepted (rival
      -- name, rank, target name) and hit_no_effect (1 when it landed after
      -- its target was already gone: paid, nothing applied; else 0). NULL on
      -- every other run and on rows written before.
      ALTER TABLE logbook ADD COLUMN hit_rival_name TEXT;
      ALTER TABLE logbook ADD COLUMN hit_rank TEXT;
      ALTER TABLE logbook ADD COLUMN hit_target_name TEXT;
      ALTER TABLE logbook ADD COLUMN hit_no_effect INTEGER;
    `,
  },
];

export class MigrationError extends Error {
  override name = 'MigrationError';
}

/** Throws unless versions are 1, 2, 3, ... in order. */
export function validateMigrations(migrations: readonly Migration[]): void {
  migrations.forEach((m, i) => {
    if (m.version !== i + 1) {
      throw new MigrationError(
        `Migration "${m.name}" has version ${m.version}; expected ${i + 1} (versions must be contiguous from 1)`,
      );
    }
  });
}

/** Current schema version, or 0 for a fresh database. */
export function getSchemaVersion(db: Database.Database): number {
  ensureVersionTable(db);
  const row = db.prepare('SELECT MAX(version) AS v FROM schema_version').get() as { v: number | null };
  return row.v ?? 0;
}

/**
 * Applies every pending migration, each in its own transaction together with
 * its schema_version row, so a failing migration leaves the DB at the previous
 * version. Returns the resulting schema version.
 *
 * `now` supplies the applied_at timestamp (Unix epoch ms) so tests can pin it.
 */
export function runMigrations(
  db: Database.Database,
  migrations: readonly Migration[] = MIGRATIONS,
  now: () => number = Date.now,
): number {
  validateMigrations(migrations);
  const current = getSchemaVersion(db);
  const latest = migrations.length;
  if (current > latest) {
    throw new MigrationError(
      `player.db is at schema version ${current}, but this app only knows up to ${latest}. ` +
        'It was probably written by a newer version of the app.',
    );
  }

  const insertVersion = db.prepare('INSERT INTO schema_version (version, name, applied_at) VALUES (?, ?, ?)');
  for (const m of migrations.slice(current)) {
    const apply = db.transaction(() => {
      db.exec(m.sql);
      insertVersion.run(m.version, m.name, now());
    });
    try {
      apply();
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new MigrationError(`Migration ${m.version} "${m.name}" failed: ${reason}`);
    }
  }
  return getSchemaVersion(db);
}

function ensureVersionTable(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_version (
      version    INTEGER PRIMARY KEY,
      name       TEXT    NOT NULL,
      applied_at INTEGER NOT NULL
    );
  `);
}
