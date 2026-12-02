import { TELEMETRY_TEXT } from '@smuggler/content';
import type { SimStatus, TelemetrySample } from '@smuggler/shared';
import { fmtBool, fmtKg, fmtLatLon, fmtNumber, fmtText, fmtVisibility, fmtZulu } from './format';

export interface TelemetryReadoutProps {
  status: SimStatus;
  sample: TelemetrySample | null;
}

/** M0 spike panel: every TelemetrySample field, live. */
export function TelemetryReadout({ status, sample }: TelemetryReadoutProps) {
  const L = TELEMETRY_TEXT.labels;
  const U = TELEMETRY_TEXT.units;
  let body;
  if (status.state !== 'connected') {
    body = <p className="placeholder">{TELEMETRY_TEXT.notConnected}</p>;
  } else if (!sample) {
    body = <p className="placeholder">{TELEMETRY_TEXT.waiting}</p>;
  } else {
    const s = sample;
    const rows: [string, string][] = [
      [L.position, fmtLatLon(s.latDeg, s.lonDeg)],
      [L.altMsl, fmtNumber(s.altMslFt, 0, U.ft)],
      [L.altAgl, fmtNumber(s.altAglFt, 0, U.ft)],
      [L.heading, fmtNumber(s.headingTrueDeg, 0, U.deg)],
      [L.groundSpeed, fmtNumber(s.groundSpeedKt, 0, U.kt)],
      [L.verticalSpeed, fmtNumber(s.verticalSpeedFpm, 0, U.fpm)],
      [L.gForce, fmtNumber(s.gForce, 2, U.g)],
      [L.onGround, fmtBool(s.onGround)],
      [L.touchdownVs, fmtNumber(s.touchdownNormalVelocityFpm, 0, U.fpm)],
      [L.simRate, s.simRate === null ? TELEMETRY_TEXT.noValue : `${U.simRatePrefix}${fmtNumber(s.simRate, 2)}`],
      [L.fuel, s.fuelTotalKg === null ? TELEMETRY_TEXT.noValue : fmtKg(s.fuelTotalKg)],
      [L.wind, fmtNumber(s.windSpeedKt, 0, U.kt)],
      [L.visibility, fmtVisibility(s.visibilityM)],
      [L.precip, s.precip === null ? TELEMETRY_TEXT.noValue : TELEMETRY_TEXT.precip[s.precip]],
      [L.simZulu, fmtZulu(s.simZuluMs)],
      [L.title, fmtText(s.title)],
      [L.livery, fmtText(s.liveryName)],
      [L.atcModel, fmtText(s.atcModel)],
      [L.paused, s.pauseEx1Flags === null ? fmtBool(s.paused) : `${fmtBool(s.paused)} (${s.pauseEx1Flags})`],
    ];
    body = (
      <dl className="readout">
        {rows.map(([label, value]) => (
          <div key={label} className="readout-row">
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    );
  }
  return (
    <section className="telemetry" aria-label={TELEMETRY_TEXT.heading}>
      <h2>{TELEMETRY_TEXT.heading}</h2>
      {body}
      {status.unsupportedVars.length > 0 && (
        <p className="unsupported">
          {TELEMETRY_TEXT.unsupportedVars} {status.unsupportedVars.join(', ')}
        </p>
      )}
    </section>
  );
}
