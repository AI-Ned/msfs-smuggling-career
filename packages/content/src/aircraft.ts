/**
 * The aircraft catalogue (deep dive §2 "Classes", catalogue fields; §15
 * `CatalogAircraft`). Data only: matching a sim TITLE against `msfsTitles`
 * and every rule that uses these numbers live in @smuggler/engine
 * (aircraft/aircraft.ts).
 *
 * - Names are the real aircraft (needed to recognise them in MSFS); no text
 *   or art from the reference product.
 * - cargoKg, cruiseKt and rangeNm are our own rounded game values derived from
 *   public manufacturer data (cargo = typical useful load less one pilot and a
 *   working fuel load). They are [D]: tune in the M8 balance pass.
 * - rentUsd and priceUsd are our own [D] values (rent ≈ 1–1.3% of price,
 *   rounded). They are NOT the reference product's price table.
 * - msfsTitles are match PATTERNS, not exact titles: the engine normalises the
 *   sim's TITLE (lower case, accents dropped, punctuation to spaces, letters
 *   and digits split: "DA40NG" → "da 40 ng") and looks for a pattern as a
 *   whole-word run inside it. Write patterns in that normal form. When several
 *   entries match, the longest pattern wins (the most specific).
 * - minRunwayFt is set only where the aircraft needs less than its class
 *   minimum (balance.classes); needsPaved marks aircraft that can't use
 *   grass, gravel or dirt.
 *
 * test/aircraft.test.ts checks unique ids and patterns, every class 1–6 is
 * present, and the starter resolves to class 1. test/factions.test.ts scans
 * this file for rule-zero names.
 */
import type { AircraftClass, FailureProfileId } from './balance.js';

export interface CatalogAircraft {
  id: string;
  name: string;
  /** Normalised match patterns for the MSFS TITLE (see the module notes). */
  msfsTitles: readonly string[];
  class: AircraftClass;
  /** Cargo the aircraft can carry on a job, kg. */
  cargoKg: number;
  cruiseKt: number;
  rangeNm: number;
  /** Fee charged at accept when the player flies it without owning one at the origin, USD. */
  rentUsd: number;
  priceUsd: number;
  /** Shortest usable runway when below the class minimum, ft. */
  minRunwayFt?: number;
  /** True when the aircraft can't use unpaved runways. */
  needsPaved: boolean;
  /** Number of engines when more than one (the failures item fails one engine of a multi-engine aircraft). */
  engines?: 2 | 3 | 4;
  /** Failure profile when it differs from the class's (balance.failures.profileByClass). */
  failureProfile?: FailureProfileId;
  /**
   * Cruise fuel flow, kg/h, when it differs a lot from the class's
   * (balance.debrief.fuel.burnKgPerHourByClass); the fuel grade's expected burn.
   */
  burnKgPerHour?: number;
}

export const AIRCRAFT_CATALOGUE = [
  // ---- Class 1: Light Single (L1) ----
  {
    id: 'cessna-152',
    name: 'Cessna 152',
    msfsTitles: ['cessna 152', 'c 152'],
    class: 1,
    // [D] 100 kg (useful load ≈ 230 kg − pilot − ~50 kg fuel): sized so the starter carries every class-1 board load.
    cargoKg: 100,
    cruiseKt: 106,
    rangeNm: 400,
    burnKgPerHour: 16, // [D] ~6 gph avgas
    rentUsd: 130,
    priceUsd: 11_000,
    needsPaved: false,
  },
  {
    id: 'cessna-172',
    name: 'Cessna 172 Skyhawk',
    msfsTitles: ['cessna 172', 'c 172', 'cessna skyhawk', '172 skyhawk'],
    class: 1,
    cargoKg: 170,
    cruiseKt: 122,
    rangeNm: 620,
    rentUsd: 190,
    priceUsd: 16_500,
    needsPaved: false,
  },
  {
    id: 'diamond-da40',
    name: 'Diamond DA40',
    msfsTitles: ['da 40', 'diamond star'],
    class: 1,
    cargoKg: 220,
    cruiseKt: 132,
    rangeNm: 720,
    rentUsd: 240,
    priceUsd: 20_500,
    needsPaved: false,
    failureProfile: 'glass', // [D] G1000 cockpit, no vacuum system
  },
  {
    id: 'zlin-savage-cub',
    name: 'Zlin Savage Cub',
    msfsTitles: ['savage cub'],
    class: 1,
    cargoKg: 115,
    cruiseKt: 86,
    rangeNm: 340,
    burnKgPerHour: 15, // [D] Rotax 912, ~5.5 gph
    rentUsd: 140,
    priceUsd: 10_500,
    minRunwayFt: 600,
    needsPaved: false,
  },
  {
    id: 'zlin-shock-ultra',
    name: 'Zlin Shock Ultra',
    msfsTitles: ['shock ultra'],
    class: 1,
    cargoKg: 110,
    cruiseKt: 100,
    rangeNm: 480,
    rentUsd: 150,
    priceUsd: 12_000,
    minRunwayFt: 600,
    needsPaved: false,
  },
  {
    id: 'cubcrafters-xcub',
    name: 'CubCrafters XCub',
    msfsTitles: ['xcub', 'x cub'],
    class: 1,
    cargoKg: 200,
    cruiseKt: 120,
    rangeNm: 650,
    rentUsd: 210,
    priceUsd: 17_500,
    minRunwayFt: 600,
    needsPaved: false,
  },
  {
    id: 'cubcrafters-nxcub',
    name: 'CubCrafters NXCub',
    msfsTitles: ['nxcub', 'nx cub'],
    class: 1,
    cargoKg: 180,
    cruiseKt: 115,
    rangeNm: 600,
    rentUsd: 200,
    priceUsd: 16_500,
    minRunwayFt: 700,
    needsPaved: false,
  },
  {
    id: 'icon-a5',
    name: 'ICON A5',
    msfsTitles: ['icon a 5'],
    class: 1,
    cargoKg: 45,
    cruiseKt: 84,
    rangeNm: 400,
    burnKgPerHour: 14, // [D] Rotax 912, ~5 gph
    rentUsd: 150,
    priceUsd: 12_500,
    needsPaved: false,
  },
  {
    id: 'jmb-vl3',
    name: 'JMB VL3',
    msfsTitles: ['vl 3'],
    class: 1,
    cargoKg: 40,
    cruiseKt: 128,
    rangeNm: 650,
    burnKgPerHour: 15, // [D] Rotax 912/915, ~5.5 gph
    rentUsd: 160,
    priceUsd: 13_500,
    needsPaved: false,
  },
  {
    id: 'flight-design-ctls',
    name: 'Flight Design CTLS',
    msfsTitles: ['ctls', 'flight design ct'],
    class: 1,
    cargoKg: 95,
    cruiseKt: 115,
    rangeNm: 740,
    burnKgPerHour: 14, // [D] Rotax 912, ~5 gph
    rentUsd: 170,
    priceUsd: 14_500,
    needsPaved: false,
  },
  {
    id: 'pipistrel-virus',
    name: 'Pipistrel Virus SW121',
    msfsTitles: ['virus sw 121', 'pipistrel virus'],
    class: 1,
    cargoKg: 85,
    cruiseKt: 118,
    rangeNm: 600,
    burnKgPerHour: 13, // [D] Rotax 912, ~4.8 gph
    rentUsd: 180,
    priceUsd: 15_500,
    needsPaved: false,
  },
  {
    id: 'robin-cap10',
    name: 'Robin Cap 10',
    msfsTitles: ['cap 10'],
    class: 1,
    cargoKg: 125,
    cruiseKt: 125,
    rangeNm: 540,
    rentUsd: 200,
    priceUsd: 16_000,
    needsPaved: false,
  },
  {
    id: 'robin-dr400',
    name: 'Robin DR400',
    msfsTitles: ['dr 400'],
    class: 1,
    cargoKg: 230,
    cruiseKt: 118,
    rangeNm: 580,
    rentUsd: 215,
    priceUsd: 18_000,
    needsPaved: false,
  },
  {
    id: 'beech-bonanza-g36',
    name: 'Beechcraft Bonanza G36',
    msfsTitles: ['bonanza'],
    class: 1,
    cargoKg: 320,
    cruiseKt: 170,
    rangeNm: 820,
    burnKgPerHour: 41, // [D] ~15 gph avgas
    rentUsd: 330,
    priceUsd: 27_000,
    needsPaved: false,
    failureProfile: 'glass', // [D] G1000 cockpit, no vacuum system
  },
  // ---- Class 2: Light Twin (L8) ----
  {
    id: 'diamond-da62',
    name: 'Diamond DA62',
    msfsTitles: ['da 62'],
    class: 2,
    cargoKg: 420,
    cruiseKt: 168,
    rangeNm: 1_100,
    burnKgPerHour: 45, // [D] ~15 gph Jet-A, two diesels
    rentUsd: 820,
    priceUsd: 76_000,
    needsPaved: false,
    engines: 2,
  },
  {
    id: 'beech-baron-g58',
    name: 'Beechcraft Baron G58',
    msfsTitles: ['baron'],
    class: 2,
    cargoKg: 470,
    cruiseKt: 190,
    rangeNm: 1_000,
    burnKgPerHour: 80, // [D] ~30 gph avgas, two engines
    rentUsd: 930,
    priceUsd: 92_000,
    needsPaved: false,
    engines: 2,
  },
  // ---- Class 3: Turboprop (L16) ----
  {
    id: 'cessna-208b',
    name: 'Cessna 208B Grand Caravan',
    msfsTitles: ['grand caravan', 'cessna 208', 'c 208'],
    class: 3,
    cargoKg: 1_100,
    cruiseKt: 180,
    rangeNm: 900,
    rentUsd: 3_600,
    priceUsd: 330_000,
    needsPaved: false,
  },
  {
    id: 'daher-kodiak-100',
    name: 'Daher Kodiak 100',
    msfsTitles: ['kodiak'],
    class: 3,
    cargoKg: 950,
    cruiseKt: 170,
    rangeNm: 1_000,
    rentUsd: 3_400,
    priceUsd: 310_000,
    minRunwayFt: 1_200,
    needsPaved: false,
  },
  {
    id: 'daher-tbm-930',
    name: 'Daher TBM 930',
    msfsTitles: ['tbm 930', 'tbm'],
    class: 3,
    cargoKg: 380,
    cruiseKt: 300,
    rangeNm: 1_300,
    rentUsd: 4_400,
    priceUsd: 400_000,
    needsPaved: true,
  },
  {
    id: 'beech-king-air-350',
    name: 'Beechcraft King Air 350i',
    msfsTitles: ['king air'],
    class: 3,
    cargoKg: 1_000,
    cruiseKt: 300,
    rangeNm: 1_500,
    burnKgPerHour: 320, // [D] ~700 lb/h, two PT6A-60A
    rentUsd: 5_200,
    priceUsd: 470_000,
    needsPaved: true,
    engines: 2,
  },
  {
    id: 'pilatus-pc6',
    name: 'Pilatus PC-6 Porter',
    msfsTitles: ['pc 6 porter', 'pilatus pc 6'],
    class: 3,
    cargoKg: 800,
    cruiseKt: 115,
    rangeNm: 450,
    burnKgPerHour: 115, // [D] ~250 lb/h
    rentUsd: 3_000,
    priceUsd: 280_000,
    minRunwayFt: 1_000,
    needsPaved: false,
  },
  {
    id: 'dhc-6-twin-otter',
    name: 'DHC-6 Twin Otter',
    msfsTitles: ['twin otter', 'dhc 6'],
    class: 3,
    cargoKg: 1_300,
    cruiseKt: 160,
    rangeNm: 750,
    burnKgPerHour: 270, // [D] ~600 lb/h, two PT6A
    rentUsd: 4_000,
    priceUsd: 380_000,
    minRunwayFt: 1_500,
    needsPaved: false,
    engines: 2,
  },
  // ---- Class 4: Light Jet (L22) ----
  {
    id: 'cessna-citation-cj4',
    name: 'Cessna Citation CJ4',
    msfsTitles: ['cj 4'],
    class: 4,
    cargoKg: 700,
    cruiseKt: 430,
    rangeNm: 2_000,
    burnKgPerHour: 550, // [D] ~1,200 lb/h at cruise
    rentUsd: 14_000,
    priceUsd: 1_400_000,
    needsPaved: true,
    engines: 2,
  },
  {
    id: 'honda-ha420',
    name: 'HondaJet HA-420',
    msfsTitles: ['hondajet', 'honda jet', 'ha 420'],
    class: 4,
    cargoKg: 520,
    cruiseKt: 400,
    rangeNm: 1_300,
    burnKgPerHour: 320, // [D] ~700 lb/h at cruise
    rentUsd: 12_500,
    priceUsd: 1_200_000,
    needsPaved: true,
    engines: 2,
  },
  // ---- Class 5: Medium Jet (L30) ----
  // [D] Narrow-body airliners sit in class 5 with the large business jets; class 6 is wide-bodies.
  {
    id: 'cessna-citation-longitude',
    name: 'Cessna Citation Longitude',
    msfsTitles: ['citation longitude', 'longitude'],
    class: 5,
    cargoKg: 1_100,
    cruiseKt: 470,
    rangeNm: 3_400,
    burnKgPerHour: 850, // [D] ~1,850 lb/h at cruise
    rentUsd: 48_000,
    priceUsd: 5_000_000,
    needsPaved: true,
    engines: 2,
  },
  {
    id: 'airbus-a320neo',
    name: 'Airbus A320neo',
    msfsTitles: ['a 320'],
    class: 5,
    cargoKg: 9_000,
    cruiseKt: 450,
    rangeNm: 3_300,
    rentUsd: 62_000,
    priceUsd: 6_200_000,
    needsPaved: true,
    engines: 2,
  },
  {
    id: 'boeing-737-max8',
    name: 'Boeing 737 MAX 8',
    msfsTitles: ['737'],
    class: 5,
    cargoKg: 9_500,
    cruiseKt: 450,
    rangeNm: 3_500,
    rentUsd: 64_000,
    priceUsd: 6_500_000,
    needsPaved: true,
    engines: 2,
  },
  // ---- Class 6: Heavy / Airliner (L40) ----
  {
    id: 'airbus-a310',
    name: 'Airbus A310',
    msfsTitles: ['a 310'],
    class: 6,
    cargoKg: 15_000,
    cruiseKt: 460,
    rangeNm: 4_000,
    rentUsd: 150_000,
    priceUsd: 15_000_000,
    needsPaved: true,
    engines: 2,
  },
  {
    id: 'boeing-787-10',
    name: 'Boeing 787-10',
    msfsTitles: ['787'],
    class: 6,
    cargoKg: 25_000,
    cruiseKt: 490,
    rangeNm: 6_300,
    rentUsd: 210_000,
    priceUsd: 21_000_000,
    needsPaved: true,
    engines: 2,
  },
  {
    id: 'boeing-747-8',
    name: 'Boeing 747-8',
    msfsTitles: ['747'],
    class: 6,
    cargoKg: 40_000,
    cruiseKt: 490,
    rangeNm: 7_700,
    burnKgPerHour: 10_000, // [D] four engines, ~10 t/h
    rentUsd: 250_000,
    priceUsd: 25_000_000,
    needsPaved: true,
    engines: 4,
  },
] as const satisfies readonly CatalogAircraft[];

/** Custom aircraft name and MSFS title rules (input validation, not gameplay numbers; M2 task 2c). */
export const CUSTOM_AIRCRAFT_RULES = {
  nameMinLength: 2,
  nameMaxLength: 40,
  /** The MSFS title is optional (empty = recognised only through ASSIGN). */
  titleMaxLength: 256,
} as const;

/** The catalogue entry with this id, or undefined. */
export function catalogAircraftById(id: string): CatalogAircraft | undefined {
  return (AIRCRAFT_CATALOGUE as readonly CatalogAircraft[]).find((a) => a.id === id);
}
