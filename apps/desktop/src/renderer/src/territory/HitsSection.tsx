import { HIT_TEXT } from '@smuggler/content';
import type { BoardJob, HitsView, RivalHitLadderView } from '@smuggler/shared';
import { fmtUsd } from '../format';
import { HitChip, hitEffectText } from '../missions/HitChip';

/** At most this many held airport codes are listed per rival (display only). */
const HELD_CODES_SHOWN = 6;

function intelLine(r: RivalHitLadderView): string {
  if (r.heldCodes.length === 0) return HIT_TEXT.intelNone;
  const shown = r.heldCodes.slice(0, HELD_CODES_SHOWN).join(', ');
  return HIT_TEXT.intel(r.heldCodes.length, r.heldCodes.length > HELD_CODES_SHOWN ? `${shown}, …` : shown);
}

function Ladder({ rival }: { rival: RivalHitLadderView }) {
  return (
    <ol className="hits-ladder">
      {rival.rungs.map((rung) => (
        <li key={rung.rank} className={`hits-rung hits-${rung.state}`} data-rank={rung.rank}>
          <span className="hits-rank">{HIT_TEXT.rank[rung.rank]}</span> {rung.targetName}
          {rung.state === 'done' && <span className="muted"> · {HIT_TEXT.done}</span>}
          {rung.state === 'next' && <strong> · {HIT_TEXT.next}</strong>}
        </li>
      ))}
    </ol>
  );
}

/**
 * The Hits section of the Rivals tab (M5 item 4; deep dive §15 Hits app
 * "contracts plus rival intel and rosters"): the contracts on the current
 * board, then each AI organisation's chain of command (done, next, later),
 * what its next contract does and the fields it holds. Contracts are
 * accepted from the Missions board (§7). Pure; the state comes from main
 * (rivals:get / rivals:updated, and the board).
 */
export function HitsSection({ hits, offers }: { hits: HitsView | undefined; offers: readonly BoardJob[] }) {
  const t = HIT_TEXT;
  if (!hits) return null;
  if (!hits.unlocked) {
    return (
      <section className="hits" aria-label={t.label}>
        <h2>{t.heading}</h2>
        <p className="muted">{t.locked(hits.unlockLevel)}</p>
      </section>
    );
  }
  return (
    <section className="hits" aria-label={t.label}>
      <h2>{t.heading}</h2>
      <h3>{t.offersHeading}</h3>
      {offers.length === 0 ? (
        <p className="muted">{t.noOffers}</p>
      ) : (
        <>
          <ul className="hits-offers">
            {offers.map((j) =>
              j.hit ? (
                <li key={j.id} data-job={j.id}>
                  <HitChip hit={j.hit} /> {t.rank[j.hit.rank]} · {t.offer(j.hit.rivalName, j.destination.code, fmtUsd(j.payoutUsd))}
                </li>
              ) : null,
            )}
          </ul>
          <p className="muted">{t.offerHint}</p>
        </>
      )}
      {hits.rivals.length === 0 ? (
        <p className="muted">{t.none}</p>
      ) : (
        <table className="hits-table">
          <thead>
            <tr>
              <th scope="col">{t.columns.rival}</th>
              <th scope="col">{t.columns.ladder}</th>
              <th scope="col">{t.columns.next}</th>
              <th scope="col">{t.columns.intel}</th>
            </tr>
          </thead>
          <tbody>
            {hits.rivals.map((r) => (
              <tr key={r.rivalId} data-rival={r.rivalId}>
                <td>
                  <span className="rivals-swatch" style={{ backgroundColor: r.colour }} aria-hidden="true" />
                  <span className="rivals-name">{r.rivalName}</span>
                </td>
                <td>
                  <Ladder rival={r} />
                </td>
                <td className="hits-next-effect">{r.nextRank && r.nextEffect ? hitEffectText(r.nextEffect, t.targetField) : t.finished}</td>
                <td className="muted">{intelLine(r)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
