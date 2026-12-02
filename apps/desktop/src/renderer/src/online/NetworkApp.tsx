import { ONLINE, ROUTES_TEXT, SANDBOX_TEXT } from '@smuggler/content';
import type { ImportRouteState, MyRoutesState, OnlineSettingsView, RouteInfo, RouteLookupState, RouteStandingsView, SmugglerApi } from '@smuggler/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { fmtDistanceNm, fmtFpm, fmtKg, fmtMinutes } from '../format';
import { ReportButton, type ReportFn } from './ReportButton';
import { useOnlineSettings } from './use-online-settings';

/** The lookup as the panel shows it: null before any, 'loading' while main asks. */
export type NetworkLookup = RouteLookupState | 'loading' | null;

/** FLY THIS ROUTE's answer as the panel shows it: null before any, 'loading' while main reads and pins the route. */
export type NetworkImport = ImportRouteState | 'loading' | null;

export interface NetworkPanelProps {
  /** Online is on; false shows only the "off" line (and nothing is asked of main); null while the settings load. */
  online: boolean | null;
  code: string;
  onCode?: ((code: string) => void) | undefined;
  onLookUp?: ((code: string) => void) | undefined;
  lookup: NetworkLookup;
  myRoutes: MyRoutesState | null;
  /** FLY THIS ROUTE on the looked-up route (only its code goes to main). */
  onFly?: ((code: string) => void) | undefined;
  imported?: NetworkImport;
  /** REPORT next to each standings name (M9 3c); absent: shown disabled. */
  report?: ReportFn | undefined;
  /** The career is a sandbox career (offline): its line instead of the online-off one. */
  sandboxOffline?: boolean;
}

/**
 * The Tablet's Network app (deep dive §11 "Network": shared route codes, My
 * Routes and standings; M9 2c-i): paste a code, see origin → destination, the
 * distance, the top of the standings and your place on the route,
 * scored on time, fuel and landing. A route outside your unlocked regions is
 * only a warning.
 */
export function NetworkPanel({ online, code, onCode, onLookUp, lookup, myRoutes, onFly, imported = null, report, sandboxOffline = false }: NetworkPanelProps) {
  const t = ROUTES_TEXT.network;
  if (online !== true || sandboxOffline) {
    return (
      <section className="tablet network-app" aria-label={t.appLabel}>
        <h2>{t.appLabel}</h2>
        {sandboxOffline ? (
          <p className="ranks-off">{SANDBOX_TEXT.offline}</p>
        ) : online === null ? (
          <p className="muted">{t.loading}</p>
        ) : (
          <p className="ranks-off">{t.off}</p>
        )}
      </section>
    );
  }
  return (
    <section className="tablet network-app" aria-label={t.appLabel}>
      <h2>{t.appLabel}</h2>
      <form
        className="network-lookup"
        onSubmit={(e) => {
          e.preventDefault();
          onLookUp?.(code);
        }}
      >
        <label>
          {t.codeLabel}
          <input
            type="text"
            name="routeCode"
            value={code}
            maxLength={ONLINE.routes.codeLength + 8}
            placeholder={t.codeHint(ONLINE.routes.codeLength)}
            spellCheck={false}
            autoComplete="off"
            onChange={(e) => onCode?.(e.target.value)}
          />
        </label>
        <button type="submit" className="accept" disabled={!onLookUp || lookup === 'loading' || code.trim() === ''}>
          {t.lookUp}
        </button>
      </form>
      <LookupResult lookup={lookup} onFly={onFly} imported={imported} report={report} />
      <MyRoutes state={myRoutes} onOpen={onLookUp} />
    </section>
  );
}

function LookupResult({
  lookup,
  onFly,
  imported,
  report,
}: {
  lookup: NetworkLookup;
  onFly: ((code: string) => void) | undefined;
  imported: NetworkImport;
  report: ReportFn | undefined;
}) {
  const t = ROUTES_TEXT.network;
  if (lookup === 'loading') return <p className="muted">{t.loading}</p>;
  if (lookup === null || lookup.status === 'off') return null;
  switch (lookup.status) {
    case 'badCode':
      return (
        <p className="missions-warn" role="alert">
          {t.badCode(ONLINE.routes.codeLength)}
        </p>
      );
    case 'notFound':
      return (
        <p className="missions-warn" role="alert">
          {t.notFound}
        </p>
      );
    case 'error':
      return (
        <p className="missions-warn" role="alert">
          {t.error(lookup.message)}
        </p>
      );
    case 'ok':
      return <RouteView view={lookup.view} onFly={onFly} imported={imported} report={report} />;
  }
}

/** FLY THIS ROUTE's answer: where the job went, the warning, or why it can't be flown here. */
function ImportLine({ imported }: { imported: NetworkImport }) {
  const t = ROUTES_TEXT.network;
  if (imported === null || imported === 'loading' || imported.status === 'off') return null;
  switch (imported.status) {
    case 'ok':
      return (
        <p className={imported.outsideRegions ? 'missions-warn network-imported' : 'network-imported'} role="status">
          {imported.outsideRegions ? t.importedOutside(imported.code) : t.imported(imported.code)}
        </p>
      );
    case 'notFlyable':
      return (
        <p className="missions-warn" role="alert">
          {t.notFlyable[imported.reason]}
        </p>
      );
    case 'badCode':
      return (
        <p className="missions-warn" role="alert">
          {t.badCode(ONLINE.routes.codeLength)}
        </p>
      );
    case 'notFound':
      return (
        <p className="missions-warn" role="alert">
          {t.notFound}
        </p>
      );
    case 'error':
      return (
        <p className="missions-warn" role="alert">
          {t.importError(imported.message)}
        </p>
      );
  }
}

function RouteView({
  view,
  onFly,
  imported,
  report,
}: {
  view: RouteStandingsView;
  onFly: ((code: string) => void) | undefined;
  imported: NetworkImport;
  report: ReportFn | undefined;
}) {
  const t = ROUTES_TEXT.network;
  const c = t.columns;
  const r = view.route;
  return (
    <div className="network-route">
      <h3>
        {t.route(r.originCode, r.destinationCode)} <code>{r.code}</code>
      </h3>
      <p className="muted">
        {t.distance(fmtDistanceNm(r.distanceNm))} · {r.createdBy === null ? t.sharedByRemoved : t.sharedBy(r.createdBy)}
      </p>
      {view.outsideRegions && (
        <p className="missions-warn network-outside" role="status">
          {t.outsideRegions}
        </p>
      )}
      <div className="job-actions">
        <button type="button" className="accept" disabled={!onFly || imported === 'loading'} onClick={() => onFly?.(r.code)}>
          {imported === 'loading' ? t.flying : t.fly}
        </button>
      </div>
      <ImportLine imported={imported} />
      <h4>{t.standingsHeading}</h4>
      <p className="muted">{t.scoredOn}</p>
      {view.standings.length === 0 ? (
        <p className="muted">{t.noStandings}</p>
      ) : (
        <table className="ranks-table" aria-label={t.standingsHeading}>
          <thead>
            <tr>
              <th scope="col">{c.rank}</th>
              <th scope="col">{c.name}</th>
              <th scope="col">{c.score}</th>
              <th scope="col">{c.time}</th>
              <th scope="col">{c.fuel}</th>
              <th scope="col">{c.landing}</th>
            </tr>
          </thead>
          <tbody>
            {view.standings.map((s) => (
              <tr key={s.playerId}>
                <td>{s.rank}</td>
                <td>
                  {s.displayName} <ReportButton targetType="player" targetId={s.playerId} name={s.displayName} report={report} />
                </td>
                <td>{Math.round(s.score).toLocaleString('en-US')}</td>
                <td>{fmtMinutes(s.airTimeSec)}</td>
                <td>{fmtKg(s.fuelUsedKg)}</td>
                <td>{fmtFpm(s.landingFpm)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {view.me && <p className="ranks-me">{t.you(view.me.rank, view.me.of)}</p>}
    </div>
  );
}

function MyRoutes({ state, onOpen }: { state: MyRoutesState | null; onOpen?: ((code: string) => void) | undefined }) {
  const t = ROUTES_TEXT.network;
  return (
    <div className="network-my-routes">
      <h3>{t.myRoutesHeading}</h3>
      {state === null ? (
        <p className="muted">{t.loading}</p>
      ) : state.status === 'off' ? null : state.status === 'noKey' ? (
        <p className="muted">{t.myRoutesNoKey}</p>
      ) : state.status === 'error' ? (
        <p className="missions-warn" role="alert">
          {t.myRoutesError(state.message)}
        </p>
      ) : state.routes.length === 0 ? (
        <p className="muted">{t.myRoutesNone}</p>
      ) : (
        <ul className="network-route-list">
          {state.routes.map((r: RouteInfo) => (
            <li key={r.code}>
              <span>
                {t.route(r.originCode, r.destinationCode)} · {fmtDistanceNm(r.distanceNm)} · <code>{r.code}</code>
              </span>
              <button type="button" className="sort-key" disabled={!onOpen} onClick={() => onOpen?.(r.code)}>
                {t.open}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export interface NetworkAppProps {
  api: Pick<SmugglerApi, 'lookupRoute' | 'getMyRoutes' | 'getOnlineSettings' | 'onOnlineUpdated' | 'importRoute' | 'reportMp'> | undefined;
  /** Seeds (render tests). */
  initialOnline?: OnlineSettingsView | null;
  initialLookup?: NetworkLookup;
  initialMyRoutes?: MyRoutesState | null;
  initialImport?: NetworkImport;
}

/**
 * The panel wired to the preload bridge. While online is off it asks main for
 * nothing. When on: My Routes loads on open (main sends nothing without a key
 * for this server), and LOOK UP / OPEN ask for one code's standings.
 */
export function NetworkApp({ api, initialOnline = null, initialLookup = null, initialMyRoutes = null, initialImport = null }: NetworkAppProps) {
  const [online] = useOnlineSettings(api, initialOnline);
  // A sandbox career is offline: nothing is asked of main, and the panel says so.
  const sandboxOffline = online?.sandboxOffline === true;
  const enabled = online === null ? null : online.enabled && !sandboxOffline;
  const [code, setCode] = useState('');
  const [lookup, setLookup] = useState<NetworkLookup>(initialLookup);
  const [myRoutes, setMyRoutes] = useState<MyRoutesState | null>(initialMyRoutes);
  useEffect(() => {
    if (!api || enabled !== true) return;
    let cancelled = false;
    api.getMyRoutes().then(
      (s) => !cancelled && setMyRoutes(s),
      (err: unknown) => !cancelled && setMyRoutes({ status: 'error', message: String(err) }),
    );
    return () => {
      cancelled = true;
    };
  }, [api, enabled]);
  const [imported, setImported] = useState<NetworkImport>(initialImport);
  // Only the latest lookup's reply is shown (an older, slower one is dropped); so is FLY THIS ROUTE's for an old lookup.
  const lookupSeq = useRef(0);
  const lookUp = useCallback(
    (raw: string) => {
      if (!api) return;
      const seq = ++lookupSeq.current;
      const show = (s: RouteLookupState): void => {
        if (seq === lookupSeq.current) setLookup(s);
      };
      setCode(raw);
      setLookup('loading');
      setImported(null);
      api.lookupRoute(raw).then(show, (err: unknown) => show({ status: 'error', message: String(err) }));
    },
    [api],
  );
  const fly = useCallback(
    (routeCode: string) => {
      if (!api) return;
      const seq = lookupSeq.current;
      setImported('loading');
      api.importRoute(routeCode).then(
        (s) => seq === lookupSeq.current && setImported(s),
        (err: unknown) => seq === lookupSeq.current && setImported({ status: 'error', message: String(err) }),
      );
    },
    [api],
  );
  return (
    <NetworkPanel
      online={enabled}
      code={code}
      onCode={setCode}
      onLookUp={api ? lookUp : undefined}
      lookup={lookup}
      myRoutes={myRoutes}
      onFly={api ? fly : undefined}
      imported={imported}
      report={api ? (r) => api.reportMp(r) : undefined}
      sandboxOffline={sandboxOffline}
    />
  );
}
