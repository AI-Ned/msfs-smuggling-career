import { defaultPreferences, MISSION_DETAILS_TEXT, MISSIONS_TEXT, SANDBOX_TEXT } from '@smuggler/content';
import { DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, fleetOrderOptions, missionDetailsOf, NO_SANDBOX } from '@smuggler/engine';
import { SANDBOX_FLAG_KEYS, type BoardJob, type BoardState, type PublicActiveRun, type SandboxState, type UpdateState } from '@smuggler/shared';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MissionBoardView } from '../../src/renderer/src/missions/MissionsTab';
import { MissionDetailsPanel, requirementLine } from '../../src/renderer/src/run/MissionDetailsPanel';
import { SandboxSettingsPanel } from '../../src/renderer/src/settings/SandboxSettings';
import { SettingsScreen } from '../../src/renderer/src/settings/SettingsScreen';

// Render smoke tests (server-side rendering, no DOM) for Settings → Sandbox (M8 item 2) and
// Fly Any Class's RECOMMENDED on the job card and in Mission Details. All data SYNTHETIC.

const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/'/g, '&#x27;').replace(/"/g, '&quot;');

const OFF: SandboxState = { hasCareer: true, flags: { ...NO_SANDBOX }, used: false, grantUsd: 50_000 };
const UPDATE: UpdateState = { currentVersion: '0.0.1', disabledReason: 'dev', phase: 'idle', newVersion: null, percent: null, lastCheckedAtMs: null, error: null };
const set = async () => ({ ok: true as const, state: OFF });
const grant = async () => ({ ok: true as const, state: OFF });

const ORIGIN = { ident: 'ZZOR', code: 'ZZOR', name: 'Example Origin', latDeg: 35, lonDeg: -100 };
const DEST = { ident: 'ZZDS', code: 'ZZDS', name: 'Example Buyer', latDeg: 36.5, lonDeg: -100 };
const JOB: BoardJob = {
  id: 'ZZOR-1-1-ZZDS',
  slot: 1,
  starter: false,
  tier: 2,
  commodityId: 't1-herb-bales',
  cargoKg: 60,
  requiredClass: 2,
  origin: ORIGIN,
  destination: DEST,
  distanceNm: 90,
  payoutUsd: 640,
  xp: 300,
  payVariance: 1,
  validation: 'msfs',
  destinationLighting: 'lit',
};

function boardWith(jobs: BoardJob[]): BoardState {
  return {
    originSource: 'aircraft',
    validating: false,
    error: null,
    fleetOrders: { selected: 'any', options: fleetOrderOptions(1) },
    board: {
      fleetOrder: 'any',
      widenedToNm: null,
      shortBecause: null,
      origin: ORIGIN,
      level: 1,
      unlockedTiers: [1],
      refreshCounter: 1,
      band: { minNm: 15, maxNm: 100 },
      targetSize: jobs.length,
      shortfallReason: null,
      jobs,
    },
  };
}

describe('Settings → Sandbox section', () => {
  it('lists the five options (all off), the grant button with the [C] amount, and the not-used line', () => {
    const html = renderToString(<SandboxSettingsPanel state={OFF} onSet={set} onGrant={grant} onState={() => {}} />);
    expect(html).not.toMatch(/undefined|NaN/);
    expect(html).toContain(`<h2>${SANDBOX_TEXT.heading}</h2>`);
    for (const key of SANDBOX_FLAG_KEYS) {
      expect(html).toContain(esc(SANDBOX_TEXT.options[key].name));
      expect(html).toContain(`name="${key}"`);
    }
    expect(SANDBOX_FLAG_KEYS).toHaveLength(5);
    expect(html).not.toContain('checked=""');
    expect(html).toContain(SANDBOX_TEXT.grant.button('$50,000'));
    expect(html).toContain(esc(SANDBOX_TEXT.notUsed));
    // No confirmation until the button is pressed.
    expect(html).not.toContain('sandbox-grant-confirm');
  });

  it('the grant asks first: the confirmation names the amount and the permanent mark', () => {
    const html = renderToString(<SandboxSettingsPanel state={OFF} onSet={set} onGrant={grant} onState={() => {}} initialConfirm />);
    expect(html).toContain('sandbox-grant-confirm');
    expect(html).toContain(esc(SANDBOX_TEXT.grant.confirmPrompt('$50,000')));
    expect(html).toContain(`>${SANDBOX_TEXT.grant.confirm}<`);
    expect(html).toContain(`>${SANDBOX_TEXT.grant.cancel}<`);
  });

  it('a used career with Fly Any Class on: that box is ticked and the used line shows', () => {
    const on: SandboxState = { ...OFF, flags: { ...NO_SANDBOX, anyClass: true }, used: true };
    const html = renderToString(<SandboxSettingsPanel state={on} onSet={set} onGrant={grant} onState={() => {}} />);
    expect(html.match(/checked=""/g)).toHaveLength(1);
    expect(html).toMatch(/name="anyClass" checked=""/);
    expect(html).toContain(esc(SANDBOX_TEXT.used));
  });

  it('no career, or before the state loads: everything disabled, no confirmation', () => {
    const none = renderToString(<SandboxSettingsPanel state={{ ...OFF, hasCareer: false }} onSet={set} onGrant={grant} onState={() => {}} initialConfirm />);
    expect(none).toContain(esc(SANDBOX_TEXT.noCareer));
    expect(none).not.toContain('sandbox-grant-confirm');
    expect(none.match(/disabled=""/g)?.length).toBe(SANDBOX_FLAG_KEYS.length + 1);
    const loading = renderToString(<SandboxSettingsPanel state={null} onSet={undefined} onGrant={undefined} onState={() => {}} />);
    expect(loading).not.toMatch(/undefined|NaN/);
  });

  it('a refusal while a Crews load is active shows the content line (an alert)', () => {
    const html = renderToString(<SandboxSettingsPanel state={OFF} onSet={set} onGrant={grant} onState={() => {}} initialNote={{ text: SANDBOX_TEXT.crewLoad, isError: true }} />);
    expect(html).toContain(esc(SANDBOX_TEXT.crewLoad));
    expect(html).toContain('role="alert"');
  });

  it('the used and not-used lines say a sandbox career is offline', () => {
    expect(SANDBOX_TEXT.used).toMatch(/offline/);
    expect(SANDBOX_TEXT.used).toMatch(/live map/);
    expect(SANDBOX_TEXT.notUsed).toMatch(/offline/);
    expect(SANDBOX_TEXT.offline).toBe('This sandbox career is offline.');
  });

  it('is its own section of the Settings screen', () => {
    const html = renderToString(
      <SettingsScreen
        prefs={defaultPreferences()}
        onChange={undefined}
        onSaved={() => {}}
        update={UPDATE}
        onCheckUpdates={undefined}
        onUpdateState={() => {}}
        onOpenLogs={undefined}
        career={<p>career section</p>}
        sandbox={<SandboxSettingsPanel state={OFF} onSet={set} onGrant={grant} onState={() => {}} />}
      />,
    );
    expect(html).toContain(`<section class="settings-section settings-sandbox" aria-label="${SANDBOX_TEXT.label}">`);
    const without = renderToString(
      <SettingsScreen prefs={defaultPreferences()} onChange={undefined} onSaved={() => {}} update={UPDATE} onCheckUpdates={undefined} onUpdateState={() => {}} onOpenLogs={undefined} career={null} />,
    );
    expect(without).not.toContain('settings-sandbox');
  });
});

describe('Fly Any Class: RECOMMENDED', () => {
  it('on the job card class cell when on; not when off (or by default)', () => {
    const on = renderToString(<MissionBoardView state={boardWith([JOB])} anyClass />);
    expect(on).not.toMatch(/undefined|NaN/);
    expect(on).toContain(`<span class="badge recommended" title="${esc(SANDBOX_TEXT.recommendedTitle)}">${SANDBOX_TEXT.recommended}</span>`);
    expect(on).toContain(MISSIONS_TEXT.aircraftClass(2));
    for (const off of [renderToString(<MissionBoardView state={boardWith([JOB])} anyClass={false} />), renderToString(<MissionBoardView state={boardWith([JOB])} />)]) {
      expect(off).not.toContain('badge recommended');
      expect(off).not.toContain(`>${SANDBOX_TEXT.recommended}<`);
    }
  });

  it('in Mission Details: a recommendation line (a note when the aircraft is smaller); the normal line when off', () => {
    const active: PublicActiveRun = {
      job: JOB,
      acceptedAtMs: 0,
      forced: false,
      status: 'accepted',
      crashed: false,
      stopsEnRoute: 0,
      firstTakeoffAtMs: null,
      aircraft: { catalogId: 'cessna-152', ownedAircraftId: null, rentUsd: 130, condition: null },
    };
    const ctx = { failuresEnabled: false, failureRisk: null, tutorial: false };
    const on = missionDetailsOf({ ...active, anyClassAtAccept: true }, DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, ctx);
    const classRow = on.requirements.find((r) => r.kind === 'aircraftClass')!;
    expect(classRow).toMatchObject({ requiredClass: 2, met: false, recommended: true });
    const recommended = MISSION_DETAILS_TEXT.requirement.aircraftClassRecommended(MISSIONS_TEXT.aircraftClass(2));
    expect(requirementLine(classRow)).toEqual({ status: 'info', text: recommended });
    expect(requirementLine({ ...classRow, met: true })).toEqual({ status: 'met', text: recommended });
    expect(renderToString(<MissionDetailsPanel mission={on} />)).toContain(esc(recommended));

    const off = missionDetailsOf(active, DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, ctx);
    const offRow = off.requirements.find((r) => r.kind === 'aircraftClass')!;
    expect(offRow).not.toHaveProperty('recommended');
    expect(requirementLine(offRow).status).toBe('unmet');
    expect(renderToString(<MissionDetailsPanel mission={off} />)).not.toContain(esc(recommended));
  });
});
