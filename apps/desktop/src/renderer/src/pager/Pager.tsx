import { factionById, PAGER_TEXT } from '@smuggler/content';
import type { PagerState, SmugglerApi } from '@smuggler/shared';
import { useEffect, useRef, useState } from 'react';
import { fmtDateTimeUtc } from '../format';
import { usePagerState } from './use-pager-state';

export interface PagerProps {
  state: PagerState | null;
  /** The player opened it (or a new message did). */
  open: boolean;
  /**
   * A modal is showing (debrief, crash report, reward-card pick, handler card,
   * recovery): the pager stays collapsed and sits under the modal's backdrop.
   */
  underModal: boolean;
  /** Opens or collapses it; absent: the button is disabled. */
  onToggle?: (() => void) | undefined;
}

/**
 * The handler pager (deep dive §11 "Pager" [C]): bottom right, collapsible,
 * with an unread badge; the message list slides out when open. Messages are
 * rendered and stored by main; this only lays them out, newest first.
 */
export function Pager({ state, open, underModal, onToggle }: PagerProps) {
  const t = PAGER_TEXT;
  const unread = state?.unreadCount ?? 0;
  const messages = state?.messages ?? [];
  const shown = open && !underModal;
  const classes = ['pager', shown ? 'open' : 'collapsed', underModal ? 'under-modal' : ''].filter(Boolean).join(' ');
  return (
    <aside className={classes} aria-label={t.label}>
      {shown && (
        <div className="pager-panel" role="log" aria-live="polite">
          {messages.length === 0 ? (
            <p className="muted">{t.empty}</p>
          ) : (
            <ol className="pager-messages">
              {messages.map((m) => {
                const faction = m.factionId ? factionById(m.factionId) : undefined;
                return (
                  <li key={m.id} className={m.read ? 'pager-message' : 'pager-message unread'} style={{ borderColor: faction?.colour }}>
                    <div className="pager-meta">
                      <strong>{faction?.handlerName ?? t.genericHandler}</strong>
                      <time dateTime={new Date(m.atMs).toISOString()}>{fmtDateTimeUtc(m.atMs)}</time>
                    </div>
                    <p>{m.text}</p>
                  </li>
                );
              })}
            </ol>
          )}
        </div>
      )}
      <button
        type="button"
        className="pager-toggle"
        aria-expanded={shown}
        title={shown ? t.collapse : t.expand}
        disabled={!onToggle || underModal}
        onClick={() => onToggle?.()}
      >
        {shown ? t.hide : t.button}
        {unread > 0 && (
          <span className="pager-badge" aria-label={t.unread(unread)}>
            {unread}
          </span>
        )}
      </button>
    </aside>
  );
}

/**
 * The dock's auto-open rule, given the newest message id seen so far
 * (undefined until the first state) and the latest state: the first state
 * only records where we are (messages from before launch never open it); new
 * messages open it only when one of them is unread (main stores the welcome and
 * loan-taken messages already read, so they stay in the history quietly).
 */
export function pagerAutoOpen(seen: number | undefined, state: PagerState | null): { seen: number | undefined; open: boolean } {
  if (!state) return { seen, open: false };
  const newest = state.messages[0];
  const id = newest?.id ?? 0;
  if (seen === undefined) return { seen: id, open: false };
  if (id <= seen) return { seen, open: false };
  return { seen: id, open: state.messages.some((m) => m.id > seen && !m.read) };
}

export interface PagerDockProps {
  api: SmugglerApi | undefined;
  underModal: boolean;
  /** Start with this state / open (render tests; effects don't run there). */
  initialState?: PagerState | null;
  initialOpen?: boolean;
}

/**
 * The pager's behaviour: follows main's PagerState, slides open when a new
 * message arrives (after any modal closes, since it stays collapsed under
 * one), and marks the messages read while it is open and visible. Messages
 * that were already there at launch only show the badge.
 */
export function PagerDock({ api, underModal, initialState = null, initialOpen = false }: PagerDockProps) {
  const [state, setState] = usePagerState(api, initialState);
  const [open, setOpen] = useState(initialOpen);
  /** The newest message id seen so far; undefined until the first state arrives. */
  const seenNewest = useRef<number | undefined>(undefined);
  useEffect(() => {
    const step = pagerAutoOpen(seenNewest.current, state);
    seenNewest.current = step.seen;
    if (step.open) setOpen(true);
  }, [state]);
  const shown = open && !underModal;
  const unread = state?.unreadCount ?? 0;
  useEffect(() => {
    if (!api || !shown || unread === 0) return;
    api.markPagerRead('all').then(setState, (err: unknown) => console.error('pager:markRead failed', err));
  }, [api, shown, unread, setState]);
  return <Pager state={state} open={open} underModal={underModal} onToggle={() => setOpen((o) => !o)} />;
}
