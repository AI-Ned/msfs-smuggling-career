import { balance, MISSIONS_TEXT, REWARD_CARD_TEXT, REWARD_CARDS, rewardCardById } from '@smuggler/content';
import type { HeldCard, OfferedCard, RewardCardEffect, RewardCardFailure, RewardCardOffer, RewardCardsState } from '@smuggler/shared';
import { fmtMultiplier, fmtUsd } from '../format';

/** The card's name from content (the raw id when the catalogue no longer has it). */
export function cardName(cardId: string): string {
  return rewardCardById(cardId)?.name ?? cardId;
}

/** The name of the content card with this effect (each effect has one card), else the effect id. */
export function cardNameOfEffect(effect: RewardCardEffect): string {
  return REWARD_CARDS.find((c) => c.effect === effect)?.name ?? effect;
}

/** The rules line of a card, with its values (the card's own, or balance.rewardCards). */
export function cardRulesLine(card: OfferedCard | HeldCard): string {
  const e = REWARD_CARD_TEXT.effects;
  const b = balance.rewardCards;
  const cash = 'cashUsd' in card ? card.cashUsd : undefined;
  switch (card.effect) {
    case 'smallCash':
      return e.smallCash(fmtUsd(cash ?? 0));
    case 'cashBag':
      return e.cashBag(fmtUsd(cash ?? 0));
    case 'repairFleet':
      return e.repairFleet();
    case 'freeAircraft':
      return e.freeAircraft(MISSIONS_TEXT.aircraftClass(card.maxClass ?? 1));
    case 'wipeDebts':
      return e.wipeDebts();
    case 'payoutMultiplier':
      return e.payoutMultiplier(fmtMultiplier(b.payoutMultiplier));
    case 'forgiveGrades':
      return e.forgiveGrades();
    case 'noCrashCargoPenalty':
      return e.noCrashCargoPenalty();
    case 'noRentalDamageFee':
      return e.noRentalDamageFee();
    case 'xpMultiplier':
      return e.xpMultiplier(fmtMultiplier(b.xpMultiplier));
    case 'boardSize':
      return e.boardSize(b.boardExtraJobs);
    case 'boardReach':
      return e.boardReach();
    case 'cashBonus':
      // One decimal: 0.075 → "7.5%" (fmtPercent rounds to whole percent).
      return e.cashBonus(`${(b.cashBonus * 100).toLocaleString('en-US', { maximumFractionDigits: 1 })}%`);
    case 'finishLabBatches':
      return e.finishLabBatches();
  }
}

/**
 * The offer the pick panel shows: the OLDEST open offer (M2 5b queue), unless
 * the player chose LATER while `deferredAt` was the newest offer's id. A newer
 * offer shows the panel again; PICK NOW (deferredAt null) reopens it.
 */
export function pickPanelOffer(state: RewardCardsState | null, deferredAt: string | null): { offer: RewardCardOffer; queued: number } | null {
  const offers = state?.offers ?? [];
  const oldest = offers[0];
  if (!oldest) return null;
  if (deferredAt !== null && deferredAt === offers[offers.length - 1]?.id) return null;
  return { offer: oldest, queued: offers.length - 1 };
}

export interface RewardCardPanelProps {
  offer: RewardCardOffer;
  /** Offers waiting behind this one (M2 5b queue); 0 when none. */
  queued?: number;
  /** Called with the picked card's id; absent: the buttons are disabled. */
  onPick?: ((cardId: string) => void) | undefined;
  /** True while a pick is on its way to main (the buttons are disabled). */
  busy?: boolean;
  failure?: RewardCardFailure | null;
  /** Closes the panel without a pick (the offer stays open; the Tablet's PICK NOW reopens it); absent: no LATER button. */
  onLater?: (() => void) | undefined;
}

/** Pick 1 of 3 (deep dive §11 [C]): shown after a completed job's debrief, and again after a restart until picked. */
export function RewardCardPanel({ offer, queued = 0, onPick, busy = false, failure = null, onLater }: RewardCardPanelProps) {
  const t = REWARD_CARD_TEXT;
  return (
    <div className="debrief-backdrop">
      <section className="debrief reward-cards" role="dialog" aria-modal="true" aria-label={t.panelLabel}>
        <h2>{t.heading}</h2>
        <p className="muted">{t.sub}</p>
        <ul className="reward-card-list">
          {offer.cards.map((c) => (
            <li key={c.cardId} className={`reward-card rarity-${c.rarity}`}>
              <span className="reward-card-rarity">
                {t.rarity[c.rarity]} · {t.kind[c.kind]}
              </span>
              <h3>{cardName(c.cardId)}</h3>
              <p>{cardRulesLine(c)}</p>
              <p className="muted reward-card-flavour">{rewardCardById(c.cardId)?.flavour ?? ''}</p>
              <button type="button" className="accept" disabled={!onPick || busy} onClick={() => onPick?.(c.cardId)}>
                {t.pick}
              </button>
            </li>
          ))}
        </ul>
        {queued > 0 && <p className="muted reward-card-queued">{t.queued(queued)}</p>}
        {onLater && (
          <div className="job-actions">
            <button type="button" className="cancel" disabled={busy} onClick={onLater} title={t.laterHint}>
              {t.later}
            </button>
          </div>
        )}
        {failure && (
          <p className="loan-failure" role="alert">
            {t.failure[failure]}
          </p>
        )}
      </section>
    </div>
  );
}
