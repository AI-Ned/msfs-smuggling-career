# Balance notes (M8 balance pass)

BUILD_PLAN §6 M8 item 4. This is a best-guess balance, made before anyone has played the whole career. The user said
(2026-12-02): "Balancing will come in a later review, we need to play it first to understand what needs balancing.
Just balance to your best guess." Every number changed here is a [D] proposal. No [C] value was changed.

M8 item 4b (user-approved 2026-12-03) then added the T3–T5 board jobs and the L22 class XP pace, and reran the sim. See
"M8 item 4b: T3–T5 board jobs and the L22 class pace" at the end. The "Simulation output" section below is the balance
pass itself, before item 4b.

## How the numbers were measured

`tools/balance-sim` (`@smuggler/balance-sim`) plays whole careers, L1 to L50, on the real engine and content. It is pure
TypeScript, seeded, and never touches the sim.

- `pnpm --filter @smuggler/balance-sim sim` prints every table below.
- `pnpm test` runs the same simulation as `test/balance.measure.test.ts`, which checks the guard rails listed under
  "Targets". It takes about 2 s.

The simulated player is described in `tools/balance-sim/src/assumptions.ts`. Those numbers describe a player, not the
game, so the game never reads them. The player:

- plays 2 h a day and opens the app daily, so labs catch up in full;
- spends 0.25 h per job outside the air;
- flies one of the best 3 jobs by XP per hour, keeping each flight under 1.75 h;
- lands 15% butter, 60% smooth, 20% firm and 5% hard;
- crashes 2% of jobs, and is spotted on 3% once radar opens;
- keeps a cash buffer of 4 jobs;
- buys an aircraft only when it is at least 15% faster than the one owned, or (since item 4b) when it is the first of a
  class that an open board tier needs, borrowing the gap;
- hires one crew member per job while a slot is free;
- builds one lab per line and sells the goods by crew runs at a zone multiplier of 1.0;
- wins 0.15 turf wars a day;
- picks reward cards by cash value.

Results are the average of 6 seeded careers.

## Targets (the guard rails in `balance.measure.test.ts`)

| Target | Why |
|---|---|
| Reaches L50 | The career completes. |
| From L6 on, no band takes more than 2× the hours per level of its neighbour | A smooth curve (plan: "a smooth curve to L50"). |
| No level after L10 takes more than 2× the median level of L11–49 | No wall. |
| Reward cards are at most 35% of income in any band from L11 | Cards are a bonus, not the economy. |
| Labs are at most 70% of income in any band | Passive income doesn't drown flying. |
| Each lab tier earns at most 0.6× (T1) or 1.25× (T2–T3) of a day's flying at the level its line opens, and pays back within 15 days | Labs earn more than nothing and less than absurd. |
| Trade at the daily cap: the best zone gap pays at most 5× an average job | Trade is a side line, not a replacement for jobs. |
| Every loan tier is repaid by the 25% auto-repay within 150 jobs | No debt spiral. |
| Classes 3 and 4 are owned within 4 levels of their unlock | Every class the board needs is affordable. |
| T3, T4 and T5 are each at least 10% of the jobs in the band they open in (L16–20, L21–25, L31–35), and none is flown before L16 | The higher tiers are worth flying, and open on the [C] ladder. |
| No job earns a class pace rate before L22 | The pace starts at its [C] unlock. |
| From L22, every open class's best XP per play hour is 75–110% of the fastest open class's | No class shortcut after L22 (§3 [C]), and no class left far behind. |

The plan's "~L10 in ~8 h" target is not met, and it can't be met without breaking [C] numbers. See "Open questions".

## What changed

Every row is a [D] number. Each keeps its [D] tag in the source, with a `balance:` comment that points here.

| Number | Before | After | Reason |
|---|---|---|---|
| `pay.xpPerNmBase` | 0.6 | 0.66 | Keeps L4 at ≈ 0.80 XP/nm (§17.3 [C] ~0.8) under the new growth. |
| `pay.xpPerNmGrowth` | 1.073 | 1.05 | At 1.073^L, XP per nm outgrew `xpToNext` once the CJ4 arrived, so L25–49 took ~3 h per level against ~9 h at L15. Now L16–49 takes 6–9 h per level. |
| `rewardCards.rarityWeights.legendary` | 4 | 2 | Pink Slip and Burned Ledger made cards 54–58% of all income at L16–25. |
| `rewardCards.freeAircraftMaxClass` | 3 | 2 | A carded King Air sold for $282k, the pay of 9–15 jobs at L20–25. A Baron sells for $55k. |
| `markets.halfSpread` | 0.08 | 0.10 | At 0.08 a Fortified field's sell (0.92 × 1.10 = 1.012 of mid) beat its own buy (1.08 × 0.93 = 1.004), as the M4 review flagged. At 0.10 it is 0.99 against 1.023. |
| `loan.tiers` class 3 | $400k | $250k | 105 jobs of auto-repay at L16 pay; now 73. |
| `loan.tiers` class 4 | $1.4M | $500k | 204 jobs at L22 pay; now 96. A $1.6M wipe also made Burned Ledger a jackpot. |
| `loan.tiers` class 5 | $6M | $750k | 735 jobs; now 85. |
| `loan.tiers` class 6 | $20M | $1M | 2,804 jobs (longer than the whole career); now 123. |
| Commodity prices, tier 1 (10 goods) | $150–900 | $40–225 (÷4) | The best zone gap on a full 80-unit cap paid 10–13× a job at L10–15. |
| Commodity prices, tier 2 (9 goods) | $1,000–4,000 | $125–500 (÷8) | The best gap paid 26–34× a job at L10–15. |
| Commodity prices, tier 3 (10 goods) | $4,000–9,000 | $1,000–2,250 (÷4) | 10–12× a job at L22–40. |
| Commodity prices, tier 4 (10 goods) | $12,000–25,000 | $2,400–5,000 (÷5) | 17–23× a job at L22–40. |
| Commodity prices, tier 5 (8 goods) | $35,000–65,000 | $4,400–8,100 (÷8) | 20–40× a job at L32–40. |
| Lab line 1 `unitsPerBatch` | 3 / 5 / 8 | 12 / 20 / 32 | Herb Bales fell from $400 to $100. At T2, 20 units × 10 kg = 200 kg and 20 × $100 × 1/5 = $400 upkeep, matching both §9 samples (the old 5 units kept the upkeep but weighed only 50 kg). |
| Lab line 1 `upgradeUsd[3]` | $90k | $60k | Paid back in 12 days at L16; now 9. (The $35k T2 upgrade is [C] and was not changed.) |
| Lab line 2 `buildUsd` / `upgradeUsd` | $60k / $250k / $600k | $45k / $120k / $220k | Product $8,000 → $2,000. Costs follow so each tier pays back in 3 / 8 / 12 days. |
| Lab line 2 `unitsPerBatch` | 2 / 3 / 5 | 1 / 2 / 4 | Out-earned a day of flying 2.2–4.0×; now 0.5–1.05×. It still has the highest upkeep at every tier (the §9 profile). |
| Lab line 3 `buildUsd` / `upgradeUsd` | $40k / $180k / $450k | $35k / $100k / $150k | Product $7,000 → $1,750. It stays cheaper than line 2 (the §9 profile). |
| Lab line 3 `unitsPerBatch` | 1 / 2 / 4 | 1 / 2 / 3 | 1.2–2.6× flying; now 0.26–0.46×. It is lower volume than line 2 at T3 (the §9 profile). |
| Lab line 4 `buildUsd` / `upgradeUsd` | $80k / $300k / $700k | $50k / $130k / $200k | Product $7,500 → $1,900. The safehouse ($150k+) comes on top. |
| Lab line 4 `unitsPerBatch` | 2 / 3 / 5 | 1 / 2 / 4 | 1.8–3.4× flying; now 0.30–0.64×. |
| `crew.roles.haggler.maxTotalSellShare` (new) | none (Σ uncapped) | 0.1 | Several hagglers' sell bonuses had no limit. Now Fortified plus hagglers sells at most +20%. Added in the M8 follow-up; it doesn't change the sim, which doesn't model trade sales. |

Unchanged, checked:

- **Hits.** Payouts are [C] ($15k–$100k). A boss hit is 2.5–6× an average job, but there is one per rival and they are
  rare, so cards and labs were the problem, not hits.
- **Turf-war wins.** $500 × level is [C], about 0.4–0.7× a job.
- **Crew.** Wages (1/2/5%) and role bonuses are [C]. On payouts alone the crew roughly break even (+0–6% of job cash
  net of wages), so hiring costs (about $590k over the career, [D] recruit costs anchored to §8's ~$99k at L31) are
  repaid through labs (foremen), crew runs, rent and defence, not job pay. Left as is.

## Simulation output

### Before (the numbers at the start of the pass, same simulator)

```
Career (seed average): 114 jobs, 154.9 flight h, 183.3 play h (92 days at the assumed play rate), reached L50.

Time to level by band (jobs and hours spent in the band; cum = play hours from the start to the band end):
| Levels | Jobs | Flight h | Play h | Cum h | h/level | Avg nm | Avg pay | Avg XP | Cash end | Net worth | Loan  | Fleet end                |
|--------|------|----------|--------|-------|---------|--------|---------|--------|----------|-----------|-------|--------------------------|
| L1-5   | 5.3  | 6.7      | 8.0    | 8.0   | 1.6     | 167    | $2.3k   | 168    | $20k     | $20k      | $15k  | Beechcraft Bonanza G36   |
| L6-10  | 12.3 | 17.9     | 21.0   | 29.0  | 4.2     | 217    | $5.6k   | 323    | $124k    | $139k     | $933  | Beechcraft Bonanza G36   |
| L11-15 | 18.2 | 25.1     | 29.7   | 58.7  | 5.9     | 202    | $7.1k   | 491    | $280k    | $294k     | $0    | Beechcraft Bonanza G36   |
| L16-20 | 15.7 | 21.5     | 25.4   | 84.1  | 5.1     | 360    | $18k    | 1302   | $510k    | $723k     | $45k  | Beechcraft King Air 350i |
| L21-25 | 11.2 | 15.5     | 18.3   | 102.4 | 3.7     | 473    | $32k    | 2957   | $557k    | $981k     | $366k | Cessna Citation CJ4      |
| L26-30 | 9.8  | 14.1     | 16.5   | 118.9 | 3.3     | 547    | $38k    | 4965   | $1.43M   | $2.08M    | $150k | Cessna Citation CJ4      |
| L31-35 | 11.7 | 15.7     | 18.6   | 137.5 | 3.7     | 514    | $36k    | 6125   | $3.27M   | $3.91M    | $136k | Cessna Citation CJ4      |
| L36-40 | 11.2 | 14.2     | 17.0   | 154.5 | 3.4     | 480    | $33k    | 7941   | $6.28M   | $7.05M    | $0    | Cessna Citation CJ4      |
| L41-45 | 10.7 | 13.8     | 16.5   | 171.0 | 3.3     | 486    | $32k    | 10683  | $10.43M  | $11.17M   | $0    | Cessna Citation CJ4      |
| L46-50 | 7.7  | 10.4     | 12.3   | 183.3 | 2.5     | 518    | $37k    | 15844  | $13.51M  | $14.28M   | $0    | Cessna Citation CJ4      |

Income share by source (net cash per band; crew = role bonuses less wages):
| Levels | Total  | jobs      | hits    | specialOps | territory | crew       | cards     | turfWars | labs       |
|--------|--------|-----------|---------|------------|-----------|------------|-----------|----------|------------|
| L1-5   | $30k   | $8.7k 30% | -       | $4.8k 16%  | -         | -          | $16k 54%  | -        | -          |
| L6-10  | $129k  | $54k 42%  | -       | $9.5k 7%   | -         | -          | $66k 51%  | -        | -          |
| L11-15 | $225k  | $90k 40%  | -       | $19k 8%    | $14k 6%   | $1.2k 1%   | $91k 40%  | $11k 5%  | -          |
| L16-20 | $966k  | $192k 20% | $14k 1% | -          | $31k 3%   | -$5.7k -1% | $565k 58% | $16k 2%  | $148k 15%  |
| L21-25 | $1.15M | $158k 14% | $87k 8% | -          | $37k 3%   | -$6.9k -1% | $619k 54% | $19k 2%  | $233k 20%  |
| L26-30 | $1.97M | $183k 9%  | $90k 5% | -          | $41k 2%   | -$5.5k 0%  | $335k 17% | $17k 1%  | $1.30M 66% |
| L31-35 | $2.74M | $254k 9%  | $68k 2% | -          | $49k 2%   | -$23k -1%  | $275k 10% | $22k 1%  | $2.07M 76% |
| L36-40 | $4.59M | $205k 4%  | $48k 1% | -          | $39k 1%   | -$14k 0%   | $571k 12% | $19k 0%  | $3.70M 81% |
| L41-45 | $4.23M | $226k 5%  | $23k 1% | -          | $38k 1%   | -$21k 0%   | $249k 6%  | $36k 1%  | $3.66M 86% |
| L46-50 | $3.34M | $187k 6%  | $33k 1% | -          | $34k 1%   | -$19k -1%  | $331k 10% | $16k 0%  | $2.74M 82% |

Spending by band:
| Levels | rent  | repairs | crashes | aircraft | crewHires | labBuilds | loanInterest |
|--------|-------|---------|---------|----------|-----------|-----------|--------------|
| L1-5   | -     | $606    | $432    | $21k     | -         | -         | $3.5k        |
| L6-10  | $4.8k | -       | $5.2k   | -        | -         | -         | -            |
| L11-15 | $6.2k | $174    | $11k    | -        | $50k      | -         | -            |
| L16-20 | -     | $9.8k   | $5.3k   | $377k    | $132k     | $130k     | $29k         |
| L21-25 | -     | $3.2k   | -       | $1.15M   | $31k      | $143k     | $76k         |
| L26-30 | -     | $31k    | $6.7k   | -        | $31k      | $767k     | -            |
| L31-35 | -     | $37k    | $3.9k   | -        | $108k     | $670k     | -            |
| L36-40 | -     | $98k    | $17k    | -        | $54k      | $1.23M    | -            |
| L41-45 | -     | $12k    | -       | -        | $20k      | -         | -            |
| L46-50 | -     | $28k    | $1.8k   | -        | $168k     | -         | -            |

Crew and labs at each band end:
| Levels | Crew | Payout bonus | Wages | Net on job cash | Labs                |
|--------|------|--------------|-------|-----------------|---------------------|
| L1-5   | 0.0  | 0%           | 0%    | 0%              | -                   |
| L6-10  | 0.0  | 0%           | 0%    | 0%              | -                   |
| L11-15 | 7.0  | 11%          | 9%    | 1%              | -                   |
| L16-20 | 9.7  | 29%          | 19%   | 4%              | L1T3                |
| L21-25 | 11.0 | 34%          | 22%   | 4%              | L1T3 L2T1           |
| L26-30 | 12.0 | 34%          | 24%   | 2%              | L1T3 L2T3           |
| L31-35 | 13.8 | 49%          | 29%   | 6%              | L1T3 L2T3 L3T3      |
| L36-40 | 14.8 | 52%          | 32%   | 4%              | L1T3 L2T3 L3T3 L4T3 |
| L41-45 | 16.0 | 55%          | 33%   | 4%              | L1T3 L2T3 L3T3 L4T3 |
| L46-50 | 17.0 | 62%          | 38%   | 0%              | L1T3 L2T3 L3T3 L4T3 |

Aircraft classes: affordability at unlock (cash on hand at the unlock level ÷ the cheapest aircraft) and when the career first owned one:
| Class | Unlock | Cheapest                  | Price   | Cash/price at unlock | First owned at (share of careers) |
|-------|--------|---------------------------|---------|----------------------|-----------------------------------|
| 1     | L1     | Zlin Savage Cub           | $11k    | 0.05                 | L1 (100%)                         |
| 2     | L8     | Diamond DA62              | $76k    | 0.49                 | never                             |
| 3     | L16    | Pilatus PC-6 Porter       | $280k   | 1.00                 | L16 (100%)                        |
| 4     | L22    | HondaJet HA-420           | $1.20M  | 0.49                 | L22 (100%)                        |
| 5     | L30    | Cessna Citation Longitude | $5.00M  | 0.23                 | never                             |
| 6     | L40    | Airbus A310               | $15.00M | 0.38                 | never                             |

Per level (jobs, play hours):
L1 1.0j 1.3h · L2 1.0j 1.1h · L3 1.0j 1.6h · L4 1.2j 1.9h · L5 1.2j 2.1h · L6 1.0j 1.8h · L7 1.7j 3.1h · L8 2.8j 4.8h · L9 3.0j 5.0h · L10 3.8j 6.2h
L11 1.0j 2.0h · L12 3.3j 5.4h · L13 4.3j 6.9h · L14 4.2j 6.6h · L15 5.3j 8.7h · L16 3.2j 5.0h · L17 3.2j 5.3h · L18 3.0j 5.2h · L19 3.2j 4.9h · L20 3.2j 5.0h
L21 2.7j 4.4h · L22 2.7j 4.2h · L23 2.5j 4.0h · L24 2.0j 3.3h · L25 1.3j 2.4h · L26 1.8j 3.0h · L27 2.2j 3.5h · L28 2.2j 3.7h · L29 1.7j 2.8h · L30 2.0j 3.5h
L31 2.3j 3.4h · L32 2.2j 3.5h · L33 2.5j 4.0h · L34 2.3j 4.0h · L35 2.3j 3.8h · L36 2.0j 3.0h · L37 2.2j 3.3h · L38 2.5j 3.9h · L39 3.0j 4.8h · L40 1.5j 2.0h
L41 2.5j 3.6h · L42 2.3j 3.6h · L43 2.2j 3.5h · L44 1.8j 2.9h · L45 1.8j 2.9h · L46 2.2j 3.4h · L47 1.7j 2.5h · L48 1.8j 3.1h · L49 2.0j 3.3h

Events:
- L2: loan $21000 (owes $24150) towards a Beechcraft Bonanza G36
- L2: buys a Beechcraft Bonanza G36 ($27000), sells the old aircraft for $6230
- L3: reward card the-benefactor (permanent cash bonus)
- L9: reward card gives a Beechcraft Baron G58; sold for $55200
- L15: reward card gives a Beechcraft Baron G58; sold for $55200
- L16: loan $215000 (owes $247250) towards a Beechcraft King Air 350i
- L16: buys a Beechcraft King Air 350i ($470000), sells the old aircraft for $16200
- L16: builds lab line 1 ($5000)
- L17: upgrades lab line 1 to T2 ($35000)
- L19: reward card gives a Beechcraft King Air 350i; sold for $282000
- L19: upgrades lab line 1 to T3 ($90000)
- L22: reward card gives a Beechcraft King Air 350i; sold for $282000
- L23: reward card gives a Beechcraft King Air 350i; sold for $282000
- L23: buys a Cessna Citation CJ4 ($1400000), sells the old aircraft for $262260
- L25: builds lab line 2 ($60000)
- L27: reward card wipes $120706 of debt and loan
- L27: upgrades lab line 2 to T2 ($250000)
- L30: upgrades lab line 2 to T3 ($600000)
- L32: reward card gives a Beechcraft King Air 350i; sold for $282000
- L34: builds lab line 3 ($40000)
- L34: upgrades lab line 3 to T2 ($180000)
- L34: upgrades lab line 3 to T3 ($450000)
- L36: builds lab line 4 ($230000)
- L36: upgrades lab line 4 to T2 ($300000)
- L36: upgrades lab line 4 to T3 ($700000)
- L40: reward card gives a Beechcraft King Air 350i; sold for $282000
- L49: reward card gives a Beechcraft King Air 350i; sold for $282000

Labs (one lab per line and tier; flying/day = the average job cash per play hour in the career sim × play hours per day, at the level the line opens; payback = everything invested in the lab up to that tier (not the line-4 safehouse) ÷ its net per day):
| Line | Tier | Opens | Cost  | Units/batch | Net/batch | Net/day | Payback days | Flying/day | Lab ÷ flying |
|------|------|-------|-------|-------------|-----------|---------|--------------|------------|--------------|
| 1    | 1    | L16   | $5.0k | 4.0         | $748      | $6.0k   | 0.8          | $22k       | 0.27         |
| 1    | 2    | L16   | $35k  | 6.0         | $1.1k     | $8.7k   | 4.6          | $22k       | 0.40         |
| 1    | 3    | L16   | $90k  | 9.0         | $1.6k     | $13k    | 10.3         | $22k       | 0.58         |
| 2    | 1    | L25   | $60k  | 3.0         | $10k      | $84k    | 0.7          | $38k       | 2.19         |
| 2    | 2    | L25   | $250k | 4.0         | $13k      | $107k   | 2.9          | $38k       | 2.80         |
| 2    | 3    | L25   | $600k | 6.0         | $19k      | $155k   | 5.9          | $38k       | 4.04         |
| 3    | 1    | L34   | $40k  | 2.0         | $6.6k     | $53k    | 0.8          | $44k       | 1.19         |
| 3    | 2    | L34   | $180k | 3.0         | $9.2k     | $73k    | 3.0          | $44k       | 1.66         |
| 3    | 3    | L34   | $450k | 5.0         | $14k      | $115k   | 5.8          | $44k       | 2.60         |
| 4    | 1    | L36   | $80k  | 3.0         | $9.8k     | $78k    | 1.0          | $43k       | 1.83         |
| 4    | 2    | L36   | $300k | 4.0         | $13k      | $101k   | 3.8          | $43k       | 2.35         |
| 4    | 3    | L36   | $700k | 6.0         | $18k      | $145k   | 7.5          | $43k       | 3.39         |

Hits and turf-war wins vs the average job at the level:
| Level | Avg job pay | Avg job XP | Soldier hit | Boss hit | Hit XP (avg nm) | Turf win cash | Turf win XP |
|-------|-------------|------------|-------------|----------|-----------------|---------------|-------------|
| L20   | $18k        | 1302       | $15k        | $100k    | 2288            | $10k          | 400         |
| L25   | $32k        | 2957       | $15k        | $100k    | 4271            | $13k          | 500         |
| L30   | $38k        | 4965       | $15k        | $100k    | 7025            | $15k          | 600         |
| L35   | $36k        | 6125       | $15k        | $100k    | 9396            | $18k          | 700         |
| L40   | $33k        | 7941       | $15k        | $100k    | 12483           | $20k          | 800         |
| L45   | $32k        | 10683      | $15k        | $100k    | 17987           | $23k          | 900         |
| L50   | $37k        | 15844      | $15k        | $100k    | 27254           | $25k          | 1000        |

Trade at the daily cap (one tier, one field, best good): profit of one run vs the average job:
| Level | Tier | Good                   | Capital | Same zone, +swing | Best zone gap | Avg job pay | Gap ÷ job |
|-------|------|------------------------|---------|-------------------|---------------|-------------|-----------|
| L10   | T1   | Unlabelled Pills       | $47k    | $17k              | $73k          | $5.6k       | 12.9      |
| L10   | T2   | Blank Passports        | $97k    | $36k              | $151k         | $5.6k       | 27.0      |
| L15   | T1   | Unlabelled Pills       | $47k    | $17k              | $73k          | $7.1k       | 10.2      |
| L15   | T2   | Warm Jewellery         | $156k   | $58k              | $242k         | $7.1k       | 33.9      |
| L15   | T3   | Unmarked Solvent Drums | $47k    | $17k              | $73k          | $7.1k       | 10.2      |
| L22   | T1   | Unlabelled Pills       | $47k    | $17k              | $73k          | $32k        | 2.3       |
| L22   | T2   | Warm Jewellery         | $156k   | $58k              | $242k         | $32k        | 7.7       |
| L22   | T3   | Bulk Powder Bricks     | $233k   | $86k              | $363k         | $32k        | 11.5      |
| L22   | T4   | Lifted Gallery Canvas  | $350k   | $130k             | $544k         | $32k        | 17.3      |
| L32   | T1   | Unlabelled Pills       | $47k    | $17k              | $73k          | $36k        | 2.0       |
| L32   | T2   | Warm Jewellery         | $156k   | $58k              | $242k         | $36k        | 6.8       |
| L32   | T3   | Bulk Powder Bricks     | $233k   | $86k              | $363k         | $36k        | 10.2      |
| L32   | T4   | Uncut Stones           | $428k   | $158k             | $665k         | $36k        | 18.7      |
| L32   | T5   | Sealed Grey Cases      | $454k   | $168k             | $706k         | $36k        | 19.8      |
| L40   | T1   | Unlabelled Pills       | $47k    | $17k              | $73k          | $33k        | 2.2       |
| L40   | T2   | Warm Jewellery         | $156k   | $58k              | $242k         | $33k        | 7.4       |
| L40   | T3   | Quiet Passenger        | $262k   | $97k              | $408k         | $33k        | 12.4      |
| L40   | T4   | Protected Witness      | $486k   | $180k             | $756k         | $33k        | 23.0      |
| L40   | T5   | Vanished Masterpiece   | $842k   | $312k             | $1.31M        | $33k        | 39.9      |

Loan tiers: repayment by the 25% auto-repay at the average job pay when the tier opens:
| Class | Opens | Max     | Owed    | Avg job pay | Jobs to repay |
|-------|-------|---------|---------|-------------|---------------|
| 1     | L1    | $30k    | $35k    | $2.3k       | 60            |
| 2     | L8    | $90k    | $103k   | $5.6k       | 74            |
| 3     | L16   | $400k   | $460k   | $18k        | 105           |
| 4     | L22   | $1.40M  | $1.61M  | $32k        | 204           |
| 5     | L30   | $6.00M  | $6.90M  | $38k        | 735           |
| 6     | L40   | $20.00M | $23.00M | $33k        | 2804          |
```

### After

```
Career (seed average): 191 jobs, 262.2 flight h, 310.0 play h (155 days at the assumed play rate), reached L50.

Time to level by band (jobs and hours spent in the band; cum = play hours from the start to the band end):
| Levels | Jobs | Flight h | Play h | Cum h | h/level | Avg nm | Avg pay | Avg XP | Cash end | Net worth | Loan  | Fleet end                |
|--------|------|----------|--------|-------|---------|--------|---------|--------|----------|-----------|-------|--------------------------|
| L1-5   | 5.3  | 6.7      | 8.0    | 8.0   | 1.6     | 167    | $2.3k   | 171    | $17k     | $18k      | $15k  | Beechcraft Bonanza G36   |
| L6-10  | 13.2 | 19.3     | 22.6   | 30.7  | 4.5     | 220    | $5.8k   | 298    | $108k    | $123k     | $551  | Beechcraft Bonanza G36   |
| L11-15 | 22.2 | 30.2     | 35.7   | 66.3  | 7.1     | 198    | $7.0k   | 393    | $238k    | $252k     | $0    | Beechcraft Bonanza G36   |
| L16-20 | 22.0 | 31.1     | 36.6   | 102.9 | 7.3     | 343    | $16k    | 876    | $265k    | $415k     | $113k | Beechcraft King Air 350i |
| L21-25 | 22.2 | 29.5     | 35.0   | 137.9 | 7.0     | 367    | $24k    | 1428   | $520k    | $768k     | $175k | Cessna Citation CJ4      |
| L26-30 | 18.0 | 25.3     | 29.8   | 167.7 | 6.0     | 523    | $40k    | 2672   | $1.16M   | $1.75M    | $158k | Cessna Citation CJ4      |
| L31-35 | 21.2 | 28.3     | 33.6   | 201.3 | 6.7     | 504    | $39k    | 3129   | $2.40M   | $3.14M    | $31k  | Cessna Citation CJ4      |
| L36-40 | 23.8 | 32.1     | 38.0   | 239.4 | 7.6     | 506    | $37k    | 3642   | $4.47M   | $5.27M    | $0    | Cessna Citation CJ4      |
| L41-45 | 23.5 | 32.5     | 38.4   | 277.8 | 7.7     | 524    | $36k    | 4871   | $7.21M   | $8.03M    | $0    | Cessna Citation CJ4      |
| L46-50 | 20.0 | 27.3     | 32.3   | 310.0 | 6.5     | 515    | $39k    | 5519   | $9.50M   | $10.29M   | $0    | Cessna Citation CJ4      |

Income share by source (net cash per band; crew = role bonuses less wages):
| Levels | Total  | jobs      | hits      | specialOps | territory | crew       | cards     | turfWars | labs       |
|--------|--------|-----------|-----------|------------|-----------|------------|-----------|----------|------------|
| L1-5   | $27k   | $8.8k 32% | -         | $4.8k 18%  | -         | -          | $14k 50%  | -        | -          |
| L6-10  | $116k  | $58k 50%  | -         | $9.5k 8%   | -         | -          | $48k 42%  | -        | -          |
| L11-15 | $201k  | $106k 53% | -         | $19k 9%    | $16k 8%   | $748 0%    | $44k 22%  | $14k 7%  | -          |
| L16-20 | $688k  | $250k 36% | $7.5k 1%  | -          | $39k 6%   | -$6.8k -1% | $164k 24% | $27k 4%  | $199k 29%  |
| L21-25 | $983k  | $227k 23% | $143k 14% | -          | $57k 6%   | -$18k -2%  | $223k 23% | $27k 3%  | $307k 31%  |
| L26-30 | $1.73M | $338k 20% | $148k 9%  | -          | $75k 4%   | -$39k -2%  | $485k 28% | $30k 2%  | $658k 38%  |
| L31-35 | $2.02M | $466k 23% | $143k 7%  | -          | $92k 5%   | -$49k -2%  | $328k 16% | $44k 2%  | $947k 47%  |
| L36-40 | $3.00M | $534k 18% | $63k 2%   | -          | $90k 3%   | -$57k -2%  | $374k 12% | $54k 2%  | $1.88M 63% |
| L41-45 | $3.06M | $538k 18% | $53k 2%   | -          | $90k 3%   | -$54k -2%  | $395k 13% | $65k 2%  | $1.92M 63% |
| L46-50 | $2.64M | $526k 20% | $27k 1%   | -          | $84k 3%   | -$55k -2%  | $327k 12% | $55k 2%  | $1.62M 61% |

Spending by band:
| Levels | rent  | repairs | crashes | aircraft | crewHires | labBuilds | loanInterest |
|--------|-------|---------|---------|----------|-----------|-----------|--------------|
| L1-5   | -     | $606    | $432    | $21k     | -         | -         | $3.5k        |
| L6-10  | $4.8k | -       | $5.2k   | -        | -         | -         | -            |
| L11-15 | $7.4k | $671    | $12k    | -        | $50k      | -         | -            |
| L16-20 | $771  | -       | -       | $456k    | $155k     | $100k     | $34k         |
| L21-25 | -     | $26k    | $5.4k   | $373k    | $7.4k     | $312k     | $24k         |
| L26-30 | -     | $67k    | $5.2k   | $770k    | $31k      | $73k      | $44k         |
| L31-35 | -     | $95k    | $16k    | -        | $128k     | $285k     | -            |
| L36-40 | -     | $150k   | $32k    | -        | $41k      | $530k     | -            |
| L41-45 | -     | $136k   | $24k    | -        | $13k      | -         | -            |
| L46-50 | -     | $34k    | $4.4k   | -        | $168k     | -         | -            |

Crew and labs at each band end:
| Levels | Crew | Payout bonus | Wages | Net on job cash | Labs                |
|--------|------|--------------|-------|-----------------|---------------------|
| L1-5   | 0.0  | 0%           | 0%    | 0%              | -                   |
| L6-10  | 0.0  | 0%           | 0%    | 0%              | -                   |
| L11-15 | 7.0  | 11%          | 9%    | 1%              | -                   |
| L16-20 | 10.0 | 30%          | 21%   | 3%              | L1T3                |
| L21-25 | 11.0 | 34%          | 22%   | 4%              | L1T3 L2T2           |
| L26-30 | 12.0 | 34%          | 24%   | 2%              | L1T3 L2T3           |
| L31-35 | 14.0 | 52%          | 30%   | 6%              | L1T3 L2T3 L3T3      |
| L36-40 | 15.0 | 52%          | 32%   | 3%              | L1T3 L2T3 L3T3 L4T3 |
| L41-45 | 16.0 | 55%          | 33%   | 4%              | L1T3 L2T3 L3T3 L4T3 |
| L46-50 | 17.0 | 62%          | 38%   | 0%              | L1T3 L2T3 L3T3 L4T3 |

Aircraft classes: affordability at unlock (cash on hand at the unlock level ÷ the cheapest aircraft) and when the career first owned one:
| Class | Unlock | Cheapest                  | Price   | Cash/price at unlock | First owned at (share of careers) |
|-------|--------|---------------------------|---------|----------------------|-----------------------------------|
| 1     | L1     | Zlin Savage Cub           | $11k    | 0.05                 | L1 (100%)                         |
| 2     | L8     | Diamond DA62              | $76k    | 0.46                 | never                             |
| 3     | L16    | Pilatus PC-6 Porter       | $280k   | 0.85                 | L17 (100%)                        |
| 4     | L22    | HondaJet HA-420           | $1.20M  | 0.31                 | L26 (100%)                        |
| 5     | L30    | Cessna Citation Longitude | $5.00M  | 0.18                 | never                             |
| 6     | L40    | Airbus A310               | $15.00M | 0.27                 | never                             |

Per level (jobs, play hours):
L1 1.0j 1.3h · L2 1.0j 1.1h · L3 1.0j 1.6h · L4 1.2j 1.9h · L5 1.2j 2.1h · L6 1.0j 1.8h · L7 1.7j 3.1h · L8 2.7j 4.5h · L9 3.8j 6.4h · L10 4.0j 6.8h
L11 1.0j 2.0h · L12 4.0j 6.4h · L13 4.7j 7.3h · L14 5.7j 9.3h · L15 6.8j 10.6h · L16 4.7j 8.2h · L17 4.3j 7.1h · L18 4.2j 6.8h · L19 4.3j 7.2h · L20 4.5j 7.3h
L21 3.7j 5.8h · L22 4.7j 7.3h · L23 4.8j 7.8h · L24 4.2j 6.5h · L25 4.8j 7.6h · L26 3.8j 6.1h · L27 3.5j 6.0h · L28 3.2j 5.7h · L29 3.3j 5.2h · L30 4.2j 6.8h
L31 4.0j 6.7h · L32 3.5j 5.6h · L33 4.3j 6.9h · L34 4.5j 7.1h · L35 4.8j 7.2h · L36 4.8j 7.3h · L37 4.8j 7.6h · L38 4.3j 7.0h · L39 5.3j 8.9h · L40 4.5j 7.2h
L41 4.3j 7.3h · L42 4.7j 7.6h · L43 5.0j 8.3h · L44 4.7j 7.6h · L45 4.8j 7.7h · L46 4.7j 7.8h · L47 5.7j 9.0h · L48 5.5j 8.6h · L49 4.2j 6.9h

Events:
- L2: loan $21000 (owes $24150) towards a Beechcraft Bonanza G36
- L2: buys a Beechcraft Bonanza G36 ($27000), sells the old aircraft for $6230
- L3: reward card the-benefactor (permanent cash bonus)
- L9: reward card gives a Beechcraft Baron G58; sold for $55200
- L16: loan $227000 (owes $261050) towards a Beechcraft King Air 350i
- L16: buys a Beechcraft King Air 350i ($470000), sells the old aircraft for $15807
- L16: builds lab line 1 ($5000)
- L17: upgrades lab line 1 to T2 ($35000)
- L18: upgrades lab line 1 to T3 ($60000)
- L20: reward card gives a Beechcraft Baron G58; sold for $55200
- L20: reward card wipes $185123 of debt and loan
- L21: reward card gives a Beechcraft Baron G58; sold for $55200
- L24: loan $473000 (owes $543950) towards a Cessna Citation CJ4
- L24: buys a Cessna Citation CJ4 ($1400000), sells the old aircraft for $282000
- L25: builds lab line 2 ($45000)
- L25: upgrades lab line 2 to T2 ($120000)
- L27: upgrades lab line 2 to T3 ($220000)
- L29: reward card wipes $377959 of debt and loan
- L34: builds lab line 3 ($35000)
- L34: upgrades lab line 3 to T2 ($100000)
- L34: upgrades lab line 3 to T3 ($150000)
- L36: builds lab line 4 ($200000)
- L36: upgrades lab line 4 to T2 ($130000)
- L36: upgrades lab line 4 to T3 ($200000)
- L41: reward card gives a Beechcraft Baron G58; sold for $55200
- L43: reward card gives a Beechcraft Baron G58; sold for $55200
- L45: reward card gives a Beechcraft Baron G58; sold for $55200

Labs (one lab per line and tier; flying/day = the average job cash per play hour in the career sim × play hours per day, at the level the line opens; payback = everything invested in the lab up to that tier (not the line-4 safehouse) ÷ its net per day):
| Line | Tier | Opens | Cost  | Units/batch | Net/batch | Net/day | Payback days | Flying/day | Lab ÷ flying |
|------|------|-------|-------|-------------|-----------|---------|--------------|------------|--------------|
| 1    | 1    | L16   | $5.0k | 13.0        | $545      | $4.4k   | 1.1          | $19k       | 0.23         |
| 1    | 2    | L16   | $35k  | 21.0        | $869      | $6.9k   | 5.8          | $19k       | 0.37         |
| 1    | 3    | L16   | $60k  | 33.0        | $1.4k     | $11k    | 9.2          | $19k       | 0.57         |
| 2    | 1    | L25   | $45k  | 2.0         | $1.8k     | $15k    | 3.1          | $30k       | 0.49         |
| 2    | 2    | L25   | $120k | 3.0         | $2.5k     | $20k    | 8.1          | $30k       | 0.68         |
| 2    | 3    | L25   | $220k | 5.0         | $4.0k     | $32k    | 12.1         | $30k       | 1.05         |
| 3    | 1    | L34   | $35k  | 2.0         | $1.6k     | $13k    | 2.7          | $49k       | 0.26         |
| 3    | 2    | L34   | $100k | 3.0         | $2.2k     | $18k    | 7.6          | $49k       | 0.36         |
| 3    | 3    | L34   | $150k | 4.0         | $2.8k     | $23k    | 12.5         | $49k       | 0.46         |
| 4    | 1    | L36   | $50k  | 2.0         | $1.7k     | $14k    | 3.6          | $47k       | 0.30         |
| 4    | 2    | L36   | $130k | 3.0         | $2.4k     | $19k    | 9.3          | $47k       | 0.41         |
| 4    | 3    | L36   | $200k | 5.0         | $3.8k     | $30k    | 12.6         | $47k       | 0.64         |

Hits and turf-war wins vs the average job at the level:
| Level | Avg job pay | Avg job XP | Soldier hit | Boss hit | Hit XP (avg nm) | Turf win cash | Turf win XP |
|-------|-------------|------------|-------------|----------|-----------------|---------------|-------------|
| L20   | $16k        | 876        | $15k        | $100k    | 1555            | $10k          | 400         |
| L25   | $24k        | 1428       | $15k        | $100k    | 2122            | $13k          | 500         |
| L30   | $40k        | 2672       | $15k        | $100k    | 3861            | $15k          | 600         |
| L35   | $39k        | 3129       | $15k        | $100k    | 4750            | $18k          | 700         |
| L40   | $37k        | 3642       | $15k        | $100k    | 6080            | $20k          | 800         |
| L45   | $36k        | 4871       | $15k        | $100k    | 8033            | $23k          | 900         |
| L50   | $39k        | 5519       | $15k        | $100k    | 10076           | $25k          | 1000        |

Trade at the daily cap (one tier, one field, best good): profit of one run vs the average job:
| Level | Tier | Good                   | Capital | Same zone, +swing | Best zone gap | Avg job pay | Gap ÷ job |
|-------|------|------------------------|---------|-------------------|---------------|-------------|-----------|
| L10   | T1   | Unlabelled Pills       | $12k    | $3.6k             | $17k          | $5.8k       | 3.0       |
| L10   | T2   | Blank Passports        | $12k    | $3.7k             | $18k          | $5.8k       | 3.1       |
| L15   | T1   | Unlabelled Pills       | $12k    | $3.6k             | $17k          | $7.0k       | 2.5       |
| L15   | T2   | Warm Jewellery         | $20k    | $6.0k             | $29k          | $7.0k       | 4.1       |
| L15   | T3   | Unmarked Solvent Drums | $12k    | $3.6k             | $17k          | $7.0k       | 2.5       |
| L22   | T1   | Unlabelled Pills       | $12k    | $3.6k             | $17k          | $24k        | 0.7       |
| L22   | T2   | Warm Jewellery         | $20k    | $6.0k             | $29k          | $24k        | 1.2       |
| L22   | T3   | Bulk Powder Bricks     | $59k    | $18k              | $86k          | $24k        | 3.6       |
| L22   | T4   | Lifted Gallery Canvas  | $71k    | $22k              | $104k         | $24k        | 4.3       |
| L32   | T1   | Unlabelled Pills       | $12k    | $3.6k             | $17k          | $39k        | 0.4       |
| L32   | T2   | Warm Jewellery         | $20k    | $6.0k             | $29k          | $39k        | 0.7       |
| L32   | T3   | Bulk Powder Bricks     | $59k    | $18k              | $86k          | $39k        | 2.2       |
| L32   | T4   | Uncut Stones           | $87k    | $26k              | $127k         | $39k        | 3.2       |
| L32   | T5   | Sealed Grey Cases      | $58k    | $18k              | $84k          | $39k        | 2.2       |
| L40   | T1   | Unlabelled Pills       | $12k    | $3.6k             | $17k          | $37k        | 0.5       |
| L40   | T2   | Warm Jewellery         | $20k    | $6.0k             | $29k          | $37k        | 0.8       |
| L40   | T3   | Quiet Passenger        | $67k    | $20k              | $97k          | $37k        | 2.6       |
| L40   | T4   | Protected Witness      | $99k    | $30k              | $144k         | $37k        | 3.8       |
| L40   | T5   | Vanished Masterpiece   | $107k   | $32k              | $156k         | $37k        | 4.2       |

Loan tiers: repayment by the 25% auto-repay at the average job pay when the tier opens:
| Class | Opens | Max    | Owed   | Avg job pay | Jobs to repay |
|-------|-------|--------|--------|-------------|---------------|
| 1     | L1    | $30k   | $35k   | $2.3k       | 60            |
| 2     | L8    | $90k   | $103k  | $5.8k       | 72            |
| 3     | L16   | $250k  | $288k  | $16k        | 73            |
| 4     | L22   | $500k  | $575k  | $24k        | 96            |
| 5     | L30   | $750k  | $862k  | $40k        | 85            |
| 6     | L40   | $1.00M | $1.15M | $37k        | 123           |
```

### Key changes at a glance

| Measure | Before | After |
|---|---|---|
| Jobs / play hours to L50 | 114 / 183 h (92 days) | 191 / 310 h (155 days) |
| Play hours to L10 | 29 h | 31 h |
| Hours per level, L21–25 / L41–45 | 3.7 / 3.3 | 7.0 / 7.7 |
| Slowest level / fastest level after L11 | L15 8.7 h / L40 2.0 h | L15 10.6 h / L29 5.2 h |
| Cards' share of income, L16–20 / L21–25 | 58% / 54% | 24% / 23% |
| Labs' share of income, L36–50 | 81–86% | 61–63% |
| Lab ÷ a day of flying, lines 2–4 at T3 | 2.6–4.0 | 0.46–1.05 |
| Trade, best zone gap ÷ job (worst row) | 39.9 | 4.3 |
| Loans, jobs to repay, classes 4 / 5 / 6 | 204 / 735 / 2,804 | 96 / 85 / 123 |
| First owned class 3 / class 4 | L16 / L22 | L17 / L26 |

## Things to watch when playtesting

1. **The early pace.** The sim reaches L10 at about 30 h of play, and L12–15 is the slowest stretch (6–11 h per level
   in a class-1 single before the L16 turboprop). Does it feel like a grind? The fix would be early XP, which is
   [C]-anchored (see open questions).
2. **Late XP.** An L31, T3, 258 nm job now shows about 1,005 XP on the card. The reference sighting was 1,774 (§3 [S]).
   Since item 4b, flying it in a turboprop at L31 adds the class pace (×1.74), so the debrief gives about 1,750 before
   grades. If late levels feel slow, raise `xpPerNmGrowth` towards 1.06–1.073.
3. **Line 1 volume.** A Grow Room now makes 120 / 200 / 320 kg a batch, eight batches a day. Check that crew runs can
   actually move it (a C152 holds 100 kg). The sim assumes every batch is sold.
4. **Class 4 is a save-up.** The HondaJet ($1.2M) unlocks at L22. With the $500k loan cap the simulated player buys a
   jet at L24–26. Is a 2–4 level wait fun or frustrating?
5. **Reward cards.** Burned Ledger is still worth a whole loan ($185k–$380k in the sim) when one is open. Pink Slip
   gives at most a twin, which is small change after L30.
6. **Trade.** The sim's trade table leaves out hot markets (×1.5 on sells), hold perks and the haggler. A hot market at
   the far end of a Colombia → border run can roughly double the best-gap profit.
7. **Labs late.** All four lines at T3 earn about 2× a day of flying at L40+. That is the intended "empire" arc, but
   cash piles up ($9M+ at L50) with little to spend it on until classes 5–6 matter.
8. **Spread inversion with a haggler.** Hold perks alone no longer invert.
   - **Decided:** the hagglers' summed sell bonus is now capped at +10% (`crew.roles.haggler.maxTotalSellShare`, [D]),
     which is one top-skill haggler's worth. Fortified plus any number of hagglers is therefore at most +20% on sells.
     The rent discount is not capped.
   - **What's left:** the inversion is now bounded. At the 0.10 spread a skill-60 haggler still gives 0.90 × 1.16 =
     1.044 against 1.023, and the cap gives at most 0.90 × 1.20 = 1.08.
   - **Why it can't be used:** you can't sell at the field you're standing on, and crew remote sells are capped at the
     buy price.
   - **To watch:** check that hagglers still feel worth hiring for trade.

## What the simulation doesn't cover (gaps)

- ~~The board generates only tiers 1–2~~ and ~~no class XP normalisation from L22~~: both added in M8 item 4b (see the
  last section).
- **Heavy loads.** §3's "heavy loads bump the class" and "some T5 jobs need a Heavy" are not modelled: every T5 job
  needs class 5, and the sim flies class 6 never.
- **Not modelled:**
  - the first-delivery +25%;
  - ocean crossings (×2), named jobs, pickups, contested jobs and Fleet Orders;
  - special jobs beyond the patron's three special ops;
  - hot markets and perks in the trade table;
  - the player flying lab goods themselves;
  - Normal vs Challenging mode differences beyond the spotted share.
- **Assumptions.** The player profile is a guess. A player who flies longer legs, rents more or ignores labs will see
  different numbers. The sim makes it cheap to try: edit `assumptions.ts` and rerun.

## Open questions for the user

1. **L10 in about 8 h.** With the [C] early numbers (L4 ≈ 0.8 XP/nm, `xpToNext` fitted to §18.4) a class-1 pilot needs
   about 3,800 XP, or about 3,500 nm, to reach L10. That is about 20 flight hours. The reference's own §17.3 pace
   (755 nm by mission 6, L5) matches ours. Should the target become about 30 h, or should early XP rise above the
   [C] calibration?
2. **Late XP growth.** Keep 1.05 (a smooth 6–9 h per level from L12 to L49, but an L31 card shows ~1,005 XP against
   the 1,774 sighting), or go back to 1.073 (matches the sighting, but levels after L22 go about 3× faster than
   mid-game until class XP normalisation exists)? Since item 4b the class pace exists, and the L22–50 levels now take
   4–6 h each (L12–21 still 6–10 h). See the item 4b section before changing this.
3. **The haggler** (from the M4 review). Decided by the orchestrator in the M8 follow-up: several hagglers' sell
   bonuses still add up, but the total is capped at +10% (`maxTotalSellShare` 0.1, [D]). The rent discount is unchanged
   and uncapped. If you'd rather have them stack freely, or cap them higher, it is one number in `balance.ts`.
4. **A T3–T5 board item.** Answered: the user approved M8 item 4b on 2026-12-03, and it is built (see the last
   section, which has its own open questions).

## M8 item 4b: T3–T5 board jobs and the L22 class pace

User-approved 2026-12-03 ("Yes, build it now"). The board now offers tiers 3–5, and from L22 every aircraft class
levels at the same pace (deep dive §3 [C] "From L22, XP is normalised across classes"; §18.6 [C] the debrief's
aircraft-class XP rate). No [C] value was changed.

### What was added

| Number | Value | Tag | Where |
|---|---|---|---|
| `board.tiers` T3 / T4 / T5 `payMultiplier` | ×2.5 / ×4 / ×7 | [C] §3 | `balance.ts` |
| `board.tiers` T3 / T4 / T5 `minClass` | 3 / 4 / 5 | [C] §3 | `balance.ts` |
| A tier opens at the later of its own unlock and its minimum class's unlock | T3 L16, T4 L22, T5 L32 | [C] ladder | `unlockedTiersAt` |
| `board.classes` 3–6 `placeholderCargoKg` | 350 / 500 / 1,000 / 15,000 kg | [D] | `balance.ts` |
| `board.classes` 3–6 `placeholderCruiseKt` | 180 / 410 / 450 / 480 kt | [D] | `balance.ts` |
| `classXpPace.paceKtByClass` | 200 / 250 / 320 / 470 / 500 / 520 kt (classes 1–6) | [D] | `balance.ts` |
| `classXpPace.rateStep` | 0.01 | [D] | `balance.ts` |
| The class pace unlock | L22 (`feature.classXpPace`) | [C] §3 | `unlocks.ts` (existing) |

- **Placeholder cargo and cruise** for classes 3–6 are the smallest catalogue aircraft's figures. A content test checks
  that every catalogue aircraft of the class can carry the placeholder, and that the T3–T5 goods fit it. They size the
  board's cargo and its timing for classes with no aircraft data, as classes 1–2 already did.
- **Class pace.** Each class's pace is `paceKtByClass[c] × (1 + xpTierStep × (best open tier for c − 1))`. That is how
  fast its fastest aircraft earns XP on the best job it can fly. The rate is the fastest open class's pace ÷ the class's
  own, rounded to 0.01. The pace speeds are the custom-aircraft cruise ceilings, so no catalogue aircraft out-paces its
  class (an engine test checks every catalogue aircraft, L22–50). The rate follows the aircraft flown, not the job. It
  applies after the grades and Blind Eye, before the territory bonus, and shows as a "Class pace" debrief row. At ×1
  there is no row.
- **Rates.** L22: single ×3.41, twin ×2.37, turboprop ×1.64, light jet ×1. L30: turboprop ×1.74, light jet ×1.06,
  medium jet ×1. L32: single ×4.00, turboprop ×1.92, light jet ×1.17. L40: turboprop ×2.00, light jet ×1.22, medium
  jet ×1.04, heavy ×1. A class flown while still locked (sandbox "unlock all aircraft") can rate below ×1: a heavy at
  L22 is ×0.90.
- **Our rate differs from the §18.6 sighting.** The reference showed a 4.19× rate on an L28 turboprop flight. Its
  formula isn't public, and ours gives ×1.64 there. Ours is built to remove the class shortcut, not to match that card.
- **Board size** by unlocked tiers (12/15/18/22/25, already in content) now reaches 18 jobs at L16, 22 at L22 and 25 at
  L32. **Fleet Orders** cover every class with board data, so class 6 orders are now selectable from L40.

### Simulator changes

- The job choice multiplies each job's XP by the class pace rate of the aircraft that would fly it.
- The XP chain is grades → class pace → territory → reward card → spotted, as in the engine.
- New assumption `buyForOpenTiers` (`assumptions.ts`): the player also buys the first aircraft of a class that an open
  tier needs, even when it isn't 15% faster (T5 needs a medium jet, which is only about 9% faster than the CJ4).
  Because of this the player now buys a twin at L9–10 (before: never), which makes L6–15 a little faster.
- New tables: jobs flown by tier with the class pace share and rate, and the XP pace by class.
- New guard rails: the last three rows of "Targets".

### Before and after

Before is the balance pass's "After" (same content, T1–2 board only). After is this item.

| Measure | Before | After |
|---|---|---|
| Jobs / play hours to L50 | 191 / 310 h (155 days) | 150 / 245 h (122 days) |
| Play hours to L10 | 31 h | 29 h |
| Slowest level after L11 | L15 10.6 h | L15 9.8 h |
| Labs' share of income, L36–50 | 61–63% | 31–33% |
| Cards' share of income, max from L11 | 28% (L26–30) | 26% (L26–30) |
| Lab ÷ a day of flying, worst line | 1.05 (line 2 T3) | 0.52 (line 2 T3) |
| Trade, best zone gap ÷ job (worst row) | 4.3 | 3.2 (L15 T2) |
| Loans, jobs to repay, classes 3 / 4 / 5 / 6 | 73 / 96 / 85 / 123 | 50 / 45 / 44 / 32 |
| First owned class 2 / 3 / 4 / 5 | never / L17 / L26 / never | L9 / L17 / L24 / L38 |
| Cash at L50 | $9.5M | $7.7M |

Time to level by band:

| Levels | h/level before | h/level after | Cum h before | Cum h after | Avg pay before | Avg pay after | Avg XP before | Avg XP after |
|---|---|---|---|---|---|---|---|---|
| L1-5 | 1.6 | 1.6 | 8.0 | 8.0 | $2.3k | $2.3k | 171 | 171 |
| L6-10 | 4.5 | 4.2 | 30.7 | 29.1 | $5.8k | $6.4k | 298 | 324 |
| L11-15 | 7.1 | 6.3 | 66.3 | 60.7 | $7.0k | $9.1k | 393 | 466 |
| L16-20 | 7.3 | 6.8 | 102.9 | 94.9 | $16k | $23k | 876 | 929 |
| L21-25 | 7.0 | 4.7 | 137.9 | 118.4 | $24k | $51k | 1,428 | 2,291 |
| L26-30 | 6.0 | 5.0 | 167.7 | 143.2 | $40k | $79k | 2,672 | 3,252 |
| L31-35 | 6.7 | 4.7 | 201.3 | 166.5 | $39k | $122k | 3,129 | 4,534 |
| L36-40 | 7.6 | 5.6 | 239.4 | 194.5 | $37k | $145k | 3,642 | 4,926 |
| L41-45 | 7.7 | 5.7 | 277.8 | 223.2 | $36k | $150k | 4,871 | 6,415 |
| L46-50 | 6.5 | 4.3 | 310.0 | 244.7 | $39k | $151k | 5,519 | 8,801 |

Per level after: L12–21 take 5.9–9.8 h each, L22–49 take 3.2–6.3 h each.

Jobs flown by tier, and the class pace (share of jobs with a rate other than ×1, average rate):

| Levels | T1 | T2 | T3 | T4 | T5 | Paced jobs | Avg rate |
|---|---|---|---|---|---|---|---|
| L16-20 | 22% | 34% | 44% | - | - | - | - |
| L21-25 | 8% | 33% | 28% | 31% | - | 24% | ×1.64 |
| L26-30 | 6% | 30% | 13% | 51% | - | 24% | ×1.11 |
| L31-35 | 1% | 34% | 16% | 23% | 25% | 75% | ×1.14 |
| L36-40 | 9% | 22% | 23% | 21% | 25% | 51% | ×1.12 |
| L41-45 | 18% | 20% | 20% | 15% | 27% | 100% | ×1.04 |
| L46-50 | 22% | 20% | 11% | 21% | 25% | 100% | ×1.04 |

XP per play hour by class, as a share of the fastest open class (each class's target aircraft on its best open tier,
the longest leg that fits the session, turnaround included):

| Level | Single | Twin | Turboprop | Light jet | Medium jet | Heavy |
|---|---|---|---|---|---|---|
| L16 | 0.44 | 0.56 | 1.00 | - | - | - |
| L21 | 0.44 | 0.56 | 1.00 | - | - | - |
| L22 | 0.93 | 0.83 | 1.03 | 1.00 | - | - |
| L30 | 0.91 | 0.81 | 1.00 | 0.97 | 1.00 | - |
| L32 | 0.90 | 0.81 | 1.00 | 0.97 | 1.00 | - |
| L40 | 0.90 | 0.81 | 0.99 | 0.97 | 1.00 | 1.00 |

The class pace rates each class by its fastest possible aircraft. Slower aircraft in the class, and the turnaround time
(which weighs more on short legs), keep the slow classes at 81–93% of the top. That is inside the 75–110% guard. Before
L22 a turboprop levels about 2.3× faster than a single, which is the [C] design (the pace starts at L22).

### Against the targets

- **~L10 in ~8 h**: still about 29 h. This item doesn't change it (T3 opens at L16), and the early XP is [C]-anchored
  (open question 1 above).
- **Smooth to L50**: yes, and all guards pass. The slowest stretch is now L12–21 (6–10 h per level), and L22 onwards is
  faster (4–6 h). L21 → L22 drops from 7.0 h to 4.4 h, the biggest step in the curve (inside the 2× band guard).
- **No class shortcut after L22**: yes, by construction, and checked by an engine test and a sim guard.

### Things to watch (item 4b)

1. **The L22 step.** T4 and the class pace arrive together at L22, so levels get about 40% shorter there. If that
   feels like a jump, a smaller `xpTierStep` (0.15, [D]) would soften both T3–T5 XP and the pace.
2. **Cash late.** T5 pays ×7 [C]. Average job pay reaches about $150k at L41–50, and cash piles up to about $7.7M at
   L50, even after buying a $5M medium jet. Crashes cost more too (L36–40: $528k in the band, T5 crash ×5 [C]).
3. **Heavies.** The cheapest heavy is $15M, and the sim never buys one. Nothing on the board needs class 6 yet (see the
   heavy-loads gap above).
4. **Shared routes** (FLY THIS ROUTE) now draw T3–T5 as well, because they pick from the open tiers.

### Open questions (item 4b)

1. Confirm each [D]: the class 3–6 placeholder cargo and cruise, the six pace speeds, and the 0.01 rate step.
2. Our L28 turboprop rate is ×1.64, against the reference's sighted 4.19×. Keep ours (no shortcut, equal pace), or aim
   closer to the sighting?
3. A class flown while still locked (sandbox) rates below ×1. Keep that, or floor the rate at ×1?
4. Class 6 Fleet Orders are now open from L40, though no board job needs a heavy. Keep that?
5. Should heavy loads bump the class, with some T5 jobs needing a heavy (§3)? That isn't built.
6. Hits under the class pace: keep T2/class 2, or follow the board's top tier / a T3 turboprop as the [S] card shows?
   (needs the user; revisits M5 hits). The sim has no hits guard yet.
