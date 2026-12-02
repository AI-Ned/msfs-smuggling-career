/**
 * Labs and safehouses (M7 item 1; deep dive §9 [C/S]). The stored state
 * (Lab, Safehouse) and the Lab tab's / Safehouses app's views. The rules are
 * pure engine functions (@smuggler/engine labs/labs.ts); main hosts them
 * (LabService) and the renderer shows the views. Money in whole USD, times
 * Unix epoch ms (UTC).
 */

export const LAB_LINE_NUMBERS = [1, 2, 3, 4] as const;
export type LabLine = (typeof LAB_LINE_NUMBERS)[number];

export const LAB_TIERS = [1, 2, 3] as const;
export type LabTier = (typeof LAB_TIERS)[number];

export const LAB_STATUSES = ['running', 'paused'] as const;
export type LabStatus = (typeof LAB_STATUSES)[number];

/** One lab as stored (player.db `lab`, migration 29). */
export interface Lab {
  id: string;
  line: LabLine;
  tier: LabTier;
  /** The airport (airports.db player-facing code); its batches go into the stash there. */
  code: string;
  status: LabStatus;
  /** Start of the current period: the batch in progress (running) or the idle-upkeep period (paused). */
  periodStartMs: number;
  /** The fraction of a unit carried to the next batch (0 ≤ carry < 1; yield modifiers make fractions). */
  carryUnits: number;
  /** Build cost + upgrades paid, whole USD (the demolish refund's base). */
  investedUsd: number;
  builtAtMs: number;
}

/** One safehouse as stored (player.db `safehouse`, migration 29). */
export interface Safehouse {
  id: string;
  code: string;
  /** ISO 3166-1 alpha-2 (one safehouse per country). */
  country: string;
  priceUsd: number;
  boughtAtMs: number;
}

export interface LabsState {
  labs: Lab[];
  safehouses: Safehouse[];
}

/** Why building a line where you stand is greyed out (content LAB_TEXT.blocks). */
export type LabBlock = 'noCareer' | 'tabLocked' | 'lineLocked' | 'runActive' | 'noLocation' | 'contested' | 'notControlled' | 'alreadyBuilt' | 'needsSafehouse' | 'cannotAfford';

/** Why a lab command was refused (content LAB_TEXT.failure). */
export type LabFailure = LabBlock | 'notFound' | 'maxTier' | 'alreadyPaused' | 'notPaused' | 'cannotMove' | 'sameAirport' | 'notDiscovered' | 'error';

/** Why buying a safehouse where you stand is greyed out (content LAB_TEXT.safehouses.blocks). */
export type SafehouseBlock = 'noCareer' | 'locked' | 'runActive' | 'noLocation' | 'contested' | 'noOffer' | 'offerLocked' | 'alreadyOwned' | 'cannotAfford';

/** Why a safehouse command was refused (content LAB_TEXT.safehouses.failure). */
export type SafehouseFailure = SafehouseBlock | 'notFound' | 'error';

/** What a batch's yield is made of (deep dive §9 "Yield modifiers"). */
export interface LabYieldView {
  /** Units per batch at the lab's tier before modifiers. */
  baseUnits: number;
  /** The territory bonus's lab production share (+10% / +20% at 31+ / 50+ airports controlled). */
  territoryBonus: number;
  /** Σ Foremen stationed at the airport (+15% × skill/100 each). */
  foremanBonus: number;
  /** Extra units per batch from your hold there (Fortified +1). */
  extraUnits: number;
  /** Units per batch with every modifier (may be fractional; the fraction carries to the next batch). */
  unitsPerBatch: number;
}

/** One lab as the Lab tab shows it. */
export interface LabView {
  id: string;
  line: LabLine;
  name: string;
  productId: string;
  productName: string;
  tier: LabTier;
  maxTier: LabTier;
  code: string;
  airportName: string | null;
  status: LabStatus;
  /** Share of the current period gone (0–1). */
  progress: number;
  /** When the current period ends (a batch lands, or an idle charge is due). */
  periodEndsAtMs: number;
  yield: LabYieldView;
  upkeepUsd: number;
  pausedUpkeepUsd: number;
  /** The next tier's cost; null at the top tier. */
  upgradeCostUsd: number | null;
  /** What tearing it down would pay back now (50% of invested). */
  refundUsd: number;
  /** The flat relocation fee; null when the line can't move (line 4). */
  relocateFeeUsd: number | null;
  investedUsd: number;
  /** Units of the product in the stash at its airport (the lab-stash dispatch source). */
  stashUnits: number;
}

/** One line on the Lab tab: its unlock and, where you stand, whether it can be built. */
export interface LabLineView {
  line: LabLine;
  name: string;
  tab: string;
  blurb: string;
  productId: string;
  productName: string;
  unlockLevel: number;
  unlocked: boolean;
  needsSafehouse: boolean;
  buildCostUsd: number;
  /** Why building it where you stand is greyed out; null: BUILD is open. */
  buildBlock: LabBlock | null;
}

export interface SafehouseView {
  id: string;
  code: string;
  airportName: string | null;
  country: string;
  countryName: string;
  priceUsd: number;
  resaleUsd: number;
  /** A line-4 lab stands there (selling removes it). */
  smelterId: string | null;
  /** That lab's refund if the sale removes it. */
  smelterRefundUsd: number;
}

export interface SafehouseOfferView {
  country: string;
  countryName: string;
  level: number;
  priceUsd: number;
  unlocked: boolean;
  owned: boolean;
}

export interface SafehousesView {
  open: boolean;
  unlockLevel: number;
  owned: SafehouseView[];
  offers: SafehouseOfferView[];
  /** Buying where you stand: the offer for this country (null when none) and why it's greyed out. */
  here: { country: string | null; offer: SafehouseOfferView | null; block: SafehouseBlock | null };
}

/** The Lab tab's and the Safehouses app's whole view (what `labs:get` returns). */
export interface LabsView {
  nowMs: number;
  level: number;
  hasCareer: boolean;
  tabOpen: boolean;
  tabLevel: number;
  locationCode: string | null;
  locationName: string | null;
  cashUsd: number;
  batchHours: number;
  lines: LabLineView[];
  labs: LabView[];
  /** Known airports a lab may move to (code and name), sorted by code. */
  relocateTargets: { code: string; name: string }[];
  safehouses: SafehousesView;
}

export type LabResult = { ok: true; view: LabsView } | { ok: false; reason: LabFailure; view: LabsView };
export type SafehouseResult = { ok: true; view: LabsView } | { ok: false; reason: SafehouseFailure; view: LabsView };

/** The Map airport panel's lab block (M7): your labs and safehouse at a field. */
export interface MapLabsAtField {
  labs: { id: string; line: LabLine; name: string; tier: LabTier; status: LabStatus }[];
  safehouse: boolean;
}
