import { CAREER_MODE_DEFAULTS, CAREER_MODE_TEXT, FACTIONS, factionById, ONBOARDING_TEXT, PILOT_RULES, PORTRAITS, type OnboardingStepId } from '@smuggler/content';
import { validateNewCareer } from '@smuggler/engine';
import { CAREER_MODES, type CareerCreateInput, type CareerCreateResult, type CareerIdentity, type CareerInputField } from '@smuggler/shared';
import { useState } from 'react';
import { PortraitView } from './PortraitView';
import { StoryCards } from './StoryCards';

export interface OnboardingProps {
  /** Creates the career (career:create); undefined without the preload bridge. */
  onCreate: ((input: CareerCreateInput) => Promise<CareerCreateResult>) | undefined;
  /** Called with the new identity once the career exists and its backstory cards were read. */
  onCreated: (identity: CareerIdentity) => void;
  /** Start on this step with this draft (render tests; the app starts empty on the faction step). */
  initialStep?: OnboardingStepId;
  initialDraft?: Partial<CareerCreateInput>;
}

/** Challenging is pre-selected (deep dive §1 step 2 [C]). */
const EMPTY: CareerCreateInput = { factionId: '', mode: CAREER_MODE_DEFAULTS.newCareer, pilotName: '', callsign: '', portraitId: '' };

function fieldMessage(field: CareerInputField): string {
  const e = ONBOARDING_TEXT.errors;
  switch (field) {
    case 'factionId':
      return e.factionId;
    case 'pilotName':
      return e.pilotName(PILOT_RULES.nameMinLength, PILOT_RULES.nameMaxLength);
    case 'callsign':
      return e.callsign(PILOT_RULES.callsignMinLength, PILOT_RULES.callsignMaxLength);
    case 'portraitId':
      return e.portraitId;
    case 'mode':
      return e.mode;
  }
}

function failureMessage(r: Exclude<CareerCreateResult, { ok: true }>): string {
  const e = ONBOARDING_TEXT.errors;
  switch (r.reason) {
    case 'invalid':
      return r.fields.map(fieldMessage).join(' ');
    case 'alreadyExists':
      return e.alreadyExists;
    case 'dbUnavailable':
      return e.dbUnavailable;
    case 'error':
      return e.failed(r.error);
  }
}

/**
 * First-launch onboarding (deep dive §1 steps 1–3; the §18.3 template's
 * structure): Faction select → Mode (M3 task 4a; Challenging pre-selected) →
 * Pilot creator → Confirm → backstory cards (M2 task 1b, our own story). Shown instead of the dashboard while no
 * career identity exists. The faction is permanent; Confirm says so before
 * the career is created.
 */
export function Onboarding({ onCreate, onCreated, initialStep = 'faction', initialDraft }: OnboardingProps) {
  const t = ONBOARDING_TEXT;
  const [step, setStep] = useState<OnboardingStepId>(initialStep);
  const [draft, setDraft] = useState<CareerCreateInput>({ ...EMPTY, ...initialDraft });
  const [showErrors, setShowErrors] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The career just created: its backstory cards show before onCreated. */
  const [created, setCreated] = useState<CareerIdentity | null>(null);

  const check = validateNewCareer(draft);
  const badFields = new Set<CareerInputField>(check.ok ? [] : check.fields);
  const faction = factionById(draft.factionId);
  const update = (patch: Partial<CareerCreateInput>): void => setDraft((d) => ({ ...d, ...patch }));

  const nextFromPilot = (): void => {
    if (badFields.has('pilotName') || badFields.has('callsign') || badFields.has('portraitId')) {
      setShowErrors(true);
      return;
    }
    setShowErrors(false);
    setStep('confirm');
  };

  const create = (): void => {
    if (!onCreate || !check.ok) return;
    setBusy(true);
    setError(null);
    onCreate(check.input).then(
      (r) => {
        setBusy(false);
        if (r.ok) setCreated(r.identity);
        else setError(failureMessage(r));
      },
      (err: unknown) => {
        setBusy(false);
        setError(t.errors.failed(String(err)));
      },
    );
  };

  if (created) return <StoryCards identity={created} onDone={() => onCreated(created)} />;

  return (
    <main className="onboarding" aria-label={t.label}>
      <ol className="onboarding-steps">
        {t.steps.map((s) => (
          <li key={s.id} className={s.id === step ? 'current' : undefined} aria-current={s.id === step ? 'step' : undefined}>
            {s.label}
          </li>
        ))}
      </ol>

      {step === 'faction' && (
        <section>
          <h1>{t.faction.heading}</h1>
          <p className="muted">{t.faction.intro}</p>
          <div className="faction-grid">
            {FACTIONS.map((f) => {
              const selected = f.id === draft.factionId;
              return (
                <button
                  key={f.id}
                  type="button"
                  className={selected ? 'faction-card selected' : 'faction-card'}
                  style={{ borderColor: selected ? f.colour : undefined }}
                  aria-pressed={selected}
                  onClick={() => update({ factionId: f.id })}
                >
                  <span className="faction-type" style={{ color: f.colour }}>
                    {f.typeLabel}
                  </span>
                  <span className="faction-name">{f.name}</span>
                  <span className="faction-blurb">{f.blurb}</span>
                  <span className="muted">{t.faction.home(f.homeLabel, f.homeCode)}</span>
                  <span className="muted">{t.faction.handler(f.handlerName)}</span>
                  <span className="faction-pick">{selected ? t.faction.selected : t.faction.select}</span>
                </button>
              );
            })}
          </div>
          <div className="onboarding-actions">
            <button type="button" className="debrief-continue" disabled={!faction} onClick={() => setStep('mode')}>
              {t.next}
            </button>
          </div>
        </section>
      )}

      {step === 'mode' && (
        <section>
          <h1>{CAREER_MODE_TEXT.step.heading}</h1>
          <p className="muted">{CAREER_MODE_TEXT.step.intro}</p>
          <ModePicker value={draft.mode} onChange={(mode) => update({ mode })} />
          <div className="onboarding-actions">
            <button type="button" className="debrief-continue secondary" onClick={() => setStep('faction')}>
              {t.back}
            </button>
            <button type="button" className="debrief-continue" onClick={() => setStep('pilot')}>
              {t.next}
            </button>
          </div>
        </section>
      )}

      {step === 'pilot' && (
        <section>
          <h1>{t.pilot.heading}</h1>
          <label className="field">
            <span>{t.pilot.name}</span>
            <input
              type="text"
              value={draft.pilotName}
              maxLength={PILOT_RULES.nameMaxLength + 8}
              placeholder={t.pilot.namePlaceholder}
              onChange={(e) => update({ pilotName: e.target.value })}
            />
            {showErrors && badFields.has('pilotName') && <span className="error">{fieldMessage('pilotName')}</span>}
          </label>
          <label className="field">
            <span>{t.pilot.callsign}</span>
            <input
              type="text"
              value={draft.callsign}
              maxLength={PILOT_RULES.callsignMaxLength + 8}
              placeholder={t.pilot.callsignPlaceholder}
              onChange={(e) => update({ callsign: e.target.value })}
            />
            {showErrors && badFields.has('callsign') && <span className="error">{fieldMessage('callsign')}</span>}
          </label>
          <fieldset className="field portrait-picker">
            <legend>{t.pilot.portrait}</legend>
            {PORTRAITS.map((p) => (
              <button
                key={p.id}
                type="button"
                title={p.label}
                className={p.id === draft.portraitId ? 'portrait-option selected' : 'portrait-option'}
                aria-pressed={p.id === draft.portraitId}
                onClick={() => update({ portraitId: p.id })}
              >
                <PortraitView portraitId={p.id} size={56} />
              </button>
            ))}
            {showErrors && badFields.has('portraitId') && <span className="error">{fieldMessage('portraitId')}</span>}
          </fieldset>
          <div className="onboarding-actions">
            <button type="button" className="debrief-continue secondary" onClick={() => setStep('mode')}>
              {t.back}
            </button>
            <button type="button" className="debrief-continue" onClick={nextFromPilot}>
              {t.next}
            </button>
          </div>
        </section>
      )}

      {step === 'confirm' && (
        <section>
          <h1>{t.confirm.heading}</h1>
          <div className="confirm-card">
            <PortraitView portraitId={draft.portraitId} size={96} />
            <dl className="readout">
              <div className="readout-row">
                <dt>{t.confirm.faction}</dt>
                <dd style={{ color: faction?.colour }}>{faction?.name ?? ''}</dd>
              </div>
              <div className="readout-row">
                <dt>{t.confirm.mode}</dt>
                <dd className="confirm-mode">{CAREER_MODE_TEXT.names[draft.mode]}</dd>
              </div>
              <div className="readout-row">
                <dt>{t.confirm.pilot}</dt>
                <dd>{check.ok ? check.input.pilotName : draft.pilotName}</dd>
              </div>
              <div className="readout-row">
                <dt>{t.confirm.callsign}</dt>
                <dd>{check.ok ? check.input.callsign : draft.callsign}</dd>
              </div>
              <div className="readout-row">
                <dt>{t.confirm.home}</dt>
                <dd>{faction ? `${faction.homeLabel} (${faction.homeCode})` : ''}</dd>
              </div>
            </dl>
          </div>
          <p className="warning">{t.confirm.permanent}</p>
          {error && <p className="error">{error}</p>}
          <div className="onboarding-actions">
            <button type="button" className="debrief-continue secondary" disabled={busy} onClick={() => setStep('pilot')}>
              {t.back}
            </button>
            <button type="button" className="debrief-continue" disabled={busy || !onCreate || !check.ok} onClick={create}>
              {busy ? t.confirm.creating : t.confirm.create}
            </button>
          </div>
        </section>
      )}
    </main>
  );
}

/**
 * The two career modes as cards (onboarding's mode step; deep dive §1 step 2).
 * Challenging carries the RECOMMENDED tag (it is the pre-selected default).
 */
export function ModePicker({ value, onChange, disabled = false }: { value: CareerCreateInput['mode']; onChange: (mode: CareerCreateInput['mode']) => void; disabled?: boolean }) {
  const m = CAREER_MODE_TEXT;
  return (
    <div className="mode-grid" role="radiogroup" aria-label={ONBOARDING_TEXT.confirm.mode}>
      {CAREER_MODES.map((mode) => {
        const selected = mode === value;
        return (
          <button
            key={mode}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={disabled}
            className={selected ? `mode-card mode-${mode} selected` : `mode-card mode-${mode}`}
            onClick={() => onChange(mode)}
          >
            <span className="mode-name">{m.names[mode]}</span>
            {mode === CAREER_MODE_DEFAULTS.newCareer && <span className="badge mode-recommended">{m.recommended}</span>}
            <span className="mode-blurb">{m.descriptions[mode]}</span>
            <span className="faction-pick">{selected ? ONBOARDING_TEXT.faction.selected : ONBOARDING_TEXT.faction.select}</span>
          </button>
        );
      })}
    </div>
  );
}
