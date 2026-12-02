import { MISSIONS_TEXT, RADAR_TEXT, TERRAIN_TEXT } from '@smuggler/content';
import { DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, fleetOrderOptions, missionDetailsOf } from '@smuggler/engine';
import type { PublicActiveRun, BoardJob, BoardState, JobRadar, JobTerrain } from '@smuggler/shared';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { fmtTerrainFt, terrainRequirementLines } from '../../src/renderer/src/missions/TerrainChips';
import { MissionBoardView } from '../../src/renderer/src/missions/MissionsTab';
import { MissionDetailsPanel } from '../../src/renderer/src/run/MissionDetailsPanel';

// Render smoke tests (server-side rendering, no DOM) for M3 item 3c: the board card's
// HIGH GROUND / PEAKS ABOVE CEILING chips, the RADAR badge's high-ground note, and the
// Mission Details "Highest ground" row and requirement lines. All data SYNTHETIC.

const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/'/g, '&#x27;').replace(/"/g, '&quot;');

const ORIGIN = { ident: 'ZZOR', code: 'ZZOR', name: 'Example Origin', latDeg: 39, lonDeg: -110 };
const DEST = { ident: 'ZZDS', code: 'ZZDS', name: 'Example Buyer', latDeg: 40, lonDeg: -104 };
const HIGH: JobTerrain = { maxElevationFt: 14108, source: 'dem', highTerrain: true, overCeiling: true, safeCeilingFt: 12000 };
const LOW: JobTerrain = { maxElevationFt: 1240, source: 'dem', highTerrain: false, overCeiling: false, safeCeilingFt: 12000 };

const JOB: BoardJob = {
  id: 'ZZOR-1-1-ZZDS',
  slot: 1,
  starter: false,
  tier: 1,
  commodityId: 't1-herb-bales',
  cargoKg: 60,
  requiredClass: 1,
  origin: ORIGIN,
  destination: DEST,
  distanceNm: 290,
  payoutUsd: 640,
  xp: 300,
  payVariance: 1,
  validation: 'msfs',
  destinationLighting: 'lit',
};

function boardWith(jobs: BoardJob[]): BoardState {
  return {
    originSource: 'aircraft',
    validating: false,
    error: null,
    fleetOrders: { selected: 'any', options: fleetOrderOptions(6) },
    board: {
      fleetOrder: 'any',
      widenedToNm: null,
      shortBecause: null,
      origin: ORIGIN,
      level: 6,
      unlockedTiers: [1],
      refreshCounter: 1,
      band: { minNm: 44, maxNm: 298 },
      targetSize: jobs.length,
      shortfallReason: null,
      jobs,
    },
  };
}

describe('board card: terrain chips', () => {
  it('a high route over the ceiling shows both chips, their tooltips giving the height, the ceiling and the data credit', () => {
    const html = renderToString(<MissionBoardView state={boardWith([{ ...JOB, terrain: HIGH }])} />);
    expect(html).not.toMatch(/undefined|NaN/);
    expect(html).toContain(`>${TERRAIN_TEXT.chip.highTerrain}<`);
    expect(html).toContain(`>${TERRAIN_TEXT.chip.overCeiling}<`);
    expect(html).toContain(esc(TERRAIN_TEXT.chipTitle.highTerrain('14,100 ft', '7,000 ft')));
    expect(html).toContain(esc(TERRAIN_TEXT.chipTitle.overCeiling('14,100 ft', '12,000 ft', MISSIONS_TEXT.aircraftClass(1))));
    expect(html).toContain(esc(TERRAIN_TEXT.source.dem));
  });

  it('low ground, or no terrain at all: no chips', () => {
    for (const job of [{ ...JOB, terrain: LOW }, JOB]) {
      const html = renderToString(<MissionBoardView state={boardWith([job])} />);
      expect(html).not.toContain('badge terrain');
    }
  });

  it('a watched job over high ground: the RADAR badge tooltip says so', () => {
    const radar: JobRadar = { siteCode: 'ZZBG', siteName: 'Example Hub', centre: { latDeg: 39.5, lonDeg: -107 }, radiusNm: 12, type: 'across' };
    const html = renderToString(<MissionBoardView state={boardWith([{ ...JOB, radar, terrain: { ...HIGH, ringHighGround: true } }])} careerMode="challenging" />);
    expect(html).toContain(esc(TERRAIN_TEXT.radarHighGround));
    const flat = renderToString(<MissionBoardView state={boardWith([{ ...JOB, radar, terrain: { ...LOW, ringHighGround: false } }])} careerMode="challenging" />);
    expect(flat).toContain(`>${RADAR_TEXT.badge}<`);
    expect(flat).not.toContain(esc(TERRAIN_TEXT.radarHighGround));
  });
});

describe('Mission Details: terrain', () => {
  const active = (job: BoardJob): PublicActiveRun => ({
    job,
    acceptedAtMs: 0,
    forced: false,
    status: 'accepted',
    crashed: false,
    stopsEnRoute: 0,
    firstTakeoffAtMs: null,
    aircraft: { catalogId: 'cessna-152', ownedAircraftId: 'owned-1', rentUsd: 0, condition: null },
  });
  const CTX = { failuresEnabled: false, failureRisk: null, tutorial: false };

  it('the Highest ground row and the high ground / above ceiling lines', () => {
    const m = missionDetailsOf(active({ ...JOB, terrain: HIGH }), DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, CTX);
    const html = renderToString(<MissionDetailsPanel mission={m} />);
    expect(html).not.toMatch(/undefined|NaN/);
    expect(html).toContain(`>${TERRAIN_TEXT.label}<`);
    expect(html).toContain(esc(TERRAIN_TEXT.value('14,100 ft', TERRAIN_TEXT.source.dem)));
    expect(html).toContain('mission-terrain-high');
    expect(html).toContain('mission-terrain-over-ceiling');
    const lines = terrainRequirementLines(m.terrain!, m.aircraft?.name ?? null);
    expect(lines.map((l) => l.kind)).toEqual(['highTerrain', 'overCeiling']);
    for (const l of lines) expect(html).toContain(esc(l.text));
    expect(lines[1]?.text).toBe(TERRAIN_TEXT.requirement.overCeiling('14,100 ft', '12,000 ft', m.aircraft!.name));
  });

  it('low ground: the row, no lines; no terrain: neither', () => {
    const low = renderToString(<MissionDetailsPanel mission={missionDetailsOf(active({ ...JOB, terrain: LOW }), DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, CTX)} />);
    expect(low).toContain(esc(TERRAIN_TEXT.value('1,200 ft', TERRAIN_TEXT.source.dem)));
    expect(low).not.toContain('mission-terrain-');
    const none = renderToString(<MissionDetailsPanel mission={missionDetailsOf(active(JOB), DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, CTX)} />);
    expect(none).not.toContain(`>${TERRAIN_TEXT.label}<`);
  });

  it('heights round to the nearest 100 ft', () => {
    expect(fmtTerrainFt(14108)).toBe('14,100 ft');
    expect(fmtTerrainFt(6950)).toBe('7,000 ft');
    expect(fmtTerrainFt(49)).toBe('0 ft');
  });
});
