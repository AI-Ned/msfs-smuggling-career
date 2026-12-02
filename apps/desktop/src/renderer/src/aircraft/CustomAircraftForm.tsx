import { CUSTOM_AIRCRAFT_RULES, CUSTOM_AIRCRAFT_TEXT, MISSIONS_TEXT, SETTINGS_TEXT } from '@smuggler/content';
import { KG_PER_LB, type AircraftClassNumber, type CustomAircraftFailure, type CustomAircraftField, type CustomAircraftInput, type CustomLimits, type DetectedTitle, type ShowroomClass, type WeightUnit } from '@smuggler/shared';
import { useState } from 'react';
import { fmtUsd, getDisplayWeightUnit, kgFrom, kgIn } from '../format';

/**
 * The cargo field's limits in the display unit (M8 Settings → Units). In lb
 * they are rounded inwards, so any whole lb inside them converts back to a kg
 * value inside the class limits.
 */
export function cargoLimitsIn(lim: Pick<CustomLimits, 'minCargoKg' | 'maxCargoKg'>, unit: WeightUnit): { lo: number; hi: number } {
  if (unit === 'kg') return { lo: lim.minCargoKg, hi: lim.maxCargoKg };
  return { lo: Math.ceil(lim.minCargoKg / KG_PER_LB), hi: Math.floor(lim.maxCargoKg / KG_PER_LB) };
}

export interface CustomAircraftFormProps {
  /** The Showroom's classes: only unlocked ones can be picked; each brings its limits and price. */
  classes: readonly ShowroomClass[];
  initialClass?: AircraftClassNumber | undefined;
  /** The MSFS title to start with (the Unrecognised state's title). */
  initialTitle?: string | undefined;
  /** "Detect from MSFS": main reads the current title from telemetry. */
  onDetect?: (() => Promise<DetectedTitle>) | undefined;
  onSubmit?: ((input: CustomAircraftInput) => void) | undefined;
  onCancel?: (() => void) | undefined;
  /** The last refusal from main. */
  failure?: { reason: CustomAircraftFailure; fields: CustomAircraftField[]; message: string | null } | null;
}

/**
 * A number field's value exactly as typed (M2 task 2d: never clamped here).
 * Empty or unreadable becomes NaN, which main's validation reports as a field
 * error, like an out-of-range value.
 */
export function rawNumber(raw: string): number {
  return raw.trim() === '' ? Number.NaN : Number(raw);
}

/**
 * The custom aircraft form (deep dive §2 "Custom aircraft"; no image until
 * M8): name, optional MSFS title (DETECT FROM MSFS), an unlocked class, and
 * cargo, cruise, range and an optional min runway. The values go to main as
 * typed; main validates them against the class limits (the marked fields and
 * their messages come back) and prices it at the class average.
 */
export function CustomAircraftForm({ classes, initialClass, initialTitle = '', onDetect, onSubmit, onCancel, failure = null }: CustomAircraftFormProps) {
  const t = CUSTOM_AIRCRAFT_TEXT;
  const unlocked = classes.filter((c) => c.unlocked);
  // Cargo is typed in the display unit and sent to main in kg.
  const unit = getDisplayWeightUnit();
  const start = unlocked.find((c) => c.class === initialClass) ?? unlocked[0];
  const half = (lim: CustomLimits | undefined, key: 'Cargo' | 'Cruise' | 'Range'): string => {
    if (!lim) return '';
    if (key === 'Cargo') return String(kgIn(lim.maxCargoKg / 2, unit));
    const max = key === 'Cruise' ? lim.maxCruiseKt : lim.maxRangeNm;
    return String(Math.round(max / 2));
  };
  const [cls, setCls] = useState<AircraftClassNumber | null>(start?.class ?? null);
  const [name, setName] = useState('');
  const [title, setTitle] = useState(initialTitle);
  const [cargo, setCargo] = useState(half(start?.customLimits, 'Cargo'));
  const [cruise, setCruise] = useState(half(start?.customLimits, 'Cruise'));
  const [range, setRange] = useState(half(start?.customLimits, 'Range'));
  const [runway, setRunway] = useState('');
  const [detectNone, setDetectNone] = useState(false);
  const current = unlocked.find((c) => c.class === cls);
  const lim = current?.customLimits;
  const bad = new Set(failure?.fields ?? []);
  const rules = CUSTOM_AIRCRAFT_RULES;

  const detect = (): void => {
    onDetect?.().then(
      (d) => {
        setDetectNone(d.title === null);
        if (d.title !== null) setTitle(d.title);
      },
      () => setDetectNone(true),
    );
  };

  const submit = (): void => {
    if (!lim || cls === null) return;
    onSubmit?.({
      name,
      msfsTitle: title,
      class: cls,
      cargoKg: kgFrom(rawNumber(cargo), unit),
      cruiseKt: rawNumber(cruise),
      rangeNm: rawNumber(range),
      minRunwayFt: runway.trim() === '' ? null : rawNumber(runway),
    });
  };

  const numberField = (id: CustomAircraftField, label: string, value: string, set: (v: string) => void, lo: number, hi: number, optional = false) => (
    <label className={bad.has(id) ? 'custom-field invalid' : 'custom-field'}>
      <span>{label}</span>
      <input
        type="number"
        name={id}
        min={lo}
        max={hi}
        step={1}
        value={value}
        placeholder={optional ? String(hi) : undefined}
        onChange={(e) => set(e.target.value)}
      />
      <span className="muted">{t.limits(lo.toLocaleString('en-US'), hi.toLocaleString('en-US'))}</span>
    </label>
  );

  return (
    <div className="debrief-backdrop">
      <section className="debrief custom-form" role="dialog" aria-modal="true" aria-label={t.label}>
        <h2>{t.heading}</h2>
        <p className="muted">{t.intro}</p>
        <label className={bad.has('name') ? 'custom-field invalid' : 'custom-field'}>
          <span>{t.name}</span>
          <input type="text" name="name" maxLength={rules.nameMaxLength} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className={bad.has('msfsTitle') ? 'custom-field invalid' : 'custom-field'} title={t.msfsTitleHint}>
          <span>{t.msfsTitle}</span>
          <input type="text" name="msfsTitle" maxLength={rules.titleMaxLength} value={title} onChange={(e) => setTitle(e.target.value)} />
          <button type="button" disabled={!onDetect} onClick={detect}>
            {t.detect}
          </button>
        </label>
        {detectNone && <p className="muted">{t.detectNone}</p>}
        <label className={bad.has('class') ? 'custom-field invalid' : 'custom-field'}>
          <span>{t.aircraftClass}</span>
          <select
            name="class"
            value={cls ?? ''}
            onChange={(e) => {
              const next = unlocked.find((c) => String(c.class) === e.target.value);
              if (!next) return;
              setCls(next.class);
              setCargo(half(next.customLimits, 'Cargo'));
              setCruise(half(next.customLimits, 'Cruise'));
              setRange(half(next.customLimits, 'Range'));
            }}
          >
            {unlocked.map((c) => (
              <option key={c.class} value={c.class}>
                {MISSIONS_TEXT.aircraftClass(c.class)}
              </option>
            ))}
          </select>
        </label>
        {lim && (
          <>
            {numberField('cargoKg', SETTINGS_TEXT.units.cargoField[unit], cargo, setCargo, cargoLimitsIn(lim, unit).lo, cargoLimitsIn(lim, unit).hi)}
            {numberField('cruiseKt', t.cruise, cruise, setCruise, lim.minCruiseKt, lim.maxCruiseKt)}
            {numberField('rangeNm', t.range, range, setRange, lim.minRangeNm, lim.maxRangeNm)}
            {numberField('minRunwayFt', t.minRunway, runway, setRunway, lim.minRunwayFt, lim.maxRunwayFt, true)}
          </>
        )}
        {current && <p>{t.price(fmtUsd(current.customPriceUsd))}</p>}
        {failure && (
          <div className="missions-error" role="alert">
            <p>{failure.reason === 'error' ? t.failure.error(failure.message ?? '') : t.failure[failure.reason]}</p>
            {failure.fields.map((f) => (
              <p key={f}>
                {f === 'name' ? t.fields.name(rules.nameMinLength, rules.nameMaxLength) : f === 'msfsTitle' ? t.fields.msfsTitle(rules.titleMaxLength) : t.fields[f]}
              </p>
            ))}
          </div>
        )}
        <div className="job-actions">
          <button type="button" className="accept" disabled={!onSubmit || !lim} onClick={submit}>
            {t.create}
          </button>
          <button type="button" className="cancel" onClick={onCancel}>
            {t.cancel}
          </button>
        </div>
      </section>
    </div>
  );
}
