import { IPC_CHANNELS, type RewardCardResult, type RewardCardsState } from '@smuggler/shared';
import type { IpcHandleRegistry } from '../run/run-ipc';
import type { CardOutcomeForIpc, RunService } from '../run/run-service';

/**
 * Registers cards:get, cards:pick and cards:use (M2 reward cards). Only ids
 * cross the bridge; a wrong type throws. Every rule (an open offer by id, the card
 * on it, the held card, what USE may do now) is checked in main by the engine
 * (rewardCards/), which refuses with a reason; every amount is computed there.
 */
export function registerCardsIpc(
  ipc: IpcHandleRegistry,
  run: Pick<RunService, 'getRewardCardsState' | 'pickRewardCard' | 'useRewardCard'>,
): void {
  const answer = (outcome: CardOutcomeForIpc): RewardCardResult => {
    const state = run.getRewardCardsState();
    return outcome.ok ? { ok: true, state } : { ok: false, reason: outcome.reason, state };
  };
  ipc.handle(IPC_CHANNELS.cardsGet, (): RewardCardsState => run.getRewardCardsState());
  ipc.handle(IPC_CHANNELS.cardsPick, (_event, offerId, cardId): RewardCardResult => {
    if (typeof offerId !== 'string' || typeof cardId !== 'string') throw new TypeError('cards:pick needs an offer id and a card id');
    return answer(run.pickRewardCard(offerId, cardId));
  });
  ipc.handle(IPC_CHANNELS.cardsUse, (_event, heldId, catalogId): RewardCardResult => {
    if (typeof heldId !== 'string') throw new TypeError('cards:use needs a held card id');
    if (catalogId !== null && catalogId !== undefined && typeof catalogId !== 'string') throw new TypeError('cards:use takes a catalogue id or null');
    return answer(run.useRewardCard(heldId, typeof catalogId === 'string' ? catalogId : null));
  });
}
