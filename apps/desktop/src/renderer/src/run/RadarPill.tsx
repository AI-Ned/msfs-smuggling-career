import { balance, RADAR_TEXT } from '@smuggler/content';
import type { DebriefRadarRow, RadarStatusView } from '@smuggler/shared';
import { fmtDistanceNm, fmtFeet, fmtUsd, fmtXpDelta } from '../format';

/** Heat as the pill shows it: whole percent, rounded down (100% only once spotted). */
export function fmtHeat(heat: number): string {
  return `${Math.floor(Math.min(1, Math.max(0, heat)) * 100)}%`;
}

/** The cut a spotted run takes, as a percent: ×0.75 → "25%". */
export function fmtCut(multiplier: number): string {
  return `${Math.round((1 - multiplier) * 100)}%`;
}

/** The pill's text for a radar status (M3 task 4c). */
export function radarPillText(v: RadarStatusView): string {
  const p = RADAR_TEXT.pill;
  switch (v.status) {
    case 'waiting':
      return p.waiting;
    case 'seen':
      return p.seen(v.siteCode, fmtHeat(v.heat));
    case 'heat':
      return p.heat(fmtHeat(v.heat));
    case 'clear':
      return p.clear;
    case 'spotted':
      return p.spotted(fmtCut(v.spottedMultiplier));
    case 'notTracked':
      return p.notTracked;
  }
}

/** The run banner's radar pill (M3 task 4c; deep dive §10): Challenging runs of a watched job only. */
export function RadarPill({ status }: { status: RadarStatusView }) {
  return (
    <span
      className={`badge run-radar run-radar-${status.status}`}
      role="status"
      title={RADAR_TEXT.pillTitle(fmtFeet(balance.radar.minAglFt), fmtDistanceNm(balance.radar.fullHeatNm))}
    >
      {radarPillText(status)}
    </span>
  );
}

/** The debrief's radar row text: "Spotted −25%", "Clean run" or "Not tracked this job". */
export function radarDebriefText(row: DebriefRadarRow): string {
  const d = RADAR_TEXT.debrief;
  return row.result === 'spotted' ? d.spotted(fmtCut(row.multiplier)) : row.result === 'clean' ? d.clean : d.notTracked;
}

/** The debrief's radar row (M3 task 4c): after the reward cards, as the pay chain applies it. */
export function DebriefRadarRowView({ row }: { row: DebriefRadarRow }) {
  return (
    <tr className={`debrief-radar debrief-radar-${row.result}`}>
      <th scope="row">{RADAR_TEXT.debrief.label}</th>
      <td>
        <span className="muted debrief-detail">{`${row.siteCode} · ${radarDebriefText(row)}`}</span>
      </td>
      <td>{row.cashUsd < 0 ? `−${fmtUsd(-row.cashUsd)}` : ''}</td>
      <td>{row.xp < 0 ? fmtXpDelta(row.xp) : ''}</td>
    </tr>
  );
}
