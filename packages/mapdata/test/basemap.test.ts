import { describe, expect, it } from 'vitest';
import { BASEMAP_GENERATOR_VERSION, BASEMAP_MAX_ZOOM, isManifestCurrent, pickBuild, type BasemapManifest } from '../src/basemap.ts';
import { allGlyphRangeNames, glyphRangeName, isGlyphFontstack, isGlyphRangeName } from '../src/glyphs.ts';

describe('pickBuild', () => {
  const builds = [
    { key: '20250101.pmtiles', version: '4.0.0' },
    { key: '20261202.pmtiles', version: '4.15.2' },
    { key: '20261130.pmtiles', version: '4.15.1' },
    { key: '20270101.pmtiles', version: '5.0.0' },
    { key: '20240101.pmtiles', version: '3.9.9' },
    { key: 'planet.pmtiles', version: '4.15.2' },
    { key: '20261201.pmtiles' },
  ];

  it('takes the newest build of the schema major the style is written for', () => {
    expect(pickBuild(builds, 4)?.key).toBe('20261202.pmtiles');
    expect(pickBuild(builds, 3)?.key).toBe('20240101.pmtiles');
    expect(pickBuild([], 4)).toBeNull();
  });

  it('finds a wanted build only when it has that major', () => {
    expect(pickBuild(builds, 4, '20261130.pmtiles')?.version).toBe('4.15.1');
    expect(pickBuild(builds, 4, '20270101.pmtiles')).toBeNull();
    expect(pickBuild(builds, 4, '20261201.pmtiles')).toBeNull(); // no version
  });
});

describe('isManifestCurrent', () => {
  const manifest: BasemapManifest = {
    generatorVersion: BASEMAP_GENERATOR_VERSION,
    build: '20261202.pmtiles',
    schemaVersion: '4.15.2',
    maxZoom: BASEMAP_MAX_ZOOM,
    bytes: 1000,
    generatedOn: '2026-12-02',
    glyphsCommit: 'x',
  };

  it('is current when generator, zoom and size match (and the build, when one is asked for)', () => {
    expect(isManifestCurrent(manifest, null, 1000)).toBe(true);
    expect(isManifestCurrent(manifest, '20261202.pmtiles', 1000)).toBe(true);
  });

  it('is stale on a missing file, a size mismatch, another build, zoom or generator', () => {
    expect(isManifestCurrent(manifest, null, null)).toBe(false);
    expect(isManifestCurrent(manifest, null, 999)).toBe(false);
    expect(isManifestCurrent(manifest, '20261203.pmtiles', 1000)).toBe(false);
    expect(isManifestCurrent({ ...manifest, maxZoom: BASEMAP_MAX_ZOOM - 1 }, null, 1000)).toBe(false);
    expect(isManifestCurrent({ ...manifest, generatorVersion: BASEMAP_GENERATOR_VERSION + 1 }, null, 1000)).toBe(false);
    expect(isManifestCurrent(null, null, 1000)).toBe(false);
    expect(isManifestCurrent('x', null, 1000)).toBe(false);
  });
});

describe('glyph ranges', () => {
  it('names all 256 ranges of the Basic Multilingual Plane', () => {
    const names = allGlyphRangeNames();
    expect(names).toHaveLength(256);
    expect(names[0]).toBe('0-255');
    expect(names[1]).toBe('256-511');
    expect(names[255]).toBe('65280-65535');
    expect(glyphRangeName(48)).toBe('12288-12543');
    expect(names.every(isGlyphRangeName)).toBe(true);
  });

  it('accepts only exact range names (the main process serves nothing else)', () => {
    for (const bad of ['', '0-254', '1-256', '256-255', '65536-65791', '00-255', '0-255.pbf', '../0-255', '-256-1', ' 0-255', 0, null]) {
      expect(isGlyphRangeName(bad)).toBe(false);
    }
  });

  it('knows the bundled font stacks', () => {
    expect(isGlyphFontstack('Noto Sans Regular')).toBe(true);
    expect(isGlyphFontstack('Noto Sans Italic')).toBe(true);
    expect(isGlyphFontstack('Noto Sans Bold')).toBe(false);
    expect(isGlyphFontstack('../Noto Sans Regular')).toBe(false);
    expect(isGlyphFontstack(undefined)).toBe(false);
  });
});
