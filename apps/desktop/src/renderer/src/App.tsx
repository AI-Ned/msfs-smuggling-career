import {
  APP_TITLE,
  DB_STATUS_TEXT,
  factionById,
  PILOT_TEXT,
  PRELOAD_MISSING_TEXT,
  defaultPreferences,
  SETTINGS_TEXT,
  SIDEBAR_TABS,
  TAB_PLACEHOLDER_TEXT,
  type SidebarTabId,
} from '@smuggler/content';
import {
  INITIAL_SIM_STATUS,
  TUTORIAL_JOB_ID,
  type AppInfo,
  type CareerIdentity,
  type ImagesState,
  type PagerState,
  type RewardCardFailure,
  type RewardCardsState,
  type PublicRunState,
  type SimStatus,
  type SmugglerApi,
  type TelemetrySample,
  type UpdateState,
  type UserPreferences,
  type WhatsNewState,
} from '@smuggler/shared';
import { useEffect, useState } from 'react';
import { CareerTab } from './career/CareerTab';
import { LevelBadge } from './career/LevelBadge';
import { MoneyChip } from './career/MoneyChip';
import { Onboarding } from './career/Onboarding';
import { PilotAvatar } from './images/ImageViews';
import { ImagesContext, useImages, useImagesState } from './images/use-images';
import { RecoveryDialog } from './career/RecoveryDialog';
import { HangarTab } from './aircraft/HangarTab';
import { useAircraftState } from './aircraft/use-aircraft-state';
import { ShowroomTab } from './aircraft/ShowroomTab';
import { pickPanelOffer, RewardCardPanel } from './cards/RewardCardPanel';
import { CrewTab } from './crew/CrewTab';
import { LabTab } from './labs/LabTab';
import { EconomyTab } from './economy/EconomyTab';
import { CargoTab } from './cargo/CargoTab';
import { useRewardCards } from './cards/use-reward-cards';
import { airportDataTooltip } from './format';
import { MapView } from './map/MapView';
import { MissionsTab } from './missions/MissionsTab';
import { FailureNotice } from './failures/FailureNotice';
import { IncomingCallDock } from './pager/IncomingCall';
import { PagerDock } from './pager/Pager';
import { CrashPanel } from './run/CrashPanel';
import { DebriefPanel } from './run/DebriefPanel';
import { MissionDetailsPanel } from './run/MissionDetailsPanel';
import { ModifierExplainer } from './run/ModifierExplainer';
import { RunBanner } from './run/RunBanner';
import { HandlerMessagePanel, TutorialFailurePanel } from './run/TutorialPanels';
import { useRunState } from './run/use-run-state';
import { SimStatusChip } from './SimStatusChip';
import { TabletTab } from './tablet/TabletTab';
import { TelemetryReadout } from './TelemetryReadout';
import { CareerSettings } from './career/CareerSettings';
import { setDisplayWeightUnit } from './format';
import { PreferencesContext } from './settings/audio';
import { SettingsScreen } from './settings/SettingsScreen';
import { OnlineSettings } from './online/OnlineSettings';
import { ShareRoute } from './online/ShareRoute';
import { usePreferences, useUpdateState, useWhatsNew } from './settings/use-preferences';
import { EfbSettings } from './settings/EfbSettings';
import { SandboxSettingsPanel } from './settings/SandboxSettings';
import { useSandbox } from './settings/use-sandbox';
import { WhatsNewModal } from './settings/WhatsNewModal';
import { RivalsTab } from './territory/RivalsTab';

type InfoState =
  | { kind: 'loading' }
  | { kind: 'ready'; info: AppInfo }
  | { kind: 'error'; message: string };

/** The career identity: unknown until main answers; null = no career yet (onboarding). */
type IdentityState = { kind: 'loading' } | { kind: 'ready'; identity: CareerIdentity | null };

export interface AppProps {
  /** The preload bridge. Undefined when the page runs outside Electron. */
  api: SmugglerApi | undefined;
  /** Initial tab (tests use it to render a specific tab). */
  initialTab?: SidebarTabId;
  /** Start with this app info / identity instead of asking main (render tests; effects don't run there). */
  initialInfo?: AppInfo;
  initialIdentity?: CareerIdentity | null;
  /** Start with this run state instead of asking main (render tests). */
  initialRun?: PublicRunState;
  /** Start with this reward card state instead of asking main (render tests). */
  initialCards?: RewardCardsState;
  /** Start with this pager state, open or not, instead of asking main (render tests). */
  initialPager?: PagerState;
  initialPagerOpen?: boolean;
  /** Start with the active run's Mission Details open (render tests; in the app only ACCEPT/START/DETAILS open it). */
  initialMissionOpen?: boolean;
  /** M8 (render tests): start with these preferences / update state / What's New, or with the Settings screen open. */
  initialPrefs?: UserPreferences;
  initialUpdate?: UpdateState;
  initialWhatsNew?: WhatsNewState;
  initialSettingsOpen?: boolean;
  /** M8 images (render tests): start with this pilot photo / these aircraft images. */
  initialImages?: ImagesState;
}

/**
 * The app shell: status bar, sidebar of tabs, content. While player.db is
 * healthy and has no career identity, onboarding is shown instead of the
 * dashboard (M2). A damaged player.db shows the dashboard with the recovery
 * dialog, as before.
 *
 * First flight (M2): onboarding ends on the Missions tab, which shows the
 * first-flight card until it is flown. A failed attempt shows its notice;
 * the completed flight's debrief is followed by the handler's message card,
 * then the dashboard.
 */
export function App({ api, initialTab = 'career', initialInfo, initialIdentity, initialRun, initialCards, initialPager, initialPagerOpen, initialMissionOpen = false, initialPrefs, initialUpdate, initialWhatsNew, initialSettingsOpen = false, initialImages }: AppProps) {
  const [tab, setTab] = useState<SidebarTabId>(initialTab);
  /** M8 Settings: the preferences (defaults until main answers), the Settings screen, the updater and What's New. */
  const [prefsLoaded, setPrefs] = usePreferences(api, initialPrefs ?? null);
  // Settings → Sandbox (M8 item 2): the section, and Fly Any Class on the job cards.
  const [sandbox, setSandbox] = useSandbox(api);
  const prefs: UserPreferences = prefsLoaded ?? defaultPreferences();
  // The UI edge for weights: set before any child renders (see format.ts).
  setDisplayWeightUnit(prefs.weightUnit);
  const [settingsOpen, setSettingsOpen] = useState(initialSettingsOpen);
  const [updateState, setUpdateState] = useUpdateState(api, initialUpdate ?? null);
  const [whatsNew, setWhatsNew] = useWhatsNew(api, initialWhatsNew ?? null);
  // M8 images: the pilot photo and aircraft images (data: URLs from main) for every view, through ImagesContext.
  const [images, setImages] = useImagesState(api, initialImages);
  const [infoState, setInfoState] = useState<InfoState>(initialInfo ? { kind: 'ready', info: initialInfo } : { kind: 'loading' });
  const [identityState, setIdentityState] = useState<IdentityState>(
    initialIdentity !== undefined ? { kind: 'ready', identity: initialIdentity } : { kind: 'loading' },
  );
  const [simStatus, setSimStatus] = useState<SimStatus>(INITIAL_SIM_STATUS);
  const [sample, setSample] = useState<TelemetrySample | null>(null);
  const [run, setRun] = useRunState(api, initialRun ?? null);
  /** The INCOMING CALL: a divert call (M3 2a) or a scripted operation's call (M3 2b); never both (operations get no divert). */
  const incomingCall = run?.divertCall ?? run?.templateCall ?? null;
  /** Names for the crash report and the debrief (custom aircraft, owned aircraft). */
  const [aircraftState] = useAircraftState(api);
  /** The debrief the player closed with CONTINUE (keyed by job and completion time). */
  const [dismissedDebrief, setDismissedDebrief] = useState<string | null>(null);
  /** The crash report the player closed with CONTINUE (keyed by job and crash time). */
  const [dismissedCrash, setDismissedCrash] = useState<string | null>(null);
  /** The first-flight failure notice the player closed (keyed by its time). */
  const [dismissedFailure, setDismissedFailure] = useState<number | null>(null);
  /** The handler card after the first-flight debrief, closed (keyed like the debrief). */
  const [dismissedHandler, setDismissedHandler] = useState<string | null>(null);
  /**
   * The job whose Mission Details are open; null when closed. Only ACCEPT, first-flight START and the banner's
   * DETAILS open it, so a run restored at launch doesn't pop it up. `initialMissionOpen` is for render tests.
   */
  const [missionOpenFor, setMissionOpenFor] = useState<string | null>(initialMissionOpen ? (initialRun?.mission?.jobId ?? null) : null);
  /** The player chose NOT NOW in the save-file recovery dialog. */
  const [recoveryDismissed, setRecoveryDismissed] = useState(false);
  /** Reward cards (M2): the offer waiting for a pick is shown once the debrief is closed (and again after a restart). */
  const [cards, setCards] = useRewardCards(api, initialCards ?? null);
  const [cardBusy, setCardBusy] = useState(false);
  const [cardFailure, setCardFailure] = useState<RewardCardFailure | null>(null);
  /** LATER on the pick panel: the newest open offer's id then (a newer offer shows the panel again); PICK NOW clears it. */
  const [cardsDeferredAt, setCardsDeferredAt] = useState<string | null>(null);

  useEffect(() => {
    if (!api) {
      setInfoState({ kind: 'error', message: PRELOAD_MISSING_TEXT });
      return;
    }
    let cancelled = false;
    api.getAppInfo().then(
      (info) => {
        if (!cancelled) setInfoState({ kind: 'ready', info });
      },
      (err: unknown) => {
        if (!cancelled) setInfoState({ kind: 'error', message: String(err) });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [api]);

  const dbOk = infoState.kind === 'ready' && infoState.info.db.ok;
  useEffect(() => {
    if (!api || !dbOk || initialIdentity !== undefined) return;
    let cancelled = false;
    api.getCareerIdentity().then(
      (identity) => {
        if (!cancelled) setIdentityState({ kind: 'ready', identity });
      },
      (err: unknown) => console.error('career:getIdentity failed', err),
    );
    return () => {
      cancelled = true;
    };
  }, [api, dbOk, initialIdentity]);

  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    const offStatus = api.onSimStatus((status) => {
      setSimStatus(status);
      if (status.state !== 'connected') setSample(null);
    });
    const offTelemetry = api.onTelemetry(setSample);
    api.getSimStatus().then(
      (status) => {
        if (!cancelled) setSimStatus(status);
      },
      () => {
        // Keep the initial "not connected" status; pushes will update it.
      },
    );
    return () => {
      cancelled = true;
      offStatus();
      offTelemetry();
    };
  }, [api]);

  const activeLabel = SIDEBAR_TABS.find((t) => t.id === tab)?.label ?? '';
  const debrief = run?.lastDebrief ?? null;
  const debriefKey = debrief ? `${debrief.jobId}@${debrief.completedAtMs}` : null;
  const crash = run?.lastCrash ?? null;
  const crashKey = crash ? `${crash.jobId}@${crash.crashedAtMs}` : null;
  const showCrash = crash !== null && crashKey !== dismissedCrash;
  const tutorialFailure = run?.tutorial?.lastFailure ?? null;
  const showTutorialFailure = tutorialFailure !== null && tutorialFailure.atMs !== dismissedFailure;
  const showDebrief = debrief !== null && debriefKey !== dismissedDebrief;
  const showHandler = debrief?.jobId === TUTORIAL_JOB_ID && !showDebrief && debriefKey !== dismissedHandler;
  const recovery = infoState.kind === 'ready' && !infoState.info.db.ok ? infoState.info.db.recovery : null;
  // Offers queue (M2 5b): the oldest is shown; after its pick the next one shows. LATER hides it until a newer offer or PICK NOW (5c).
  const shownOffer = pickPanelOffer(cards, cardsDeferredAt);
  const cardOffer = shownOffer?.offer ?? null;
  const queuedOffers = shownOffer?.queued ?? 0;
  const newestOfferId = cards?.offers[cards.offers.length - 1]?.id ?? null;
  const showCards = cardOffer !== null && !showCrash && !showTutorialFailure && !showDebrief && !showHandler;
  // The modifier explainer (M3) opens on the first accept of a job carrying that modifier, before its Mission Details;
  // it waits behind the same modals. The Mission Details wait behind it too, so they follow once it is closed.
  const explainer = run?.modifierExplainer ?? null;
  const showExplainer = explainer !== null && !showCrash && !showTutorialFailure && !showDebrief && !showCards && !showHandler;
  const markExplainerSeen = (): void => {
    if (!api || !explainer) return;
    api.markModifierExplainerSeen(explainer).then(setRun, (err: unknown) => console.error('modifiers:markExplainerSeen failed', err));
  };
  // Mission Details wait behind every other modal; keyed by job so a stale open flag never shows another job.
  const mission = run?.mission ?? null;
  const showMission =
    mission !== null && mission.jobId === missionOpenFor && !showExplainer && !showCrash && !showTutorialFailure && !showDebrief && !showCards && !showHandler;
  const pickCard = (cardId: string): void => {
    if (!api || !cardOffer) return;
    setCardBusy(true);
    api.pickRewardCard(cardOffer.id, cardId).then(
      (result) => {
        setCardBusy(false);
        setCards(result.state);
        setCardFailure(result.ok ? null : result.reason);
      },
      (err: unknown) => {
        console.error('cards:pick failed', err);
        setCardBusy(false);
        setCardFailure('error');
      },
    );
  };
  const abandon = (): void => {
    api?.abandonRun().then(setRun, (err: unknown) => console.error('run:abandon failed', err));
  };
  const identity = identityState.kind === 'ready' ? identityState.identity : null;
  const showRecovery = recovery !== null && !recoveryDismissed;
  // The pager stays collapsed under any of these modals (deep dive §11: it must not cover them).
  const modalShowing =
    showRecovery || showCrash || showTutorialFailure || showDebrief || showCards || showExplainer || showMission || (showHandler && identity !== null);
  /** A successful ACCEPT (or first-flight START) from the Missions tab: open its Mission Details. */
  const onRunStarted = (state: PublicRunState): void => {
    setRun(state);
    if (state.mission) setMissionOpenFor(state.mission.jobId);
  };
  const needsOnboarding = dbOk && identityState.kind === 'ready' && identityState.identity === null;
  // What's New (M8): once per version, after onboarding, behind every other modal.
  const showWhatsNew = !!whatsNew && whatsNew.versions.length > 0 && identity !== null && !modalShowing;
  const dismissWhatsNew = (): void => {
    if (whatsNew) setWhatsNew({ ...whatsNew, versions: [] });
    api?.dismissWhatsNew().then(setWhatsNew, (err: unknown) => console.error('whatsNew:dismiss failed', err));
  };
  const shellClass = (base: string): string => (prefs.wornLook ? `${base} worn` : base);

  if (needsOnboarding) {
    return (
      <div className={shellClass('shell onboarding-shell')}>
        <header className="statusbar">
          <span className="title">{APP_TITLE}</span>
          {infoState.kind === 'ready' && <span className="version">v{infoState.info.version}</span>}
          <span className="spacer" />
          <SimStatusChip status={simStatus} />
          <DbIndicator state={infoState} />
        </header>
        <Onboarding
          onCreate={api ? (input) => api.createCareer(input) : undefined}
          onCreated={(created) => {
            setIdentityState({ kind: 'ready', identity: created });
            // Main marked this version's What's New as seen: a new player doesn't need it.
            if (whatsNew) setWhatsNew({ ...whatsNew, versions: [] });
            // The first flight waits on the Missions tab.
            setTab('missions');
          }}
        />
      </div>
    );
  }

  return (
    // M8: the preferences for deep components (useAudioVolume); not indented, to keep this diff small.
    <PreferencesContext.Provider value={prefs}>
    <ImagesContext.Provider value={{ images, setImages }}>
    <div className={shellClass('shell')}>
      <header className="statusbar">
        <span className="title">{APP_TITLE}</span>
        {infoState.kind === 'ready' && <span className="version">v{infoState.info.version}</span>}
        <span className="spacer" />
        {identity && <PilotChip identity={identity} />}
        <MoneyChip career={run?.career} />
        <LevelBadge career={run?.career} />
        <SimStatusChip status={simStatus} />
        <DbIndicator state={infoState} />
        <button
          type="button"
          className={settingsOpen ? 'chip settings-button active' : 'chip settings-button'}
          aria-pressed={settingsOpen}
          title={SETTINGS_TEXT.openTitle}
          onClick={() => setSettingsOpen((open) => !open)}
        >
          {SETTINGS_TEXT.open}
        </button>
      </header>
      <div className="run-row">
        {run?.active && (
          <RunBanner state={run} onAbandon={api ? abandon : undefined} onDetails={run.mission ? () => setMissionOpenFor(run.mission?.jobId ?? null) : undefined} />
        )}
        {/* In-sim failures the app set (M2 3b): on every tab, with CLEAR FAILURES; renders nothing otherwise. */}
        <FailureNotice api={api} />
      </div>
      <nav className="sidebar" aria-label="Main">
        {SIDEBAR_TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            className={t.id === tab && !settingsOpen ? 'tab active' : 'tab'}
            aria-current={t.id === tab && !settingsOpen ? 'page' : undefined}
            onClick={() => {
              setTab(t.id);
              setSettingsOpen(false);
            }}
          >
            {t.label}
          </button>
        ))}
      </nav>
      {settingsOpen ? (
        <main className="content">
          <SettingsScreen
            prefs={prefs}
            onChange={api ? (patch) => api.setPreferences(patch) : undefined}
            onSaved={setPrefs}
            update={updateState}
            onCheckUpdates={api ? () => api.checkForUpdates() : undefined}
            onUpdateState={setUpdateState}
            onOpenLogs={api ? () => api.openLogsFolder() : undefined}
            career={
              <CareerSettings
                identity={identity}
                activeRunMode={run?.active ? (run.active.modeAtAccept ?? 'normal') : null}
                onSetMode={api ? (mode) => api.setCareerMode(mode) : undefined}
                onIdentity={(changed) => setIdentityState({ kind: 'ready', identity: changed })}
              />
            }
            online={<OnlineSettings api={api} />}
            efb={<EfbSettings api={api} />}
            sandbox={
              <SandboxSettingsPanel
                state={sandbox}
                onSet={api ? (patch) => api.setSandbox(patch) : undefined}
                onGrant={api ? () => api.takeSandboxGrant() : undefined}
                onState={setSandbox}
              />
            }
          />
        </main>
      ) : tab === 'map' ? (
        <main className="content map-content">
          <MapView sample={sample} api={api} mission={mission} />
          <aside className="map-side">
            <h1>{activeLabel}</h1>
            <TelemetryReadout status={simStatus} sample={sample} />
          </aside>
        </main>
      ) : tab === 'career' ? (
        <main className="content">
          <CareerTab
            api={api}
            identity={identity}
            activeRunMode={run?.active ? (run.active.modeAtAccept ?? 'normal') : null}
            onIdentity={(changed) => setIdentityState({ kind: 'ready', identity: changed })}
          />
        </main>
      ) : tab === 'missions' ? (
        <main className="content">
          <MissionsTab api={api} run={run} onRunState={onRunStarted} careerMode={identity?.mode ?? 'normal'} anyClass={sandbox?.flags.anyClass ?? false} />
        </main>
      ) : tab === 'hangar' ? (
        <main className="content">
          <HangarTab api={api} />
        </main>
      ) : tab === 'showroom' ? (
        <main className="content">
          <ShowroomTab api={api} />
        </main>
      ) : tab === 'tablet' ? (
        <main className="content">
          <TabletTab api={api} factionId={identity?.factionId ?? null} onPickNow={() => setCardsDeferredAt(null)} />
        </main>
      ) : tab === 'rivals' ? (
        <main className="content">
          <RivalsTab api={api} />
        </main>
      ) : tab === 'economy' ? (
        <main className="content">
          <EconomyTab api={api} />
        </main>
      ) : tab === 'cargo' ? (
        <main className="content">
          <CargoTab api={api} />
        </main>
      ) : tab === 'crew' ? (
        <main className="content">
          <CrewTab api={api} />
        </main>
      ) : tab === 'lab' ? (
        <main className="content">
          <LabTab api={api} />
        </main>
      ) : (
        <main className="content">
          <h1>{activeLabel}</h1>
          <p className="placeholder">{TAB_PLACEHOLDER_TEXT}</p>
        </main>
      )}
      <PagerDock api={api} underModal={modalShowing || showWhatsNew} initialState={initialPager ?? null} initialOpen={initialPagerOpen ?? false} />
      {recovery && showRecovery && (
        <RecoveryDialog
          offer={recovery}
          onRestore={api ? () => api.restoreBackup() : undefined}
          onStartNew={api ? () => api.startNewCareer() : undefined}
          onDismiss={() => setRecoveryDismissed(true)}
        />
      )}
      {showCrash && crash && (
        <CrashPanel
          crash={crash}
          custom={aircraftState?.customAircraft ?? []}
          owned={aircraftState?.owned ?? []}
          onContinue={() => setDismissedCrash(crashKey)}
        />
      )}
      {!showCrash && showTutorialFailure && tutorialFailure && (
        <TutorialFailurePanel failure={tutorialFailure} onContinue={() => setDismissedFailure(tutorialFailure.atMs)} />
      )}
      {!showCrash && showDebrief && debrief && (
        <DebriefPanel
          debrief={debrief}
          owned={aircraftState?.owned ?? []}
          factionId={identity?.factionId ?? null}
          pilot={identity ? <PilotAvatar photo={images.pilot} portraitId={identity.portraitId} size={40} name={identity.pilotName} /> : null}
          share={<ShareRoute api={api} debrief={debrief} />}
          onContinue={() => setDismissedDebrief(debriefKey)}
        />
      )}
      {showCards && cardOffer && (
        <RewardCardPanel
          offer={cardOffer}
          queued={queuedOffers}
          busy={cardBusy}
          failure={cardFailure}
          onPick={api ? pickCard : undefined}
          onLater={() => setCardsDeferredAt(newestOfferId)}
        />
      )}
      {showExplainer && explainer && <ModifierExplainer modifierId={explainer} mission={mission} onClose={api ? markExplainerSeen : undefined} />}
      {showMission && mission && <MissionDetailsPanel mission={mission} onClose={() => setMissionOpenFor(null)} />}
      {showHandler && identity && (
        <HandlerMessagePanel
          factionId={identity.factionId}
          onContinue={() => {
            setDismissedHandler(debriefKey);
            setTab('missions');
          }}
        />
      )}
      {showWhatsNew && whatsNew && <WhatsNewModal versions={whatsNew.versions} onClose={dismissWhatsNew} />}
      {/* The INCOMING CALL (M3 divert calls): last, in its own layer above every modal, so a modal never hides it. */}
      {incomingCall && <IncomingCallDock api={api} call={incomingCall} factionId={identity?.factionId ?? null} onRunState={setRun} />}
    </div>
    </ImagesContext.Provider>
    </PreferencesContext.Provider>
  );
}

/** Portrait (or the pilot photo, M8), callsign and organisation in the status bar. */
export function PilotChip({ identity }: { identity: CareerIdentity }) {
  const faction = factionById(identity.factionId);
  const photo = useImages().pilot;
  return (
    <span className="chip pilot-chip" aria-label={PILOT_TEXT.label} title={identity.pilotName} style={{ borderColor: faction?.colour }}>
      <PilotAvatar photo={photo} portraitId={identity.portraitId} size={20} name={identity.pilotName} />
      {PILOT_TEXT.chip(identity.callsign, faction?.name ?? identity.factionId)}
    </span>
  );
}

function DbIndicator({ state }: { state: InfoState }) {
  if (state.kind === 'loading') {
    return <span className="chip db-loading">{DB_STATUS_TEXT.checking}</span>;
  }
  if (state.kind === 'error') {
    return (
      <span className="chip db-error" title={state.message}>
        {DB_STATUS_TEXT.unavailable}
      </span>
    );
  }
  const { db, airportData } = state.info;
  const airportLine = airportDataTooltip(airportData);
  if (!db.ok) {
    return (
      <span className="chip db-error" title={`${db.error}\n${db.path}\n${airportLine}`}>
        {DB_STATUS_TEXT.error}
      </span>
    );
  }
  return (
    <span className="chip db-ok" title={`${db.path}\n${airportLine}`}>
      {DB_STATUS_TEXT.ok(db.schemaVersion)}
    </span>
  );
}
