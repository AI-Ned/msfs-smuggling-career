import { factionById, RANKS_TEXT, SANDBOX_TEXT } from '@smuggler/content';
import type { LeaderboardId, RanksBoardView, RanksState, SmugglerApi } from '@smuggler/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { fmtDistanceNm, fmtKg, fmtUsdCents } from '../format';
import { ReportButton, type ReportFn } from './ReportButton';
import { useOnlineSettings } from './use-online-settings';

/** A board value in its unit: moneyEarned is US cents, contrabandMoved kg, distanceFlown nm. */
export function fmtBoardValue(board: LeaderboardId, value: number): string {
  switch (board) {
    case 'moneyEarned':
      return fmtUsdCents(value / 100);
    case 'contrabandMoved':
      return fmtKg(value);
    case 'distanceFlown':
      return fmtDistanceNm(value);
  }
}

/** The player's placement as a percentile [D]: rank 1 of 200 is the top 1%, 200 of 200 the top 100%. */
export function topPercent(rank: number, total: number): number {
  return total > 0 ? Math.min(100, Math.max(1, Math.ceil((100 * rank) / total))) : 100;
}

/** Our faction's display name for a submitted id; unknown ids (or none) show the placeholder. */
function factionLabel(id: string | null): string {
  return (id ? factionById(id)?.name : undefined) ?? RANKS_TEXT.noFaction;
}

export interface RanksPanelProps {
  /** null while the first load is under way. */
  state: RanksState | null;
  onRefresh?: (() => void) | undefined;
  /** REPORT next to each name (M9 3c); absent: the button is shown disabled. */
  report?: ReportFn | undefined;
  /** The career is a sandbox career (offline): its line instead of the online-off one. */
  sandboxOffline?: boolean;
}

/**
 * The Tablet's Ranks app (deep dive §11 "Ranks" [C]; M9 2a): the top of each
 * board by callsign, level and faction, and the player's own placement. While
 * online is off it only says so (main sent nothing).
 */
export function RanksPanel({ state, onRefresh, report, sandboxOffline = false }: RanksPanelProps) {
  const t = RANKS_TEXT;
  return (
    <section className="tablet ranks-app" aria-label={t.appLabel}>
      <h2>{t.appLabel}</h2>
      {state === null ? (
        <p className="muted">{t.loading}</p>
      ) : state.status === 'off' ? (
        <p className="ranks-off">{sandboxOffline ? SANDBOX_TEXT.offline : t.off}</p>
      ) : (
        <>
          {state.status === 'error' ? (
            <p className="missions-warn" role="alert">
              {t.error(state.message)}
            </p>
          ) : (
            state.boards.map((b) => <RanksBoard key={b.board} view={b} report={report} />)
          )}
          <div className="job-actions">
            <button type="button" className="accept" disabled={!onRefresh} onClick={() => onRefresh?.()}>
              {t.refresh}
            </button>
          </div>
        </>
      )}
    </section>
  );
}

function RanksBoard({ view, report }: { view: RanksBoardView; report: ReportFn | undefined }) {
  const t = RANKS_TEXT;
  const title = t.boards[view.board];
  return (
    <div className="ranks-board">
      <h3>{title}</h3>
      {view.entries.length === 0 ? (
        <p className="muted">{t.empty}</p>
      ) : (
        <table className="ranks-table" aria-label={title}>
          <thead>
            <tr>
              <th scope="col">{t.columns.rank}</th>
              <th scope="col">{t.columns.name}</th>
              <th scope="col">{t.columns.faction}</th>
              <th scope="col">{t.columns.level}</th>
              <th scope="col">{t.columns.value}</th>
            </tr>
          </thead>
          <tbody>
            {view.entries.map((e) => (
              <tr key={e.playerId}>
                <td>{e.rank}</td>
                <td>
                  {e.displayName} <ReportButton targetType="player" targetId={e.playerId} name={e.displayName} report={report} />
                </td>
                <td>{factionLabel(e.factionId)}</td>
                <td>{t.level(e.level)}</td>
                <td>{fmtBoardValue(view.board, e.value)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="ranks-me">{view.me ? t.you(view.me.rank, view.me.total, topPercent(view.me.rank, view.me.total), fmtBoardValue(view.board, view.me.value)) : t.notRanked}</p>
    </div>
  );
}

/** The panel wired to the preload bridge: loads on open, on REFRESH, and when online is switched on or off. */
export function RanksApp({ api, initial = null }: { api: SmugglerApi | undefined; initial?: RanksState | null }) {
  const [state, setState] = useState<RanksState | null>(initial);
  const load = useCallback(() => {
    if (!api) return;
    api.getOnlineRanks().then(setState, (err: unknown) => setState({ status: 'error', message: String(err) }));
  }, [api]);
  const [online] = useOnlineSettings(api);
  const enabled = useRef<string | null>(null);
  useEffect(() => {
    if (!api) return;
    load();
    return api.onOnlineUpdated((v) => {
      // Only an on/off change (or the career going offline as a sandbox career) reloads
      // (pushes also carry the last error, which a failed load itself changes).
      const key = `${v.enabled}|${v.sandboxOffline}`;
      if (enabled.current !== null && enabled.current !== key) load();
      enabled.current = key;
    });
  }, [api, load]);
  return (
    <RanksPanel
      state={state}
      onRefresh={api ? load : undefined}
      report={api ? (r) => api.reportMp(r) : undefined}
      sandboxOffline={online?.sandboxOffline === true}
    />
  );
}
