import { CREW_RUN_TEXT, CREW_TEXT, crewRankDef, crewRoleById, RUN_TEXT, TAB_PLACEHOLDER_TEXT } from '@smuggler/content';
import { AIRCRAFT_CLASSES, classUnlockLevel, crewStateOf, customAircraftPriceUsd, customLimitsOf, discountedRentUsd } from '@smuggler/engine';
import type { CrashReport, CrewMember, CrewState, Debrief, ShowroomEntry, ShowroomState } from '@smuggler/shared';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/src/App';
import { ShowroomView } from '../../src/renderer/src/aircraft/ShowroomTab';
import { CrewPanel, CrewTab, fmtShare1 } from '../../src/renderer/src/crew/CrewTab';
import { CrashPanel } from '../../src/renderer/src/run/CrashPanel';
import { DebriefPanel } from '../../src/renderer/src/run/DebriefPanel';

// Render smoke tests (server-side rendering, no DOM; effects don't run) for
// the M6 Crew tab and its debrief / crash rows. All data SYNTHETIC; the tab's
// state comes from the engine's crewStateOf, as in main.

const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/'/g, '&#x27;').replace(/"/g, '&quot;');

function member(id: string, rank: 1 | 2 | 3, role: CrewMember['role'], skill: number, loyalty = 60): CrewMember {
  return { id, rank, role, name: `Member ${id}`, nickname: 'Nick', bio: 'A synthetic bio.', skill, loyalty, stationCode: 'EDFE', stationContinent: 'EU', recruitCostUsd: 4_000, hiredAtMs: 1 };
}

function state(level: number, roster: CrewMember[], cashUsd = 50_000): CrewState {
  return crewStateOf({ level, cashUsd, baseCode: 'EDFE', baseContinent: 'EU', roster, careerId: 'career-smoke', counters: {} });
}

describe('Crew tab (render smoke test)', () => {
  it('locked below L12: the lock line, no tree', () => {
    const html = renderToString(<CrewPanel state={state(11, [])} />);
    expect(html).toContain(CREW_TEXT.locked(12));
    expect(html).not.toContain(CREW_TEXT.hireHere);
    expect(html).not.toMatch(/undefined|NaN/);
  });

  it('L12 with one member: the tree (top rank first), empty and locked slots, the member card, the summary', () => {
    const s = state(12, [member('a', 1, 'broker', 80, 15)]);
    const html = renderToString(<CrewPanel state={s} onOpenRank={() => {}} onFire={() => {}} />);
    expect(html).not.toMatch(/undefined|NaN/);
    expect(html).toContain(CREW_TEXT.heading);
    expect(html).toContain(esc(CREW_TEXT.base('EDFE')));
    const top = html.indexOf(crewRankDef(3).plural);
    const bottom = html.indexOf(crewRankDef(1).plural);
    expect(top).toBeGreaterThan(-1);
    expect(bottom).toBeGreaterThan(top);
    expect(html).toContain(CREW_TEXT.slots(1, 2));
    expect(html).toContain(CREW_TEXT.emptySlot);
    expect(html).toContain(CREW_TEXT.hireHere);
    expect(html).toContain(CREW_TEXT.nextSlot(13));
    expect(html).toContain(CREW_TEXT.rankLocked(15));
    expect(html).toContain('Member a');
    expect(html).toContain(CREW_TEXT.fire);
    // Loyalty 15 is below the red threshold (20).
    expect(html).toContain('crew-loyalty-red');
    // Wage 1% for one rank-1 member.
    expect(html).toContain(esc(CREW_TEXT.wageTotal(fmtShare1(0.01))));
  });

  it('the open rank shows its candidates with cost, wage and HIRE (disabled when unaffordable)', () => {
    const rich = state(12, []);
    const html = renderToString(<CrewPanel state={rich} openRank={1} onOpenRank={() => {}} onHire={() => {}} onReroll={() => {}} />);
    const candidates = rich.ranks[0]!.candidates;
    expect(candidates.length).toBeGreaterThan(0);
    expect(html).toContain(esc(CREW_TEXT.candidatesHeading(crewRankDef(1).name)));
    for (const c of candidates) expect(html).toContain(esc(c.name));
    expect(html).toContain(CREW_TEXT.reroll);
    expect(html).toContain(CREW_TEXT.close);
    expect(html).not.toMatch(/undefined|NaN/);

    const poor = renderToString(<CrewPanel state={state(12, [], 1)} openRank={1} onOpenRank={() => {}} onHire={() => {}} />);
    const hireButtons = poor.match(/<button[^>]*>HIRE FOR[^<]*<\/button>/g) ?? [];
    expect(hireButtons.length).toBe(candidates.length);
    for (const b of hireButtons) expect(b).toContain('disabled');
  });

  it('LET GO asks first; a failure shows its line', () => {
    const s = state(12, [member('b', 1, 'muscle', 50)]);
    const html = renderToString(<CrewPanel state={s} onFire={() => {}} initialConfirmFire="b" failure="cannotAfford" />);
    expect(html).toContain(esc(CREW_TEXT.fireConfirm('Member b')));
    expect(html).toContain(CREW_TEXT.fireNo);
    expect(html).toContain(esc(CREW_TEXT.failure.cannotAfford));
  });

  it('a member flying a crew run (M6 item 3) shows ON A RUN and LET GO is disabled', () => {
    const s = state(12, [member('c', 1, 'broker', 50), member('d', 1, 'muscle', 40)]);
    const html = renderToString(<CrewPanel state={s} onFire={() => {}} onRun={{ c: 'ZBUY' }} />);
    expect(html).toContain(esc(CREW_RUN_TEXT.crewStatus.onRun('ZBUY')));
    const fire = html.match(/<button[^>]*>LET GO<\/button>/g) ?? [];
    expect(fire.filter((b) => b.includes('disabled'))).toHaveLength(1);
    expect(html).toContain(esc(CREW_TEXT.failure.memberOnRun));
  });

  it('CrewTab without the bridge renders the heading; App on the crew tab is not the placeholder', () => {
    expect(renderToString(<CrewTab api={undefined} />)).toContain(CREW_TEXT.heading);
    const html = renderToString(<App api={undefined} initialTab="crew" />);
    expect(html).toContain(CREW_TEXT.heading);
    expect(html).not.toContain(esc(TAB_PLACEHOLDER_TEXT));
  });
});

describe('Crew rows in the debrief and crash report (render smoke test)', () => {
  const DEBRIEF: Debrief = {
    jobId: 'job-1',
    originCode: 'ZZOR',
    destinationCode: 'ZZDS',
    completedAtMs: 1,
    baseXp: 300,
    rows: [{ kind: 'base', xp: 300 }],
    totalXp: 300,
    cashUsd: 5_189,
    debtRepaidUsd: 0,
    loanRepaidUsd: 0,
    toCashUsd: 5_189,
    levelUp: null,
    aircraftWear: null,
  };

  it('bonus rows per member and the wage row; none without a crew', () => {
    const crew = {
      bonusRows: [{ memberId: 'a', name: 'Member a', role: 'broker' as const, share: 0.05, cashUsd: 240 }],
      bonusUsd: 240,
      members: 2,
      wageShare: 0.06,
      wageUncappedShare: 0.06,
      wageUsd: 331,
    };
    const html = renderToString(<DebriefPanel debrief={{ ...DEBRIEF, crew }} />);
    expect(html).not.toMatch(/undefined|NaN/);
    expect(html).toContain(CREW_TEXT.debrief.bonusHeading);
    expect(html).toContain(esc(CREW_TEXT.debrief.bonusRow('Member a', crewRoleById('broker')!.name, fmtShare1(0.05))));
    expect(html).toContain(esc(CREW_TEXT.debrief.wageRow(2, fmtShare1(0.06))));
    expect(html).toContain('$331');
    const without = renderToString(<DebriefPanel debrief={DEBRIEF} />);
    expect(without).not.toContain(CREW_TEXT.debrief.bonusHeading);
    expect(without).not.toContain('debrief-crew');
  });

  it('the crash report shows what the crew cut saved', () => {
    const crash: CrashReport = {
      jobId: 'job-1',
      originCode: 'ZZOR',
      destinationCode: 'ZZDS',
      cause: 'hardLanding',
      crashedAtMs: 2,
      distanceToDestinationNm: 0.42,
      jobFailed: true,
      tier: 1,
      payoutUsd: 640,
      crashMultiplier: 1,
      penaltyUsd: 544,
      fromCashUsd: 544,
      debtAddedUsd: 0,
      rentalDamage: null,
      aircraftWear: null,
      crewReduction: { share: 0.15, savedUsd: 96 },
    };
    const html = renderToString(<CrashPanel crash={crash} onContinue={() => {}} />);
    expect(html).toContain(esc(CREW_TEXT.crash.reduction(fmtShare1(0.15))));
    expect(html).toContain('$96');
    expect(html).toContain(RUN_TEXT.crash.penalty);
    const { crewReduction: _cut, ...noCrew } = crash;
    expect(renderToString(<CrashPanel crash={noCrew} />)).not.toContain('debrief-crew');
  });
});

describe('Showroom rent with the crew discount (render smoke test)', () => {
  const ENTRY: ShowroomEntry = {
    catalogId: 'synthetic-1',
    name: 'Synthetic Hopper',
    class: 1,
    cargoKg: 200,
    cruiseKt: 110,
    rangeNm: 500,
    rentUsd: 1_250,
    priceUsd: 90_000,
    minRunwayFt: null,
    custom: false,
    msfsTitle: null,
    ownedCount: 0,
  };
  function showroom(discount: number | null): ShowroomState {
    return {
      classes: AIRCRAFT_CLASSES.map((cls) => ({
        class: cls,
        unlockLevel: classUnlockLevel(cls),
        unlocked: cls === 1,
        customPriceUsd: customAircraftPriceUsd(cls),
        customLimits: customLimitsOf(cls),
        entries: cls === 1 ? [discount === null ? ENTRY : { ...ENTRY, crewRentUsd: discountedRentUsd(ENTRY.rentUsd, discount) }] : [],
      })),
      locationCode: 'EDFE',
      cashUsd: 1_000,
      level: 15,
      runActive: false,
      ...(discount === null ? {} : { crewRentDiscount: discount }),
    };
  }

  it('shows "$1,150 (crew −8.0%)" with the catalogue fee in the title; the plain fee without a crew discount', () => {
    const html = renderToString(<ShowroomView state={showroom(0.08)} />);
    expect(html).not.toMatch(/undefined|NaN/);
    expect(html).toContain(esc(CREW_TEXT.showroomRent('$1,150', fmtShare1(0.08))));
    expect(html).toContain('(crew −8.0%)');
    expect(html).toContain(esc(CREW_TEXT.showroomRentTitle('$1,250')));
    const plain = renderToString(<ShowroomView state={showroom(null)} />);
    expect(plain).toContain('$1,250');
    expect(plain).not.toContain('showroom-crew-rent');
    expect(plain).not.toContain('(crew');
  });
});
