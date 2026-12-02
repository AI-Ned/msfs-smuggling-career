import { zxyToTileId as referenceTileId } from 'pmtiles';
import { describe, expect, it } from 'vitest';
import {
  airacFromIdent,
  airacOn,
  CHART_FILES,
  CHART_LAYER_IDS,
  FAA_SECTIONALS,
  faaEditionOn,
  faaFolderDate,
  faaSectionalZipUrl,
  isChartLayerId,
  OFM_REGIONS,
  ofmMbtilesUrlFrom,
  ofmPublicationUrl,
  parseChartMetadata,
  previousAirac,
  previousFaaEdition,
  resolveFaaCharts,
  resolveOfmRegions,
  tmsRowToY,
  utcDate,
} from '../src/charts.ts';
import { zxyToTileId } from '../src/pmtiles-format.ts';

// The chart scripts' pure logic (M4 Map phase 2): cycles, URLs, tables, metadata. No network.

describe('FAA editions (56-day cycle)', () => {
  it('finds the edition in effect on a date', () => {
    expect(faaEditionOn('2026-10-29')).toBe('2026-10-29');
    expect(faaEditionOn('2026-12-02')).toBe('2026-10-29');
    expect(faaEditionOn('2026-12-23')).toBe('2026-10-29');
    expect(faaEditionOn('2026-12-24')).toBe('2026-12-24'); // the FAA site lists the next edition as 24 Dec 2026
    expect(faaEditionOn('2026-10-28')).toBe('2026-09-03');
    expect(faaEditionOn('2027-02-18')).toBe('2027-02-18');
    expect(previousFaaEdition('2026-12-24')).toBe('2026-10-29');
  });

  it('builds the aeronav.faa.gov ZIP URL and rejects odd names', () => {
    expect(faaFolderDate('2026-10-29')).toBe('10-29-2026');
    expect(faaSectionalZipUrl('2026-10-29', 'Seattle')).toBe('https://aeronav.faa.gov/visual/10-29-2026/sectional-files/Seattle.zip');
    expect(faaSectionalZipUrl('2026-10-29', 'Dallas-Ft_Worth')).toBe('https://aeronav.faa.gov/visual/10-29-2026/sectional-files/Dallas-Ft_Worth.zip');
    expect(() => faaSectionalZipUrl('2026-10-29', '../x')).toThrow();
    expect(() => faaEditionOn('29/10/2026')).toThrow();
  });

  it('lists 52 sectionals (Western Aleutians left out) with neat-line corners from IAC 2 Table 1.3', () => {
    expect(FAA_SECTIONALS).toHaveLength(52);
    expect(new Set(FAA_SECTIONALS.map((c) => c.stem)).size).toBe(52);
    expect(FAA_SECTIONALS.some((c) => /aleutian/i.test(c.name))).toBe(false);
    const seattle = FAA_SECTIONALS.find((c) => c.stem === 'Seattle');
    // SW 44°26'N 125°00'W, NW 49°01'N 125°00'W, NE 48°59'N 116°39'W, SE 44°25'N 116°39'W.
    expect(seattle?.corners.map((c) => [Number(c.lat.toFixed(4)), Number(c.lon.toFixed(4))])).toEqual([
      [44.4333, -125],
      [49.0167, -125],
      [48.9833, -116.65],
      [44.4167, -116.65],
    ]);
    for (const c of FAA_SECTIONALS) {
      const [sw, nw, ne, se] = c.corners;
      // West edge is west of the east edge, north above south (the Hawaiian chart is rotated, so compare per side).
      expect(sw.lon).toBeLessThan(se.lon);
      expect(nw.lon).toBeLessThan(ne.lon);
      expect(sw.lat).toBeLessThan(nw.lat);
      expect(se.lat).toBeLessThan(ne.lat);
      expect(c.stem).toMatch(/^[A-Za-z_-]+$/);
    }
  });

  it('resolves --charts names (case, spaces and dots ignored), all, and rejects unknown ones', () => {
    expect(resolveFaaCharts('Seattle, los angeles,ST. LOUIS').map((c) => c.stem)).toEqual(['Seattle', 'Los_Angeles', 'St_Louis']);
    expect(resolveFaaCharts('dallas-ft worth').map((c) => c.stem)).toEqual(['Dallas-Ft_Worth']);
    expect(resolveFaaCharts('seattle,Seattle')).toHaveLength(1);
    expect(resolveFaaCharts('all')).toHaveLength(52);
    expect(() => resolveFaaCharts('Gotham')).toThrow(/unknown sectional "Gotham"/);
    expect(() => resolveFaaCharts(' , ')).toThrow();
  });
});

describe('AIRAC cycles (28 days from 2001 on 2 Jan 2020)', () => {
  it('names the cycle in effect on a date', () => {
    expect(airacOn('2020-01-02')).toEqual({ ident: '2001', effective: '2020-01-02' });
    expect(airacOn('2020-12-31')).toEqual({ ident: '2014', effective: '2020-12-31' }); // 2020 had 14 cycles
    expect(airacOn('2021-01-28')).toEqual({ ident: '2101', effective: '2021-01-28' });
    expect(airacOn('2026-01-21')).toEqual({ ident: '2513', effective: '2025-12-25' });
    expect(airacOn('2026-01-22')).toEqual({ ident: '2601', effective: '2026-01-22' });
    expect(airacOn('2026-12-02')).toEqual({ ident: '2612', effective: '2026-11-26' });
    expect(airacOn('2026-12-24')).toEqual({ ident: '2613', effective: '2026-12-24' });
    expect(previousAirac({ ident: '2601', effective: '2026-01-22' })).toEqual({ ident: '2513', effective: '2025-12-25' });
  });

  it('reads an ident back, rejecting cycles a year does not have', () => {
    expect(airacFromIdent('2612')).toEqual({ ident: '2612', effective: '2026-11-26' });
    expect(airacFromIdent('2014')).toEqual({ ident: '2014', effective: '2020-12-31' });
    expect(airacFromIdent('2614')).toBeNull();
    expect(airacFromIdent('2600')).toBeNull();
    expect(airacFromIdent('26a2')).toBeNull();
  });

  it('dates are UTC calendar days', () => {
    expect(utcDate(new Date('2026-12-02T23:59:59Z'))).toBe('2026-12-02');
  });
});

describe('open flightmaps', () => {
  it('builds the publication URL and resolves --regions', () => {
    expect(ofmPublicationUrl('ED', '2612')).toBe('https://snapshots.openflightmaps.org/publicationServices/ED_2612.xml');
    expect(() => ofmPublicationUrl('../x', '2612')).toThrow();
    expect(resolveOfmRegions('ed, lovv').map((r) => r.code)).toEqual(['ED', 'LOVV']);
    expect(resolveOfmRegions('all')).toHaveLength(OFM_REGIONS.length);
    expect(() => resolveOfmRegions('XX')).toThrow(/unknown open flightmaps region "XX"/);
  });

  it('finds the 256 px MBTiles in a publication list (and nothing else)', () => {
    // Excerpt of https://snapshots.openflightmaps.org/publicationServices/ED_2612.xml (fetched 2026-12-02).
    const xml = [
      '<variant filter1_english="tiles clipped" URL="https://snapshots.openflightmaps.org/live/2612/tiles/ed/noninteractive/epsg3857/slippyTiles_clipped.zip" />',
      '<variant filter1_english="normal resolution" URL="https://snapshots.openflightmaps.org/live/2612/tiles/ed/noninteractive/epsg3857/ed_256.mbtiles" />',
      '<variant filter1_english="double resolution (@2x)" URL="https://snapshots.openflightmaps.org/live/2612/tiles/ed/noninteractive/epsg3857/ed_256@2x.mbtiles" />',
    ].join('\n');
    expect(ofmMbtilesUrlFrom(xml)).toBe('https://snapshots.openflightmaps.org/live/2612/tiles/ed/noninteractive/epsg3857/ed_256.mbtiles');
    // A region with only PDF charts (e.g. FA in 2612), or a URL on another host.
    expect(ofmMbtilesUrlFrom('<item URL="https://snapshots.openflightmaps.org/live/2612/charts/fa/fa-1/latest/fa-1.pdf" />')).toBeNull();
    expect(ofmMbtilesUrlFrom('<item URL="https://example.org/x/ed_256.mbtiles" />')).toBeNull();
  });

  it('flips MBTiles (TMS) rows to XYZ', () => {
    expect(tmsRowToY(10, 673)).toBe(350);
    expect(tmsRowToY(0, 0)).toBe(0);
  });
});

describe('chart archive metadata', () => {
  const good = { layer: 'ofm', generatorVersion: 1, cycle: '2612', effective: '2026-11-26', sources: ['ED'], built: '2026-12-02T00:00:00Z' };

  it('accepts ours for the right layer only', () => {
    expect(parseChartMetadata(good, 'ofm')).toEqual(good);
    expect(parseChartMetadata(good, 'faa-sectional')).toBeNull();
    expect(parseChartMetadata({ ...good, effective: 'soon' }, 'ofm')).toBeNull();
    expect(parseChartMetadata({ ...good, sources: [1] }, 'ofm')).toBeNull();
    expect(parseChartMetadata({ ...good, requested: ['ED', 'FA'] }, 'ofm')).toEqual({ ...good, requested: ['ED', 'FA'] });
    expect(parseChartMetadata({ ...good, requested: 'ED' }, 'ofm')).toBeNull();
    expect(parseChartMetadata({ encoding: 'terrarium' }, 'ofm')).toBeNull();
    expect(parseChartMetadata(null, 'ofm')).toBeNull();
  });

  it('has a fixed file per layer', () => {
    expect(CHART_LAYER_IDS).toEqual(['faa-sectional', 'ofm']);
    expect(CHART_FILES).toEqual({ 'faa-sectional': 'faa-sectional.pmtiles', ofm: 'ofm.pmtiles' });
    expect(isChartLayerId('ofm')).toBe(true);
    expect(isChartLayerId('../ofm')).toBe(false);
    expect(isChartLayerId(3)).toBe(false);
  });
});

describe('zxyToTileId', () => {
  it('matches the pmtiles reference library', () => {
    for (const [z, x, y] of [
      [0, 0, 0],
      [1, 1, 0],
      [5, 17, 9],
      [11, 126, 898],
      [14, 8191, 16383],
    ] as const) {
      expect(zxyToTileId(z, x, y)).toBe(referenceTileId(z, x, y));
    }
    expect(() => zxyToTileId(2, 4, 0)).toThrow();
  });
});
