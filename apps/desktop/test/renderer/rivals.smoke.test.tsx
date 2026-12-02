import { RIVAL_TEXT } from '@smuggler/content';
import type { RivalsState, RivalView } from '@smuggler/shared';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/src/App';
import { RivalList } from '../../src/renderer/src/territory/RivalList';
import { influenceFactionName } from '../../src/renderer/src/territory/TerritoryView';

// Render smoke tests (server-side rendering, no DOM; effects don't run) for the M5 rival list on the Rivals tab.
// The rivals are SYNTHETIC views; the strings are the content's.

const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/'/g, '&#x27;').replace(/"/g, '&quot;');

const HOSTILE: RivalView = { id: 'rival.x', kind: 'org', name: 'Example Outfit', colour: '#123456', homeCodes: ['ZZH1', 'ZZH2'], attitude: 'hostile', attitudeScore: 61, heldCodes: ['ZZH1', 'ZZH2', 'ZZA1', 'ZZA2', 'ZZA3', 'ZZA4', 'ZZA5'], warCode: 'ZZW1' };
const PATRON: RivalView = { id: 'faction.p', kind: 'patron', name: 'Former Patron', colour: '#abcdef', homeCodes: ['ZZPB'], attitude: 'neutral', attitudeScore: 0, heldCodes: [], warCode: null };
const STATE: RivalsState = { hasCareer: true, firstLevel: 10, rivals: [HOSTILE, PATRON], nextWaveLevel: 25 };

describe('rival list (M5 item 3a)', () => {
  it('without a career: the hint only', () => {
    expect(renderToString(<RivalList state={null} />)).toContain(RIVAL_TEXT.noCareer);
    expect(renderToString(<RivalList state={{ ...STATE, hasCareer: false, rivals: [] }} />)).toContain(RIVAL_TEXT.noCareer);
  });

  it('before the Rivals tab level: when rivals start; after it with nobody: none', () => {
    expect(renderToString(<RivalList state={{ ...STATE, rivals: [], nextWaveLevel: 10 }} />)).toContain(esc(RIVAL_TEXT.locked(10)));
    expect(renderToString(<RivalList state={{ ...STATE, rivals: [], nextWaveLevel: 12 }} />)).toContain(RIVAL_TEXT.none);
  });

  it('each rival: colour, name, kind, attitude, the airports held (six shown) and homes; the next wave', () => {
    const html = renderToString(<RivalList state={STATE} />);
    expect(html).not.toMatch(/undefined|NaN/);
    expect(html).toContain(`aria-label="${RIVAL_TEXT.label}"`);
    expect(html).toContain('background-color:#123456');
    expect(html).toContain('Example Outfit');
    expect(html).toContain(RIVAL_TEXT.attitude.hostile);
    expect(html).toContain('rivals-hostile');
    expect(html).toContain(esc(RIVAL_TEXT.held(7, 'ZZH1, ZZH2, ZZA1, ZZA2, ZZA3, ZZA4, …')));
    expect(html).toContain('ZZH1, ZZH2');
    expect(html).toContain('Former Patron');
    expect(html).toContain(RIVAL_TEXT.kind.patron);
    // M5 3b: the airport of a rival's turf war with you; none for the patron.
    expect(html).toContain(RIVAL_TEXT.warAt('ZZW1'));
    expect(html.match(/rivals-war/g)).toHaveLength(1);
    expect(html).toContain(RIVAL_TEXT.heldNone);
    expect(html).toContain(RIVAL_TEXT.attitude.neutral);
    expect(html).toContain(esc(RIVAL_TEXT.nextWave(25)));
    expect(renderToString(<RivalList state={{ ...STATE, nextWaveLevel: null }} />)).not.toContain(esc(RIVAL_TEXT.nextWave(25)));
  });

  it('influence tables name the rival organisations', () => {
    expect(influenceFactionName('rival.copperhead')).toBe('The Copperhead Union');
  });

  it('the Rivals tab renders the rival list and the Territory view (no bridge: the no-career hints)', () => {
    const html = renderToString(<App api={undefined} initialTab="rivals" />);
    expect(html).toContain(RIVAL_TEXT.noCareer);
  });
});
