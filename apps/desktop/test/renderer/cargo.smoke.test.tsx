import { CARGO_TEXT, CREW_RUN_TEXT, RUN_TEXT } from '@smuggler/content';
import type { CargoView, CrewDispatchMemberView, CrewRunView, DispatchEntryView, HoldView } from '@smuggler/shared';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CargoPanel, CargoTab, cargoFailureText, tradeRunFailureText } from '../../src/renderer/src/cargo/CargoTab';
import { CrewSendPanel, InFlightList, RecentCrewRuns, crewDispatchFailureText } from '../../src/renderer/src/cargo/CrewSend';
import { CrashTradeNote, DebriefTradeNote } from '../../src/renderer/src/cargo/TradeNotes';

// Render smoke tests (server-side rendering, no DOM; effects don't run) for M4 item 3. All data SYNTHETIC.

const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/'/g, '&#x27;').replace(/"/g, '&quot;');

const entry = (over: Partial<DispatchEntryView> = {}): DispatchEntryView => ({
  code: 'ZBUY',
  name: 'Field ZBUY',
  distanceNm: 50.2,
  revenueUsd: 1_220,
  costUsd: 700,
  profitUsd: 520,
  partial: false,
  takes: ['t1-herb-bales'],
  leaves: [],
  longestRunwayFt: 5_000,
  flags: [],
  hot: null,
  ...over,
});

const hold = (over: Partial<HoldView> = {}): HoldView => ({
  ownedAircraftId: 'own-1',
  catalogId: 'cessna-152',
  name: 'Cessna 152',
  locationCode: 'ZHOM',
  capacityKg: 100,
  loadKg: 40,
  lines: [{ commodityId: 't1-herb-bales', tier: 1, units: 4, kg: 40, costUsd: 400 }],
  current: true,
  block: null,
  load: [{ commodityId: 't1-pressed-resin', maxUnits: 12 }],
  dispatch: [
    entry({ code: 'ZSHT', name: 'Field ZSHT', profitUsd: 1_000, partial: true, leaves: ['t1-pressed-resin'], longestRunwayFt: 800, flags: ['short'], hot: true }),
    entry(),
    entry({ code: 'ZGRS', name: 'Field ZGRS', profitUsd: 100, flags: ['unpaved'] }),
  ],
  aircraftClass: 1,
  crewBlock: null,
  crewDispatch: [],
  ...over,
});

const view = (over: Partial<CargoView> = {}): CargoView => ({
  dateUtc: '2026-12-02',
  level: 16,
  tradeOpen: true,
  tradeFromLevel: 10,
  locationCode: 'ZHOM',
  locationName: 'Field ZHOM',
  cashUsd: 9_600,
  buyBlock: null,
  buy: [
    { commodityId: 't1-herb-bales', tier: 1, unitKg: 10, unitPriceUsd: 100, remainingCapUnits: 76, maxUnits: { 'own-1': 6 } },
    { commodityId: 't2-funny-money', tier: 2, unitKg: 5, unitPriceUsd: 1_450, remainingCapUnits: 60, maxUnits: { 'own-1': 0 } },
  ],
  holds: [hold(), hold({ ownedAircraftId: 'own-2', name: 'Cessna 172', locationCode: 'ZFAR', current: false, block: 'notHere', lines: [], loadKg: 0, load: [], dispatch: [] })],
  inFlight: [],
  crew: { unlocked: false, unlockLevel: 12, members: [] },
  stashes: [{ code: 'ZHOM', name: 'Field ZHOM', here: true, lines: [{ commodityId: 't1-pressed-resin', tier: 1, units: 12, kg: 60, costUsd: 1_800 }], crewAircraft: [] }],
  simAircraftMismatch: false,
  nextRolloverMs: Date.UTC(2026, 11, 3),
  ...over,
});

describe('Cargo tab', () => {
  it('the three sections, the buy list with prices and caps left, the hold, the load list and the stash', () => {
    const html = renderToString(<CargoPanel view={view()} />);
    expect(html).toContain(esc(CARGO_TEXT.day('2026-12-02')));
    for (const heading of [CARGO_TEXT.sections.onAircraft, CARGO_TEXT.sections.inFlight, CARGO_TEXT.sections.stash]) expect(html).toContain(heading);
    expect(html).toContain(esc(CARGO_TEXT.inFlightEmpty));
    expect(html).toContain('Herb Bales');
    expect(html).toContain('$1,450');
    expect(html).toContain(esc(CARGO_TEXT.units(76)));
    expect(html).toContain(CARGO_TEXT.buyButton);
    // The BUY slider's max is main's per-hold figure (room, cap left and cash); 0 disables the slider and the button.
    expect(html).toMatch(/<tr data-buy="t1-herb-bales">.*?<input type="range" min="1" max="6"/);
    expect(html).toMatch(/<tr data-buy="t2-funny-money">.*?<input type="range" min="1" max="1"[^>]*disabled=""/);
    expect(html).toContain(CARGO_TEXT.loadButton);
    expect(html).toContain(CARGO_TEXT.unloadButton);
    expect(html).toContain('data-stash="ZHOM"');
    expect(html).toContain('Pressed Resin Blocks');
    // Weights through the shared formatter (kg with lb).
    expect(html).toMatch(/40 kg/);
  });

  it('the dispatch list: buyers with revenue, profit, the partial-take note, runway flags and FLY IT YOURSELF; crew dispatch locked', () => {
    const html = renderToString(<CargoPanel view={view()} />);
    expect(html).toContain('data-dispatch="ZSHT"');
    expect(html).toContain('data-dispatch="ZBUY"');
    expect(html).toContain('$1,220');
    expect(html).toContain('$520');
    expect(html).toContain(esc(CARGO_TEXT.partial('Pressed Resin Blocks')));
    expect(html).toContain('data-flag="short"');
    expect(html).toContain('data-flag="unpaved"');
    expect(html).toContain(CARGO_TEXT.flags.short);
    expect(html).toContain(CARGO_TEXT.hot);
    expect(html).toContain(CARGO_TEXT.flyButton);
    // Crew dispatch is closed below its level: no SEND A SMUGGLER form, the lock note under IN FLIGHT.
    expect(html).not.toContain('data-crew-send=');
    expect(html).toContain(esc(CREW_RUN_TEXT.locked(12)));
  });

  it('a hold greyed out says why, and its buttons are disabled', () => {
    const blocked = hold({ block: 'onMission', current: false });
    const html = renderToString(<CargoPanel view={view({ holds: [blocked], buyBlock: 'runActive' })} />);
    expect(html).toContain(esc(CARGO_TEXT.blocks.onMission));
    expect(html).toContain(esc(CARGO_TEXT.blocks.runActive));
    expect(html).not.toContain('data-dispatch=');
    expect(html).toContain(`disabled="" title="${esc(CARGO_TEXT.blocks.onMission)}">${CARGO_TEXT.flyButton}`);
  });

  it('locked below L10; no aircraft; the sim-aircraft banner', () => {
    const locked = renderToString(<CargoPanel view={view({ tradeOpen: false, buyBlock: 'tradeLocked', buy: [], holds: [], stashes: [] })} />);
    expect(locked).toContain(esc(CARGO_TEXT.locked(10)));
    expect(locked).toContain(esc(CARGO_TEXT.noAircraft));
    expect(locked).toContain(esc(CARGO_TEXT.stashEmpty));
    const banner = renderToString(<CargoPanel view={view({ simAircraftMismatch: true })} />);
    expect(banner).toContain(esc(CARGO_TEXT.simMismatch));
  });

  it('the SHORT RUNWAY prompt offers FLY IT ANYWAY; WRONG LOCATION offers ACCEPT ANYWAY', () => {
    const short = renderToString(<CargoPanel view={view()} pending={{ ownedId: 'own-1', originCode: 'ZHOM', entry: entry({ code: 'ZSHT', flags: ['short'] }), kind: 'short' }} />);
    expect(short).toContain(CARGO_TEXT.shortWarning.heading);
    expect(short).toContain(CARGO_TEXT.shortWarning.flyAnyway);
    expect(short).toContain(esc(CARGO_TEXT.shortWarning.body('ZSHT', 'SHORT')));
    const wrong = renderToString(<CargoPanel view={view()} pending={{ ownedId: 'own-1', originCode: 'ZHOM', entry: entry(), kind: 'wrongLocation', distanceNm: null }} />);
    expect(wrong).toContain(esc(RUN_TEXT.wrongLocation.unknown('ZHOM')));
    expect(wrong).toContain(esc(RUN_TEXT.wrongLocation.acceptAnyway));
  });

  it('every refusal has text', () => {
    expect(cargoFailureText('capReached')).toBe(CARGO_TEXT.failure.capReached);
    expect(tradeRunFailureText('smugglerLocked')).toBe(CARGO_TEXT.runFailure.smugglerLocked);
    expect(tradeRunFailureText('wrongLocation')).toBe(RUN_TEXT.wrongLocation.heading);
    expect(tradeRunFailureText('holdHasTradeCargo')).toBe(RUN_TEXT.failure.holdHasTradeCargo);
    expect(tradeRunFailureText('tutorialPending')).toBe(RUN_TEXT.failure.tutorialPending);
  });

  it('CargoTab renders its initial view without an API', () => {
    expect(renderToString(<CargoTab api={undefined} initialView={view()} />)).toContain(CARGO_TEXT.sections.onAircraft);
    expect(renderToString(<CargoTab api={undefined} />)).toContain(esc(CARGO_TEXT.noLocation));
  });
});

// M6 item 3: SEND A SMUGGLER, IN FLIGHT and the latest crew runs. All data SYNTHETIC.
const member = (over: Partial<CrewDispatchMemberView> = {}): CrewDispatchMemberView => ({
  id: 'crew-1',
  name: 'Test Runner',
  nickname: 'Tee',
  rank: 1,
  role: 'broker',
  skill: 40,
  loyalty: 60,
  stationCode: 'ZHOM',
  maxClass: 2,
  busy: false,
  ...over,
});
const inFlight = (over: Partial<CrewRunView> = {}): CrewRunView => ({
  id: 'crewrun:crew-1:1',
  memberId: 'crew-1',
  memberName: 'Test Runner',
  ownedAircraftId: 'own-2',
  aircraftName: 'Cessna 172',
  startCode: 'ZHOM',
  pickupCode: 'ZFAR',
  destCode: 'ZBUY',
  phase: 'route',
  progress: 0.4,
  departAtMs: Date.UTC(2026, 11, 2, 10),
  arriveAtMs: Date.UTC(2026, 11, 2, 11, 30),
  lines: [{ commodityId: 't1-herb-bales', tier: 1, units: 4, kg: 40, costUsd: 400 }],
  payoutDueUsd: 915,
  interceptChance: 0.15,
  path: { start: null, pickup: null, dest: null, position: null },
  ...over,
});
const crewOpen = { unlocked: true, unlockLevel: 12, members: [member(), member({ id: 'crew-2', name: 'Busy Body', busy: true }), member({ id: 'crew-3', name: 'Low Rank', maxClass: 0 })] };

describe('crew dispatch (SEND A SMUGGLER)', () => {
  it('a hold offers the form: idle members who may fly its class, buyers without SHORT ones, ESTIMATE', () => {
    const html = renderToString(<CargoPanel view={view({ crew: crewOpen, holds: [hold({ crewDispatch: [entry(), entry({ code: 'ZSHT', name: 'Field ZSHT', flags: ['short'] })] })] })} />);
    expect(html).toContain('data-crew-send="own-1"');
    expect(html).toContain(CREW_RUN_TEXT.heading);
    expect(html).toContain('Test Runner');
    // Busy members and members whose rank can't fly the class are not offered.
    expect(html).not.toContain('Busy Body');
    expect(html).not.toContain('Low Rank');
    expect(html).toMatch(/<option value="ZBUY"/);
    expect(html).not.toMatch(/<option value="ZSHT"/);
    expect(html).toContain(CREW_RUN_TEXT.quoteButton);
  });

  it('a blocked hold says why; a crew-flown hold shows no form', () => {
    const blocked = renderToString(<CargoPanel view={view({ crew: crewOpen, holds: [hold({ crewBlock: 'grounded' })] })} />);
    expect(blocked).toContain(esc(CREW_RUN_TEXT.failure.grounded));
    const flown = renderToString(<CargoPanel view={view({ crew: crewOpen, holds: [hold({ crewBlock: 'crewFlown', block: 'crewFlown' })] })} />);
    expect(flown).not.toContain('data-crew-send=');
    expect(flown).toContain(esc(CARGO_TEXT.blocks.crewFlown));
  });

  it('the estimate lists the legs, the ETA, the risk and the 75/25 split, with SEND', () => {
    const html = renderToString(
      <CrewSendPanel
        source={{ kind: 'hold', ownedAircraftId: 'own-1' }}
        aircraftClass={1}
        entries={[entry()]}
        members={[member()]}
        initialQuote={{ ferryNm: 60, routeNm: 120, cruiseKt: 120, flightMs: 5_400_000, arriveAtMs: 0, interceptChance: 0.15, revenueUsd: 1_220, pilotUsd: 305, playerUsd: 915, lines: [], loaded: [] }}
      />,
    );
    expect(html).toContain(esc(CREW_RUN_TEXT.quote.pilot('$305')));
    expect(html).toContain(esc(CREW_RUN_TEXT.quote.player('$915')));
    expect(html).toContain(esc(CREW_RUN_TEXT.quote.risk('15%')));
    expect(html).toContain(esc(CREW_RUN_TEXT.quote.eta('90 min')));
    expect(html).toContain(CREW_RUN_TEXT.confirmButton);
  });

  it('no idle member or no buyer: says so instead of the form', () => {
    expect(renderToString(<CrewSendPanel source={{ kind: 'hold', ownedAircraftId: 'own-1' }} aircraftClass={1} entries={[entry()]} members={[member({ busy: true })]} />)).toContain(
      esc(CREW_RUN_TEXT.noMembers),
    );
    expect(renderToString(<CrewSendPanel source={{ kind: 'hold', ownedAircraftId: 'own-1' }} aircraftClass={1} entries={[]} members={[member()]} />)).toContain(esc(CREW_RUN_TEXT.failure.noBuyer));
  });

  it('a stash offers the aircraft parked there with what would load', () => {
    const st = {
      code: 'ZHOM',
      name: 'Field ZHOM',
      here: true,
      lines: [{ commodityId: 't1-pressed-resin', tier: 1, units: 12, kg: 60, costUsd: 1_800 }],
      crewAircraft: [{ ownedAircraftId: 'own-1', name: 'Cessna 152', aircraftClass: 1, capacityKg: 100, loads: [{ commodityId: 't1-pressed-resin', units: 12, costUsd: 1_800 }], crewDispatch: [entry()] }],
    };
    const html = renderToString(<CargoPanel view={view({ crew: crewOpen, stashes: [st] })} />);
    expect(html).toContain('data-stash="ZHOM"');
    expect(html).toMatch(/data-stash="ZHOM".*data-crew-send="own-1"/s);
    expect(html).toContain(esc(CREW_RUN_TEXT.quote.loaded('12 × Pressed Resin Blocks')));
  });

  it('IN FLIGHT: phase, ETA, payout due, risk, progress and Recall Pilot (with a confirmation)', () => {
    const html = renderToString(<CargoPanel view={view({ crew: crewOpen, inFlight: [inFlight(), inFlight({ id: 'crewrun:crew-2:1', phase: 'ferry', pickupCode: 'ZFAR' })] })} />);
    expect(html).toContain('data-run="crewrun:crew-1:1"');
    expect(html).toContain(esc(CREW_RUN_TEXT.inFlight.phase.route('ZBUY')));
    expect(html).toContain(esc(CREW_RUN_TEXT.inFlight.phase.ferry('ZFAR')));
    expect(html).toContain(esc(CREW_RUN_TEXT.inFlight.payoutDue('$915')));
    expect(html).toContain(esc(CREW_RUN_TEXT.inFlight.eta('2026-12-02 11:30')));
    expect(html).toMatch(/<progress max="1" value="0.4"/);
    expect(html).toContain(CREW_RUN_TEXT.recallButton);
    expect(html).not.toContain(esc(CARGO_TEXT.inFlightEmpty));
    const confirm = renderToString(<InFlightList runs={[inFlight()]} initialConfirm="crewrun:crew-1:1" />);
    expect(confirm).toContain(esc(CREW_RUN_TEXT.recallConfirm));
  });

  it('the latest runs: outcome, split and a betrayal', () => {
    const html = renderToString(
      <RecentCrewRuns
        results={[
          {
            runId: 'crewrun:crew-1:1',
            outcome: 'delivered',
            endedAtMs: Date.UTC(2026, 11, 2, 11, 30),
            memberId: 'crew-1',
            memberName: 'Test Runner',
            ownedAircraftId: 'own-2',
            pickupCode: 'ZFAR',
            destCode: 'ZBUY',
            sold: [],
            lost: [],
            kept: [],
            revenueUsd: 1_220,
            pilotUsd: 305,
            playerUsd: 915,
            bonusUsd: 0,
            debtRepaidUsd: 0,
            toCashUsd: 915,
            bonusEvent: null,
            loyaltyBefore: 18,
            loyaltyAfter: 20,
            skillAfter: 40,
            aircraftDamaged: false,
            betrayal: 'defect',
          },
        ]}
      />,
    );
    expect(html).toContain(CREW_RUN_TEXT.outcome.delivered);
    expect(html).toContain(esc(CREW_RUN_TEXT.quote.pilot('$305')));
    expect(html).toContain(esc(CREW_RUN_TEXT.betrayal.defect));
    expect(renderToString(<RecentCrewRuns results={[]} />)).toContain(esc(CREW_RUN_TEXT.recentEmpty));
  });

  it('every dispatch refusal has text', () => {
    expect(crewDispatchFailureText('classTooHigh')).toBe(CREW_RUN_TEXT.failure.classTooHigh);
    expect(crewDispatchFailureText('shortRunway')).toBe(CREW_RUN_TEXT.failure.shortRunway);
  });
});

describe('trade notes', () => {
  it('the debrief’s sale row and the crash loss', () => {
    const debrief = renderToString(
      <DebriefTradeNote
        trade={{
          sold: [{ commodityId: 't1-herb-bales', units: 6, unitPriceUsd: 180, revenueUsd: 1_080, costUsd: 600 }],
          kept: [{ commodityId: 't1-pressed-resin', units: 4, costUsd: 600 }],
          revenueUsd: 1_080,
          costUsd: 600,
          profitUsd: 480,
          dateUtc: '2026-12-02',
        }}
      />,
    );
    expect(debrief).toContain(esc(CARGO_TEXT.debrief.line(6, 'Herb Bales', '$180')));
    expect(debrief).toContain(esc(CARGO_TEXT.debrief.revenue('$1,080')));
    expect(debrief).toContain(esc(CARGO_TEXT.debrief.profit('$480')));
    expect(debrief).toContain(esc(CARGO_TEXT.debrief.kept('Pressed Resin Blocks')));
    expect(debrief).toContain(esc(CARGO_TEXT.debrief.noCards));
    const crash = renderToString(<CrashTradeNote loss={{ lost: [], cleanupUsd: 1_500, fromCashUsd: 1_500, debtAddedUsd: 0 }} />);
    expect(crash).toContain(esc(CARGO_TEXT.crashLoss('$1,500')));
  });
});

describe('SEND A SMUGGLER: a Foreman at one of your lab fields (M7)', () => {
  const send = (m: CrewDispatchMemberView) =>
    renderToString(<CrewSendPanel source={{ kind: 'hold', ownedAircraftId: 'own-1' }} aircraftClass={1} entries={[entry()]} members={[m]} />);

  it('the picker notes that the lab loses their boost when the chosen pilot is that Foreman', () => {
    const html = send(member({ role: 'foreman', rank: 2, stationCode: 'ZLAB', foremanLabCode: 'ZLAB' }));
    expect(html).toContain(esc(CREW_RUN_TEXT.foremanLeavesLab('Test Runner', 'ZLAB')));
    expect(html).toContain('crew-foreman-lab');
  });

  it('no note for anyone else', () => {
    expect(send(member())).not.toContain('crew-foreman-lab');
    expect(send(member({ role: 'foreman', rank: 2 }))).not.toContain('crew-foreman-lab');
  });
});
