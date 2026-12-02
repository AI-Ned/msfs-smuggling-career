import { balance, MISSIONS_TEXT, REWARD_CARD_TEXT, rewardCardById } from '@smuggler/content';
import type { BoardCardBoostView, FreeAircraftChoice, HeldCardView, RewardCardFailure, RewardCardsState } from '@smuggler/shared';
import { useState } from 'react';
import { fmtDateTimeUtc, fmtPercent, fmtUsd, fmtUsdCents } from '../format';
import { cardName, cardNameOfEffect, cardRulesLine } from './RewardCardPanel';

export interface RewardCardsAppProps {
  state: RewardCardsState | null;
  /** USE a saved card (the free aircraft card passes its chosen catalogue id). Called only from the confirmation. */
  onUse?: ((heldId: string, catalogId: string | null) => void) | undefined;
  failure?: RewardCardFailure | null;
  /** The current board's reward-card boost, or null (no board, or no card fired on it). */
  boardBoost?: BoardCardBoostView | null;
  /** Reopens the pick panel for the oldest open offer; absent: PICK NOW is disabled. */
  onPickNow?: (() => void) | undefined;
  /** Start with the USE confirmation of this saved card open (render tests), with this aircraft chosen. */
  initialConfirm?: { heldId: string; catalogId?: string };
}

/**
 * The Tablet's Reward Cards app (deep dive §11 "Reward Cards": saved cards and
 * pending effects; M2 task 5c). Every flag (USE blocked, trigger, applies from
 * the next job, the repair list, what a wipe would clear) comes from main; this
 * only lays them out.
 */
export function RewardCardsApp({ state, onUse, failure = null, boardBoost = null, onPickNow, initialConfirm }: RewardCardsAppProps) {
  const t = REWARD_CARD_TEXT.tablet;
  const held = state?.held ?? [];
  const offers = state?.offers.length ?? 0;
  const saved = held.filter((h) => h.kind === 'saved');
  const waiting = held.filter((h) => h.kind === 'waiting');
  const permanent = held.filter((h) => h.kind === 'permanent');
  return (
    <section className="tablet reward-cards-app" aria-label={REWARD_CARD_TEXT.panelLabel}>
      <h2>{t.heading}</h2>
      {offers > 0 && (
        <div className="reward-offers">
          <p className="loan-handler">{t.offers(offers)}</p>
          <div className="job-actions">
            <button type="button" className="accept" disabled={!onPickNow} onClick={() => onPickNow?.()}>
              {t.pickNow}
            </button>
          </div>
        </div>
      )}
      {boardBoost && <BoardBoostLines boost={boardBoost} />}
      {held.length === 0 && <p className="muted">{t.none}</p>}
      {saved.length > 0 && (
        <div className="held-group held-saved">
          <h3>{t.saved}</h3>
          <p className="muted">{t.savedSub}</p>
          <ul className="held-cards">
            {saved.map((h) => (
              <SavedCard
                key={h.id}
                card={h}
                onUse={onUse}
                initialConfirm={initialConfirm?.heldId === h.id}
                initialChoice={initialConfirm?.heldId === h.id ? (initialConfirm.catalogId ?? '') : ''}
              />
            ))}
          </ul>
        </div>
      )}
      {waiting.length > 0 && (
        <div className="held-group held-waiting">
          <h3>{t.waiting}</h3>
          <p className="muted">{t.waitingSub}</p>
          <ul className="held-cards">
            {waiting.map((h) => (
              <li key={h.id} className="held-card">
                <CardHead card={h} />
                {h.trigger && <p className="held-trigger">{t.trigger[h.trigger]}</p>}
                {h.actsFromNextRun && <p className="held-next-job">{t.fromNextJob}</p>}
                <p className="muted">{t.pickedAt(fmtDateTimeUtc(h.pickedAtMs))}</p>
              </li>
            ))}
          </ul>
        </div>
      )}
      {permanent.length > 0 && (
        <div className="held-group held-permanent">
          <h3>{t.permanent}</h3>
          <ul className="held-cards">
            {permanent.map((h) => (
              <li key={h.id} className="held-card">
                <CardHead card={h} />
                <p className="held-trigger">{t.permanentNote(balance.rewardCards.cashBonusMaxHeld)}</p>
                {h.actsFromNextRun && <p className="held-next-job">{t.fromNextJob}</p>}
                <p className="muted">{t.pickedAt(fmtDateTimeUtc(h.pickedAtMs))}</p>
              </li>
            ))}
          </ul>
        </div>
      )}
      {failure && (
        <p className="loan-failure" role="alert">
          {REWARD_CARD_TEXT.failure[failure]}
        </p>
      )}
    </section>
  );
}

/** Which board card is active on the current board (MissionBoard.cardBoost). */
function BoardBoostLines({ boost }: { boost: BoardCardBoostView }) {
  const b = REWARD_CARD_TEXT.tablet.boardBoost;
  return (
    <>
      {boost.extraJobs > 0 && <p className="missions-note held-board">{b.extraJobs(cardNameOfEffect('boardSize'), boost.extraJobs)}</p>}
      {boost.reach && <p className="missions-note held-board">{b.reach(cardNameOfEffect('boardReach'), boost.reachRegion?.name ?? null, boost.reachJobs)}</p>}
    </>
  );
}

/** Name, rarity and the rules line. */
function CardHead({ card }: { card: HeldCardView }) {
  const rarity = rewardCardById(card.cardId)?.rarity;
  return (
    <>
      <strong>{cardName(card.cardId)}</strong>
      {rarity && <span className="reward-card-rarity"> · {REWARD_CARD_TEXT.rarity[rarity]}</span>}
      <p>{cardRulesLine(card)}</p>
    </>
  );
}

function SavedCard({
  card,
  onUse,
  initialConfirm,
  initialChoice,
}: {
  card: HeldCardView;
  onUse: RewardCardsAppProps['onUse'];
  initialConfirm: boolean;
  initialChoice: string;
}) {
  const t = REWARD_CARD_TEXT.tablet;
  const choices = card.choices ?? [];
  const [choice, setChoice] = useState<string>(initialChoice);
  const [confirming, setConfirming] = useState(initialConfirm);
  const needsChoice = card.effect === 'freeAircraft';
  const chosen = needsChoice ? (choices.find((c) => c.catalogId === choice) ?? null) : null;
  const canUse = onUse !== undefined && card.useBlocked === null && (!needsChoice || chosen !== null);
  return (
    <li className="held-card">
      <CardHead card={card} />
      <BoundValues card={card} />
      <p className="muted">{t.pickedAt(fmtDateTimeUtc(card.pickedAtMs))}</p>
      {needsChoice && (
        <label className="loan-amount">
          {t.aircraftLabel}
          <select value={choice} onChange={(e) => setChoice(e.target.value)} disabled={card.useBlocked !== null}>
            <option value="">{t.chooseAircraft}</option>
            {choices.map((c) => (
              <option key={c.catalogId} value={c.catalogId}>
                {c.name} ({MISSIONS_TEXT.aircraftClass(c.class)})
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="job-actions">
        <button type="button" className="accept" disabled={!canUse} onClick={() => setConfirming(true)}>
          {t.use}
        </button>
      </div>
      {card.useBlocked && <p className="muted held-blocked">{REWARD_CARD_TEXT.failure[card.useBlocked]}</p>}
      {confirming && card.useBlocked === null && (!needsChoice || chosen) && (
        <UseConfirm
          card={card}
          choice={chosen}
          onConfirm={
            onUse
              ? () => {
                  setConfirming(false);
                  onUse(card.id, needsChoice ? (chosen?.catalogId ?? null) : null);
                }
              : undefined
          }
          onCancel={() => setConfirming(false)}
        />
      )}
    </li>
  );
}

/** The values a saved card bound at the pick (Pink Slip's class, Burned Ledger's debt and loan). */
function BoundValues({ card }: { card: HeldCardView }) {
  const b = REWARD_CARD_TEXT.tablet.bound;
  if (card.effect === 'freeAircraft') return <p className="muted">{b.maxClass(MISSIONS_TEXT.aircraftClass(card.maxClass ?? 1))}</p>;
  if (card.effect === 'wipeDebts') {
    return (
      <>
        <p className="muted">{b.debt(fmtUsdCents(card.debtUsd ?? 0))}</p>
        <p className="muted">{b.loan(card.loanId ?? null)}</p>
      </>
    );
  }
  return null;
}

export interface UseConfirmProps {
  card: HeldCardView;
  /** freeAircraft: the aircraft chosen. */
  choice: FreeAircraftChoice | null;
  /** Absent: the confirm button is disabled. */
  onConfirm?: (() => void) | undefined;
  onCancel: () => void;
}

const pct = (points: number): string => fmtPercent(points / 100);

/** The USE confirmation: states exactly what the card will do now (from main's preview fields). */
export function UseConfirm({ card, choice, onConfirm, onCancel }: UseConfirmProps) {
  const c = REWARD_CARD_TEXT.tablet.confirm;
  const name = cardName(card.cardId);
  return (
    <div className="debrief-backdrop">
      <section className="debrief reward-use-confirm" role="dialog" aria-modal="true" aria-label={c.label}>
        <h2>{c.heading(name)}</h2>
        {card.effect === 'repairFleet' && (
          <>
            <p>{c.repairIntro}</p>
            <ul className="held-cards">
              {(card.repairs ?? []).map((r) => (
                <li key={r.ownedAircraftId}>{c.repairRow(r.name, r.locationCode, pct(r.condition.engine), pct(r.condition.gear), pct(r.condition.airframe))}</li>
              ))}
            </ul>
          </>
        )}
        {card.effect === 'freeAircraft' && choice && <p>{c.freeAircraft(choice.name, MISSIONS_TEXT.aircraftClass(choice.class), card.parkAtCode ?? null)}</p>}
        {card.effect === 'wipeDebts' && (
          <>
            <p>{c.wipeDebt(fmtUsdCents(card.wipe?.debtUsd ?? 0))}</p>
            <p>{card.wipe?.loan ? c.wipeLoan(card.wipe.loan.id, fmtUsdCents(card.wipe.loan.remainingUsd)) : c.wipeNoLoan}</p>
          </>
        )}
        {card.effect === 'finishLabBatches' && (
          <>
            <p>{c.labIntro}</p>
            <ul className="held-cards lab-card-batches">
              {(card.labBatches ?? []).map((b) => (
                <li key={b.labId}>{c.labRow(b.labName, b.code, b.units, b.productName, fmtUsd(b.upkeepUsd))}</li>
              ))}
            </ul>
            <p className="muted">{c.labFresh}</p>
          </>
        )}
        <p className="muted">{c.final}</p>
        <div className="job-actions">
          <button type="button" className="accept" disabled={!onConfirm} onClick={() => onConfirm?.()}>
            {c.confirm}
          </button>
          <button type="button" className="cancel" onClick={onCancel}>
            {c.cancel}
          </button>
        </div>
      </section>
    </div>
  );
}
