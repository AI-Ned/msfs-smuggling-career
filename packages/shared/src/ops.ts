/**
 * Patron special operations on offer (deep dive §3 "Special missions" [C]:
 * "Accept now or 'Not Now'"; BUILD_PLAN §6 M3 task 2c). Main decides what is
 * offered (engine ops/special-ops.ts, player.db `special_op`) and renders the
 * pitch; the renderer only shows the offers and sends ACCEPT NOW by id.
 * Times are Unix epoch ms (UTC).
 */

/** One operation on offer, as the Missions tab shows it. */
export interface SpecialOpOfferView {
  templateId: string;
  /** The operation's name (the logbook logs the run under it). */
  name: string;
  /** 1, 2 or 3 (the ladder's special job number). */
  opNumber: number;
  /** The level it was offered at. */
  level: number;
  /** The handler's pitch, rendered for this career. */
  pitch: string;
  /** Where it starts (the faction's home); null when the airport isn't in airports.db. */
  origin: { code: string; name: string } | null;
  /** The destination on the paperwork (a reveal may change it in flight). */
  destinationCode: string;
  tier: number;
  requiredClass: number;
  cargoKg: number;
  commodityId: string;
  payoutUsd: number;
  /** The XP lump (the job's base XP, graded as usual). */
  xp: number;
  /** How many steps the operation has (the checklist shows them once accepted). */
  stepCount: number;
  offeredAtMs: number;
}

/** What `ops:list` returns and `ops:updated` pushes. */
export interface SpecialOpsState {
  /** Ladder order; empty without a career or when nothing is on offer. */
  offers: SpecialOpOfferView[];
}
