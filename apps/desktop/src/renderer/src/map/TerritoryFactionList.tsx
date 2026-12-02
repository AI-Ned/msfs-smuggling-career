import { MAP_TERRITORY_LIST_TEXT } from '@smuggler/content';
import type { TerritoryRegionCount } from '@smuggler/shared';
import { territoryListRows } from './territory-list';

export interface TerritoryFactionListProps {
  /** TerritoryState.regions (main's counts); null without a territory state yet. */
  regions: readonly TerritoryRegionCount[] | null;
  sideId: string | null;
  open: boolean;
  onToggleOpen: () => void;
}

/**
 * The HOLDS button beside TERRITORY and its collapsible panel (deep dive §12
 * [C] "a faction list grouped by region with an airport count per faction"):
 * regions, then each faction in its map colour with the airports it holds;
 * your side highlighted. MapView shows it only while the TERRITORY layer is on.
 */
export function TerritoryFactionList({ regions, sideId, open, onToggleOpen }: TerritoryFactionListProps) {
  const t = MAP_TERRITORY_LIST_TEXT;
  const rows = territoryListRows(regions, sideId);
  return (
    <span className="map-territory-list">
      <button
        type="button"
        className={open ? 'map-toggle active' : 'map-toggle'}
        aria-pressed={open}
        aria-expanded={open}
        data-territory-list-toggle=""
        title={open ? t.hideTitle : t.showTitle}
        onClick={onToggleOpen}
      >
        {t.toggle}
      </button>
      {open && (
        <section className="map-territory-panel" aria-label={t.label}>
          <h2>{t.heading}</h2>
          {rows.length === 0 ? (
            <p className="muted">{t.empty}</p>
          ) : (
            rows.map((r) => (
              <div key={r.key} className="map-territory-region" data-region={r.key}>
                <h3>{r.heading}</h3>
                <ul>
                  {r.factions.map((f) => (
                    <li key={f.factionId} className={f.yours ? 'yours' : undefined} data-faction={f.factionId}>
                      <span className="map-territory-swatch" style={{ background: f.colour }} aria-hidden="true" />
                      <span className="map-territory-name">{f.name}</span>
                      <span className="map-territory-count">{f.count}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ))
          )}
        </section>
      )}
    </span>
  );
}
