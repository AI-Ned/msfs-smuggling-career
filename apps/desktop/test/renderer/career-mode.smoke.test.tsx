import { CAREER_MODE_TEXT, FACTIONS, JOURNEY_TEXT, LOGBOOK_TEXT, MISSION_DETAILS_TEXT, ONBOARDING_TEXT, PORTRAITS, RUN_TEXT } from '@smuggler/content';
import { DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, missionDetailsOf } from '@smuggler/engine';
import type { PublicActiveRun, BoardJob, CareerIdentity, CrashReport, LogbookRow, MissionDetails, PublicRunState } from '@smuggler/shared';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/src/App';
import { LogbookView } from '../../src/renderer/src/career/CareerTab';
import { CareerSettings } from '../../src/renderer/src/career/CareerSettings';
import { JourneyView } from '../../src/renderer/src/career/JourneyView';
import { Onboarding } from '../../src/renderer/src/career/Onboarding';
import { CrashPanel } from '../../src/renderer/src/run/CrashPanel';
import { MissionDetailsPanel, requirementLine } from '../../src/renderer/src/run/MissionDetailsPanel';
import { RunBanner } from '../../src/renderer/src/run/RunBanner';

// Render smoke tests (server-side rendering, no DOM) for the career mode (M3 task 4a).

const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/'/g, '&#x27;');

const IDENTITY: CareerIdentity = {
  careerId: 'c',
  factionId: FACTIONS[0].id,
  mode: 'challenging',
  pilotName: 'P',
  callsign: 'CS',
  portraitId: PORTRAITS[0].id,
  createdAtMs: 1,
};

const JOB: BoardJob = {
  id: 'KDSM-0-1-ZZGI',
  slot: 1,
  starter: false,
  tier: 1,
  commodityId: 't1-herb-bales',
  cargoKg: 60,
  requiredClass: 1,
  origin: { ident: 'KDSM', code: 'KDSM', name: 'Des Moines', latDeg: 41.5, lonDeg: -93.6 },
  destination: { ident: 'ZZGI', code: 'ZZGI', name: 'Somewhere', latDeg: 42, lonDeg: -93 },
  distanceNm: 55,
  payoutUsd: 640,
  xp: 30,
  payVariance: 1,
  validation: 'msfs',
};

const activeIn = (mode: 'normal' | 'challenging' | undefined): PublicActiveRun => ({
  job: JOB,
  acceptedAtMs: 0,
  forced: false,
  status: 'accepted',
  crashed: false,
  stopsEnRoute: 0,
  firstTakeoffAtMs: null,
  aircraft: { catalogId: 'cessna-152', ownedAircraftId: null, rentUsd: 130, condition: null },
  ...(mode ? { modeAtAccept: mode } : {}),
});

const missionIn = (mode: 'normal' | 'challenging' | undefined): MissionDetails =>
  missionDetailsOf(activeIn(mode), DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, { failuresEnabled: false, failureRisk: null, tutorial: false });

const runIn = (mode: 'normal' | 'challenging' | undefined): PublicRunState => ({
  active: activeIn(mode),
  status: 'accepted',
  liveDistanceNm: 55,
  lastDebrief: null,
  lastCrash: null,
  career: { cashUsd: 0, crashDebtUsd: 0, totalXp: 0, level: 1, title: 't', arcLabel: 'a', xpIntoLevel: 0, xpToNext: 60 },
  tutorial: null,
  mission: missionIn(mode),
  modifierStatus: null,
  modifierExplainer: null,
  divertCall: null,
  templateCall: null,
  templateChecklist: null,
  radarStatus: null,
});

describe('onboarding mode step', () => {
  it('lists both modes with their descriptions; Challenging is pre-selected and recommended [C]', () => {
    const html = renderToString(<Onboarding onCreate={undefined} onCreated={() => {}} initialStep="mode" initialDraft={{ factionId: FACTIONS[0].id }} />);
    expect(html).toContain(CAREER_MODE_TEXT.step.heading);
    expect(html).toContain(esc(CAREER_MODE_TEXT.step.intro));
    for (const mode of ['normal', 'challenging'] as const) {
      expect(html).toContain(CAREER_MODE_TEXT.names[mode]);
      expect(html).toContain(esc(CAREER_MODE_TEXT.descriptions[mode]));
    }
    expect(html).toMatch(/role="radio" aria-checked="true"[^>]*class="mode-card mode-challenging selected"/);
    expect(html).toMatch(/role="radio" aria-checked="false"[^>]*class="mode-card mode-normal"/);
    expect(html).toContain(CAREER_MODE_TEXT.recommended);
    // The steps list now has Mode between Faction and Pilot.
    expect(ONBOARDING_TEXT.steps.map((s) => s.id)).toEqual(['faction', 'mode', 'pilot', 'confirm']);
  });

  it('each mode card has its title and description as separate elements (live QA 2026-12-02: "NormalA crash…")', () => {
    const html = renderToString(<Onboarding onCreate={undefined} onCreated={() => {}} initialStep="mode" initialDraft={{ factionId: FACTIONS[0].id }} />);
    for (const mode of ['normal', 'challenging'] as const) {
      const card = html.match(new RegExp(`<button[^>]*class="mode-card mode-${mode}[^"]*"[^>]*>(.*?)</button>`))?.[1] ?? '';
      expect(card, mode).toContain(`<span class="mode-name">${CAREER_MODE_TEXT.names[mode]}</span>`);
      expect(card, mode).toContain(`<span class="mode-blurb">${esc(CAREER_MODE_TEXT.descriptions[mode])}</span>`);
    }
    // Keyboard focus: each card is a real, enabled button (no disabled, no tabindex="-1").
    expect(html.match(/<button[^>]*class="mode-card[^"]*"/g)).toHaveLength(2);
    expect(html).not.toMatch(/<button[^>]*(disabled|tabindex="-1")[^>]*class="mode-card/);
    expect(html).not.toMatch(/<button[^>]*class="mode-card[^"]*"[^>]*(disabled|tabindex="-1")/);
  });

  it('the confirm step shows the chosen mode', () => {
    const html = renderToString(
      <Onboarding
        onCreate={undefined}
        onCreated={() => {}}
        initialStep="confirm"
        initialDraft={{ factionId: FACTIONS[0].id, mode: 'normal', pilotName: 'Sam', callsign: 'GULL', portraitId: PORTRAITS[0].id }}
      />,
    );
    expect(html).toContain(ONBOARDING_TEXT.confirm.mode);
    expect(html).toContain(`<dd class="confirm-mode">${CAREER_MODE_TEXT.names.normal}</dd>`);
  });
});

describe('Settings → Career', () => {
  it('shows the current mode, a switch to the other and that it applies from the next job', () => {
    const html = renderToString(<CareerSettings identity={IDENTITY} activeRunMode={null} onSetMode={async () => ({ ok: false, reason: 'noCareer' })} onIdentity={() => {}} />);
    expect(html).toContain(CAREER_MODE_TEXT.settings.heading);
    expect(html).toContain(`career-mode-challenging">${CAREER_MODE_TEXT.names.challenging}`);
    expect(html).toContain(`>${CAREER_MODE_TEXT.settings.switchTo(CAREER_MODE_TEXT.names.normal)}</button>`);
    expect(html).not.toContain(`disabled="">${CAREER_MODE_TEXT.settings.switchTo(CAREER_MODE_TEXT.names.normal)}`);
    expect(html).toContain(esc(CAREER_MODE_TEXT.settings.appliesNext));
    expect(html).not.toContain('career-mode-active');
  });

  it('an active job accepted under the other mode says it keeps it; without the bridge the switch is disabled', () => {
    const html = renderToString(<CareerSettings identity={{ ...IDENTITY, mode: 'normal' }} activeRunMode="challenging" onSetMode={undefined} onIdentity={() => {}} />);
    expect(html).toContain(`>${CAREER_MODE_TEXT.settings.switchTo(CAREER_MODE_TEXT.names.challenging)}</button>`);
    expect(html).toContain('disabled=""');
    expect(html).toContain(esc(CAREER_MODE_TEXT.settings.activeRun(CAREER_MODE_TEXT.names.challenging)));
  });

  it('without a career it says so', () => {
    expect(renderToString(<CareerSettings identity={null} activeRunMode={null} onSetMode={undefined} onIdentity={() => {}} />)).toContain(CAREER_MODE_TEXT.settings.errors.noCareer);
  });

  it('the Career tab includes the section', () => {
    const html = renderToString(
      <App
        api={undefined}
        initialTab="career"
        initialInfo={{ version: '0', userDataPath: 'x', db: { ok: true, schemaVersion: 19, path: 'x' }, airportData: { ok: false, path: 'x', error: 'none' } }}
        initialIdentity={IDENTITY}
      />,
    );
    expect(html).toContain(`aria-label="${CAREER_MODE_TEXT.settings.label}"`);
  });
});

describe('mode chip and crash rule text', () => {
  it('Mission Details: the crash rule reads per mode, with the mode chip', () => {
    const normal = renderToString(<MissionDetailsPanel mission={missionIn('normal')} onClose={() => {}} />);
    const challenging = renderToString(<MissionDetailsPanel mission={missionIn('challenging')} onClose={() => {}} />);
    expect(normal).toContain(esc(MISSION_DETAILS_TEXT.requirement.crashRule('3 nm')));
    expect(normal).not.toContain(esc(MISSION_DETAILS_TEXT.requirement.crashRuleChallenging));
    expect(challenging).toContain(esc(MISSION_DETAILS_TEXT.requirement.crashRuleChallenging));
    expect(challenging).not.toContain(esc(MISSION_DETAILS_TEXT.requirement.crashRule('3 nm')));
    expect(normal).toContain(`mode-chip-normal`);
    expect(challenging).toContain(`>${CAREER_MODE_TEXT.chip.challenging}</span>`);
    const rule = { kind: 'crashRule', penaltyRadiusNm: 3 } as const;
    expect(requirementLine(rule, null, 'normal').text).not.toBe(requirementLine(rule, null, 'challenging').text);
    // Details without a mode (from before it) read as Normal.
    const { mode: _drop, ...legacy } = missionIn('challenging');
    expect(renderToString(<MissionDetailsPanel mission={legacy} onClose={() => {}} />)).toContain(esc(MISSION_DETAILS_TEXT.requirement.crashRule('3 nm')));
  });

  it('the run banner shows the run mode chip; a run without one shows Normal', () => {
    expect(renderToString(<RunBanner state={runIn('challenging')} />)).toContain(`>${CAREER_MODE_TEXT.chip.challenging}</span>`);
    expect(renderToString(<RunBanner state={runIn(undefined)} />)).toContain(`>${CAREER_MODE_TEXT.chip.normal}</span>`);
  });

  it('the crash report: Challenging failure text, and the empty-load note on a pickup', () => {
    const crash: CrashReport = {
      jobId: 'j',
      originCode: 'KDSM',
      destinationCode: 'ZZGI',
      cause: 'hardLanding',
      crashedAtMs: 1,
      distanceToDestinationNm: 50,
      jobFailed: true,
      mode: 'challenging',
      tier: 1,
      payoutUsd: 640,
      crashMultiplier: 1,
      penaltyUsd: 640,
      fromCashUsd: 640,
      debtAddedUsd: 0,
      rentalDamage: null,
      aircraftWear: null,
    };
    const html = renderToString(<CrashPanel crash={crash} />);
    expect(html).toContain(esc(RUN_TEXT.crash.failedTextChallenging));
    expect(html).not.toContain(esc(RUN_TEXT.crash.emptyLoadText));
    const empty = renderToString(<CrashPanel crash={{ ...crash, emptyLoad: true, penaltyUsd: 0, fromCashUsd: 0 }} />);
    expect(empty).toContain(esc(RUN_TEXT.crash.emptyLoadText));
    const normal = renderToString(<CrashPanel crash={{ ...crash, mode: 'normal', distanceToDestinationNm: 1 }} />);
    expect(normal).toContain(esc(RUN_TEXT.crash.failedText('3 nm')));
  });
});

describe('Journey and logbook', () => {
  it('the radar entry shows its "Challenging only" note when main sends one', () => {
    const entry = { id: 1, atMs: 1, kind: 'radarUnlocked', tag: 'Radar', level: 6, text: 'Radar.', approximate: false };
    expect(renderToString(<JourneyView entries={[{ ...entry, note: JOURNEY_TEXT.challengingOnly }]} />)).toContain(`>${JOURNEY_TEXT.challengingOnly}</span>`);
    expect(renderToString(<JourneyView entries={[entry]} />)).not.toContain(JOURNEY_TEXT.challengingOnly);
  });

  it('the logbook tags runs accepted in Challenging mode', () => {
    const row: LogbookRow = {
      id: 1,
      jobId: 'j',
      outcome: 'crashFailed',
      originCode: 'KDSM',
      destinationCode: 'ZZGI',
      tier: 1,
      distanceNm: 55,
      acceptedAtMs: 1,
      takeoffAtMs: 2,
      landingAtMs: null,
      stopAtMs: null,
      endedAtMs: 3,
      landingGrade: null,
      timeGrade: null,
      fuelGrade: null,
      vsFpm: null,
      xp: 0,
      payoutUsd: 0,
      debtRepaidUsd: 0,
      crashCause: 'hardLanding',
      crashPenaltyUsd: 640,
    };
    const tagged = renderToString(<LogbookView rows={[{ ...row, mode: 'challenging' }]} />);
    expect(tagged).toContain('logbook-mode');
    expect(tagged).toContain(LOGBOOK_TEXT.challengingTag);
    expect(renderToString(<LogbookView rows={[{ ...row, mode: 'normal' }, row]} />)).not.toContain(LOGBOOK_TEXT.challengingTag);
  });
});
