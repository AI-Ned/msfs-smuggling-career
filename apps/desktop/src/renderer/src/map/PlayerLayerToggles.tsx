import { MAP_PLAYER_TEXT } from '@smuggler/content';
import { PLAYER_LAYER_GROUPS, type PlayerLayerGroup } from './player-layers';

export type PlayerLayersOn = Readonly<Record<PlayerLayerGroup, boolean>>;

/** Every player layer starts shown. */
export const PLAYER_LAYERS_ALL_ON: PlayerLayersOn = { crew: true, fleet: true, labs: true, territory: true };

/** The CREW / FLEET / LABS / TERRITORY toggles (deep dive §12 "Layer toggles"), next to NAVAIDS and TERRAIN. */
export function PlayerLayerToggles({ on, onToggle }: { on: PlayerLayersOn; onToggle: (group: PlayerLayerGroup) => void }) {
  return (
    <>
      {PLAYER_LAYER_GROUPS.map((g) => {
        const t = MAP_PLAYER_TEXT[g];
        const active = on[g];
        return (
          <button
            key={g}
            type="button"
            className={active ? 'map-toggle active' : 'map-toggle'}
            aria-pressed={active}
            data-player-layer={g}
            title={active ? t.onTitle : t.offTitle}
            onClick={() => onToggle(g)}
          >
            {t.toggle}
          </button>
        );
      })}
    </>
  );
}
