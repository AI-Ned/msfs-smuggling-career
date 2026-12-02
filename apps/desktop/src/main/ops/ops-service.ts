/**
 * The patron special operations on offer (deep dive §3 "Special missions"
 * [C]: at L3, L6 and L11, "Accept now or 'Not Now'"; BUILD_PLAN §6 M3 task
 * 2c). The engine (ops/special-ops.ts) decides what is due and open; this
 * service stores the offers (player.db `special_op`, migration 17), pages the
 * handler's pitch once per new offer, builds the Missions tab's offer views,
 * and turns ACCEPT NOW into RunService.acceptOperation.
 *
 * - sync(): offers every due op the career has no record of (stored with
 *   offered_at = now, then paged), then pushes the state if it changed. The
 *   host calls it at launch (a save already past L3/L6/L11 gets its offers),
 *   when a career is created, and on every run push (a level-up, a run that
 *   started or ended). A key (career, level, active operation) skips the
 *   player.db read when none of those changed.
 * - NOT NOW is the renderer's alone: nothing is written, the offer stays.
 * - accept(id): the id must be open now (main never trusts the renderer);
 *   the template is resolved against airports.db and starts at the faction's
 *   home (or its fixed origin). Then the normal accept checks run (no other
 *   run, at the origin or `force`, aircraft class, cargo, rent). Refusals that
 *   aren't the run engine's (not on offer, airports missing) answer
 *   `jobNotFound`.
 * - Completion is marked by the run's own commit (RunCommit
 *   specialOpCompleted); a failed or abandoned op is open again once its run
 *   ended ([D] the patron gives you another go).
 *
 * Nothing here touches the sim.
 */
import { balance, factionById, MISSION_TEMPLATES, type Balance, type MissionTemplate } from '@smuggler/content';
import { dueNewOffers, openSpecialOps, resolveTemplate, type AirportLookup, type OpenSpecialOp } from '@smuggler/engine';
import type { BoardAirport, CareerIdentity, RunAcceptFailure, RunAcceptOptions, RunAcceptResult, SpecialOpOfferView, SpecialOpsState } from '@smuggler/shared';
import type { SpecialOpStore } from '../db/special-op-store';
import type { RunService } from '../run/run-service';

export interface OpsServiceOptions {
  store: SpecialOpStore;
  getIdentity: () => CareerIdentity | null;
  /** The career level now. */
  getLevel: () => number;
  /** The active run's operation (its template id); null without a run or for a board job. */
  getActiveTemplateId: () => string | null;
  /** Airport codes → airports (airports.db); null when it isn't available. */
  lookup: AirportLookup | null;
  run: Pick<RunService, 'acceptOperation' | 'getState'>;
  /** Pages a new offer's pitch (PagerService.specialOpOffer). */
  page?: (pitch: string) => void;
  /** Renders a pitch for this career (PagerService.renderPitch); null: shown as written. */
  renderPitch?: (pitch: string) => string | null;
  onUpdate: (state: SpecialOpsState) => void;
  now?: () => number;
  log?: (message: string) => void;
  /** The templates; content MISSION_TEMPLATES when absent (tests may pass others). */
  templates?: readonly MissionTemplate[];
}

export class OpsService {
  private readonly store: SpecialOpStore;
  private readonly getIdentity: () => CareerIdentity | null;
  private readonly getLevel: () => number;
  private readonly getActiveTemplateId: () => string | null;
  private readonly lookup: AirportLookup | null;
  private readonly run: Pick<RunService, 'acceptOperation' | 'getState'>;
  private readonly page: (pitch: string) => void;
  private readonly renderPitch: (pitch: string) => string | null;
  private readonly onUpdate: (state: SpecialOpsState) => void;
  private readonly now: () => number;
  private readonly log: (message: string) => void;
  private readonly templates: readonly MissionTemplate[];
  /** What the last sync saw (career, level, active operation); a sync with the same key does nothing. */
  private syncedKey: string | null = null;
  /** The state last pushed, serialised. */
  private pushedJson = '';

  constructor(opts: OpsServiceOptions) {
    this.store = opts.store;
    this.getIdentity = opts.getIdentity;
    this.getLevel = opts.getLevel;
    this.getActiveTemplateId = opts.getActiveTemplateId;
    this.lookup = opts.lookup;
    this.run = opts.run;
    this.page = opts.page ?? (() => {});
    this.renderPitch = opts.renderPitch ?? (() => null);
    this.onUpdate = opts.onUpdate;
    this.now = opts.now ?? (() => Date.now());
    this.log = opts.log ?? (() => {});
    this.templates = opts.templates ?? MISSION_TEMPLATES;
  }

  /** The offers on the Missions tab (empty without a career). */
  getState(): SpecialOpsState {
    const identity = this.getIdentity();
    if (!identity) return { offers: [] };
    return { offers: this.open(identity).map((o) => this.viewOf(o, identity)) };
  }

  /** Offers what became due and pushes when the offers changed (see the class notes). Never throws. */
  sync(): void {
    const identity = this.getIdentity();
    const key = identity ? `${identity.careerId}|${this.getLevel()}|${this.getActiveTemplateId() ?? '-'}` : 'none';
    if (key === this.syncedKey) return;
    this.syncedKey = key;
    try {
      if (identity) this.offerDue(identity);
      this.push();
    } catch (err) {
      // Retried on the next sync.
      this.syncedKey = null;
      this.log(`[ops] could not update the special operations: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** ACCEPT NOW (see the class notes). */
  accept(templateId: string, options: RunAcceptOptions = {}): RunAcceptResult {
    const identity = this.getIdentity();
    const open = identity ? this.open(identity).find((o) => o.template.id === templateId) : undefined;
    if (!identity || !open) {
      this.log(`[ops] ${templateId} is not on offer`);
      return this.refuse('jobNotFound');
    }
    const lookup = this.lookup;
    const resolution = lookup ? resolveTemplate(open.template, lookup) : null;
    const origin = lookup ? this.originOf(open.template, identity, lookup) : null;
    if (!resolution?.ok || !origin) {
      const missing = resolution && !resolution.ok ? resolution.missing.join(', ') : 'airports.db unavailable';
      this.log(`[ops] ${templateId} can't be resolved (${missing || 'origin missing'})`);
      return this.refuse('jobNotFound');
    }
    const result = this.run.acceptOperation(resolution.resolved, origin, options);
    this.log(`[ops] accept ${templateId}: ${result.ok ? 'started' : result.reason}`);
    if (result.ok) this.sync();
    return result;
  }

  private offerDue(identity: CareerIdentity): void {
    const fresh = dueNewOffers(identity.factionId, this.getLevel(), this.store.records(identity.careerId), this.templates);
    if (fresh.length === 0) return;
    this.store.offer(
      identity.careerId,
      fresh.map((t) => t.id),
      this.now(),
    );
    for (const t of fresh) {
      this.log(`[ops] offered ${t.id} (${t.name})`);
      if (t.patron) this.page(t.patron.pitch);
    }
  }

  private open(identity: CareerIdentity): OpenSpecialOp[] {
    return openSpecialOps(identity.factionId, this.getLevel(), this.store.records(identity.careerId), this.getActiveTemplateId(), this.templates);
  }

  /** Where the op starts: its fixed origin, or the faction's home; null when unknown (a `current` origin isn't offered). */
  private originOf(t: MissionTemplate, identity: CareerIdentity, lookup: AirportLookup): BoardAirport | null {
    switch (t.origin.kind) {
      case 'fixed':
        return lookup(t.origin.airport);
      case 'home': {
        const home = factionById(identity.factionId)?.homeCode;
        return home ? lookup(home) : null;
      }
      case 'current':
        return null;
    }
  }

  private viewOf(o: OpenSpecialOp, identity: CareerIdentity): SpecialOpOfferView {
    const t = o.template;
    const rewards: Balance['missionTemplates']['rewards'] = balance.missionTemplates.rewards;
    const reward = rewards[t.reward];
    const origin = this.lookup ? this.originOf(t, identity, this.lookup) : null;
    const pitch = t.patron?.pitch ?? '';
    return {
      templateId: t.id,
      name: t.name,
      opNumber: o.opNumber,
      level: o.level,
      pitch: this.renderPitch(pitch) ?? pitch,
      origin: origin ? { code: origin.code, name: origin.name } : null,
      destinationCode: t.destination,
      tier: t.tier,
      requiredClass: t.requiredClass,
      cargoKg: t.cargoKg,
      commodityId: t.commodityId,
      payoutUsd: reward?.cashUsd ?? 0,
      xp: reward?.xp ?? 0,
      stepCount: t.steps.length,
      offeredAtMs: o.record.offeredAtMs,
    };
  }

  private push(): void {
    const state = this.getState();
    const json = JSON.stringify(state);
    if (json === this.pushedJson) return;
    this.pushedJson = json;
    this.onUpdate(state);
  }

  private refuse(reason: RunAcceptFailure): RunAcceptResult {
    return { ok: false, reason, distanceNm: null, rent: null, state: this.run.getState() };
  }
}
