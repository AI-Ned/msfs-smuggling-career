/**
 * Settings → Sandbox in the main process (M8 item 2; engine
 * sandbox/sandbox.ts holds the rules). The options are kept per career in
 * player.db's `settings` key/value table (migration 7), one key per career id
 * (`sandbox:<careerId>`, value { flags, used }); no new migration. A missing
 * or malformed value is every option off and not used.
 *
 * - set(): validated patch (known flags, booleans only); saved, then the
 *   hosts are told (board regeneration, the Showroom). A run keeps Fly Any Class as it was at accept.
 * - grant(): [D] one call is one grant (the renderer asks for a confirmation
 *   first). The `used` mark is saved BEFORE the grant's commit, so a grant can
 *   never be taken without the career being marked; a failed commit leaves the
 *   mark (it is sticky anyway) and no cash.
 * - isUsed(): the sticky mark the online client reads; while it is set the
 *   career is offline (user decision 2026-12-02; OnlineService's gate).
 * - While a Crews load is active (hasActiveCrewLoad), set() refuses to turn
 *   any option on and grant() refuses: the career would go offline with a
 *   load it could no longer hand back. Turning options off is always allowed.
 */
import { balance } from '@smuggler/content';
import { NO_SANDBOX, parseSandboxFlags, sandboxUsedAfter } from '@smuggler/engine';
import { isSandboxFlagKey, SANDBOX_FLAG_KEYS, type SandboxFlags, type SandboxGrantResult, type SandboxSetResult, type SandboxState } from '@smuggler/shared';
import type { KeyValueSettings } from '../preferences/preferences';

/** One career's stored sandbox. */
export interface StoredSandbox {
  flags: SandboxFlags;
  used: boolean;
}

export interface SandboxStore {
  load(careerId: string): StoredSandbox;
  save(careerId: string, value: StoredSandbox, atMs: number): void;
}

/** The settings key of a career's sandbox. */
export function sandboxKey(careerId: string): string {
  return `sandbox:${careerId}`;
}

/** The sandbox over any KeyValueSettings (player.db, or memory without one). */
export function sandboxStore(kv: KeyValueSettings): SandboxStore {
  return {
    load: (careerId) => {
      const raw = kv.read([sandboxKey(careerId)]).get(sandboxKey(careerId));
      const r = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
      const flags = parseSandboxFlags(r['flags']);
      return { flags, used: sandboxUsedAfter(r['used'] === true, flags) };
    },
    save: (careerId, value, atMs) => kv.write([[sandboxKey(careerId), { flags: value.flags, used: value.used }]], atMs),
  };
}

/** A sandbox:set argument: only known flags with boolean values pass; anything else throws. */
export function parseSandboxPatch(raw: unknown): Partial<SandboxFlags> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new TypeError('sandbox:set needs an object');
  const out: Partial<SandboxFlags> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!isSandboxFlagKey(key)) throw new TypeError(`sandbox:set: unknown option ${key}`);
    if (typeof value !== 'boolean') throw new TypeError(`sandbox:set: ${key} must be true or false`);
    out[key] = value;
  }
  return out;
}

/** What the grant needs from the run (RunService.takeSandboxGrant: one commit with its ledger row). */
export interface SandboxGrantHost {
  takeSandboxGrant(): boolean;
}

export interface SandboxServiceOptions {
  store: SandboxStore;
  /** The current career; null before onboarding (nothing can be changed then). */
  getCareerId: () => string | null;
  grantHost: SandboxGrantHost;
  /** main → renderer push. */
  onUpdate: (state: SandboxState) => void;
  /** The flags changed (saved): regenerate the board and refresh the Showroom. */
  onFlagsChange?: (flags: SandboxFlags, previous: SandboxFlags) => void;
  /** The career was just marked as a sandbox career (it goes offline): the online views are pushed again. */
  onUsed?: () => void;
  /** A Crews load is claimed or loaded (MpService.hasActiveLoad): no option goes on and no grant is taken. Default: never. */
  hasActiveCrewLoad?: () => boolean;
  now?: () => number;
  log?: (message: string) => void;
}

export class SandboxService {
  private readonly opts: SandboxServiceOptions;
  private readonly now: () => number;
  private readonly log: (message: string) => void;
  private cached: { careerId: string; value: StoredSandbox } | null = null;

  constructor(opts: SandboxServiceOptions) {
    this.opts = opts;
    this.now = opts.now ?? (() => Date.now());
    this.log = opts.log ?? (() => {});
  }

  /** The career's stored sandbox (read once per career); null without a career. */
  private current(): { careerId: string; value: StoredSandbox } | null {
    const careerId = this.opts.getCareerId();
    if (careerId === null) return null;
    if (this.cached?.careerId !== careerId) {
      let value: StoredSandbox = { flags: { ...NO_SANDBOX }, used: false };
      try {
        value = this.opts.store.load(careerId);
      } catch (err) {
        this.log(`[sandbox] could not read the sandbox options: ${err instanceof Error ? err.message : String(err)}`);
      }
      this.cached = { careerId, value };
    }
    return this.cached;
  }

  /** The career's flags (all off without a career). */
  flags(): SandboxFlags {
    return { ...(this.current()?.value.flags ?? NO_SANDBOX) };
  }

  /** The sticky "sandbox used" mark (false without a career). */
  isUsed(): boolean {
    return this.current()?.value.used ?? false;
  }

  getState(): SandboxState {
    const cur = this.current();
    return { hasCareer: cur !== null, flags: this.flags(), used: cur?.value.used ?? false, grantUsd: balance.sandbox.grantUsd };
  }

  /** Applies a validated patch (parseSandboxPatch); saves and tells the hosts when anything changed. */
  set(patch: Partial<SandboxFlags>): SandboxSetResult {
    const cur = this.current();
    if (!cur) return { ok: true, state: this.getState() };
    const previous = cur.value.flags;
    const flags: SandboxFlags = { ...previous, ...patch };
    const turnsOn = SANDBOX_FLAG_KEYS.some((key) => flags[key] && !previous[key]);
    if (turnsOn && this.crewLoadActive()) return { ok: false, reason: 'crewLoad', state: this.getState() };
    const used = sandboxUsedAfter(cur.value.used, flags);
    if (JSON.stringify(flags) === JSON.stringify(previous) && used === cur.value.used) return { ok: true, state: this.getState() };
    const value: StoredSandbox = { flags, used };
    try {
      this.opts.store.save(cur.careerId, value, this.now());
    } catch (err) {
      this.log(`[sandbox] could not save the sandbox options: ${err instanceof Error ? err.message : String(err)}`);
      throw err;
    }
    this.cached = { careerId: cur.careerId, value };
    this.log(`[sandbox] options: ${Object.entries(flags).filter(([, v]) => v).map(([k]) => k).join(', ') || 'all off'}`);
    this.opts.onFlagsChange?.({ ...flags }, { ...previous });
    if (used && !cur.value.used) this.opts.onUsed?.();
    const state = this.getState();
    this.opts.onUpdate(state);
    return { ok: true, state };
  }

  private crewLoadActive(): boolean {
    if (this.opts.hasActiveCrewLoad?.() !== true) return false;
    this.log('[sandbox] refused: a Crews load is active');
    return true;
  }

  /** One cash grant (see the module notes). */
  grant(): SandboxGrantResult {
    const cur = this.current();
    if (!cur) return { ok: false, reason: 'noCareer', state: this.getState() };
    if (this.crewLoadActive()) return { ok: false, reason: 'crewLoad', state: this.getState() };
    if (!cur.value.used) {
      const value: StoredSandbox = { flags: cur.value.flags, used: true };
      try {
        this.opts.store.save(cur.careerId, value, this.now());
      } catch (err) {
        this.log(`[sandbox] could not mark the career as sandbox: ${err instanceof Error ? err.message : String(err)}`);
        return { ok: false, reason: 'error', state: this.getState() };
      }
      this.cached = { careerId: cur.careerId, value };
      this.opts.onUsed?.();
    }
    const ok = this.opts.grantHost.takeSandboxGrant();
    const state = this.getState();
    this.opts.onUpdate(state);
    return ok ? { ok: true, state } : { ok: false, reason: 'error', state };
  }

  /** The career changed (onboarding): re-read and push. */
  refresh(): void {
    this.cached = null;
    this.opts.onUpdate(this.getState());
  }
}
