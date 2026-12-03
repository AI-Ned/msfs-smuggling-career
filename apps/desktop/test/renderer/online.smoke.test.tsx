import { defaultPreferences, FACTIONS, ONLINE_TEXT, RANKS_TEXT, REPORT_TEXT, SANDBOX_TEXT, TABLET_TEXT } from '@smuggler/content';
import { DEFAULT_ONLINE_SERVER_URL, LOCAL_DEV_SERVER_URL, type OnlineSettingsView, type RanksState, type SmugglerApi, type UpdateState } from '@smuggler/shared';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CareerTab } from '../../src/renderer/src/career/CareerTab';
import { OnlineSettingsPanel, removeMeMessage } from '../../src/renderer/src/online/OnlineSettings';
import { RanksApp, RanksPanel, topPercent } from '../../src/renderer/src/online/RanksApp';
import { SettingsScreen } from '../../src/renderer/src/settings/SettingsScreen';
import { TabletTab } from '../../src/renderer/src/tablet/TabletTab';

// Render smoke tests (server-side rendering, no DOM) for Settings → Online (M9 phase 1, 2a "remove me") and the Tablet's Ranks app (2a).

const OFF: OnlineSettingsView = { enabled: false, shareLocation: true, displayName: '', serverUrl: DEFAULT_ONLINE_SERVER_URL, lastError: null, serverMayHoldData: false, sandboxOffline: false };
const UPDATE: UpdateState = { currentVersion: '0.0.1', disabledReason: 'dev', phase: 'idle', newVersion: null, percent: null, lastCheckedAtMs: null, error: null };

describe('Online settings (render smoke test)', () => {
  it('shows an unchecked opt-in, the offline status and the server URL by default', () => {
    const html = renderToString(<OnlineSettingsPanel view={OFF} onSave={async () => ({ ok: true, settings: OFF })} onView={() => {}} />);
    expect(html).toContain(`>${ONLINE_TEXT.heading}</h2>`);
    expect(html).toContain(ONLINE_TEXT.enabledLabel);
    expect(html).toContain(ONLINE_TEXT.status.off);
    expect(html).toContain('value="https://smuggler-online.pycrawl.workers.dev"');
    // The opt-in is unchecked; the sharing toggle is disabled until online is on.
    expect(html).toMatch(/<input type="checkbox" name="onlineEnabled"\/>/);
    expect(html).toMatch(/<input type="checkbox" name="onlineShareLocation" disabled=""[^>]*\/>/);
  });

  it('the local dev URL hint shows in dev builds only (installed builds never show it)', () => {
    const devHint = ONLINE_TEXT.serverUrlDevHint(LOCAL_DEV_SERVER_URL).replace(/"/g, '&quot;');
    const installed = renderToString(<OnlineSettingsPanel view={OFF} onSave={undefined} onView={() => {}} showDevHint={false} />);
    expect(installed).not.toContain(devHint);
    expect(installed).not.toContain('online-server-dev');
    expect(renderToString(<OnlineSettingsPanel view={OFF} onSave={undefined} onView={() => {}} showDevHint />)).toContain(devHint);
    // The default follows the build: Vitest runs as a dev build (import.meta.env.DEV true).
    expect(import.meta.env.DEV).toBe(true);
    expect(renderToString(<OnlineSettingsPanel view={OFF} onSave={undefined} onView={() => {}} />)).toContain(devHint);
  });

  it('shows the default server; RESET TO DEFAULT only when another server is set', () => {
    const html = renderToString(<OnlineSettingsPanel view={OFF} onSave={async () => ({ ok: true, settings: OFF })} onView={() => {}} />);
    expect(html).toContain(ONLINE_TEXT.serverUrlDefault(DEFAULT_ONLINE_SERVER_URL));
    expect(html).toMatch(/<button type="button" class="online-server-reset" disabled="">RESET TO DEFAULT<\/button>/);
    const local: OnlineSettingsView = { ...OFF, serverUrl: LOCAL_DEV_SERVER_URL };
    const custom = renderToString(<OnlineSettingsPanel view={local} onSave={async () => ({ ok: true, settings: local })} onView={() => {}} />);
    expect(custom).toContain('value="http://127.0.0.1:8787"');
    expect(custom).toMatch(/<button type="button" class="online-server-reset">RESET TO DEFAULT<\/button>/);
  });

  it('when on, shows the online status and the last server error', () => {
    const on: OnlineSettingsView = { ...OFF, enabled: true, displayName: 'Night Owl', lastError: 'live map: network (ECONNREFUSED)' };
    const html = renderToString(<OnlineSettingsPanel view={on} onSave={undefined} onView={() => {}} />);
    expect(html).toContain(ONLINE_TEXT.status.on);
    expect(html).toContain('Night Owl');
    expect(html).toContain('ECONNREFUSED');
  });

  it('a sandbox career: the plain offline line (and not for a normal career)', () => {
    const sandbox: OnlineSettingsView = { ...OFF, enabled: true, displayName: 'Night Owl', sandboxOffline: true };
    expect(renderToString(<OnlineSettingsPanel view={sandbox} onSave={undefined} onView={() => {}} />)).toContain(SANDBOX_TEXT.offline);
    expect(renderToString(<OnlineSettingsPanel view={{ ...sandbox, sandboxOffline: false }} onSave={undefined} onView={() => {}} />)).not.toContain(SANDBOX_TEXT.offline);
  });

  it('renders before the settings load', () => {
    const html = renderToString(<OnlineSettingsPanel view={null} onSave={undefined} onView={() => {}} />);
    expect(html).toContain(ONLINE_TEXT.status.off);
  });

  it('is its own Online section of the Settings screen, and no longer on the Career tab', () => {
    const settings = renderToString(
      <SettingsScreen
        prefs={defaultPreferences()}
        onChange={undefined}
        onSaved={() => {}}
        update={UPDATE}
        onCheckUpdates={undefined}
        onUpdateState={() => {}}
        onOpenLogs={undefined}
        career={<p>career section</p>}
        online={<OnlineSettingsPanel view={OFF} onSave={undefined} onView={() => {}} />}
      />,
    );
    expect(settings).toContain(`<section class="settings-section settings-online" aria-label="${ONLINE_TEXT.heading}">`);
    expect(settings).toContain(ONLINE_TEXT.enabledLabel);
    const career = renderToString(<CareerTab api={undefined} />);
    expect(career).not.toContain(ONLINE_TEXT.heading);
  });
});

describe('Remove me from online services (render smoke test)', () => {
  const ON: OnlineSettingsView = { ...OFF, enabled: true, displayName: 'Night Owl' };
  const rm = ONLINE_TEXT.removeMe;

  it('while off, with a key stored for this server: the button is live (deletion only) and says so', () => {
    const offWithData: OnlineSettingsView = { ...OFF, serverMayHoldData: true };
    const remove = async () => ({ ok: true as const, removed: true, settings: OFF });
    const html = renderToString(<OnlineSettingsPanel view={offWithData} onSave={undefined} onView={() => {}} onRemoveMe={remove} />);
    expect(html).toContain(`<button type="button" class="cancel">${rm.button}</button>`);
    expect(html).toContain(rm.offHint);
    const open = renderToString(<OnlineSettingsPanel view={offWithData} onSave={undefined} onView={() => {}} onRemoveMe={remove} initialConfirm />);
    expect(open).toContain(rm.confirmPrompt);
  });

  it('while off with nothing held: the button is disabled and says nothing is sent', () => {
    const html = renderToString(
      <OnlineSettingsPanel view={OFF} onSave={undefined} onView={() => {}} onRemoveMe={async () => ({ ok: false, reason: 'off', message: '', settings: OFF })} />,
    );
    expect(html).toContain(`<button type="button" class="cancel" disabled="">${rm.button}</button>`);
    expect(html).toContain(rm.needsOn);
  });

  it('while on: the button is live, and the confirm step asks first', () => {
    const remove = async () => ({ ok: true as const, removed: true, settings: OFF });
    const closed = renderToString(<OnlineSettingsPanel view={ON} onSave={undefined} onView={() => {}} onRemoveMe={remove} />);
    expect(closed).toContain(`<button type="button" class="cancel">${rm.button}</button>`);
    expect(closed).toContain(rm.hint);
    expect(closed).not.toContain(rm.confirmPrompt);
    const open = renderToString(<OnlineSettingsPanel view={ON} onSave={undefined} onView={() => {}} onRemoveMe={remove} initialConfirm />);
    expect(open).toContain(rm.confirmPrompt);
    expect(open).toContain(`>${rm.confirm}</button>`);
    expect(open).toContain(`>${rm.cancel}</button>`);
  });

  it('shows the result, or the error as an alert', () => {
    expect(removeMeMessage({ ok: true, removed: true, settings: OFF })).toEqual({ text: rm.removed, isError: false });
    expect(removeMeMessage({ ok: true, removed: false, settings: OFF })).toEqual({ text: rm.nothingHeld, isError: false });
    expect(removeMeMessage({ ok: false, reason: 'off', message: '', settings: OFF })).toEqual({ text: rm.needsOn, isError: true });
    const failed = removeMeMessage({ ok: false, reason: 'failed', message: 'ECONNREFUSED', settings: ON });
    expect(failed).toEqual({ text: rm.failed('ECONNREFUSED'), isError: true });
    const done = renderToString(
      <OnlineSettingsPanel view={OFF} onSave={undefined} onView={() => {}} initialRemoveNote={removeMeMessage({ ok: true, removed: true, settings: OFF })} />,
    );
    expect(done).toContain(`role="status">${rm.removed}</p>`);
    const err = renderToString(<OnlineSettingsPanel view={ON} onSave={undefined} onView={() => {}} initialRemoveNote={failed} />);
    expect(err).toContain('role="alert"');
    expect(err).toContain('ECONNREFUSED');
  });
});

describe('Tablet Ranks (render smoke test)', () => {
  const faction = FACTIONS[0];
  const DATA: RanksState = {
    status: 'ok',
    fetchedAtMs: 1,
    boards: [
      {
        board: 'moneyEarned',
        entries: [
          { rank: 1, playerId: 'p1', displayName: 'Top Dog', level: 12, factionId: faction.id, value: 12_345_678 },
          { rank: 2, playerId: 'p2', displayName: 'Night Owl', level: 9, factionId: null, value: 500_000 },
        ],
        total: 2,
        me: { rank: 2, value: 500_000, total: 2 },
      },
      { board: 'contrabandMoved', entries: [], total: 0, me: null },
      {
        board: 'distanceFlown',
        entries: [{ rank: 1, playerId: 'p1', displayName: 'Top Dog', level: 12, factionId: 'not-a-faction', value: 4_321 }],
        total: 1,
        me: null,
      },
    ],
  };

  it('a sandbox career: the offline line instead of the online-off one, no boards', () => {
    const html = renderToString(<RanksPanel state={{ status: 'off' }} sandboxOffline report={async () => ({ ok: true })} />);
    expect(html).toContain(SANDBOX_TEXT.offline);
    // M9 3c: no REPORT for a sandbox career (nothing to report on, nothing sent).
    expect(html).not.toContain('report-button');
    expect(html).not.toContain(RANKS_TEXT.off);
    expect(html).not.toContain('<table');
  });

  it('Online off: says so and shows no boards', () => {
    const html = renderToString(<RanksPanel state={{ status: 'off' }} />);
    expect(html).toContain(RANKS_TEXT.off);
    expect(html).toContain('Online is off. Turn it on in Settings');
    expect(html).not.toContain('<table');
    expect(html).not.toContain(RANKS_TEXT.refresh);
  });

  it('with data: each board by callsign, our faction display name, level and value, plus my placement', () => {
    const html = renderToString(<RanksPanel state={DATA} onRefresh={() => {}} />);
    for (const id of ['moneyEarned', 'contrabandMoved', 'distanceFlown'] as const) expect(html).toContain(`>${RANKS_TEXT.boards[id]}</h3>`);
    expect(html).toContain('>Top Dog<');
    expect(html).toContain(`>${faction.name}<`);
    expect(html).not.toContain(`>${faction.id}<`);
    expect(html).not.toContain('not-a-faction');
    expect(html).toContain(`>${RANKS_TEXT.level(12)}<`);
    expect(html).toContain('$123,456.78');
    expect(html).toContain('4,321 nm');
    // "Percentile-style placement" (deep dive §11): #2 of 2 is the top 100%.
    expect(html).toContain(RANKS_TEXT.you(2, 2, 100, '$5,000'));
    expect(html).toContain('You: #2 of 2 (top 100%) · $5,000');
    expect(html).toContain(RANKS_TEXT.empty);
    expect(html).toContain(RANKS_TEXT.notRanked);
    expect(html).toContain(`>${RANKS_TEXT.refresh}</button>`);
    // M9 3c: REPORT next to each leaderboard name (disabled without the bridge).
    expect(html).toMatch(new RegExp(`<button[^>]*disabled[^>]*aria-label="${REPORT_TEXT.heading('Top Dog')}"`));
    const wired = renderToString(<RanksPanel state={DATA} onRefresh={() => {}} report={async () => ({ ok: true })} />);
    expect(wired).toMatch(new RegExp(`<button(?![^>]*disabled)[^>]*aria-label="${REPORT_TEXT.heading('Top Dog')}"`));
  });

  it('top X% is ceil(100 x rank / total), at least 1 and at most 100', () => {
    expect(topPercent(1, 200)).toBe(1);
    expect(topPercent(1, 1000)).toBe(1);
    expect(topPercent(3, 200)).toBe(2);
    expect(topPercent(1, 2)).toBe(50);
    expect(topPercent(200, 200)).toBe(100);
    expect(topPercent(1, 0)).toBe(100);
  });

  it('a failed load shows the reason; before the first load it says loading', () => {
    expect(renderToString(<RanksPanel state={{ status: 'error', message: 'down' }} />)).toContain(RANKS_TEXT.error('down'));
    expect(renderToString(<RanksPanel state={null} />)).toContain(RANKS_TEXT.loading);
  });

  it('is a Tablet app; rendering asks main for nothing (no effects in SSR) and works without the bridge', () => {
    const html = renderToString(<TabletTab api={undefined} factionId={faction.id} initialApp="ranks" />);
    expect(html).toContain(`aria-label="${RANKS_TEXT.appLabel}"`);
    expect(html).toContain(`>${TABLET_TEXT.apps.ranks}<`);
    let calls = 0;
    // Only the two methods RanksApp uses; the rest of the bridge is never touched here.
    const api = {
      getOnlineRanks: async (): Promise<RanksState> => {
        calls++;
        return { status: 'off' };
      },
      onOnlineUpdated: () => () => {},
    } as unknown as SmugglerApi;
    expect(renderToString(<RanksApp api={api} initial={{ status: 'off' }} />)).toContain(RANKS_TEXT.off);
    expect(calls).toBe(0);
  });
});
