/**
 * Patron special operations: which are offered (deep dive §3 "Special
 * missions" [C]: patron special ops at L3, L6 and L11, "Accept now or 'Not
 * Now'"; §1 level table; BUILD_PLAN §6 M3 task 2c). Pure: the operations come
 * from @smuggler/content (missionTemplates.ts, the templates with a `patron`
 * block), their levels from the unlock ladder (specialOp.1/.2/.3), and the
 * host passes the career's stored records (player.db `special_op`).
 *
 * Rules:
 * - An op is DUE for a career once its level reaches the op's rung (the
 *   ladder level of its unlockId) and its faction is the career's. A due op
 *   without a record is offered now: the host stores a record (offered_at)
 *   and pages the handler's pitch once. Reaching L3/L6/L11 and loading a save
 *   that is already past them both go through this (dueNewOffers).
 * - An op is OPEN (on the Missions tab) while it has a record that isn't
 *   completed and it isn't the active run's operation. NOT NOW changes
 *   nothing, so the offer simply stays open.
 * - [D] An op whose run failed (opFailed at the destination, a crash that
 *   failed the job, or ABANDON) is open again once that run ended: the patron
 *   gives you another go. Only a completed run marks it done (host:
 *   RunCommit.specialOpCompleted, in the run's own transaction).
 * - Examples (content EXAMPLE_MISSION_TEMPLATES) have no `patron` block and
 *   aren't in MISSION_TEMPLATES, so they are never due, open or accepted.
 */
import { MISSION_TEMPLATES, unlockById, type MissionTemplate, type SpecialOpUnlockId, SPECIAL_OP_UNLOCK_IDS } from '@smuggler/content';

/** A career's stored record of one op (player.db special_op). Times: Unix epoch ms (UTC). */
export interface SpecialOpRecord {
  templateId: string;
  offeredAtMs: number;
  /** Set once a run of it completed; null while it is still on offer. */
  completedAtMs: number | null;
}

/** An op on offer with its record and its number on the ladder (1–3). */
export interface OpenSpecialOp {
  template: MissionTemplate;
  record: SpecialOpRecord;
  opNumber: number;
  level: number;
}

/** The level an op is offered at (its rung's level), or null for a template that isn't a patron op. */
export function specialOpLevel(t: MissionTemplate): number | null {
  if (!t.patron) return null;
  return unlockById(t.patron.unlockId)?.level ?? null;
}

/** The op's number on the ladder: 1, 2 or 3 (null for a template that isn't a patron op). */
export function specialOpNumber(t: MissionTemplate): number | null {
  if (!t.patron) return null;
  const i = (SPECIAL_OP_UNLOCK_IDS as readonly SpecialOpUnlockId[]).indexOf(t.patron.unlockId);
  return i < 0 ? null : i + 1;
}

/** The faction's patron ops due at `level` (rung level ≤ level), in ladder order. */
export function dueSpecialOps(factionId: string, level: number, templates: readonly MissionTemplate[] = MISSION_TEMPLATES): MissionTemplate[] {
  const out: { t: MissionTemplate; level: number }[] = [];
  for (const t of templates) {
    if (t.patron?.factionId !== factionId) continue;
    const at = specialOpLevel(t);
    if (at !== null && level >= at) out.push({ t, level: at });
  }
  return out.sort((a, b) => a.level - b.level || (specialOpNumber(a.t) ?? 0) - (specialOpNumber(b.t) ?? 0)).map((x) => x.t);
}

/** The due ops that have no record yet: to offer (store and page) now. */
export function dueNewOffers(
  factionId: string,
  level: number,
  records: readonly SpecialOpRecord[],
  templates: readonly MissionTemplate[] = MISSION_TEMPLATES,
): MissionTemplate[] {
  const known = new Set(records.map((r) => r.templateId));
  return dueSpecialOps(factionId, level, templates).filter((t) => !known.has(t.id));
}

/**
 * The ops on offer (see the module rules): recorded, not completed, due for
 * this faction at this level, and not the active run's operation. Ladder order.
 */
export function openSpecialOps(
  factionId: string,
  level: number,
  records: readonly SpecialOpRecord[],
  activeTemplateId: string | null,
  templates: readonly MissionTemplate[] = MISSION_TEMPLATES,
): OpenSpecialOp[] {
  const byId = new Map(records.map((r) => [r.templateId, r]));
  const out: OpenSpecialOp[] = [];
  for (const t of dueSpecialOps(factionId, level, templates)) {
    const record = byId.get(t.id);
    if (!record || record.completedAtMs !== null || t.id === activeTemplateId) continue;
    out.push({ template: t, record, opNumber: specialOpNumber(t) ?? 0, level: specialOpLevel(t) ?? 0 });
  }
  return out;
}
