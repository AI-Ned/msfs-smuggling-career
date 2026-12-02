/**
 * Crew dispatch runs' text (deep dive §8 "Dispatch", "Interception",
 * "Loyalty"; §6 IN FLIGHT; BUILD_PLAN §6 M6 item 3). Original wording; SEND A
 * SMUGGLER, IN FLIGHT and Recall Pilot are the spec's system labels. The keyed
 * groups (failure, recallFailure, outcome, betrayal, bonus, phase) mirror the
 * @smuggler/shared unions (crewRuns.ts); the renderer and main index them by
 * those unions, so typecheck keeps them in step. The pager lines are stored as
 * rendered (main fills the names, codes and amounts).
 */
export const CREW_RUN_TEXT = {
  heading: 'SEND A SMUGGLER',
  intro: 'A crew member flies this load to the buyer in real time. They keep a quarter of the sale; you get the rest when they land.',
  locked: (level: number) => `Crew dispatch opens at level ${level}, with your crew and trading.`,
  noMembers: 'Nobody on your roster can take a run right now.',
  pickMember: 'Pilot',
  pickBuyer: 'Buyer',
  pickAircraft: 'Aircraft',
  memberOption: (name: string, rank: string, station: string, skill: number, loyalty: number) => `${name} · ${rank} · at ${station} · skill ${skill} · loyalty ${loyalty}`,
  memberBusy: 'on a run',
  memberClass: (maxClass: number) => `flies up to class ${maxClass}`,
  /** M7: the chosen pilot is a Foreman at one of your lab fields; after landing they are stationed at the buyer. */
  foremanLeavesLab: (name: string, code: string) => `${name} runs the floor at your workshop at ${code}. They stay at the buyer after landing, so that workshop loses their boost.`,
  quoteHeading: 'Estimate',
  quote: {
    pickup: (nm: string) => `Pickup leg ${nm}`,
    noPickup: 'No pickup leg: the pilot is already there.',
    route: (nm: string) => `Route ${nm}`,
    eta: (duration: string) => `Lands in ${duration}`,
    risk: (pct: string) => `Interception risk ${pct}`,
    revenue: (amount: string) => `Sale at today’s price ${amount}`,
    pilot: (amount: string) => `Pilot’s share ${amount}`,
    player: (amount: string) => `Your share ${amount}`,
    loaded: (goods: string) => `Loads from the stash: ${goods}`,
    priceNote: 'The buyer pays the price of the day they land.',
  },
  quoteButton: 'ESTIMATE',
  confirmButton: 'SEND',
  cancelButton: 'CANCEL',
  recallButton: 'RECALL PILOT',
  recallConfirm: 'Call the pilot back? The run is cancelled with no payout, and they won’t like it.',
  inFlight: {
    route: (pickup: string, dest: string) => `${pickup} → ${dest}`,
    phase: { ferry: (code: string) => `@ ${code} (ferry)`, route: (dest: string) => `en route to ${dest}` },
    eta: (time: string) => `ETA ${time}`,
    payoutDue: (amount: string) => `Payout due ${amount}`,
    risk: (pct: string) => `Risk ${pct}`,
  },
  recentHeading: 'Latest crew runs',
  recentEmpty: 'No crew runs yet.',
  outcome: { delivered: 'DELIVERED', intercepted: 'INTERCEPTED', seized: 'SEIZED', recalled: 'RECALLED' },
  betrayal: {
    informant: 'turned informant',
    defect: 'walked out',
    sabotage: 'sabotaged your turf',
  },
  bonus: { cash: 'bonus cash', loyalty: 'loyalty up', skill: 'skill up' },
  crewStatus: { onRun: (dest: string) => `ON A RUN to ${dest}` },
  /** Why a dispatch was refused (CrewDispatchFailure). */
  failure: {
    noCareer: 'Start a career first.',
    tradeLocked: 'Trading is not open at your level yet.',
    crewLocked: 'The Crew tab is not open at your level yet.',
    notOwned: 'You must own the aircraft: rentals cannot fly crew runs.',
    onMission: 'That aircraft is flying your active run.',
    crewFlown: 'That aircraft is already out on a crew run.',
    grounded: 'That aircraft is GROUNDED. Repair it first.',
    unknownAircraft: 'That aircraft’s catalogue entry is gone, so nobody can fly it out.',
    memberNotFound: 'That crew member is not on your roster.',
    memberBusy: 'That crew member is already flying a run.',
    classTooHigh: 'That aircraft is above the class this crew member’s rank may fly.',
    emptyHold: 'The hold is empty.',
    notInStash: 'The stash there is empty.',
    notAtStash: 'That aircraft is not parked at this stash.',
    nothingFits: 'None of the stash fits in that aircraft.',
    noBuyer: 'That field doesn’t buy anything in this load today.',
    shortRunway: 'The runway there is too short: crew won’t fly into it.',
    unknownAirport: 'One of the fields is not in the airport data.',
    error: 'Could not send the run. Nothing was changed.',
  },
  /** Why Recall Pilot was refused (CrewRecallFailure). */
  recallFailure: {
    notFound: 'That run has already ended.',
    error: 'Could not recall the pilot. Nothing was changed.',
  },
  /** Pager lines (stored as rendered). */
  pager: {
    delivered: (name: string, dest: string, share: string) => `${name} touched down at ${dest} and sold the load. Your cut: ${share}.`,
    deliveredKept: (goods: string) => `The buyer passed on ${goods}; it is still in the hold.`,
    nothingSold: (name: string, dest: string) => `${name} landed at ${dest}, but nobody there would buy today. The goods are still in the hold.`,
    intercepted: (name: string, dest: string) => `${name} was stopped on the way to ${dest}. The load is gone.`,
    seized: (name: string, dest: string) => `${name} was stopped on the way to ${dest}. The load is gone and the aircraft came back badly knocked about.`,
    recalled: (name: string) => `${name} turned back as told. No sale, and a sour look on the way in.`,
    bonus: {
      cash: (amount: string) => `The buyer threw in ${amount} extra.`,
      loyalty: (name: string) => `${name} liked how that went.`,
      skill: (name: string) => `${name} learned a thing or two on that one.`,
    },
    betrayal: {
      informant: (name: string) => `${name} has been talking to the wrong people and is gone. Watch your other runs.`,
      defect: (name: string) => `${name} has quit the crew.`,
      sabotage: (name: string, dest: string) => `${name} left the crew and burned your name at ${dest} on the way out.`,
    },
  },
} as const;
