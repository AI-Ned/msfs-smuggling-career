import { commodityById, MISSIONS_TEXT, RUN_TEXT, SPECIAL_OPS_TEXT } from '@smuggler/content';
import type { RunAcceptFailure, SpecialOpOfferView, SpecialOpsState } from '@smuggler/shared';
import { fmtDistanceNm, fmtKgWithLb, fmtUsd, fmtXp } from '../format';

/** A WRONG LOCATION answer to ACCEPT NOW, waiting for ACCEPT ANYWAY or CANCEL. */
export interface PendingOpAccept {
  templateId: string;
  /** Aircraft → start distance, or null when the position is unknown. */
  distanceNm: number | null;
}

export interface SpecialOpsPanelProps {
  state: SpecialOpsState | null;
  /** A run is active: ACCEPT NOW is disabled. */
  runActive?: boolean;
  /** Offers put off with NOT NOW in this session: shown as one line until DETAILS. */
  deferred?: ReadonlySet<string>;
  onAccept?: ((templateId: string) => void) | undefined;
  onNotNow?: ((templateId: string) => void) | undefined;
  onShow?: ((templateId: string) => void) | undefined;
  pending?: PendingOpAccept | null;
  onAcceptAnyway?: ((templateId: string) => void) | undefined;
  onCancelPending?: (() => void) | undefined;
  error?: string | null;
}

/**
 * The patron special operations on offer, above the mission board (M3 task
 * 2c; deep dive §3 "Special missions": "Accept now or 'Not Now'"). Each offer
 * shows the handler's pitch, the facts and the reward with ACCEPT NOW and NOT
 * NOW. NOT NOW only folds the card to one line for this session: the offer
 * stays until it is taken (main keeps it). Renders nothing without offers.
 */
export function SpecialOpsPanel({
  state,
  runActive = false,
  deferred = new Set<string>(),
  onAccept,
  onNotNow,
  onShow,
  pending = null,
  onAcceptAnyway,
  onCancelPending,
  error = null,
}: SpecialOpsPanelProps) {
  const t = SPECIAL_OPS_TEXT;
  const offers = state?.offers ?? [];
  if (offers.length === 0) return null;
  return (
    <section className="special-ops" aria-label={t.label}>
      <h2>{t.heading}</h2>
      {error && <p className="missions-error">{error}</p>}
      <ul className="special-op-list">
        {offers.map((o) =>
          deferred.has(o.templateId) && pending?.templateId !== o.templateId ? (
            <li key={o.templateId} className="special-op special-op-compact">
              <span className="badge special-op-number">{t.opNumber(o.opNumber)}</span> <strong>{o.name}</strong>{' '}
              <span className="muted">{t.reward(fmtUsd(o.payoutUsd), fmtXp(o.xp))}</span>
              <span className="spacer" />
              <button type="button" className="special-op-show" disabled={!onShow} onClick={() => onShow?.(o.templateId)}>
                {t.show}
              </button>
              <AcceptNow offer={o} runActive={runActive} onAccept={onAccept} />
            </li>
          ) : (
            <OfferCard
              key={o.templateId}
              offer={o}
              runActive={runActive}
              onAccept={onAccept}
              onNotNow={onNotNow}
              pending={pending?.templateId === o.templateId ? pending : null}
              onAcceptAnyway={onAcceptAnyway}
              onCancelPending={onCancelPending}
            />
          ),
        )}
      </ul>
    </section>
  );
}

function AcceptNow({ offer, runActive, onAccept }: { offer: SpecialOpOfferView; runActive: boolean; onAccept: ((templateId: string) => void) | undefined }) {
  const t = SPECIAL_OPS_TEXT;
  return (
    <button
      type="button"
      className="accept special-op-accept"
      title={runActive ? t.runActive : t.acceptNowTitle}
      disabled={runActive || !onAccept}
      onClick={() => onAccept?.(offer.templateId)}
    >
      {t.acceptNow}
    </button>
  );
}

interface OfferCardProps {
  offer: SpecialOpOfferView;
  runActive: boolean;
  onAccept: ((templateId: string) => void) | undefined;
  onNotNow: ((templateId: string) => void) | undefined;
  pending: PendingOpAccept | null;
  onAcceptAnyway: ((templateId: string) => void) | undefined;
  onCancelPending: (() => void) | undefined;
}

function OfferCard({ offer: o, runActive, onAccept, onNotNow, pending, onAcceptAnyway, onCancelPending }: OfferCardProps) {
  const t = SPECIAL_OPS_TEXT;
  const cargo = commodityById(o.commodityId)?.name ?? MISSIONS_TEXT.unknownCommodity;
  const origin = o.origin?.code ?? '?';
  return (
    <li className="special-op special-op-card">
      <div className="job-title">
        <span className="badge special-op-number">{t.opNumber(o.opNumber)}</span>
        <strong className="special-op-name">{o.name}</strong>
      </div>
      <blockquote className="special-op-pitch">{o.pitch}</blockquote>
      <p className="muted">
        {cargo} · {t.facts(o.tier, o.requiredClass, fmtKgWithLb(o.cargoKg), origin)}
      </p>
      <p className="muted">
        {t.destination(o.destinationCode)} · {t.steps(o.stepCount)}
      </p>
      <p className="special-op-reward">
        <strong>{t.reward(fmtUsd(o.payoutUsd), fmtXp(o.xp))}</strong>
      </p>
      {pending ? (
        <div className="missions-warn" role="alert">
          <p>{t.wrongLocation(origin, pending.distanceNm === null ? null : fmtDistanceNm(pending.distanceNm))}</p>
          <button type="button" className="accept" title={t.acceptAnywayTitle} disabled={!onAcceptAnyway} onClick={() => onAcceptAnyway?.(o.templateId)}>
            {t.acceptAnyway}
          </button>
          <button type="button" disabled={!onCancelPending} onClick={onCancelPending}>
            {t.cancel}
          </button>
        </div>
      ) : (
        <div className="job-actions">
          <AcceptNow offer={o} runActive={runActive} onAccept={onAccept} />
          <button type="button" className="special-op-not-now" title={t.notNowTitle} disabled={!onNotNow} onClick={() => onNotNow?.(o.templateId)}>
            {t.notNow}
          </button>
          {runActive && <span className="muted">{t.runActive}</span>}
        </div>
      )}
    </li>
  );
}

/** The refusal text for an ACCEPT NOW that main refused: not on offer, or the board's own reason. */
export function specialOpFailureText(reason: Extract<RunAcceptFailure, keyof typeof RUN_TEXT.failure>): string {
  return reason === 'jobNotFound' ? SPECIAL_OPS_TEXT.notOffered : RUN_TEXT.failure[reason];
}
