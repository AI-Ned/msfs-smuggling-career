import type { SmugglerApi } from '@smuggler/shared';
import { HitsSection } from './HitsSection';
import { RivalList } from './RivalList';
import { TerritoryView } from './TerritoryView';
import { useBoardHitOffers } from './use-board-hit-offers';
import { useRivalsState } from './use-rivals-state';
import { useTerritoryState } from './use-territory-state';

/** The Rivals tab (M5): the rival outfits (item 3a), the Hits section (item 4), then the Territory view. */
export function RivalsTab({ api }: { api: SmugglerApi | undefined }) {
  const rivals = useRivalsState(api);
  const offers = useBoardHitOffers(api);
  return (
    <>
      <RivalList state={rivals} />
      <HitsSection hits={rivals?.hasCareer ? rivals.hits : undefined} offers={offers} />
      <TerritoryView state={useTerritoryState(api)} />
    </>
  );
}
