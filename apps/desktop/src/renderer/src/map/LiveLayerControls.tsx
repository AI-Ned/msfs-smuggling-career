import { LIVE_MAP_TEXT, REPORT_TEXT, SANDBOX_TEXT } from '@smuggler/content';
import type { LiveViewState } from '@smuggler/shared';
import { useState } from 'react';
import { ReportButton, type ReportFn } from '../online/ReportButton';

export interface LiveLayerControlsProps {
  /** Online services are on (the layer exists only then). */
  online: boolean;
  /** The career is a sandbox career: offline, no layer; a plain line instead of the toggle. */
  sandboxOffline?: boolean;
  /** The LIVE toggle. */
  on: boolean;
  state: LiveViewState | null;
  onToggle: () => void;
  /** REPORT next to each player shown (M9 3c); absent: shown disabled. */
  report?: ReportFn | undefined;
  /** Opens with the players list shown (render tests). */
  initialListOpen?: boolean;
}

/**
 * The LIVE toggle (next to NAVAIDS / TERRAIN) and, after a failed read, a
 * small error chip. With players in view, PLAYERS (n) lists their labels with
 * REPORT beside each (M9 3c: the names on the map are the players' own).
 * Nothing while online is off; for a sandbox career with online on, the
 * "offline" line instead (no toggle, no layer, no list, no REPORT).
 */
export function LiveLayerControls({ online, sandboxOffline = false, on, state, onToggle, report, initialListOpen = false }: LiveLayerControlsProps) {
  const [listOpen, setListOpen] = useState(initialListOpen);
  if (sandboxOffline && online) {
    return (
      <span className="chip map-live-offline" role="status">
        {SANDBOX_TEXT.offline}
      </span>
    );
  }
  if (!online) return null;
  const t = LIVE_MAP_TEXT;
  const players = on && state?.status === 'ok' ? state.players : [];
  return (
    <>
      <button type="button" className={on ? 'map-toggle active' : 'map-toggle'} aria-pressed={on} title={on ? t.onTitle : t.offTitle} onClick={onToggle}>
        {t.toggle}
      </button>
      {on && state?.status === 'error' && (
        <span className="chip map-live-error" role="status" title={t.errorTitle(state.message)}>
          {t.errorChip}
        </span>
      )}
      {players.length > 0 && (
        <span className="map-live-players">
          <button type="button" className={listOpen ? 'map-toggle active' : 'map-toggle'} aria-pressed={listOpen} title={REPORT_TEXT.livePlayersTitle} onClick={() => setListOpen((o) => !o)}>
            {REPORT_TEXT.livePlayers(players.length)}
          </button>
          {listOpen && (
            <ul className="map-live-players-list">
              {players.map((p) => (
                <li key={p.playerId}>
                  {t.label(p.displayName, p.level)} <ReportButton targetType="player" targetId={p.playerId} name={p.displayName} report={report} />
                </li>
              ))}
            </ul>
          )}
        </span>
      )}
    </>
  );
}
