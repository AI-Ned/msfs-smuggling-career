import { AIRCRAFT_TEXT, balance, CONTESTED_TEXT, DIVERT_TEXT, HIT_TEXT, FAILURES_TEXT, HEAT_CALL_TEXT, LEVEL_TEXT, LOGBOOK_TEXT, MISSIONS_TEXT, MODIFIER_TEXT, REWARD_CARD_TEXT, RUN_TEXT, TERRITORY_TEXT, unlockLabelFor } from '@smuggler/content';
import type { AircraftWear, Debrief, DebriefCardRow, DebriefLevelUp, DebriefRow, OwnedAircraftView } from '@smuggler/shared';
import { cardName } from '../cards/RewardCardPanel';
import { failureDebriefClearNote, failureLabel } from '../failures/FailuresSection';
import { fmtBonus, fmtFpm, fmtKg, fmtMinutes, fmtMultiplier, fmtPercent, fmtUsd, fmtUsdCents, fmtXp, fmtXpDelta } from '../format';
import { modifierName } from './modifier';
import { DebriefOperation } from './TemplateChecklist';
import { DebriefPickupNote } from './PickupChecklist';
import { ContestedChip, contestedCodes } from '../missions/ContestedChip';
import { HitChip, hitEffectText } from '../missions/HitChip';
import { DebriefRadarRowView } from './RadarPill';
import { DebriefTradeNote } from '../cargo/TradeNotes';
import { DebriefCrewBonusRows, DebriefCrewWageRow } from '../crew/CrewTab';
import type { ReactNode } from 'react';

/** Points lost per part, one decimal: "engine −0.8 · gear −2.5 · airframe −0.2". */
export function fmtWear(w: AircraftWear): string {
  const f = (v: number) => v.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return RUN_TEXT.debrief.wearDetail(f(w.engine), f(w.gear), f(w.airframe));
}

/** "Aircraft wear (Name)" with the owned aircraft's name from main (catalogue or custom), else the plain label. */
export function ownedWearLabel(ownedId: string, owned: readonly OwnedAircraftView[], plain: string, named: (name: string) => string): string {
  const name = owned.find((o) => o.id === ownedId)?.name;
  return name ? named(name) : plain;
}

export interface DebriefPanelProps {
  debrief: Debrief;
  onContinue?: (() => void) | undefined;
  /** The owned fleet as main names it, so the wear row names the aircraft (a custom one too). */
  owned?: readonly OwnedAircraftView[];
  /** The career's faction, so a region unlock names the faction's region; null/absent: plain labels. */
  factionId?: string | null;
  /** SHARE ROUTE (M9 2c-i; online/ShareRoute.tsx), above CONTINUE; absent: none. */
  share?: ReactNode;
  /** The pilot's photo or portrait beside the heading (M8 images); absent: none. */
  pilot?: ReactNode;
}

/**
 * The run debrief (deep dive §18.6 rows): base, landing, fuel, time, the modifier (M3), the class pace (M8 item 4b, from
 * L22), a divert's cash row (M3), the
 * reward cards, the radar row and the heat call row (M3 4c/4d), total XP and cash, the owned aircraft's wear, then
 * any level-up.
 */
export function DebriefPanel({ debrief, onContinue, owned = [], factionId = null, share = null, pilot = null }: DebriefPanelProps) {
  const t = RUN_TEXT.debrief;
  return (
    <div className="debrief-backdrop">
      <section className="debrief" role="dialog" aria-modal="true" aria-label={t.label}>
        <h2>
          {pilot && <span className="debrief-pilot">{pilot}</span>}
          {t.heading}
        </h2>
        <p className="muted">{t.route(debrief.originCode, debrief.destinationCode)}</p>
        {debrief.template && <DebriefOperation op={debrief.template} />}
        {debrief.pickup && <DebriefPickupNote pickup={debrief.pickup} />}
        {debrief.trade && <DebriefTradeNote trade={debrief.trade} />}
        <table className="debrief-rows">
          <tbody>
            {debrief.rows.map((row) => (
              <DebriefRowView key={row.kind} row={row} />
            ))}
            {debrief.classRate && (
              // The class pace (M8 item 4b; §18.6 [C] "aircraft-class XP rate", from L22): after the grades, already in total XP.
              <tr className="debrief-class-rate">
                <th scope="row">{t.rows.classRate}</th>
                <td>
                  <span className="muted debrief-detail" title={t.detail.classRateTitle}>
                    {t.detail.classRate(fmtMultiplier(debrief.classRate.rate), MISSIONS_TEXT.aircraftClass(debrief.classRate.aircraftClass))}
                  </span>
                </td>
                <td />
                <td>{fmtXpDelta(debrief.classRate.xp)}</td>
              </tr>
            )}
            {debrief.contested && (
              // Contested (M5 item 3c): after the pickup, before the divert (§3 pay chain); already in the base pay and XP.
              <tr className="debrief-contested">
                <th scope="row">{CONTESTED_TEXT.debriefRow}</th>
                <td>
                  <ContestedChip contested={debrief.contested} />{' '}
                  <span className="muted debrief-detail">
                    {CONTESTED_TEXT.debriefDetail(contestedCodes(debrief.contested), fmtMultiplier(debrief.contested.multiplier))}
                  </span>
                </td>
                <td />
                <td />
              </tr>
            )}
            {debrief.hit && (
              // A hit (M5 item 4): the contract done and its effect on the rival (written with this run), or none if its target was already gone.
              <tr className="debrief-hit">
                <th scope="row">{HIT_TEXT.debriefRow}</th>
                <td>
                  <HitChip hit={debrief.hit} />{' '}
                  <span className="muted debrief-detail">
                    {debrief.hitNoEffect
                      ? HIT_TEXT.debriefNoEffect
                      : HIT_TEXT.debriefDetail(HIT_TEXT.rank[debrief.hit.rank], debrief.hit.targetName, debrief.hit.rivalName, hitEffectText(debrief.hit.effect, debrief.destinationCode))}
                  </span>
                </td>
                <td />
                <td />
              </tr>
            )}
            {debrief.divert && (
              // The divert (M3): cash side of the pay chain, before the reward cards. XP rows are unchanged.
              <tr className="debrief-divert">
                <th scope="row">{DIVERT_TEXT.debriefRow}</th>
                <td>
                  <span className="muted debrief-detail">{DIVERT_TEXT.debriefDetail(debrief.divert.originalDestinationCode, fmtMultiplier(debrief.divert.cashMultiplier))}</span>
                </td>
                <td>{`+${fmtUsd(debrief.divert.cashUsd)}`}</td>
                <td />
              </tr>
            )}
            {debrief.territory && (
              // The territory bonus (M5): after the divert, before the crew bonus and the reward cards (§3 pay chain).
              <tr className="debrief-territory">
                <th scope="row">{TERRITORY_TEXT.debriefRow}</th>
                <td>
                  <span className="muted debrief-detail">
                    {TERRITORY_TEXT.debriefDetail(debrief.territory.controlled)} · {fmtBonus(debrief.territory.payBonus)}
                  </span>
                </td>
                <td>{debrief.territory.cashUsd > 0 ? `+${fmtUsd(debrief.territory.cashUsd)}` : ''}</td>
                <td>{debrief.territory.xp > 0 ? fmtXpDelta(debrief.territory.xp) : ''}</td>
              </tr>
            )}
            {/* The crew (M6): its bonuses come before the reward cards, its wage cut after the spotted cut (§3 pay chain). */}
            {debrief.crew && <DebriefCrewBonusRows crew={debrief.crew} />}
            {(debrief.cardRows ?? []).map((row) => (
              <CardRowView key={`${row.effect}:${row.heldId}`} row={row} />
            ))}
            {debrief.radar && <DebriefRadarRowView row={debrief.radar} />}
            {debrief.heatCall && (
              // The heat call (M3 task 4d): "Heat call: XXXX → YYYY, same pay". No cash or XP change.
              <tr className="debrief-heat-call">
                <th scope="row">{HEAT_CALL_TEXT.debriefRow}</th>
                <td>
                  <span className="muted debrief-detail">{HEAT_CALL_TEXT.debriefDetail(debrief.heatCall.originalDestinationCode, debrief.heatCall.destinationCode)}</span>
                </td>
                <td />
                <td />
              </tr>
            )}
            {debrief.crew && <DebriefCrewWageRow crew={debrief.crew} />}
            <tr className="debrief-total">
              <th scope="row">{t.total}</th>
              <td />
              <td />
              <td>{fmtXp(debrief.totalXp)}</td>
            </tr>
            <tr className="debrief-cash">
              <th scope="row">{t.cash}</th>
              <td />
              <td />
              <td>{fmtUsd(debrief.cashUsd)}</td>
            </tr>
            {debrief.debtRepaidUsd > 0 && (
              <tr className="debrief-debt">
                <th scope="row">{t.debtRepaid}</th>
                <td />
                <td />
                <td>{fmtUsdCents(debrief.debtRepaidUsd)}</td>
              </tr>
            )}
            {debrief.loanRepaidUsd > 0 && (
              <tr className="debrief-loan">
                <th scope="row">{t.toLoan}</th>
                <td />
                <td />
                <td>{fmtUsdCents(debrief.loanRepaidUsd)}</td>
              </tr>
            )}
            {(debrief.debtRepaidUsd > 0 || debrief.loanRepaidUsd > 0) && (
              <tr>
                <th scope="row">{t.toCash}</th>
                <td />
                <td />
                <td>{fmtUsdCents(debrief.toCashUsd)}</td>
              </tr>
            )}
            {(debrief.mechanicalFailures ?? []).map((f) => (
              <tr key={`${f.event}@${f.atMs}`} className="debrief-failure">
                <th scope="row">{FAILURES_TEXT.debriefRow}</th>
                <td colSpan={3}>
                  {FAILURES_TEXT.debriefDetail(
                    failureLabel(f.event),
                    AIRCRAFT_TEXT.parts[f.part],
                    f.extraWear.toLocaleString('en-US', { maximumFractionDigits: 1 }),
                  )}
                  {failureDebriefClearNote(f) !== null && (
                    <span className={f.possiblyActive === true ? 'missions-warn failure-clear-note' : 'muted failure-clear-note'}>
                      {' '}
                      {failureDebriefClearNote(f)}
                    </span>
                  )}
                </td>
              </tr>
            ))}
            {debrief.aircraftWear && (
              <tr className="debrief-wear">
                <th scope="row">{ownedWearLabel(debrief.aircraftWear.ownedAircraftId, owned, t.aircraftWear, t.aircraftWearOf)}</th>
                <td colSpan={3}>{fmtWear(debrief.aircraftWear.wear)}</td>
              </tr>
            )}
          </tbody>
        </table>
        {debrief.levelUp && <LevelUpLine levelUp={debrief.levelUp} factionId={factionId} />}
        {share}
        <button type="button" className="debrief-continue" disabled={!onContinue} onClick={onContinue}>
          {t.continue}
        </button>
      </section>
    </div>
  );
}

function DebriefRowView({ row }: { row: DebriefRow }) {
  const t = RUN_TEXT.debrief;
  if (row.kind === 'base') {
    return (
      <tr>
        <th scope="row">{t.rows.base}</th>
        <td />
        <td />
        <td>{fmtXp(row.xp)}</td>
      </tr>
    );
  }
  if (row.kind === 'modifier') return <ModifierRowView row={row} />;
  return (
    <tr>
      <th scope="row">{t.rows[row.kind]}</th>
      <td>
        <span className="debrief-grade">{t.grades[row.grade]}</span>
        {row.forgivenBonus !== undefined && <span className="debrief-forgiven"> ({REWARD_CARD_TEXT.debrief.forgivenTag})</span>}
        <span className="muted debrief-detail">{detail(row)}</span>
        {row.kind === 'fuel' && (
          <span className="debrief-help" role="img" aria-label={t.fuelHelpLabel} title={fuelHelpText()}>
            ?
          </span>
        )}
      </td>
      <td>{fmtBonus(row.bonus)}</td>
      <td>{fmtXpDelta(row.xp)}</td>
    </tr>
  );
}

/**
 * The modifier row (M3): its name and PASSED / MISSED, why it missed and what
 * it offered, the rough share for the rough rules; the bonus applied (0 when
 * missed) and its XP. Cash never changes.
 */
function ModifierRowView({ row }: { row: Extract<DebriefRow, { kind: 'modifier' }> }) {
  const t = RUN_TEXT.debrief;
  const name = modifierName(row.modifierId);
  const share = row.roughShare === null ? null : t.detail.roughShare(fmtPercent(row.roughShare));
  // An off-field drop that stopped on an airport names it.
  const reason = row.landedOn !== undefined && row.reason === 'onAirport' ? MODIFIER_TEXT.onAirportAt(row.landedOn) : row.reason ? MODIFIER_TEXT.reasons[row.reason] : '';
  const text = row.passed ? t.detail.modifierPassed(name) : t.detail.modifierMissed(name, reason, fmtBonus(row.xpBonus));
  return (
    <tr className={`debrief-modifier debrief-modifier-${row.passed ? 'passed' : 'missed'}`}>
      <th scope="row">{t.rows.modifier}</th>
      <td>
        <span className="debrief-grade">{LOGBOOK_TEXT.modifierResults[row.passed ? 'passed' : 'failed']}</span>
        <span className="muted debrief-detail">{share ? `${text} · ${share}` : text}</span>
      </td>
      <td>{fmtBonus(row.bonus)}</td>
      <td>{fmtXpDelta(row.xp)}</td>
    </tr>
  );
}

/** A share with one decimal: 0.075 → "7.5%". */
function fmtShare(share: number): string {
  return `${(share * 100).toLocaleString('en-US', { maximumFractionDigits: 1 })}%`;
}

/** The label of a reward card row (REWARD_CARD_TEXT.debrief; card names from content). */
export function cardRowLabel(row: DebriefCardRow): string {
  const t = REWARD_CARD_TEXT.debrief;
  const name = cardName(row.cardId);
  switch (row.effect) {
    case 'payoutMultiplier':
      return t.payoutMultiplier(name, fmtMultiplier(row.multiplier));
    case 'cashBonus':
      return t.cashBonus(name, fmtShare(row.share));
    case 'xpMultiplier':
      return t.xpMultiplier(name, fmtMultiplier(row.multiplier));
    case 'forgiveGrades':
      return t.forgiveGrades(name, row.forgiven.map((f) => RUN_TEXT.debrief.grades[f.grade]).join(', '));
  }
}

/** One debrief row per reward card effect (deep dive §11 [C] "the debrief lists what each card did"). */
function CardRowView({ row }: { row: DebriefCardRow }) {
  const cash = row.effect === 'payoutMultiplier' || row.effect === 'cashBonus';
  return (
    <tr className="debrief-card">
      <th scope="row">{cardRowLabel(row)}</th>
      <td />
      <td>{cash ? `+${fmtUsd(row.cashUsd)}` : ''}</td>
      <td>{cash ? '' : fmtXpDelta(row.xp)}</td>
    </tr>
  );
}

function detail(row: Exclude<DebriefRow, { kind: 'base' | 'modifier' }>): string {
  const d = RUN_TEXT.debrief.detail;
  switch (row.kind) {
    case 'landing':
      return row.vsFpm === null ? '' : d.vs(fmtFpm(row.vsFpm));
    case 'time':
      return row.airborneSec === null || row.benchmarkSec === null ? '' : d.time(fmtMinutes(row.airborneSec), fmtMinutes(row.benchmarkSec));
    case 'fuel':
      // typeof: a debrief row of the replaced remaining-fuel shape has no burnKg/expectedKg; it shows its grade only.
      return typeof row.burnKg === 'number' && typeof row.expectedKg === 'number' ? d.fuel(fmtKg(row.burnKg), fmtKg(row.expectedKg)) : '';
  }
}

/** The fuel row's "?" tooltip: the stated baseline, with the numbers from balance.debrief.fuel. */
export function fuelHelpText(): string {
  const f = balance.debrief.fuel;
  return RUN_TEXT.debrief.fuelHelp(fmtMinutes(f.overheadSec), fmtBonus(f.goodBonus), fmtMultiplier(f.wastefulAboveRatio), fmtPercent(f.implausibleBelowRatio));
}

/** "LEVEL UP · LVL 7 → LVL 8 · title", plus the new unlocks by label (a new region by the faction's region name). */
function LevelUpLine({ levelUp, factionId }: { levelUp: DebriefLevelUp; factionId: string | null }) {
  const t = LEVEL_TEXT.levelUp;
  const labels = levelUp.unlockIds.map((id) => unlockLabelFor(id, factionId));
  return (
    <div className="debrief-levelup" role="status">
      <h3>{t.heading}</h3>
      <p>{t.line(levelUp.fromLevel, levelUp.toLevel, levelUp.title)}</p>
      {labels.length > 0 && (
        <p className="muted">
          {t.unlocked} {labels.join(', ')}
        </p>
      )}
    </div>
  );
}
