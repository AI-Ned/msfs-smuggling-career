import { FACTIONS, IMAGE_TEXT, PORTRAITS } from '@smuggler/content';
import { customLimitsOf } from '@smuggler/engine';
import type { AircraftState, AppInfo, CareerIdentity, Debrief, ImagesState, OwnedAircraftView, ShowroomState } from '@smuggler/shared';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { HangarView } from '../../src/renderer/src/aircraft/HangarTab';
import { ShowroomView } from '../../src/renderer/src/aircraft/ShowroomTab';
import { App, PilotChip } from '../../src/renderer/src/App';
import { CareerTab } from '../../src/renderer/src/career/CareerTab';
import { PilotAvatar } from '../../src/renderer/src/images/ImageViews';
import { imageFailureText, ImagesContext, NO_IMAGES, type ImageActions } from '../../src/renderer/src/images/use-images';
import { DebriefPanel } from '../../src/renderer/src/run/DebriefPanel';

// Render smoke tests (server-side rendering, no DOM; effects don't run) for the
// pilot photo and aircraft images (M8 polish): the built-in fallback, the image
// once set, and the fallback again after REMOVE. All data SYNTHETIC (the
// states main returns are covered in test/main/images.test.ts).

const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/'/g, '&#x27;').replace(/"/g, '&quot;');

const IDENTITY: CareerIdentity = {
  careerId: 'synthetic-career',
  factionId: FACTIONS[1].id,
  mode: 'normal',
  pilotName: 'Ana Reyes',
  callsign: 'KESTREL',
  portraitId: PORTRAITS[2].id,
  createdAtMs: 1,
};
const INFO_OK: AppInfo = {
  version: '0.0.1',
  userDataPath: 'C:/synthetic',
  db: { ok: true, schemaVersion: 3, path: 'C:/synthetic/player.db' },
  airportData: { ok: true, path: 'C:/synthetic/airports.db', schemaVersion: 1, sourceDate: '2026-11-29', airportCount: 1, runwayCount: 1 },
};

const NO_ACTIONS: ImageActions = { busy: null, failure: null, choose: undefined, remove: undefined };
const ACTIONS: ImageActions = { busy: null, failure: null, choose: () => {}, remove: () => {} };

const OWNED: OwnedAircraftView = {
  id: 'owned-1',
  catalogId: 'cessna-152',
  locationCode: 'ZHOM',
  acquiredAtMs: 1,
  source: 'purchase',
  condition: { engine: 100, gear: 100, airframe: 100 },
  name: 'Cessna 152',
  label: 'airworthy',
  repairQuote: { engine: 0, gear: 0, airframe: 0, all: 0 },
  resaleUsd: 4_455,
  sale: { proceedsUsd: 4_455, debtRepaidUsd: 0, toCashUsd: 4_455 },
  saleBlocked: null,
  onActiveRun: false,
};
const AIRCRAFT: AircraftState = { recognition: { state: 'notConnected' }, mapping: null, assignableIds: [], owned: [OWNED], canRemap: false, customAircraft: [] };
const SHOWROOM: ShowroomState = {
  classes: [
    {
      class: 1,
      unlockLevel: 1,
      unlocked: true,
      customPriceUsd: 10_000,
      customLimits: customLimitsOf(1),
      entries: [
        { catalogId: 'cessna-152', name: 'Cessna 152', class: 1, cargoKg: 100, cruiseKt: 100, rangeNm: 400, rentUsd: 100, priceUsd: 10_000, minRunwayFt: null, custom: false, msfsTitle: null, ownedCount: 1 },
        { catalogId: 'custom-abc', name: 'Synthetic Hopper', class: 1, cargoKg: 200, cruiseKt: 120, rangeNm: 600, rentUsd: 120, priceUsd: 10_000, minRunwayFt: null, custom: true, msfsTitle: '', ownedCount: 0 },
      ],
    },
  ],
  locationCode: 'ZHOM',
  cashUsd: 50_000,
  level: 1,
  runActive: false,
};
const DEBRIEF: Debrief = {
  jobId: 'j',
  originCode: 'ZZOR',
  destinationCode: 'ZZDS',
  completedAtMs: 1,
  baseXp: 100,
  rows: [],
  totalXp: 100,
  cashUsd: 500,
  debtRepaidUsd: 0,
  loanRepaidUsd: 0,
  toCashUsd: 500,
  levelUp: null,
  aircraftWear: null,
};

function withImages(images: ImagesState, node: React.ReactNode): string {
  return renderToString(<ImagesContext.Provider value={{ images, setImages: () => {} }}>{node}</ImagesContext.Provider>);
}

describe('pilot photo (render smoke test)', () => {
  it('fallback portrait, then the photo after SET, then the portrait again after REMOVE (status bar and Career header)', () => {
    // The states main's ImageService returns for: nothing set, SET PHOTO, REMOVE PHOTO (test/main/images.test.ts).
    const photo = 'data:image/png;base64,iVBORw0KGgo=';
    // 1. Fallback: the built-in SVG portrait, SET PHOTO and no REMOVE PHOTO.
    const html1 = renderToString(<App api={undefined} initialInfo={INFO_OK} initialIdentity={IDENTITY} initialImages={NO_IMAGES} />);
    expect(html1).toContain('<svg class="portrait"');
    expect(html1).not.toContain('pilot-photo');
    expect(html1).toContain(IMAGE_TEXT.pilot.set);
    expect(html1).not.toContain(IMAGE_TEXT.pilot.remove);

    // 2. Set: the photo (a data: URL) in the status bar chip and the Career header, CHANGE and REMOVE PHOTO.
    const html2 = renderToString(<App api={undefined} initialInfo={INFO_OK} initialIdentity={IDENTITY} initialImages={{ pilot: photo, aircraft: {} }} />);
    expect(html2.split(`src="${photo}"`).length - 1).toBe(2);
    expect(html2).toContain(`alt="${esc(IMAGE_TEXT.pilot.photoAlt(IDENTITY.pilotName))}"`);
    expect(html2).toContain(IMAGE_TEXT.pilot.change);
    expect(html2).toContain(IMAGE_TEXT.pilot.remove);
    // The chip keeps its callsign and organisation.
    expect(html2).toContain(IDENTITY.callsign);

    // 3. Reset: back to the portrait.
    const html3 = renderToString(<App api={undefined} initialInfo={INFO_OK} initialIdentity={IDENTITY} initialImages={{ pilot: null, aircraft: {} }} />);
    expect(html3).not.toContain('pilot-photo');
    expect(html3).toContain('<svg class="portrait"');
  });

  it('PilotChip and CareerTab fall back without a provider; the Career header names the pilot', () => {
    expect(renderToString(<PilotChip identity={IDENTITY} />)).toContain('<svg class="portrait"');
    const tab = renderToString(<CareerTab api={undefined} identity={IDENTITY} />);
    expect(tab).toContain(esc(IMAGE_TEXT.pilot.nameLine(IDENTITY.pilotName, IDENTITY.callsign)));
    expect(tab).toContain(IMAGE_TEXT.pilot.hint);
    // Without the bridge the button can't be used.
    expect(tab).toMatch(/<button type="button" class="image-set"[^>]*disabled/);
    // No header before onboarding.
    expect(renderToString(<CareerTab api={undefined} identity={null} />)).not.toContain('pilot-header');
  });

  it('the debrief shows the pilot beside its heading when given; nothing extra otherwise', () => {
    const photo = 'data:image/png;base64,AAAA';
    const html = renderToString(<DebriefPanel debrief={DEBRIEF} pilot={<PilotAvatar photo={photo} portraitId={IDENTITY.portraitId} size={40} name={IDENTITY.pilotName} />} />);
    expect(html).toContain('debrief-pilot');
    expect(html).toContain(`src="${photo}"`);
    const portrait = renderToString(<DebriefPanel debrief={DEBRIEF} pilot={<PilotAvatar photo={null} portraitId={IDENTITY.portraitId} size={40} name={IDENTITY.pilotName} />} />);
    expect(portrait).toContain('<svg class="portrait"');
    expect(renderToString(<DebriefPanel debrief={DEBRIEF} />)).not.toContain('debrief-pilot');
  });
});

describe('aircraft images (render smoke test)', () => {
  const URL_152 = 'data:image/jpeg;base64,BBBB';
  const URL_CUSTOM = 'data:image/png;base64,CCCC';

  it('Hangar: no image and SET IMAGE first; the type image with CHANGE/REMOVE once set; back after reset', () => {
    const none = renderToString(<HangarView state={AIRCRAFT} aircraftImages={{ images: {}, actions: ACTIONS }} />);
    expect(none).not.toContain('aircraft-image');
    expect(none).toContain(IMAGE_TEXT.aircraft.set);
    expect(none).not.toContain(IMAGE_TEXT.aircraft.remove);

    const set = renderToString(<HangarView state={AIRCRAFT} aircraftImages={{ images: { 'cessna-152': URL_152 }, actions: ACTIONS }} />);
    expect(set).toContain(`src="${URL_152}"`);
    expect(set).toContain(`alt="${esc(IMAGE_TEXT.aircraft.imageAlt('Cessna 152'))}"`);
    expect(set).toContain(IMAGE_TEXT.aircraft.change);
    expect(set).toContain(IMAGE_TEXT.aircraft.remove);

    const reset = renderToString(<HangarView state={AIRCRAFT} aircraftImages={{ images: {}, actions: ACTIONS }} />);
    expect(reset).not.toContain('aircraft-image');
    // Without the images prop (older callers) the card is as before.
    expect(renderToString(<HangarView state={AIRCRAFT} />)).not.toContain('image-controls');
  });

  it('Showroom: every entry shows its type image; only custom entries have SET/REMOVE IMAGE', () => {
    const html = renderToString(<ShowroomView state={SHOWROOM} aircraftImages={{ images: { 'cessna-152': URL_152, 'custom-abc': URL_CUSTOM }, actions: ACTIONS }} />);
    expect(html).toContain(`src="${URL_152}"`);
    expect(html).toContain(`src="${URL_CUSTOM}"`);
    // One set of buttons: the custom entry's.
    expect(html.split('class="image-controls"').length - 1).toBe(1);
    expect(html).toContain(IMAGE_TEXT.aircraft.remove);
    const none = renderToString(<ShowroomView state={SHOWROOM} aircraftImages={{ images: {}, actions: ACTIONS }} />);
    expect(none).not.toContain('aircraft-image');
    expect(none).toContain(IMAGE_TEXT.aircraft.set);
  });

  it('shows the busy label and the refusal line on the target that has them', () => {
    const busy = renderToString(<HangarView state={AIRCRAFT} aircraftImages={{ images: {}, actions: { ...ACTIONS, busy: 'aircraft:cessna-152' } }} />);
    expect(busy).toContain(IMAGE_TEXT.busy);
    const failed = renderToString(
      <HangarView state={AIRCRAFT} aircraftImages={{ images: {}, actions: { ...ACTIONS, failure: { key: 'aircraft:cessna-152', text: IMAGE_TEXT.failure.badType } } }} />,
    );
    expect(failed).toContain(IMAGE_TEXT.failure.badType);
    const other = renderToString(<HangarView state={AIRCRAFT} aircraftImages={{ images: {}, actions: { ...NO_ACTIONS, failure: { key: 'pilot', text: 'x-other-target' } } }} />);
    expect(other).not.toContain('x-other-target');
  });

});

describe('ImagesContext', () => {
  it('feeds the pilot chip and the Career header from the provider', () => {
    const photo = 'data:image/jpeg;base64,DDDD';
    expect(withImages({ pilot: photo, aircraft: {} }, <PilotChip identity={IDENTITY} />)).toContain(`src="${photo}"`);
    expect(withImages({ pilot: null, aircraft: { 'cessna-152': 'data:image/png;base64,EEEE' } }, <PilotChip identity={IDENTITY} />)).toContain('<svg class="portrait"');
    const tab = withImages({ pilot: photo, aircraft: {} }, <CareerTab api={undefined} identity={IDENTITY} />);
    expect(tab).toContain(`src="${photo}"`);
    expect(tab).toContain(IMAGE_TEXT.pilot.remove);
  });
});

describe('image refusal text', () => {
  it('has a line for every refusal, none for a cancelled dialog', () => {
    expect(imageFailureText('cancelled')).toBeNull();
    for (const reason of ['tooLarge', 'badType', 'tooManyPixels', 'undecodable', 'noCareer', 'unknownAircraft'] as const) {
      expect(imageFailureText(reason)).toBe(IMAGE_TEXT.failure[reason]);
    }
    expect(imageFailureText('error', 'disk full')).toBe(IMAGE_TEXT.failure.error('disk full'));
  });
});
