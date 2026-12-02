/**
 * Renders the EFB cards (M8) into a container: one panel per card with its
 * heading, an optional status line, rows and the XP bar. Plain DOM so the
 * tablet app and the browser harness share it. Re-renders only when the cards
 * changed (the link state changes with every position).
 */
import type { CardRow, CardView } from '../cards/cards';
import { clear, el } from './dom';

function rowsTable(rows: readonly CardRow[]): HTMLElement {
  const table = el('table');
  for (const r of rows) {
    if (r.section) {
      const tr = el('tr', null, 'card-section');
      const th = el('th', r.label);
      th.setAttribute('colspan', '2');
      tr.appendChild(th);
      table.appendChild(tr);
      continue;
    }
    const tr = el('tr');
    tr.appendChild(el('th', r.label));
    tr.appendChild(el('td', r.value, r.tone ? `tone-${r.tone}` : null));
    table.appendChild(tr);
  }
  return table;
}

function cardElement(card: CardView): HTMLElement {
  const box = el('section', null, `card card-${card.id}`);
  box.appendChild(el('h4', card.heading));
  if (card.status) {
    box.appendChild(el('p', card.status.text, `card-status tone-${card.status.tone}`));
    box.appendChild(el('p', card.status.hint, 'card-hint'));
  }
  if (card.empty) box.appendChild(el('p', card.empty, 'card-empty'));
  if (card.rows.length > 0) box.appendChild(rowsTable(card.rows));
  if (card.progress) {
    const bar = el('div', null, 'xp-bar');
    const fill = el('div', null, 'xp-bar-fill');
    fill.style.width = `${(card.progress.fraction * 100).toFixed(1)}%`;
    bar.appendChild(fill);
    box.appendChild(bar);
    box.appendChild(el('p', card.progress.label, 'card-hint'));
  }
  return box;
}

export class CardsView {
  private shown = '';

  constructor(private readonly container: HTMLElement) {}

  render(cards: readonly CardView[]): void {
    const json = JSON.stringify(cards);
    if (json === this.shown) return;
    this.shown = json;
    clear(this.container);
    const grid = el('div', null, 'cards-grid');
    for (const card of cards) grid.appendChild(cardElement(card));
    this.container.appendChild(grid);
  }
}
