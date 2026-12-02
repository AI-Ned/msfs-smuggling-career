import { balance, TERRITORY_TEXT } from '@smuggler/content';
import { influenceOwnerName } from '@smuggler/engine';
import { PLAYER_INFLUENCE_ID, type AirportInfluenceView, type FactionInfluenceView, type TerritoryState, type TurfWarView } from '@smuggler/shared';
import { fmtBonus, fmtZulu } from '../format';

/** An owner's display name: "You" for the player's own outfit, else the faction's or rival's name (its id when unknown). */
export function influenceFactionName(factionId: string): string {
  if (factionId === PLAYER_INFLUENCE_ID) return TERRITORY_TEXT.you;
  return influenceOwnerName(factionId) ?? factionId;
}

/** "−0.5/day", "grace", "pinned" or "none". */
export function fmtDecay(f: FactionInfluenceView): string {
  const t = TERRITORY_TEXT;
  if (f.pinned) return t.pinned;
  if (f.inGrace) return t.inGrace;
  if (f.decayPerDay <= 0) return t.noDecay;
  return t.decayPerDay(f.decayPerDay.toLocaleString('en-US', { maximumFractionDigits: 2 }));
}

/**
 * The Territory view (M5; Rivals tab): whose influence the runs build (the
 * break-away), the territory bonus, the airports your side holds, the turf
 * wars (Contested, M5 item 3b: rival, deadline, the lead still needed; a
 * contested airport carries the TURF WAR tag) and the airports under pressure
 * ([D]), each with every faction's influence. Pure; the state comes
 * from main (territory:get / territory:updated).
 */
export function TerritoryView({ state }: { state: TerritoryState | null }) {
  const t = TERRITORY_TEXT;
  if (!state || state.patronId === null) {
    return (
      <section className="territory" aria-label={t.label}>
        <h1>{t.heading}</h1>
        <p className="muted">{t.noCareer}</p>
      </section>
    );
  }
  const patron = influenceFactionName(state.patronId);
  const held = state.airports.filter((a) => a.yours);
  const challenged = state.airports.filter((a) => a.challenged);
  const b = state.bonus;
  return (
    <section className="territory" aria-label={t.label}>
      <h1>{t.heading}</h1>
      <p className="territory-side">{state.independent ? t.independent(patron) : t.workingFor(patron, state.breakAwayLevel)}</p>
      <p className="territory-bonus muted">{b.controlled > 0 && (b.payBonus > 0 || b.xpBonus > 0) ? t.bonusLine(b.controlled, fmtBonus(b.payBonus), fmtBonus(b.xpBonus)) : t.noBonus}</p>
      <h2>{t.controlledHeading}</h2>
      {held.length === 0 ? <p className="muted">{t.noneControlled}</p> : <AirportTable airports={held} />}
      <h2>{t.contestedHeading}</h2>
      {state.wars.length === 0 ? <p className="muted">{t.noneContested}</p> : <ContestedTable wars={state.wars} />}
      <h2>{t.challengedHeading}</h2>
      {challenged.length === 0 ? <p className="muted">{t.noneChallenged}</p> : <AirportTable airports={challenged} />}
    </section>
  );
}

/** "+31", "0", "−5" (whole points). */
export function fmtLead(lead: number): string {
  if (lead > 0) return `+${lead}`;
  if (lead < 0) return `−${-lead}`;
  return '0';
}

/** The Contested section (M5 item 3b): each turf war's airport, rival, deadline and the lead still needed. */
function ContestedTable({ wars }: { wars: readonly TurfWarView[] }) {
  const t = TERRITORY_TEXT;
  const c = t.contestedColumns;
  return (
    <>
      <table className="territory-table territory-contested">
        <thead>
          <tr>
            <th scope="col">{c.airport}</th>
            <th scope="col">{c.rival}</th>
            <th scope="col">{c.deadline}</th>
            <th scope="col">{c.lead}</th>
          </tr>
        </thead>
        <tbody>
          {wars.map((w) => (
            <tr key={`${w.rivalId}@${w.code}`}>
              <td>
                <span className="territory-code">{w.code}</span>
                {w.name && <span className="muted"> {w.name}</span>}
              </td>
              <td>
                <span className="rivals-swatch" style={{ backgroundColor: w.rivalColour }} aria-hidden="true" />
                {w.rivalName}
              </td>
              <td>{fmtZulu(w.deadlineMs)}</td>
              <td>{t.contestedLead(fmtLead(w.lead), w.leadNeeded)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="muted">{t.contestedNote(balance.territory.gains.turfWarPush, wars[0]?.winLead ?? balance.rivals.attacks.winLead)}</p>
    </>
  );
}

function AirportTable({ airports }: { airports: readonly AirportInfluenceView[] }) {
  const c = TERRITORY_TEXT.columns;
  return (
    <table className="territory-table">
      <thead>
        <tr>
          <th scope="col">{c.airport}</th>
          <th scope="col">{c.hold}</th>
          <th scope="col">{c.influence}</th>
          <th scope="col">{c.decay}</th>
        </tr>
      </thead>
      <tbody>
        {airports.map((a) => (
          <tr key={a.code} className={`territory-${a.holdTier}`}>
            <td>
              <span className="territory-code">{a.code}</span>
              {a.name && <span className="muted"> {a.name}</span>}
              {a.contested && <span className="badge territory-turf-war"> {TERRITORY_TEXT.contestedTag}</span>}
            </td>
            <td>
              {TERRITORY_TEXT.holdTier[a.holdTier]}
              {a.controllerId && <span className="muted"> · {influenceFactionName(a.controllerId)}</span>}
              {a.perks && <span className="muted territory-perks"> ({TERRITORY_TEXT.perks(fmtBonus(-a.perks.buyDiscount), fmtBonus(a.perks.sellBonus))})</span>}
            </td>
            <td>
              {a.factions.map((f) => (
                <span key={f.factionId} className="territory-influence">
                  {`${influenceFactionName(f.factionId)} ${f.influence}`}
                </span>
              ))}
            </td>
            <td>
              {a.factions.map((f) => (
                <span key={f.factionId} className="territory-decay">
                  {fmtDecay(f)}
                </span>
              ))}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
