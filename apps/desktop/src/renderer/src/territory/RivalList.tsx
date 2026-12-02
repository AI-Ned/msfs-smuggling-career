import { RIVAL_TEXT } from '@smuggler/content';
import type { RivalsState, RivalView } from '@smuggler/shared';

/** At most this many held airport codes are listed per rival (display only). */
const HELD_CODES_SHOWN = 6;

function heldLine(r: RivalView): string {
  if (r.heldCodes.length === 0) return RIVAL_TEXT.heldNone;
  const shown = r.heldCodes.slice(0, HELD_CODES_SHOWN).join(', ');
  return RIVAL_TEXT.held(r.heldCodes.length, r.heldCodes.length > HELD_CODES_SHOWN ? `${shown}, …` : shown);
}

/**
 * The rival list (M5 item 3a; Rivals tab): each outfit the career faces, with
 * its colour, attitude and the airports it holds. Pure; the state comes from
 * main (rivals:get / rivals:updated).
 */
export function RivalList({ state }: { state: RivalsState | null }) {
  const t = RIVAL_TEXT;
  if (!state || !state.hasCareer) {
    return (
      <section className="rivals" aria-label={t.label}>
        <h1>{t.heading}</h1>
        <p className="muted">{t.noCareer}</p>
      </section>
    );
  }
  return (
    <section className="rivals" aria-label={t.label}>
      <h1>{t.heading}</h1>
      {state.rivals.length === 0 ? (
        <p className="muted">{state.nextWaveLevel === state.firstLevel ? t.locked(state.firstLevel) : t.none}</p>
      ) : (
        <table className="rivals-table">
          <thead>
            <tr>
              <th scope="col">{t.columns.name}</th>
              <th scope="col">{t.columns.attitude}</th>
              <th scope="col">{t.columns.held}</th>
              <th scope="col">{t.columns.home}</th>
            </tr>
          </thead>
          <tbody>
            {state.rivals.map((r) => (
              <tr key={r.id} className={`rivals-${r.attitude}`}>
                <td>
                  <span className="rivals-swatch" style={{ backgroundColor: r.colour }} aria-hidden="true" />
                  <span className="rivals-name">{r.name}</span>
                  {t.kind[r.kind] && <span className="muted"> · {t.kind[r.kind]}</span>}
                </td>
                <td className="rivals-attitude">
                  {t.attitude[r.attitude]}
                  {r.warCode && <span className="rivals-war"> · {t.warAt(r.warCode)}</span>}
                </td>
                <td>{heldLine(r)}</td>
                <td className="muted">{r.homeCodes.join(', ')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {state.rivals.length > 0 && state.nextWaveLevel !== null && <p className="muted">{t.nextWave(state.nextWaveLevel)}</p>}
    </section>
  );
}
