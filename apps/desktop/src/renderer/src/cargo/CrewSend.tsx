import { commodityById, CREW_RUN_TEXT, crewRankDef, MISSIONS_TEXT } from '@smuggler/content';
import type { CargoLine, CrewDispatchFailure, CrewDispatchMemberView, CrewDispatchRequest, CrewDispatchSource, CrewRunQuote, CrewRunResult, CrewRunView, DispatchEntryView } from '@smuggler/shared';
import { useState } from 'react';
import { fmtDateTimeUtc, fmtDistanceNm, fmtMinutes, fmtPercent, fmtUsd } from '../format';

/**
 * SEND A SMUGGLER, IN FLIGHT and the latest crew runs (M6 item 3; deep dive
 * §8 "Dispatch", §6 IN FLIGHT). Every time, chance and share comes from main;
 * the renderer only names the source, the member and the buyer.
 */

const goodName = (id: string): string => commodityById(id)?.name ?? MISSIONS_TEXT.unknownCommodity;

/** Text for a dispatch refusal. */
export function crewDispatchFailureText(reason: CrewDispatchFailure): string {
  return CREW_RUN_TEXT.failure[reason];
}

export interface CrewSendPanelProps {
  source: CrewDispatchSource;
  aircraftClass: number;
  /** The aircraft's crew dispatch list (SHORT buyers are shown but not offered). */
  entries: readonly DispatchEntryView[];
  members: readonly CrewDispatchMemberView[];
  /** Why the aircraft can't go now (shown instead of the form); null when it can. */
  block?: CrewDispatchFailure | null;
  /** A stash dispatch: what would load first. */
  loads?: readonly CargoLine[];
  onQuote?: ((request: CrewDispatchRequest) => Promise<{ ok: true; quote: CrewRunQuote } | { ok: false; reason: CrewDispatchFailure }>) | undefined;
  onSend?: ((request: CrewDispatchRequest) => Promise<{ ok: boolean; reason?: CrewDispatchFailure }>) | undefined;
  /** Start with this estimate open (render tests). */
  initialQuote?: CrewRunQuote | null;
}

/** One aircraft's SEND A SMUGGLER form: pilot, buyer, ESTIMATE, then SEND. */
export function CrewSendPanel({ source, aircraftClass, entries, members, block = null, loads = [], onQuote, onSend, initialQuote = null }: CrewSendPanelProps) {
  const t = CREW_RUN_TEXT;
  const eligible = members.filter((m) => !m.busy && m.maxClass >= aircraftClass);
  const buyers = entries.filter((e) => !e.flags.includes('short'));
  const [memberId, setMemberId] = useState<string>(eligible[0]?.id ?? '');
  const [destCode, setDestCode] = useState<string>(buyers[0]?.code ?? '');
  const [quote, setQuote] = useState<CrewRunQuote | null>(initialQuote);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (block) return <p className="muted crew-send-blocked">{t.failure[block]}</p>;
  if (eligible.length === 0) return <p className="muted">{t.noMembers}</p>;
  if (buyers.length === 0) return <p className="muted">{t.failure.noBuyer}</p>;
  const pickedMember = eligible.some((m) => m.id === memberId) ? memberId : (eligible[0]?.id ?? '');
  const chosen = eligible.find((m) => m.id === pickedMember) ?? null;
  const pickedDest = buyers.some((e) => e.code === destCode) ? destCode : (buyers[0]?.code ?? '');
  const request: CrewDispatchRequest = { source, memberId: pickedMember, destCode: pickedDest };
  const fail = (err: unknown) => {
    setBusy(false);
    setError(`${t.failure.error} ${String(err)}`);
  };
  const ask = () => {
    if (!onQuote) return;
    setBusy(true);
    onQuote(request).then((r) => {
      setBusy(false);
      if (r.ok) {
        setQuote(r.quote);
        setError(null);
      } else {
        setQuote(null);
        setError(t.failure[r.reason]);
      }
    }, fail);
  };
  const send = () => {
    if (!onSend) return;
    setBusy(true);
    onSend(request).then((r) => {
      setBusy(false);
      setQuote(null);
      setError(r.ok ? null : t.failure[r.reason ?? 'error']);
    }, fail);
  };
  return (
    <div className="crew-send" data-crew-send={source.ownedAircraftId}>
      <h5>{t.heading}</h5>
      <p className="muted">{t.intro}</p>
      {loads.length > 0 && <p className="muted">{t.quote.loaded(loads.map((l) => `${l.units} × ${goodName(l.commodityId)}`).join(', '))}</p>}
      <label>
        {t.pickMember}{' '}
        <select
          value={pickedMember}
          onChange={(e) => {
            setMemberId(e.target.value);
            setQuote(null);
          }}
        >
          {eligible.map((m) => (
            <option key={m.id} value={m.id}>
              {t.memberOption(m.name, crewRankDef(m.rank).name, m.stationCode, m.skill, m.loyalty)}
            </option>
          ))}
        </select>
      </label>{' '}
      {chosen?.foremanLabCode && <p className="muted crew-foreman-lab">{t.foremanLeavesLab(chosen.name, chosen.foremanLabCode)}</p>}
      <label>
        {t.pickBuyer}{' '}
        <select
          value={pickedDest}
          onChange={(e) => {
            setDestCode(e.target.value);
            setQuote(null);
          }}
        >
          {buyers.map((e) => (
            <option key={e.code} value={e.code}>
              {e.code} {e.name} · {fmtDistanceNm(e.distanceNm)} · {fmtUsd(e.revenueUsd)}
            </option>
          ))}
        </select>
      </label>{' '}
      <button type="button" disabled={!onQuote || busy} onClick={ask}>
        {t.quoteButton}
      </button>
      {error && (
        <p className="missions-error" role="alert">
          {error}
        </p>
      )}
      {quote && (
        <div className="crew-quote" role="group" aria-label={t.quoteHeading}>
          <h6>{t.quoteHeading}</h6>
          <ul>
            <li>{quote.ferryNm > 0 ? t.quote.pickup(fmtDistanceNm(quote.ferryNm)) : t.quote.noPickup}</li>
            <li>{t.quote.route(fmtDistanceNm(quote.routeNm))}</li>
            <li>{t.quote.eta(fmtMinutes(quote.flightMs / 1000))}</li>
            <li>{t.quote.risk(fmtPercent(quote.interceptChance))}</li>
            <li>{t.quote.revenue(fmtUsd(quote.revenueUsd))}</li>
            <li>{t.quote.pilot(fmtUsd(quote.pilotUsd))}</li>
            <li>{t.quote.player(fmtUsd(quote.playerUsd))}</li>
          </ul>
          <p className="muted">{t.quote.priceNote}</p>
          <button type="button" disabled={!onSend || busy} onClick={send}>
            {t.confirmButton}
          </button>{' '}
          <button type="button" onClick={() => setQuote(null)}>
            {t.cancelButton}
          </button>
        </div>
      )}
    </div>
  );
}

/** IN FLIGHT: each run with its phase, progress, ETA, payout due and Recall Pilot. */
export function InFlightList({
  runs,
  onRecall,
  initialConfirm = null,
}: {
  runs: readonly CrewRunView[];
  onRecall?: ((runId: string) => void) | undefined;
  /** Start with this run's recall confirmation open (render tests). */
  initialConfirm?: string | null;
}) {
  const t = CREW_RUN_TEXT;
  const [confirm, setConfirm] = useState<string | null>(initialConfirm);
  return (
    <ul className="crew-in-flight">
      {runs.map((r) => (
        <li key={r.id} data-run={r.id}>
          <strong>{r.aircraftName}</strong> · {r.memberName} · {t.inFlight.route(r.pickupCode, r.destCode)}
          <div className="muted">
            {r.phase === 'ferry' ? t.inFlight.phase.ferry(r.pickupCode) : t.inFlight.phase.route(r.destCode)} · {t.inFlight.eta(fmtDateTimeUtc(r.arriveAtMs))} ·{' '}
            {t.inFlight.payoutDue(fmtUsd(r.payoutDueUsd))} · {t.inFlight.risk(fmtPercent(r.interceptChance))}
          </div>
          <progress max={1} value={r.progress} aria-label={t.inFlight.route(r.pickupCode, r.destCode)} />
          <div className="muted">{r.lines.map((l) => `${l.units} × ${goodName(l.commodityId)}`).join(', ')}</div>
          {confirm === r.id ? (
            <div className="crew-confirm" role="group">
              <p>{t.recallConfirm}</p>
              <button
                type="button"
                disabled={!onRecall}
                onClick={() => {
                  setConfirm(null);
                  onRecall?.(r.id);
                }}
              >
                {t.recallButton}
              </button>{' '}
              <button type="button" onClick={() => setConfirm(null)}>
                {t.cancelButton}
              </button>
            </div>
          ) : (
            <button type="button" disabled={!onRecall} onClick={() => setConfirm(r.id)}>
              {t.recallButton}
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

/** The latest settled crew runs, newest first. */
export function RecentCrewRuns({ results }: { results: readonly CrewRunResult[] }) {
  const t = CREW_RUN_TEXT;
  return (
    <>
      <h4>{t.recentHeading}</h4>
      {results.length === 0 ? (
        <p className="muted">{t.recentEmpty}</p>
      ) : (
        <ul className="crew-recent">
          {results.map((r) => (
            <li key={r.runId} data-result={r.runId} data-outcome={r.outcome}>
              <span className="chip">{t.outcome[r.outcome]}</span> {fmtDateTimeUtc(r.endedAtMs)} · {r.memberName} · {t.inFlight.route(r.pickupCode, r.destCode)}
              {r.outcome === 'delivered' && r.revenueUsd > 0 && (
                <>
                  {' '}
                  · {t.quote.revenue(fmtUsd(r.revenueUsd))} · {t.quote.pilot(fmtUsd(r.pilotUsd))} · {t.quote.player(fmtUsd(r.playerUsd + r.bonusUsd))}
                </>
              )}
              {r.bonusEvent && <> · {t.bonus[r.bonusEvent]}</>}
              {r.betrayal && <> · {`${r.memberName} ${t.betrayal[r.betrayal]}`}</>}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
