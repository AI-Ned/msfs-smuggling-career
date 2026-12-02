/**
 * The handler pager (deep dive §11 "Pager" [C]; §1 "Handler / patron"; M2).
 * Main renders and stores the messages (player.db `pager_message`); the
 * renderer only shows them. Times are Unix epoch ms (UTC).
 */

/** One stored handler message. */
export interface PagerMessage {
  /** Monotonic id (player.db), newest highest. */
  id: number;
  atMs: number;
  /** The career event it reacts to (@smuggler/content HANDLER_EVENTS), or 'specialOpOffer' (a patron special op's pitch, M3). */
  event: string;
  /** The faction whose handler sent it; null for the generic voice. */
  factionId: string | null;
  /** The rendered text (placeholders already filled). */
  text: string;
  read: boolean;
}

/** What `pager:get` / `pager:markRead` return and `pager:updated` pushes. */
export interface PagerState {
  /** Newest first, at most balance.pager.historyCap. */
  messages: PagerMessage[];
  unreadCount: number;
}

/** Which messages `pager:markRead` marks read: these ids, or every message. */
export type PagerReadTarget = readonly number[] | 'all';
