import { ONLINE, REPORT_TEXT, SANDBOX_TEXT, ROUTES_TEXT, RUN_TEXT, TABLET_TEXT, FACTIONS } from '@smuggler/content';
import { fleetOrderOptions } from '@smuggler/engine';
import { TUTORIAL_JOB_ID, type BoardJob, type BoardState, type Debrief, type OnlineSettingsView, type RouteInfo, type RouteStandingsView } from '@smuggler/shared';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { NetworkApp, NetworkPanel } from '../../src/renderer/src/online/NetworkApp';
import { debriefMayShare, ShareRoute, ShareRoutePanel } from '../../src/renderer/src/online/ShareRoute';
import { MissionBoardView } from '../../src/renderer/src/missions/MissionsTab';
import { DebriefPanel } from '../../src/renderer/src/run/DebriefPanel';
import { TabletTab } from '../../src/renderer/src/tablet/TabletTab';

// Render smoke tests (server-side rendering, no DOM) for shared routes (M9 2c-i): the debrief's SHARE ROUTE and the Tablet's Network app.

const ON: OnlineSettingsView = { enabled: true, shareLocation: true, displayName: 'Night Owl', serverUrl: 'http://127.0.0.1:8787', lastError: null, serverMayHoldData: true, sandboxOffline: false };
const OFF: OnlineSettingsView = { ...ON, enabled: false };

const DEBRIEF: Debrief = {
  jobId: 'job-1',
  originCode: 'KDSM',
  destinationCode: 'KMKC',
  completedAtMs: 0,
  baseXp: 10,
  rows: [],
  totalXp: 10,
  cashUsd: 1000,
  debtRepaidUsd: 0,
  loanRepaidUsd: 0,
  toCashUsd: 1000,
  levelUp: null,
  aircraftWear: null,
};

const ROUTE: RouteInfo = { code: 'ABC234', originCode: 'KDSM', destinationCode: 'KMKC', distanceNm: 167, createdBy: 'Night Owl', createdAtMs: 0 };

describe('SHARE ROUTE on the debrief (render smoke test)', () => {
  it('only deliveries: not the tutorial, a trade sale, a special operation ([D] pending user) or an empty-handed pickup', () => {
    expect(debriefMayShare(DEBRIEF)).toBe(true);
    expect(debriefMayShare({ ...DEBRIEF, jobId: TUTORIAL_JOB_ID })).toBe(false);
    expect(debriefMayShare({ ...DEBRIEF, jobId: 'trade:o1:KMKC:5' })).toBe(false);
    expect(debriefMayShare({ ...DEBRIEF, template: { templateId: 't', name: 'Op', completed: false, failReason: null, stepsDone: 1, stepsTotal: 3 } })).toBe(false);
    expect(debriefMayShare({ ...DEBRIEF, template: { templateId: 't', name: 'Op', completed: true, failReason: null, stepsDone: 3, stepsTotal: 3 } })).toBe(false);
    expect(debriefMayShare({ ...DEBRIEF, pickup: { pickupCode: 'KAMW', loaded: false, missing: 'notLoaded', multiplier: 1 } })).toBe(false);
  });

  it('shows the button in the debrief while online is on, above CONTINUE', () => {
    const html = renderToString(<DebriefPanel debrief={DEBRIEF} share={<ShareRoute api={undefined} debrief={DEBRIEF} initialOnline={ON} />} />);
    expect(html).toContain(ROUTES_TEXT.share.button);
    expect(html.indexOf(ROUTES_TEXT.share.button)).toBeLessThan(html.indexOf(RUN_TEXT.debrief.continue));
  });

  it('a sandbox career: the offline line instead of the button', () => {
    const sandbox: OnlineSettingsView = { ...ON, sandboxOffline: true };
    const html = renderToString(<DebriefPanel debrief={DEBRIEF} share={<ShareRoute api={undefined} debrief={DEBRIEF} initialOnline={sandbox} />} />);
    expect(html).toContain(SANDBOX_TEXT.offline);
    expect(html).not.toContain(ROUTES_TEXT.share.button);
    expect(html).toContain(RUN_TEXT.debrief.continue);
  });

  it('nothing while online is off, before the settings load, or for the tutorial', () => {
    for (const [online, debrief] of [
      [OFF, DEBRIEF],
      [null, DEBRIEF],
      [ON, { ...DEBRIEF, jobId: TUTORIAL_JOB_ID }],
    ] as const) {
      const html = renderToString(<DebriefPanel debrief={debrief} share={<ShareRoute api={undefined} debrief={debrief} initialOnline={online} />} />);
      expect(html).not.toContain(ROUTES_TEXT.share.button);
      expect(html).toContain(RUN_TEXT.debrief.continue);
    }
  });

  it('the code after sharing (copied, or to copy by hand), the working state and a failure', () => {
    const copied = renderToString(<ShareRoutePanel ui={{ kind: 'shared', code: 'ABC234', copied: true }} onShare={() => {}} />);
    expect(copied).toContain('<code>ABC234</code>');
    expect(copied).toContain(ROUTES_TEXT.share.shared('ABC234'));
    const byHand = renderToString(<ShareRoutePanel ui={{ kind: 'shared', code: 'ABC234', copied: false }} onShare={() => {}} />);
    expect(byHand).toContain(ROUTES_TEXT.share.sharedNoClipboard('ABC234'));
    const working = renderToString(<ShareRoutePanel ui={{ kind: 'working' }} onShare={() => {}} />);
    expect(working).toContain(ROUTES_TEXT.share.working);
    expect(working).toMatch(/<button[^>]*disabled=""/);
    const failed = renderToString(<ShareRoutePanel ui={{ kind: 'failed', message: 'down' }} onShare={() => {}} />);
    expect(failed).toContain(ROUTES_TEXT.share.failed('down'));
  });
});

describe('the Tablet Network app (render smoke test)', () => {
  const t = ROUTES_TEXT.network;
  const view = (over: Partial<RouteStandingsView> = {}): RouteStandingsView => ({
    route: ROUTE,
    standings: [
      { rank: 1, playerId: 'p1', displayName: 'Ace', score: 950.4, airTimeSec: 3600, fuelUsedKg: 80, landingFpm: 95 },
      { rank: 2, playerId: 'p2', displayName: 'Night Owl', score: 900, airTimeSec: 3720, fuelUsedKg: 85, landingFpm: 140 },
    ],
    total: 5,
    me: { rank: 2, of: 5 },
    outsideRegions: false,
    ...over,
  });

  it('off: only the off line, no code field', () => {
    const html = renderToString(<NetworkPanel online={false} code="" lookup={null} myRoutes={null} />);
    expect(html).toContain(t.off);
    expect(html).not.toContain('name="routeCode"');
    // The wired app with online off asks main for nothing (api undefined here; the effect never runs in SSR either way).
    expect(renderToString(<NetworkApp api={undefined} initialOnline={OFF} />)).toContain(t.off);
  });

  it('a sandbox career: the offline line, no code field (main is asked for nothing)', () => {
    const panel = renderToString(<NetworkPanel online code="" lookup={null} myRoutes={null} sandboxOffline report={async () => ({ ok: true })} />);
    expect(panel).toContain(SANDBOX_TEXT.offline);
    // M9 3c: no REPORT for a sandbox career.
    expect(panel).not.toContain('report-button');
    expect(panel).not.toContain(t.off);
    expect(panel).not.toContain('name="routeCode"');
    const app = renderToString(<NetworkApp api={undefined} initialOnline={{ ...ON, sandboxOffline: true }} />);
    expect(app).toContain(SANDBOX_TEXT.offline);
    expect(app).not.toContain('name="routeCode"');
    // A normal career with online on: the code field, no offline line.
    expect(renderToString(<NetworkApp api={undefined} initialOnline={ON} />)).not.toContain(SANDBOX_TEXT.offline);
  });

  it('loading: the settings, a lookup and My Routes', () => {
    expect(renderToString(<NetworkPanel online={null} code="" lookup={null} myRoutes={null} />)).toContain(t.loading);
    const html = renderToString(<NetworkPanel online code="ABC234" onLookUp={() => {}} lookup="loading" myRoutes={null} />);
    expect(html).toContain('name="routeCode"');
    expect(html).toContain(t.loading);
    expect(html).toMatch(/<button type="submit"[^>]*disabled=""/);
  });

  it('ok: origin → destination, distance, standings, your place and the scoring line', () => {
    const html = renderToString(<NetworkPanel online code="ABC234" onLookUp={() => {}} lookup={{ status: 'ok', view: view() }} myRoutes={{ status: 'ok', routes: [ROUTE] }} />);
    expect(html).toContain(t.route('KDSM', 'KMKC'));
    expect(html).toContain('167 nm');
    expect(html).toContain(t.sharedBy('Night Owl'));
    expect(html).toContain(t.scoredOn);
    expect(html).toContain('>Ace<');
    expect(html).toContain('>950<');
    expect(html).toContain(t.you(2, 5));
    expect(t.you(2, 5)).toBe('Your place: 2 of 5');
    expect(html).toContain(t.myRoutesHeading);
    expect(html).toContain(`>${t.open}<`);
    expect(html).not.toContain(t.outsideRegions);
    // M9 3c: REPORT next to each standings name.
    expect(html).toContain(`aria-label="${REPORT_TEXT.heading('Ace')}"`);
  });

  it('outside the unlocked regions: a warning, the route still shows', () => {
    const html = renderToString(<NetworkPanel online code="ABC234" lookup={{ status: 'ok', view: view({ outsideRegions: true, me: null, standings: [] }) }} myRoutes={{ status: 'noKey' }} />);
    expect(html).toContain(t.outsideRegions);
    expect(html).toContain(t.route('KDSM', 'KMKC'));
    expect(html).toContain(t.noStandings);
    expect(html).not.toContain('Your place');
    expect(html).toContain(t.myRoutesNoKey);
  });

  it('errors: a bad code, not found, a server error, My Routes failing', () => {
    expect(renderToString(<NetworkPanel online code="x" lookup={{ status: 'badCode' }} myRoutes={null} />)).toContain(t.badCode(ONLINE.routes.codeLength));
    expect(renderToString(<NetworkPanel online code="ABC234" lookup={{ status: 'notFound' }} myRoutes={null} />)).toContain(t.notFound);
    expect(renderToString(<NetworkPanel online code="ABC234" lookup={{ status: 'error', message: 'down' }} myRoutes={null} />)).toContain(t.error('down'));
    expect(renderToString(<NetworkPanel online code="" lookup={null} myRoutes={{ status: 'error', message: 'nope' }} />)).toContain(t.myRoutesError('nope'));
    expect(renderToString(<NetworkPanel online code="" lookup={null} myRoutes={{ status: 'ok', routes: [] }} />)).toContain(t.myRoutesNone);
  });

  it('is the Network app of the Tablet', () => {
    const html = renderToString(<TabletTab api={undefined} factionId={FACTIONS[0].id} initialApp="network" />);
    expect(html).toContain(`>${TABLET_TEXT.apps.network}<`);
    expect(html).toContain(`aria-label="${t.appLabel}"`);
  });
});

describe('FLY THIS ROUTE (M9 2c-ii, render smoke test)', () => {
  const t = ROUTES_TEXT.network;
  const view: RouteStandingsView = { route: ROUTE, standings: [], total: 0, me: null, outsideRegions: false };

  it('the looked-up route offers FLY THIS ROUTE; the answer says where the job went', () => {
    const html = renderToString(<NetworkPanel online code="ABC234" lookup={{ status: 'ok', view }} myRoutes={null} onFly={() => {}} />);
    expect(html).toContain(`>${t.fly}</button>`);
    const done = renderToString(<NetworkPanel online code="ABC234" lookup={{ status: 'ok', view }} myRoutes={null} onFly={() => {}} imported={{ status: 'ok', code: 'ABC234', outsideRegions: false }} />);
    expect(done).toContain(t.imported('ABC234'));
    const busy = renderToString(<NetworkPanel online code="ABC234" lookup={{ status: 'ok', view }} myRoutes={null} onFly={() => {}} imported="loading" />);
    expect(busy).toContain(t.flying);
  });

  it('outside the regions: the route warning and the import warning, never a block', () => {
    const html = renderToString(
      <NetworkPanel
        online
        code="ABC234"
        lookup={{ status: 'ok', view: { ...view, outsideRegions: true } }}
        myRoutes={null}
        onFly={() => {}}
        imported={{ status: 'ok', code: 'ABC234', outsideRegions: true }}
      />,
    );
    expect(html).toContain(t.outsideRegions);
    expect(html).toContain(t.importedOutside('ABC234'));
    expect(html).not.toMatch(new RegExp(`<button[^>]*disabled=""[^>]*>${t.fly}<`));
  });

  it('a route that cannot be flown here says why', () => {
    for (const reason of ['unknownAirport', 'sameAirport', 'noSuitableClass', 'unavailable'] as const) {
      const html = renderToString(<NetworkPanel online code="ABC234" lookup={{ status: 'ok', view }} myRoutes={null} onFly={() => {}} imported={{ status: 'notFlyable', reason }} />);
      expect(html, reason).toContain(t.notFlyable[reason]);
    }
  });

  it('the pinned shared route on the Missions board: code, origin, warning, ACCEPT and DISMISS', () => {
    const job: BoardJob = {
      id: 'route:ABC234:KMKC:KDSM:5000',
      slot: 0,
      starter: false,
      tier: 1,
      commodityId: 't1-herb-bales',
      cargoKg: 60,
      requiredClass: 1,
      origin: { ident: 'KMKC', code: 'KMKC', name: 'Downtown', latDeg: 39.12, lonDeg: -94.59 },
      destination: { ident: 'KDSM', code: 'KDSM', name: 'Des Moines Intl', latDeg: 41.53, lonDeg: -93.66 },
      distanceNm: 167,
      payoutUsd: 2100,
      xp: 300,
      payVariance: 1,
      validation: 'notValidated',
      sharedRoute: { code: 'ABC234' },
    };
    const state: BoardState = {
      originSource: 'aircraft',
      validating: false,
      error: null,
      fleetOrders: { selected: 'any', options: fleetOrderOptions(1) },
      board: {
        fleetOrder: 'any',
        widenedToNm: null,
        shortBecause: null,
        origin: { ident: 'KDSM', code: 'KDSM', name: 'Des Moines Intl', latDeg: 41.53, lonDeg: -93.66 },
        level: 1,
        unlockedTiers: [1],
        refreshCounter: 0,
        band: { minNm: 15, maxNm: 100 },
        targetSize: 12,
        shortfallReason: 'noDestinations',
        jobs: [],
      },
      imported: { code: 'ABC234', job, outsideRegions: true },
    };
    const b = ROUTES_TEXT.board;
    const html = renderToString(<MissionBoardView state={state} onAccept={() => {}} onDismissImported={() => {}} />);
    expect(html).toContain(b.heading('ABC234'));
    expect(html).toContain(b.from('KMKC', 'Downtown'));
    expect(html).toContain(b.outsideRegions);
    expect(html).toContain(`>${RUN_TEXT.accept}</button>`);
    expect(html).toContain(`>${b.dismiss}</button>`);
    // Without one, nothing pinned.
    expect(renderToString(<MissionBoardView state={{ ...state, imported: null }} />)).not.toContain(b.heading('ABC234'));
    // [D] WRONG LOCATION on the pinned card: the note, never ACCEPT ANYWAY.
    const away = renderToString(<MissionBoardView state={state} onAccept={() => {}} onAcceptAnyway={() => {}} pending={{ jobId: job.id, distanceNm: 120 }} />);
    expect(away).toContain(RUN_TEXT.wrongLocation.heading);
    expect(away).toContain(b.noAnyway('KMKC'));
    expect(away).not.toContain(RUN_TEXT.wrongLocation.acceptAnyway);
    // Still shown while the board loads or has an error.
    expect(renderToString(<MissionBoardView state={{ ...state, board: null }} />)).toContain(b.heading('ABC234'));
    expect(renderToString(<MissionBoardView state={{ ...state, board: null, error: 'airports.db is not available' }} />)).toContain(b.heading('ABC234'));
  });
});

