import { CONTINENT_NAMES, CREW_RUN_TEXT, CREW_TEXT, crewRankDef, crewRoleById } from '@smuggler/content';
import type {
  CrashCrewReduction,
  CrewBonusView,
  CrewCandidateView,
  CrewFailure,
  CrewMemberView,
  CrewRank,
  CrewRankView,
  CrewResult,
  CrewState,
  DebriefCrew,
  SmugglerApi,
} from '@smuggler/shared';
import { useState } from 'react';
import { fmtUsd } from '../format';
import { useCrewRuns } from './use-crew-runs';
import { useCrewState } from './use-crew-state';

/** A share with one decimal: 0.37 → "37.0%" (the crew tree shows exact bonuses, deep dive §8). */
export function fmtShare1(share: number): string {
  return `${(share * 100).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
}

/** Whole or one-decimal points: 7.4 → "7.4". */
function fmtPoints(points: number): string {
  return points.toLocaleString('en-US', { maximumFractionDigits: 1 });
}

function continentName(code: string | null): string {
  return code ? (CONTINENT_NAMES[code] ?? code) : CREW_TEXT.unknownContinent;
}

/** The role's bonus as the tree words it (content CREW_TEXT.bonus). */
export function crewBonusText(b: CrewBonusView): string {
  const t = CREW_TEXT.bonus;
  switch (b.role) {
    case 'broker':
      return t.broker(fmtShare1(b.value), continentName(b.where));
    case 'sentry':
      return t.sentry(fmtPoints(b.value), b.where ?? '');
    case 'muscle':
      return t.muscle(fmtShare1(b.value));
    case 'foreman':
      return t.foreman(fmtShare1(b.value), b.where ?? '');
    case 'haggler':
      return t.haggler(fmtShare1(b.value), fmtShare1(b.secondValue ?? 0));
    case 'overseer':
      return t.overseer(fmtShare1(b.value), continentName(b.where));
    case 'launderer':
      return t.launderer(fmtShare1(b.value), fmtShare1(b.secondValue ?? 0));
  }
}

function roleName(role: string): string {
  return crewRoleById(role)?.name ?? role;
}

export interface CrewTabProps {
  api: SmugglerApi | undefined;
  /** Start with this state instead of asking main (render tests). */
  initialState?: CrewState | null;
  /** Start with this rank's candidates open (render tests). */
  initialOpenRank?: CrewRank | null;
}

/** The Crew tab (deep dive §8; M6 items 1–2): loads the CrewState, follows its pushes, and runs hire, let go and reroll. */
export function CrewTab({ api, initialState = null, initialOpenRank = null }: CrewTabProps) {
  const [state, setState] = useCrewState(api, initialState);
  const [failure, setFailure] = useState<CrewFailure | null>(null);
  const [busy, setBusy] = useState(false);
  const [openRank, setOpenRank] = useState<CrewRank | null>(initialOpenRank);
  // Crew dispatch runs (M6 item 3): who is flying a run now, and to where.
  const [crewRuns] = useCrewRuns(api);
  const onRun: Record<string, string> = {};
  for (const r of crewRuns?.inFlight ?? []) onRun[r.memberId] = r.destCode;
  const done = (result: CrewResult): void => {
    setBusy(false);
    setState(result.state);
    setFailure(result.ok ? null : result.reason);
  };
  const failed = (err: unknown): void => {
    console.error('crew request failed', err);
    setBusy(false);
    setFailure('error');
  };
  const run = (call: () => Promise<CrewResult>): void => {
    setBusy(true);
    call().then(done, failed);
  };
  return (
    <CrewPanel
      state={state}
      failure={failure}
      busy={busy}
      openRank={openRank}
      onOpenRank={setOpenRank}
      onHire={api ? (id) => run(() => api.hireCrew(id)) : undefined}
      onFire={api ? (id) => run(() => api.fireCrew(id)) : undefined}
      onReroll={api ? (rank) => run(() => api.rerollCrew(rank)) : undefined}
      onRun={onRun}
    />
  );
}

export interface CrewPanelProps {
  state: CrewState | null;
  failure?: CrewFailure | null;
  busy?: boolean;
  /** The rank whose candidates are shown; null: none. */
  openRank?: CrewRank | null;
  onOpenRank?: (rank: CrewRank | null) => void;
  onHire?: ((candidateId: string) => void) | undefined;
  onFire?: ((memberId: string) => void) | undefined;
  onReroll?: ((rank: CrewRank) => void) | undefined;
  /** Start with this member's LET GO confirmation open (render tests). */
  initialConfirmFire?: string | null;
  /** Members flying a crew run now (M6 item 3): member id → the buyer's code. */
  onRun?: Readonly<Record<string, string>>;
}

/** The crew tree: the top rank first, each rank's slots (members, empty, locked), and the open rank's candidates. */
export function CrewPanel({ state, failure = null, busy = false, openRank = null, onOpenRank, onHire, onFire, onReroll, initialConfirmFire = null, onRun = {} }: CrewPanelProps) {
  const [confirmFire, setConfirmFire] = useState<string | null>(initialConfirmFire);
  if (!state) return <h1>{CREW_TEXT.heading}</h1>;
  if (!state.unlocked) {
    return (
      <>
        <h1>{CREW_TEXT.heading}</h1>
        <p className="placeholder">{CREW_TEXT.locked(state.unlockLevel)}</p>
      </>
    );
  }
  const wage = state.wage;
  const open = openRank !== null ? state.ranks.find((r) => r.rank === openRank && r.closed === null) : undefined;
  return (
    <>
      <h1>{CREW_TEXT.heading}</h1>
      <p className="muted">{CREW_TEXT.intro}</p>
      {state.baseCode && <p className="muted">{CREW_TEXT.base(state.baseCode)}</p>}
      <section className="crew-summary" aria-label={CREW_TEXT.summary.heading}>
        <p>
          {CREW_TEXT.wageTotal(fmtShare1(wage.share))} {wage.capped && <span className="muted">{CREW_TEXT.wageCapped(fmtShare1(wage.capShare))}</span>}
        </p>
        <dl className="crew-effects">
          <dt>{CREW_TEXT.summary.payoutEverywhere}</dt>
          <dd>+{fmtShare1(state.effects.payoutEverywhereShare)}</dd>
          <dt>{CREW_TEXT.summary.crashReduction}</dt>
          <dd>−{fmtShare1(state.effects.crashReductionShare)}</dd>
          <dt>{CREW_TEXT.summary.rentDiscount}</dt>
          <dd>−{fmtShare1(state.effects.rentDiscountShare)}</dd>
        </dl>
      </section>
      {failure && (
        <p className="crew-failure" role="alert">
          {CREW_TEXT.failure[failure]}
        </p>
      )}
      <div className="crew-tree">
        {[...state.ranks].reverse().map((rank) => (
          <CrewRankRow
            key={rank.rank}
            rank={rank}
            lowerName={rank.rank > 1 ? crewRankDef((rank.rank - 1) as CrewRank).name : ''}
            busy={busy}
            confirmFire={confirmFire}
            onRun={onRun}
            onAskFire={setConfirmFire}
            onFire={
              onFire
                ? (id) => {
                    setConfirmFire(null);
                    onFire(id);
                  }
                : undefined
            }
            onOpen={onOpenRank ? () => onOpenRank(rank.rank) : undefined}
          />
        ))}
      </div>
      {open && (
        <CandidatesPanel
          rank={open}
          busy={busy}
          onHire={onHire}
          onReroll={onReroll ? () => onReroll(open.rank) : undefined}
          onClose={onOpenRank ? () => onOpenRank(null) : undefined}
        />
      )}
    </>
  );
}

interface CrewRankRowProps {
  rank: CrewRankView;
  lowerName: string;
  busy: boolean;
  confirmFire: string | null;
  onRun: Readonly<Record<string, string>>;
  onAskFire: (id: string | null) => void;
  onFire: ((id: string) => void) | undefined;
  onOpen: (() => void) | undefined;
}

function CrewRankRow({ rank, lowerName, busy, confirmFire, onRun, onAskFire, onFire, onOpen }: CrewRankRowProps) {
  const def = crewRankDef(rank.rank);
  const empty = Math.max(0, rank.slots - rank.members.length);
  const why = !rank.unlocked
    ? CREW_TEXT.rankLocked(rank.unlockLevel)
    : rank.closed === 'lowerRankNotFull'
      ? CREW_TEXT.lowerRankFirst(lowerName)
      : null;
  return (
    <section className="crew-rank" aria-label={def.plural}>
      <header className="crew-rank-head">
        <h2>{def.plural}</h2>
        <span className="chip">{CREW_TEXT.slots(rank.members.length, rank.slots)}</span>
        <span className="muted">
          {CREW_TEXT.fields.wage}: {CREW_TEXT.wage(fmtShare1(rank.wageShare))} · {CREW_TEXT.fields.maxClass}: {CREW_TEXT.maxClass(rank.maxClass)}
        </span>
        <span className="muted">{rank.nextSlotLevel !== null ? CREW_TEXT.nextSlot(rank.nextSlotLevel) : CREW_TEXT.noMoreSlots}</span>
      </header>
      {why && <p className="muted crew-rank-why">{why}</p>}
      <div className="crew-slots">
        {rank.members.map((m) => (
          <CrewMemberCard
            key={m.id}
            member={m}
            runDest={onRun[m.id] ?? null}
            busy={busy}
            confirming={confirmFire === m.id}
            onAskFire={onFire ? () => onAskFire(m.id) : undefined}
            onCancelFire={() => onAskFire(null)}
            onFire={onFire ? () => onFire(m.id) : undefined}
          />
        ))}
        {Array.from({ length: empty }, (_, i) => (
          <div key={`empty-${i}`} className="crew-slot crew-slot-empty">
            <span>{CREW_TEXT.emptySlot}</span>
            {rank.closed === null && (
              <button type="button" disabled={!onOpen || busy} onClick={onOpen}>
                {CREW_TEXT.hireHere}
              </button>
            )}
          </div>
        ))}
        {rank.nextSlotLevel !== null && (
          <div className="crew-slot crew-slot-locked">
            <span>{CREW_TEXT.lockedSlot}</span>
            <span className="muted">{CREW_TEXT.nextSlot(rank.nextSlotLevel)}</span>
          </div>
        )}
      </div>
    </section>
  );
}

interface CrewMemberCardProps {
  member: CrewMemberView;
  /** The buyer of the crew run they are flying (M6 item 3); null when idle. */
  runDest: string | null;
  busy: boolean;
  confirming: boolean;
  onAskFire: (() => void) | undefined;
  onCancelFire: () => void;
  onFire: (() => void) | undefined;
}

function CrewMemberCard({ member, runDest, busy, confirming, onAskFire, onCancelFire, onFire }: CrewMemberCardProps) {
  const f = CREW_TEXT.fields;
  // A member flying a crew run can't be let go (main refuses it too: memberOnRun).
  const onRun = runDest !== null;
  return (
    <article className="crew-slot crew-member" aria-label={member.name}>
      <header>
        <strong>{member.name}</strong> <span className="muted">“{member.nickname}”</span>
      </header>
      <p className="crew-role">{roleName(member.role)}</p>
      {onRun && <p className="chip crew-on-run">{CREW_RUN_TEXT.crewStatus.onRun(runDest)}</p>}
      <p className="crew-bonus">{crewBonusText(member.bonus)}</p>
      <dl>
        <dt>{f.skill}</dt>
        <dd>{member.skill}</dd>
        <dt>{f.loyalty}</dt>
        <dd>
          <span className={`crew-loyalty crew-loyalty-${member.loyaltyDot}`} aria-hidden="true" /> {CREW_TEXT.loyaltyLabel(member.loyalty)}
        </dd>
        <dt>{f.station}</dt>
        <dd>{member.stationCode}</dd>
        <dt>{f.wage}</dt>
        <dd>{CREW_TEXT.wage(fmtShare1(member.wageShare))}</dd>
      </dl>
      {confirming ? (
        <div className="crew-confirm" role="group">
          <p>{CREW_TEXT.fireConfirm(member.name)}</p>
          <button type="button" disabled={!onFire || busy} onClick={onFire}>
            {CREW_TEXT.fireYes}
          </button>
          <button type="button" onClick={onCancelFire}>
            {CREW_TEXT.fireNo}
          </button>
        </div>
      ) : (
        <button type="button" disabled={!onAskFire || busy || onRun} title={onRun ? CREW_TEXT.failure.memberOnRun : undefined} onClick={onAskFire}>
          {CREW_TEXT.fire}
        </button>
      )}
    </article>
  );
}

interface CandidatesPanelProps {
  rank: CrewRankView;
  busy: boolean;
  onHire: ((candidateId: string) => void) | undefined;
  onReroll: (() => void) | undefined;
  onClose: (() => void) | undefined;
}

function CandidatesPanel({ rank, busy, onHire, onReroll, onClose }: CandidatesPanelProps) {
  const def = crewRankDef(rank.rank);
  return (
    <section className="crew-candidates" aria-label={CREW_TEXT.candidatesHeading(def.name)}>
      <h2>{CREW_TEXT.candidatesHeading(def.name)}</h2>
      <div className="crew-slots">
        {rank.candidates.map((c) => (
          <CandidateCard key={c.id} candidate={c} busy={busy} onHire={onHire ? () => onHire(c.id) : undefined} />
        ))}
      </div>
      <button type="button" disabled={!onReroll || busy} onClick={onReroll}>
        {CREW_TEXT.reroll}
      </button>
      <button type="button" disabled={!onClose} onClick={onClose}>
        {CREW_TEXT.close}
      </button>
    </section>
  );
}

function CandidateCard({ candidate: c, busy, onHire }: { candidate: CrewCandidateView; busy: boolean; onHire: (() => void) | undefined }) {
  const f = CREW_TEXT.fields;
  return (
    <article className="crew-slot crew-candidate" aria-label={c.name}>
      <header>
        <strong>{c.name}</strong> <span className="muted">“{c.nickname}”</span>
      </header>
      <p className="muted crew-bio">{c.bio}</p>
      <dl>
        <dt>{f.role}</dt>
        <dd>{roleName(c.role)}</dd>
        <dt>{f.bonus}</dt>
        <dd>{crewBonusText(c.bonus)}</dd>
        <dt>{f.cost}</dt>
        <dd>{fmtUsd(c.costUsd)}</dd>
        <dt>{f.wage}</dt>
        <dd>{CREW_TEXT.wage(fmtShare1(c.wageShare))}</dd>
        <dt>{f.skill}</dt>
        <dd>{c.skill}</dd>
        <dt>{f.loyalty}</dt>
        <dd>{CREW_TEXT.loyaltyLabel(c.loyalty)}</dd>
        <dt>{f.maxClass}</dt>
        <dd>{CREW_TEXT.maxClass(c.maxClass)}</dd>
      </dl>
      <button type="button" disabled={!onHire || busy || !c.affordable} onClick={onHire}>
        {CREW_TEXT.hire(fmtUsd(c.costUsd))}
      </button>
    </article>
  );
}

/** The debrief's crew bonus rows (M6): one per member whose role raised the payout. */
export function DebriefCrewBonusRows({ crew }: { crew: DebriefCrew }) {
  const t = CREW_TEXT.debrief;
  return (
    <>
      {crew.bonusRows.map((r) => (
        <tr key={r.memberId} className="debrief-crew">
          <th scope="row">{t.bonusHeading}</th>
          <td>
            <span className="muted debrief-detail">{t.bonusRow(r.name, roleName(r.role), fmtShare1(r.share))}</span>
          </td>
          <td>{`+${fmtUsd(r.cashUsd)}`}</td>
          <td />
        </tr>
      ))}
    </>
  );
}

/** The debrief's crew wage row (M6): the cut, last in the pay chain; none when it took nothing. */
export function DebriefCrewWageRow({ crew }: { crew: DebriefCrew }) {
  if (crew.wageUsd <= 0) return null;
  return (
    <tr className="debrief-crew-wages">
      <th scope="row">{CREW_TEXT.debrief.wageRow(crew.members, fmtShare1(crew.wageShare))}</th>
      <td />
      <td>{`−${fmtUsd(crew.wageUsd)}`}</td>
      <td />
    </tr>
  );
}

/** The crash report's crew row (M6): what the crew's cut saved on the cargo penalty. */
export function CrashCrewRow({ reduction }: { reduction: CrashCrewReduction }) {
  return (
    <tr className="debrief-crew">
      <th scope="row">{CREW_TEXT.crash.reduction(fmtShare1(reduction.share))}</th>
      <td>−{fmtUsd(reduction.savedUsd)}</td>
    </tr>
  );
}
