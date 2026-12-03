import { CUSTOM_AIRCRAFT_TEXT, defaultPreferences, FACTIONS, PORTRAITS, SETTINGS_TEXT, TELEMETRY_TEXT, WHATS_NEW, WHATS_NEW_TEXT } from '@smuggler/content';
import { INITIAL_SIM_STATUS, type AppInfo, type CareerIdentity, type TelemetrySample, type UpdateState, type UserPreferences } from '@smuggler/shared';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/src/App';
import { cargoLimitsIn } from '../../src/renderer/src/aircraft/CustomAircraftForm';
import { reportOf } from '../../src/renderer/src/error-reporting';
import { fmtKg, fmtKgWithLb, getDisplayWeightUnit, kgFrom, kgIn, setDisplayWeightUnit, sortKeyLabel } from '../../src/renderer/src/format';
import { effectiveVolume } from '../../src/renderer/src/settings/audio';
import { SettingsScreen, updateStatusText } from '../../src/renderer/src/settings/SettingsScreen';
import { WhatsNewModal, whatsNewEntries } from '../../src/renderer/src/settings/WhatsNewModal';
import { TelemetryReadout } from '../../src/renderer/src/TelemetryReadout';

// Render smoke tests (server-side rendering, no DOM) for the M8 Settings screen, What's New and the kg/lb UI edge.

const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/'/g, '&#x27;').replace(/"/g, '&quot;');

const PREFS: UserPreferences = defaultPreferences();
const INFO_OK: AppInfo = {
  version: '0.0.1',
  userDataPath: 'C:/synthetic',
  db: { ok: true, schemaVersion: 20, path: 'C:/synthetic/player.db' },
  airportData: { ok: true, path: 'C:/synthetic/airports.db', schemaVersion: 1, sourceDate: '2026-11-29', airportCount: 1, runwayCount: 1 },
};
const IDENTITY: CareerIdentity = {
  careerId: 'synthetic-career',
  factionId: FACTIONS[0].id,
  mode: 'normal',
  pilotName: 'P',
  callsign: 'CS',
  portraitId: PORTRAITS[0].id,
  createdAtMs: 1,
};
const UPDATE: UpdateState = { currentVersion: '0.0.1', disabledReason: 'dev', phase: 'idle', newVersion: null, percent: null, lastCheckedAtMs: null, error: null };

afterEach(() => setDisplayWeightUnit('kg'));

describe('Settings screen', () => {
  const render = (prefs: UserPreferences = PREFS, update: UpdateState | null = UPDATE) =>
    renderToString(
      <SettingsScreen
        prefs={prefs}
        onChange={undefined}
        onSaved={() => {}}
        update={update}
        onCheckUpdates={undefined}
        onUpdateState={() => {}}
        onOpenLogs={undefined}
        career={<p>career section</p>}
      />,
    );

  it('shows every section and the Career section it is given', () => {
    const html = render();
    for (const heading of [SETTINGS_TEXT.display.heading, SETTINGS_TEXT.audio.heading, SETTINGS_TEXT.units.heading, SETTINGS_TEXT.updates.heading, SETTINGS_TEXT.logs.heading]) {
      expect(html).toContain(`>${heading}</h2>`);
    }
    expect(html).toContain('career section');
    expect(html).toContain(SETTINGS_TEXT.logs.open);
  });

  it('offers the Display Scale from 80% to 150% in 10% steps, with the current one selected', () => {
    const html = render({ ...PREFS, displayScalePct: 120 });
    const options = [...html.matchAll(/<option value="(\d+)"/g)].map((m) => Number(m[1]));
    expect(options).toEqual([80, 90, 100, 110, 120, 130, 140, 150]);
    expect(html).toMatch(/<option value="120" selected="">120%<\/option>/);
  });

  it('shows the worn look, volume, mute and unit choices from the preferences', () => {
    const html = render({ ...PREFS, wornLook: false, masterVolumePct: 35, audioMuted: true, weightUnit: 'lb' });
    expect(html).toContain(SETTINGS_TEXT.audio.volumeValue(35));
    expect(html).toMatch(/name="weightUnit"[^>]*checked=""[^>]*value="lb"/);
    expect(html).not.toMatch(/name="weightUnit"[^>]*checked=""[^>]*value="kg"/);
    expect(html).toMatch(/name="audioMuted"[^>]*checked=""/);
    expect(html).not.toMatch(/name="wornLook"[^>]*checked=""/);
    expect(html).toContain(esc(SETTINGS_TEXT.units.names.lb));
  });

  it('MSFS section (deep dive §13): the tablet map mode radios, the chosen one checked, its hint and the note', () => {
    const html = render();
    expect(html).toContain(`>${SETTINGS_TEXT.msfs.heading}</h2>`);
    expect(html).toContain(`>${SETTINGS_TEXT.msfs.mapMode}</legend>`);
    const radios = [...html.matchAll(/name="efbMapMode"[^>]*value="(\w+)"/g)].map((m) => m[1]);
    expect(radios).toEqual(['simTerrain', 'plain', 'off']);
    expect(html).toMatch(/name="efbMapMode"[^>]*checked=""[^>]*value="simTerrain"/);
    for (const m of ['simTerrain', 'plain', 'off'] as const) expect(html).toContain(esc(SETTINGS_TEXT.msfs.names[m]));
    expect(html).toContain(esc(SETTINGS_TEXT.msfs.hints.simTerrain));
    expect(html).toContain(esc(SETTINGS_TEXT.msfs.note));
    const plain = render({ ...PREFS, efbMapMode: 'plain' });
    expect(plain).toMatch(/name="efbMapMode"[^>]*checked=""[^>]*value="plain"/);
    expect(plain).not.toMatch(/name="efbMapMode"[^>]*checked=""[^>]*value="simTerrain"/);
    expect(plain).toContain(esc(SETTINGS_TEXT.msfs.hints.plain));
    // Without the preload API the radios are disabled, like the other settings.
    expect(html).toMatch(/name="efbMapMode"[^>]*disabled=""/);
  });

  it('update status: why checks are off, or the phase', () => {
    expect(updateStatusText(UPDATE)).toBe(SETTINGS_TEXT.updates.disabled.dev);
    expect(updateStatusText({ ...UPDATE, disabledReason: 'notConfigured' })).toBe(SETTINGS_TEXT.updates.disabled.notConfigured);
    expect(updateStatusText({ ...UPDATE, disabledReason: 'optedOut' })).toBe(SETTINGS_TEXT.updates.disabled.optedOut);
    const on = { ...UPDATE, disabledReason: null };
    expect(updateStatusText({ ...on, phase: 'available', newVersion: '0.0.2' })).toBe(SETTINGS_TEXT.updates.phase.available('0.0.2'));
    expect(updateStatusText({ ...on, phase: 'downloading', percent: 40 })).toBe(SETTINGS_TEXT.updates.phase.downloading(40));
    expect(updateStatusText({ ...on, phase: 'downloaded', newVersion: '0.0.2' })).toBe(SETTINGS_TEXT.updates.phase.downloaded('0.0.2'));
    expect(updateStatusText({ ...on, phase: 'error', error: 'offline' })).toBe(SETTINGS_TEXT.updates.phase.error('offline'));
    // CHECK NOW is disabled while checks are off.
    expect(render()).toMatch(/<button type="button" class="settings-check-now" disabled=""/);
  });
});

describe('App shell with Settings (M8)', () => {
  it('has a SETTINGS button in the status bar; the Settings screen replaces the tab content', () => {
    const closed = renderToString(<App api={undefined} initialInfo={INFO_OK} initialIdentity={IDENTITY} />);
    expect(closed).toContain(`>${SETTINGS_TEXT.open}</button>`);
    expect(closed).not.toContain(`aria-label="${SETTINGS_TEXT.label}"`);
    const open = renderToString(<App api={undefined} initialInfo={INFO_OK} initialIdentity={IDENTITY} initialSettingsOpen initialPrefs={PREFS} initialUpdate={UPDATE} />);
    expect(open).toContain(`aria-label="${SETTINGS_TEXT.label}"`);
    // The Career section (mode switch) is the existing one, embedded.
    expect(open).toContain('class="career-settings"');
  });

  it('the worn look adds the overlay class to the shell; off removes it', () => {
    expect(renderToString(<App api={undefined} initialPrefs={{ ...PREFS, wornLook: true }} />)).toMatch(/class="shell worn"/);
    expect(renderToString(<App api={undefined} initialPrefs={{ ...PREFS, wornLook: false }} />)).toMatch(/class="shell"/);
  });

  it('App sets the display weight unit from the preferences', () => {
    renderToString(<App api={undefined} initialPrefs={{ ...PREFS, weightUnit: 'lb' }} />);
    expect(getDisplayWeightUnit()).toBe('lb');
  });

  it("shows What's New after onboarding only, and never over the onboarding", () => {
    const state = { currentVersion: '0.0.1', versions: ['0.0.1'] };
    const withCareer = renderToString(<App api={undefined} initialInfo={INFO_OK} initialIdentity={IDENTITY} initialWhatsNew={state} />);
    expect(withCareer).toContain(esc(WHATS_NEW_TEXT.heading));
    const onboarding = renderToString(<App api={undefined} initialInfo={INFO_OK} initialIdentity={null} initialWhatsNew={state} />);
    expect(onboarding).not.toContain(esc(WHATS_NEW_TEXT.heading));
    const nothing = renderToString(<App api={undefined} initialInfo={INFO_OK} initialIdentity={IDENTITY} initialWhatsNew={{ currentVersion: '0.0.1', versions: [] }} />);
    expect(nothing).not.toContain(esc(WHATS_NEW_TEXT.heading));
  });
});

describe("What's New modal", () => {
  it('lists the notes of the given versions, and nothing for unknown versions', () => {
    const first = WHATS_NEW[0];
    if (!first) throw new Error('no notes');
    const html = renderToString(<WhatsNewModal versions={[first.version]} onClose={() => {}} />);
    expect(html).toContain(esc(WHATS_NEW_TEXT.version(first.version, first.title)));
    for (const item of first.items) expect(html).toContain(esc(item));
    expect(html).toContain(WHATS_NEW_TEXT.close);
    expect(whatsNewEntries(['9.9.9'])).toEqual([]);
    expect(renderToString(<WhatsNewModal versions={['9.9.9']} onClose={() => {}} />)).toBe('');
  });
});

describe('kg / lb at the UI edge', () => {
  it('kg (default): "60 kg (132 lb)"; lb: "132 lb (60 kg)"', () => {
    expect(fmtKgWithLb(60)).toBe('60 kg (132 lb)');
    expect(fmtKg(12)).toBe('12 kg');
    setDisplayWeightUnit('lb');
    expect(fmtKgWithLb(60)).toBe('132 lb (60 kg)');
    expect(fmtKg(12)).toBe('26 lb');
    expect(sortKeyLabel('cargo')).toBe('LB');
    expect(sortKeyLabel('payout')).toBe('$');
  });

  it('conversions round to whole units; kg input stays as typed', () => {
    expect(kgIn(100, 'lb')).toBe(220);
    expect(kgFrom(220, 'lb')).toBe(100);
    expect(kgFrom(57.5, 'kg')).toBe(57.5);
    expect(Number.isNaN(kgFrom(Number.NaN, 'lb'))).toBe(true);
  });

  it('cargo field limits in lb round inwards, so any whole lb inside converts back inside the kg limits', () => {
    const lim = { minCargoKg: 50, maxCargoKg: 400 };
    expect(cargoLimitsIn(lim, 'kg')).toEqual({ lo: 50, hi: 400 });
    const lb = cargoLimitsIn(lim, 'lb');
    expect(lb).toEqual({ lo: 111, hi: 881 });
    expect(kgFrom(lb.lo, 'lb')).toBeGreaterThanOrEqual(50);
    expect(kgFrom(lb.hi, 'lb')).toBeLessThanOrEqual(400);
    expect(SETTINGS_TEXT.units.cargoField.kg).toBe(CUSTOM_AIRCRAFT_TEXT.cargo);
  });

  it('the live readout shows fuel in the display unit', () => {
    const sample: TelemetrySample = {
      receivedAtMs: 0,
      latDeg: 47.45,
      lonDeg: -122.31,
      altMslFt: 4500,
      altAglFt: 4067,
      headingTrueDeg: 90,
      groundSpeedKt: 142,
      verticalSpeedFpm: -600,
      gForce: 1.02,
      onGround: false,
      touchdownNormalVelocityFpm: 180,
      simRate: 1,
      fuelTotalKg: 100,
      windSpeedKt: 22,
      visibilityM: 4828,
      precip: 'rain',
      simZuluMs: 0,
      title: 'Generic Trainer',
      liveryName: null,
      atcModel: 'MODEL',
      paused: false,
      pauseEx1Flags: 0,
    };
    const connected = { ...INITIAL_SIM_STATUS, state: 'connected' as const };
    expect(renderToString(<TelemetryReadout status={connected} sample={sample} />)).toContain('100 kg');
    setDisplayWeightUnit('lb');
    expect(renderToString(<TelemetryReadout status={connected} sample={sample} />)).toContain('220 lb');
    expect(renderToString(<TelemetryReadout status={connected} sample={{ ...sample, fuelTotalKg: null }} />)).toContain(TELEMETRY_TEXT.noValue);
  });
});

describe('audio hook and error reports', () => {
  it('effective volume: the master volume, 0 when muted', () => {
    expect(effectiveVolume({ masterVolumePct: 80, audioMuted: false })).toBe(0.8);
    expect(effectiveVolume({ masterVolumePct: 80, audioMuted: true })).toBe(0);
    expect(effectiveVolume({ masterVolumePct: 0, audioMuted: false })).toBe(0);
    expect(effectiveVolume({ masterVolumePct: 100, audioMuted: false })).toBe(1);
  });

  it('turns errors and rejection reasons into reports', () => {
    const err = new TypeError('x is undefined');
    expect(reportOf('error', err, 'app.js:1:2')).toEqual({ kind: 'error', message: 'TypeError: x is undefined', stack: err.stack ?? null, source: 'app.js:1:2' });
    expect(reportOf('unhandledrejection', 'nope')).toEqual({ kind: 'unhandledrejection', message: 'nope', stack: null, source: null });
    expect(reportOf('unhandledrejection', { code: 5 }).message).toBe('{"code":5}');
    expect(reportOf('unhandledrejection', undefined).message).toBe('undefined');
  });
});
