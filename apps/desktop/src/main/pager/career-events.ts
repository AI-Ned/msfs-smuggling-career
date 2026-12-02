/**
 * The career events the main process reports to the handler pager (M2). The
 * RunService emits them after the commit that caused them succeeded; each one
 * becomes exactly one pager message. The Journey/achievements (M2 task 7)
 * listen to the same events through fanOutCareerEvents.
 */
export type CareerEvent =
  /** The first flight is done (the post-tutorial welcome). */
  | { kind: 'welcome' }
  | { kind: 'runAccepted'; destCode: string; cargo: string | null; aircraft: string | null }
  /** A job completed; `amountUsd` is its payout (before crash debt and the loan take their share). */
  | { kind: 'jobCompleted'; destCode: string; amountUsd: number }
  /** A crash that failed the job (within the penalty radius, deep dive §4): cargo penalty, maybe crash debt. */
  | { kind: 'crash'; destCode: string; jobFailed: true }
  /** A crash outside the penalty radius (Normal mode, deep dive §4): the job stays on and nothing is charged. */
  | { kind: 'crashJobOn'; destCode: string; jobFailed: false }
  /**
   * The level rose (one event for every grant, at the new level; a grant may
   * cross several levels, from `fromLevel`); `unlockIds`: ladder entries it opened.
   */
  | { kind: 'levelUp'; fromLevel: number; level: number; title: string; unlockIds: readonly string[] }
  /** Crash debt went from zero to `amountUsd`. */
  | { kind: 'debtIncurred'; amountUsd: number }
  /** Crash debt went back to zero. */
  | { kind: 'debtCleared' }
  | { kind: 'loanTaken'; loanId: string; amountUsd: number }
  /** The open loan closed (paid off by payouts, an extra payment, or a card wipe). */
  | { kind: 'loanRepaid'; loanId: string };

export type CareerEventKind = CareerEvent['kind'];

/**
 * One RunService `onCareerEvent` for several listeners (the pager and the
 * Journey), called in order. A listener that throws is logged and skipped;
 * the others still get the event.
 */
export function fanOutCareerEvents(
  listeners: readonly ((event: CareerEvent) => unknown)[],
  log: (message: string) => void = () => {},
): (event: CareerEvent) => void {
  return (event) => {
    for (const listener of listeners) {
      try {
        listener(event);
      } catch (err) {
        log(`[career] a listener failed on ${event.kind}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  };
}
