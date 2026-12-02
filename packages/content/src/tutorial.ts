/**
 * The scripted first flight's story and UI text (deep dive §1 step 4, §18.3:
 * the SYSTEM only — backstory cards, a short low-level flight, a handler
 * message, a starter aircraft). Every word here is ORIGINAL placeholder copy
 * with its own hook (a repossessed aircraft and a bought-up debt), not the
 * reference product's premise. test/factions.test.ts scans this file for
 * rule-zero names and for the reference premise's words.
 *
 * Numbers (ceiling, grace, reward, XP, cargo mass) are in balance.tutorial;
 * the strings take them as arguments.
 */

/** Values the backstory cards fill in. */
export interface BackstoryContext {
  factionName: string;
  handlerName: string;
  /** The faction's one-line flavour (factions.ts story.flavour). */
  flavour: string;
  originLabel: string;
  originCode: string;
  homeLabel: string;
  homeCode: string;
  /** Already formatted, e.g. "1,200 ft". */
  ceiling: string;
}

export interface BackstoryCard {
  heading: string;
  body: (c: BackstoryContext) => string;
}

/** Shown once, right after the career is created, before the dashboard (3–4 cards). */
export const BACKSTORY_CARDS: readonly BackstoryCard[] = [
  {
    heading: 'REPOSSESSED',
    body: () =>
      'Your one-aircraft air-taxi business had one aircraft and one loan. At dawn the lender\'s agents towed the aircraft off the apron, and the letter they left says you still owe the balance.',
  },
  {
    heading: 'SOLD ON',
    body: () =>
      'By lunchtime your debt had a new owner. Not a bank: the paperwork came back with a business card clipped to it and nothing else.',
  },
  {
    heading: 'NEW TERMS',
    body: (c) =>
      `${c.flavour} The new owner is ${c.factionName}, and they do not want money. They want a pilot who flies low, keeps quiet and lands where told. Your contact is ${c.handlerName}.`,
  },
  {
    heading: 'ONE FLIGHT',
    body: (c) =>
      `A borrowed aircraft is waiting at ${c.originLabel} (${c.originCode}), loaded and fuelled. Fly it to ${c.homeLabel} (${c.homeCode}). Stay below ${c.ceiling} above the ground the whole way. Do that, and you have a job.`,
  },
];

/** The tutorial card, ceiling banner, failure notice and handler card. */
export const TUTORIAL_TEXT = {
  story: {
    label: 'Your story',
    next: 'NEXT',
    begin: 'TO THE AIRFIELD',
    step: (n: number, total: number) => `${n} / ${total}`,
  },
  /** What the hold carries on the tutorial flight. */
  cargoLabel: 'Unlisted machine parts',
  card: {
    label: 'First flight',
    heading: 'FIRST FLIGHT',
    intro: 'Your organisation wants to see you fly before it hands you real work. The mission board opens once this flight is done.',
    route: (originCode: string, destinationCode: string) => `${originCode} → ${destinationCode}`,
    from: (code: string, name: string) => `From ${code} · ${name}`,
    to: (code: string, name: string) => `To ${code} · ${name} (your home base)`,
    labels: { reward: 'REWARD', xp: 'BASE XP', cargo: 'CARGO', distance: 'DISTANCE', ceiling: 'CEILING', aircraft: 'AIRCRAFT' },
    anyAircraft: 'Any aircraft',
    ceiling: (ft: string) => `Below ${ft} AGL`,
    steps: [
      (originCode: string) => `In MSFS, start a flight parked at ${originCode}, in any aircraft.`,
      () => 'When the aircraft is on the ground there, press START.',
      (ceiling: string) => `Fly to your home base without climbing above ${ceiling} above the ground.`,
      (radius: string) => `Stop within ${radius} of the destination to finish.`,
    ],
    positionAt: (originCode: string) => `Position at ${originCode}`,
    start: 'START',
    retry: 'RETRY',
    startTitle: 'Starts the flight. Your aircraft must be on the ground at the origin.',
    activeNote: 'Flight in progress. Follow the banner above.',
    attempts: (n: number) => (n === 1 ? '1 attempt so far' : `${n} attempts so far`),
    routeUnavailable: 'The first-flight airports are not in the airport data, so the flight cannot start.',
    noPenalty: 'A crash or being spotted costs nothing here: just try again.',
  },
  /** Why START was refused. */
  startFailure: {
    notAtOrigin: (originCode: string, distance: string) => `Your aircraft is ${distance} from ${originCode}. Start a flight parked there first.`,
    positionUnknown: (originCode: string) => `Your aircraft's position is unknown (sim not connected). Start a flight at ${originCode} in MSFS.`,
    notOnGround: 'Your aircraft must be on the ground to start.',
    runActive: 'Finish or abandon your active run first.',
    notAvailable: 'The first flight is not available.',
    error: (message: string) => `Could not start: ${message}`,
  },
  /** Live ceiling status in the run banner. */
  ceiling: {
    label: 'Ceiling',
    ok: (agl: string, ceiling: string) => `${agl} AGL · ceiling ${ceiling}`,
    unknown: (ceiling: string) => `Height unknown · ceiling ${ceiling}`,
    onGround: (ceiling: string) => `Ceiling ${ceiling} AGL once airborne`,
    warning: (agl: string, aboveSec: string, graceSec: string) => `ABOVE THE CEILING · ${agl} AGL · ${aboveSec} of ${graceSec} s · DESCEND`,
  },
  /** The notice when an attempt fails (no penalty, retry). */
  failure: {
    label: 'First flight failed',
    spottedHeading: 'SPOTTED',
    spotted: (ceiling: string, graceSec: string) =>
      `You stayed above ${ceiling} AGL for more than ${graceSec} s and someone on the ground took notice. Turn around, reposition at the origin and try again.`,
    crashHeading: 'CRASHED',
    crash: 'You wrecked the borrowed aircraft. Nobody is happy, but nobody is charging you either. Reposition at the origin and try again.',
    noPenalty: 'No penalty and no debt.',
    continue: 'CONTINUE',
  },
  /** Shown after the tutorial debrief: the handler's welcome and the starter aircraft note. */
  handler: {
    label: 'Message from your contact',
    heading: (handlerName: string) => `MESSAGE · ${handlerName.toUpperCase()}`,
    starterHeading: 'STARTER AIRCRAFT',
    /** The owned starter aircraft (balance.aircraft.starterCatalogId) and where it is parked. */
    starterNote: (aircraftName: string, locationCode: string) =>
      `Your organisation is registering a ${aircraftName} to you. It is parked at ${locationCode}: fly it from there and no rent is due.`,
    continue: 'TO THE DASHBOARD',
  },
} as const;
