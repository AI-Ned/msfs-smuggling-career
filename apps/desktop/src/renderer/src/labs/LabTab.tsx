import { LAB_TEXT } from '@smuggler/content';
import type { LabFailure, LabLine, LabLineView, LabResult, LabsView, LabView, SmugglerApi } from '@smuggler/shared';
import { useState } from 'react';
import { fmtMinutes, fmtPercent, fmtUsd } from '../format';
import { useClock, useLabsState } from './use-labs-state';

/** Units with up to two decimals (yield modifiers make fractions): 3.45 → "3.45", 5 → "5". */
export function fmtUnits(units: number): string {
  return units.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

/** A share as a whole or one-decimal percent: 0.175 → "17.5%". */
function fmtShare(share: number): string {
  return `${(share * 100).toLocaleString('en-US', { maximumFractionDigits: 1 })}%`;
}

/** Which confirmation is open on a lab card. */
export type LabConfirm = { kind: 'pause' | 'relocate' | 'demolish'; labId: string };

export interface LabTabProps {
  api: SmugglerApi | undefined;
  /** Start with this view instead of asking main (render tests). */
  initialView?: LabsView | null;
}

/** The Lab tab (deep dive §9; M7 item 1): loads the LabsView, follows its pushes, and runs build, upgrade, pause, resume, relocate and tear down. */
export function LabTab({ api, initialView = null }: LabTabProps) {
  const [view, setView] = useLabsState(api, initialView);
  const [failure, setFailure] = useState<LabFailure | null>(null);
  const [busy, setBusy] = useState(false);
  const done = (result: LabResult): void => {
    setBusy(false);
    setView(result.view);
    setFailure(result.ok ? null : result.reason);
  };
  const failed = (err: unknown): void => {
    console.error('labs request failed', err);
    setBusy(false);
    setFailure('error');
  };
  const run = (call: () => Promise<LabResult>): void => {
    setBusy(true);
    call().then(done, failed);
  };
  return (
    <LabPanel
      view={view}
      failure={failure}
      busy={busy}
      onBuild={api ? (line) => run(() => api.buildLab(line)) : undefined}
      onUpgrade={api ? (id) => run(() => api.upgradeLab(id)) : undefined}
      onPause={api ? (id) => run(() => api.pauseLab(id)) : undefined}
      onResume={api ? (id) => run(() => api.resumeLab(id)) : undefined}
      onRelocate={api ? (id, code) => run(() => api.relocateLab(id, code)) : undefined}
      onDemolish={api ? (id) => run(() => api.demolishLab(id)) : undefined}
    />
  );
}

export interface LabPanelProps {
  view: LabsView | null;
  failure?: LabFailure | null;
  busy?: boolean;
  onBuild?: ((line: LabLine) => void) | undefined;
  onUpgrade?: ((labId: string) => void) | undefined;
  onPause?: ((labId: string) => void) | undefined;
  onResume?: ((labId: string) => void) | undefined;
  onRelocate?: ((labId: string, destCode: string) => void) | undefined;
  onDemolish?: ((labId: string) => void) | undefined;
  /** Start with this confirmation open (render tests). */
  initialConfirm?: LabConfirm | null;
}

/** The Lab tab's body: the locked line, or where you stand, the lines you can build here and your workshops. */
export function LabPanel({ view, failure = null, busy = false, onBuild, onUpgrade, onPause, onResume, onRelocate, onDemolish, initialConfirm = null }: LabPanelProps) {
  const [confirm, setConfirm] = useState<LabConfirm | null>(initialConfirm);
  const now = useClock(view?.nowMs ?? 0);
  if (!view) return <h1>{LAB_TEXT.heading}</h1>;
  if (!view.hasCareer || !view.tabOpen) {
    return (
      <>
        <h1>{LAB_TEXT.heading}</h1>
        <p className="placeholder">{view.hasCareer ? LAB_TEXT.locked(view.tabLevel) : LAB_TEXT.noCareer}</p>
      </>
    );
  }
  const close = (): void => setConfirm(null);
  return (
    <>
      <h1>{LAB_TEXT.heading}</h1>
      <p className="muted">{LAB_TEXT.intro}</p>
      <p className="muted">{view.locationCode ? LAB_TEXT.location(view.locationCode, view.locationName ?? '') : LAB_TEXT.noLocation}</p>
      {failure && (
        <p className="lab-failure" role="alert">
          {LAB_TEXT.failure[failure]}
        </p>
      )}
      <section className="lab-build" aria-label={LAB_TEXT.buildHeading}>
        <h2>{LAB_TEXT.buildHeading}</h2>
        <div className="lab-lines">
          {view.lines.map((line) => (
            <LabLineCard key={line.line} line={line} busy={busy} onBuild={onBuild ? () => onBuild(line.line) : undefined} />
          ))}
        </div>
      </section>
      <section className="lab-list" aria-label={LAB_TEXT.yourLabs}>
        <h2>{LAB_TEXT.yourLabs}</h2>
        {view.labs.length === 0 && <p className="muted">{LAB_TEXT.none}</p>}
        <div className="lab-cards">
          {view.labs.map((lab) => (
            <LabCard
              key={lab.id}
              lab={lab}
              nowMs={now}
              batchMs={view.batchHours * 3_600_000}
              targets={view.relocateTargets.filter((t) => t.code !== lab.code)}
              busy={busy}
              confirm={confirm?.labId === lab.id ? confirm.kind : null}
              onAsk={(kind) => setConfirm({ kind, labId: lab.id })}
              onCancel={close}
              onUpgrade={onUpgrade ? () => onUpgrade(lab.id) : undefined}
              onPause={
                onPause
                  ? () => {
                      close();
                      onPause(lab.id);
                    }
                  : undefined
              }
              onResume={onResume ? () => onResume(lab.id) : undefined}
              onRelocate={
                onRelocate
                  ? (code) => {
                      close();
                      onRelocate(lab.id, code);
                    }
                  : undefined
              }
              onDemolish={
                onDemolish
                  ? () => {
                      close();
                      onDemolish(lab.id);
                    }
                  : undefined
              }
            />
          ))}
        </div>
      </section>
    </>
  );
}

function LabLineCard({ line, busy, onBuild }: { line: LabLineView; busy: boolean; onBuild: (() => void) | undefined }) {
  return (
    <article className={line.unlocked ? 'lab-line' : 'lab-line lab-line-locked'} aria-label={line.name}>
      <header>
        <span className="chip">{line.tab}</span> <strong>{line.name}</strong>
      </header>
      <p className="muted">{line.blurb}</p>
      <p>{line.productName}</p>
      {line.needsSafehouse && <p className="muted">{LAB_TEXT.needsSafehouseNote}</p>}
      {!line.unlocked ? (
        <p className="muted">{LAB_TEXT.lineLocked(line.unlockLevel)}</p>
      ) : (
        <>
          <button type="button" disabled={!onBuild || busy || line.buildBlock !== null} onClick={onBuild}>
            {LAB_TEXT.buildButton(fmtUsd(line.buildCostUsd))}
          </button>
          {line.buildBlock && <p className="muted lab-block">{LAB_TEXT.blocks[line.buildBlock]}</p>}
        </>
      )}
    </article>
  );
}

interface LabCardProps {
  lab: LabView;
  nowMs: number;
  batchMs: number;
  targets: { code: string; name: string }[];
  busy: boolean;
  confirm: LabConfirm['kind'] | null;
  onAsk: (kind: LabConfirm['kind']) => void;
  onCancel: () => void;
  onUpgrade: (() => void) | undefined;
  onPause: (() => void) | undefined;
  onResume: (() => void) | undefined;
  onRelocate: ((destCode: string) => void) | undefined;
  onDemolish: (() => void) | undefined;
}

/** The yield's parts as the card words them: "base 3 · territory +10% · foreman +12%". */
export function labYieldParts(lab: LabView): string {
  const y = lab.yield;
  const t = LAB_TEXT.yieldParts;
  const parts = [t.base(y.baseUnits)];
  if (y.territoryBonus > 0) parts.push(t.territory(fmtShare(y.territoryBonus)));
  if (y.foremanBonus > 0) parts.push(t.foreman(fmtShare(y.foremanBonus)));
  if (y.extraUnits > 0) parts.push(t.fortified(y.extraUnits));
  return parts.join(' · ');
}

function LabCard({ lab, nowMs, batchMs, targets, busy, confirm, onAsk, onCancel, onUpgrade, onPause, onResume, onRelocate, onDemolish }: LabCardProps) {
  const remainingMs = Math.max(0, lab.periodEndsAtMs - nowMs);
  const progress = batchMs > 0 ? Math.min(1, Math.max(0, 1 - remainingMs / batchMs)) : lab.progress;
  const running = lab.status === 'running';
  const fixed = lab.relocateFeeUsd === null;
  return (
    <article className={running ? 'lab-card' : 'lab-card lab-card-paused'} aria-label={`${lab.name} ${lab.code}`}>
      <header>
        <strong>{lab.name}</strong> <span className="chip">{LAB_TEXT.status[lab.status]}</span>
        <span className="muted"> {LAB_TEXT.tier(lab.tier, lab.maxTier)}</span>
      </header>
      <p className="muted">{LAB_TEXT.at(lab.code, lab.airportName)}</p>
      <div className="lab-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={running ? Math.round(progress * 100) : 0}>
        <div className="lab-progress-fill" style={{ width: `${running ? Math.round(progress * 100) : 0}%` }} />
      </div>
      <p>{running ? LAB_TEXT.progress(fmtPercent(progress)) : LAB_TEXT.pausedProgress}</p>
      <p className="muted">{running ? LAB_TEXT.nextBatch(fmtMinutes(remainingMs / 1000)) : LAB_TEXT.nextPausedCharge(fmtMinutes(remainingMs / 1000))}</p>
      <p>{LAB_TEXT.perBatch(fmtUnits(lab.yield.unitsPerBatch), lab.productName)}</p>
      <p className="muted lab-yield">{labYieldParts(lab)}</p>
      <p className="muted">{running ? LAB_TEXT.upkeep(fmtUsd(lab.upkeepUsd)) : LAB_TEXT.pausedUpkeep(fmtUsd(lab.pausedUpkeepUsd))}</p>
      <p>{LAB_TEXT.inStash(lab.stashUnits, lab.productName)}</p>
      <p className="muted">{LAB_TEXT.dispatchNote}</p>
      {confirm === 'pause' ? (
        <div className="lab-confirm" role="group" aria-label={LAB_TEXT.pauseConfirm.heading}>
          <strong>{LAB_TEXT.pauseConfirm.heading}</strong>
          <p>{LAB_TEXT.pauseConfirm.body(fmtPercent(progress), fmtUsd(lab.pausedUpkeepUsd))}</p>
          <button type="button" disabled={!onPause || busy} onClick={onPause}>
            {LAB_TEXT.pauseConfirm.confirm}
          </button>
          <button type="button" onClick={onCancel}>
            {LAB_TEXT.pauseConfirm.cancel}
          </button>
        </div>
      ) : confirm === 'relocate' ? (
        <RelocateConfirm fee={lab.relocateFeeUsd ?? 0} targets={targets} busy={busy} onRelocate={onRelocate} onCancel={onCancel} />
      ) : confirm === 'demolish' ? (
        <div className="lab-confirm" role="group" aria-label={LAB_TEXT.demolishConfirm.heading}>
          <strong>{LAB_TEXT.demolishConfirm.heading}</strong>
          <p>{LAB_TEXT.demolishConfirm.body(fmtUsd(lab.refundUsd))}</p>
          <button type="button" disabled={!onDemolish || busy} onClick={onDemolish}>
            {LAB_TEXT.demolishConfirm.confirm}
          </button>
          <button type="button" onClick={onCancel}>
            {LAB_TEXT.demolishConfirm.cancel}
          </button>
        </div>
      ) : (
        <div className="lab-actions">
          {lab.upgradeCostUsd !== null ? (
            <button type="button" disabled={!onUpgrade || busy} onClick={onUpgrade}>
              {LAB_TEXT.upgradeButton(fmtUsd(lab.upgradeCostUsd))}
            </button>
          ) : (
            <span className="muted">{LAB_TEXT.maxTier}</span>
          )}
          {running ? (
            <button type="button" disabled={!onPause || busy} onClick={() => onAsk('pause')}>
              {LAB_TEXT.pauseButton}
            </button>
          ) : (
            <button type="button" disabled={!onResume || busy} onClick={onResume}>
              {LAB_TEXT.resumeButton}
            </button>
          )}
          {!fixed && (
            <button type="button" disabled={!onRelocate || busy} onClick={() => onAsk('relocate')}>
              {LAB_TEXT.relocateButton}
            </button>
          )}
          {!fixed && (
            <button type="button" disabled={!onDemolish || busy} onClick={() => onAsk('demolish')}>
              {LAB_TEXT.demolishButton}
            </button>
          )}
          {fixed && <p className="muted">{LAB_TEXT.needsSafehouseNote}</p>}
        </div>
      )}
    </article>
  );
}

function RelocateConfirm({
  fee,
  targets,
  busy,
  onRelocate,
  onCancel,
}: {
  fee: number;
  targets: { code: string; name: string }[];
  busy: boolean;
  onRelocate: ((destCode: string) => void) | undefined;
  onCancel: () => void;
}) {
  const t = LAB_TEXT.relocate;
  const [dest, setDest] = useState(targets[0]?.code ?? '');
  return (
    <div className="lab-confirm" role="group" aria-label={t.heading}>
      <strong>{t.heading}</strong>
      {targets.length === 0 ? (
        <p className="muted">{t.none}</p>
      ) : (
        <label className="lab-relocate">
          {t.label}
          <select value={dest} onChange={(e) => setDest(e.target.value)}>
            {targets.map((p) => (
              <option key={p.code} value={p.code}>
                {`${p.code} ${p.name}`}
              </option>
            ))}
          </select>
        </label>
      )}
      <p>{t.body(fmtUsd(fee))}</p>
      <button type="button" disabled={!onRelocate || busy || dest === ''} onClick={() => onRelocate?.(dest)}>
        {t.confirm}
      </button>
      <button type="button" onClick={onCancel}>
        {t.cancel}
      </button>
    </div>
  );
}
