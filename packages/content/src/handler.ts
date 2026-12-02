/**
 * The handler pager's message templates (deep dive §1 "Handler / patron" [C]:
 * messages react to real progress, the copy differs per faction and the tone
 * shifts across the arcs; §11 "Pager"; BUILD_PLAN §6 M2 "Handler pager").
 *
 * Only the SYSTEM comes from the spec. Every line here is ORIGINAL placeholder
 * copy (BUILD_PLAN §0), swappable as a content change, and scanned by
 * test/handler.test.ts for the reference product's names, real criminal
 * organisations and the reference premise's words.
 *
 * Shape: per faction, per event, lines per arc (`arc.hook` L1–5, `arc.rise`
 * L6–15, `arc.empire` L16–50; levels.ts CAREER_ARCS) or `any` arc. The engine
 * (@smuggler/engine pager/handler.ts) picks a line with the seeded RNG and
 * falls back faction → GENERIC_HANDLER_SCRIPT, arc → `any`.
 *
 * Lines that already exist elsewhere are REUSED, never copied: the welcome is
 * the post-tutorial line (factions.ts `story.welcome`, also on the handler's
 * card after the first flight) and the loan lines are factions.ts `loanText`.
 * Those events have one line per faction and no arc split.
 *
 * Placeholders are `{name}`; every event gets HANDLER_COMMON_VARS plus its
 * own HANDLER_EVENT_VARS. An unknown or missing placeholder is an error at
 * render time (engine renderTemplate).
 */
import { CAREER_ARCS } from './levels.js';
import { factionById, type FactionId } from './factions.js';

/** The career events the handler pages about (M2). Journey/achievements (M2 task 7) may add more. */
export const HANDLER_EVENTS = [
  'welcome',
  'runAccepted',
  'jobCompleted',
  'crash',
  'crashJobOn',
  'levelUp',
  'debtIncurred',
  'debtCleared',
  'loanTaken',
  'loanRepaid',
  // M3 divert calls: the handler's line on the INCOMING CALL (rendered for the call item, not a career event).
  'divertCall',
  // M3 task 4d heat call: the same kind of call line, offering an alternate field outside the radar ring at the same pay.
  'heatCall',
  // M5 item 3b turf wars: a rival attacked one of your airports; you won it back; you lost it (stored pager messages).
  'turfWarStarted',
  'turfWarWon',
  'turfWarLost',
] as const;

export type HandlerEvent = (typeof HANDLER_EVENTS)[number];

export type HandlerArcId = (typeof CAREER_ARCS)[number]['id'];

/** Placeholders every message may use: the pilot's name and callsign, the handler, the current level and title. */
export const HANDLER_COMMON_VARS = ['pilot', 'callsign', 'handler', 'level', 'title'] as const;

/** The extra placeholders each event fills (on top of HANDLER_COMMON_VARS). */
export const HANDLER_EVENT_VARS = {
  welcome: [],
  runAccepted: ['dest', 'cargo', 'aircraft'],
  jobCompleted: ['dest', 'amount'],
  // A crash that failed the job (cargo penalty, maybe debt).
  crash: ['dest'],
  // A crash far from the destination: the job stays on, nothing is charged (deep dive §4).
  crashJobOn: ['dest'],
  // `level` and `title` (common) are the new level's.
  levelUp: [],
  debtIncurred: ['amount'],
  debtCleared: [],
  loanTaken: ['amount'],
  loanRepaid: [],
  // The new destination, the original one, and the cash bonus ("+15%").
  divertCall: ['dest', 'from', 'bonus'],
  // The alternate field, the destination under the ring, and the radar site's code. No bonus: the pay is unchanged.
  heatCall: ['dest', 'from', 'site'],
  // The airport, the rival's name and the days to win it back.
  turfWarStarted: ['dest', 'rival', 'days'],
  // The airport, the rival's name and the cash reward ("$6,000").
  turfWarWon: ['dest', 'rival', 'amount'],
  turfWarLost: ['dest', 'rival'],
} as const satisfies Record<HandlerEvent, readonly string[]>;

export type HandlerVarName = (typeof HANDLER_COMMON_VARS)[number] | (typeof HANDLER_EVENT_VARS)[HandlerEvent][number];

/** Lines for one event: per arc, and/or for any arc. */
export type HandlerLines = { readonly [A in HandlerArcId | 'any']?: readonly string[] };

/** One voice's lines for every event it covers. */
export type HandlerScript = { readonly [E in HandlerEvent]?: HandlerLines };

/** The lines a faction reuses from factions.ts (welcome and the loan's taken/repaid lines). */
function reusedLines(id: FactionId): HandlerScript {
  const f = factionById(id);
  if (!f) throw new Error(`handler.ts: unknown faction ${id}`);
  return {
    welcome: { any: [f.story.welcome] },
    loanTaken: { any: [f.loanText.taken] },
    loanRepaid: { any: [f.loanText.repaid] },
  };
}

/** Lines written for the pager, per faction (the reused lines are added below). */
const PAGER_LINES: Record<FactionId, HandlerScript> = {
  'faction.saltwater': {
    runAccepted: {
      'arc.hook': [
        "{handler}. {cargo} for {dest}. Low and quiet, {callsign}, and don't sightsee over the reef.",
        "You've got the {cargo}. {dest} is expecting it, and so am I. Don't make me come looking.",
      ],
      'arc.rise': [
        '{dest}, {cargo}, your {aircraft}. You know the drill by now, {callsign}. Go.',
        "{handler}. The {dest} buyers asked for you by callsign. Don't let it go to your head.",
      ],
      'arc.empire': [
        "The {dest} run is yours, {callsign}. The marinas will keep the lights off till you're down.",
        "{cargo} to {dest}. I'd send someone else, but nobody else flies it like you.",
      ],
    },
    jobCompleted: {
      'arc.hook': [
        "Down at {dest} and {amount} in your pocket. Don't spend it all on bait.",
        '{amount} for that. Keep it up and the Syndicate might learn your real name.',
      ],
      'arc.rise': [
        'Clean drop at {dest}. {amount} paid. The dock crews say your callsign like they mean it now.',
        "{amount}, {callsign}. That's the kind of run that earns a pilot a slip of their own.",
      ],
      'arc.empire': [
        '{dest} is done and {amount} is yours. Half the coast runs on your schedule now.',
        "Another {amount}. At this rate I'll be the one asking you for a loan.",
      ],
    },
    crash: {
      'arc.hook': [
        "{handler}. You put it down hard near {dest}. The cargo's gone, and the Syndicate keeps a tally.",
        "That was a mess near {dest}. The marina doesn't do refunds, {callsign}.",
      ],
      'arc.rise': [
        "Heard about {dest}. You're better than that, {callsign}, and the Syndicate expects better.",
        "One bad landing near {dest} won't sink you. Two will. Fix it.",
      ],
      'arc.empire': [
        'A wreck near {dest}, from you? Take a breath, {callsign}. Then show them it was a fluke.',
        '{dest} went wrong. The coast will talk. Make sure the next run gives them something else to talk about.',
      ],
    },
    // Any arc: the job is still on, so no talk of lost cargo or money owed.
    crashJobOn: { any: ["Rough one out past {dest}, {callsign}. The load's still yours to deliver. Get it there.", "{handler}. You bent something out there, but the run's still on. {dest} is waiting."] },
    levelUp: {
      'arc.hook': [
        "Level {level}. They're calling you {title} on the docks now. Don't get comfortable.",
        '{title}, is it? Fine. Level {level}, same rules.',
      ],
      'arc.rise': [
        "Level {level}, {callsign}. {title}. The Syndicate doesn't hand those out to strangers.",
        "{title} at level {level}. The marina's opening a few more doors for you.",
      ],
      'arc.empire': [
        'Level {level}. {title}. Some days I wonder who works for whom.',
        "They'll be painting {title} on a hull soon. Level {level}, {callsign}.",
      ],
    },
    debtIncurred: {
      'arc.hook': ['You owe the Syndicate {amount} now. Every payout pays that first. Fly it off.', '{amount} in the red. The marina remembers, {callsign}.'],
      'arc.rise': ['{amount} of debt against your slip. Clear it before it becomes a habit.', "You're {amount} under. Pay it down and we'll forget it happened."],
      'arc.empire': [
        '{amount} owed, {callsign}. Pocket change for you now, but the books still need squaring.',
        'Even you owe the Syndicate {amount} today. Settle it on the next run.',
      ],
    },
    debtCleared: {
      'arc.hook': ["Debt's gone. Clean slate, for now.", "You're out of the red. Keep it that way."],
      'arc.rise': ['The crash money is paid back. Good.', 'Debt cleared. The marina likes pilots who pay.'],
      'arc.empire': ['Books are clean again, {callsign}. As they should be.', 'Nothing owed. Back to making the Syndicate rich.'],
    },
    divertCall: {
      'arc.hook': [
        "{handler}. Change of plan, {callsign}. Forget {from}, the harbour master's awake. Put down at {dest} instead. {bonus} for the trouble.",
        "Listen. {from} has eyes on it tonight. Turn for {dest}, and the Syndicate adds {bonus}.",
      ],
      'arc.rise': [
        "{handler}. {from} got crowded. {dest} has a quiet slip waiting. Take it and it's {bonus} extra.",
        "Patrol boat sitting off {from}, {callsign}. Bring it into {dest} and I'll make it {bonus}.",
      ],
      'arc.empire': [
        "{callsign}, one more ask. {from} is compromised. {dest} is ready for you, and the Syndicate pays {bonus} over.",
        "The coast went loud near {from}. Your call, but {dest} is clean and worth {bonus} more.",
      ],
    },
    heatCall: {
      'arc.hook': [
        "{handler}. {site} has you on their screen, {callsign}. {from} is inside their circle. Drop into {dest} instead; the pay stays put.",
        "You're lit up on {site}'s radar. Forget {from}, put it down at {dest} and they lose you. Same money.",
      ],
      'arc.rise': [
        "{handler}. {site} is getting a good look at you. {dest} is out of their reach; take it over {from} and the pay holds.",
        "Radar at {site} is painting you, {callsign}. Peel off for {dest} and leave {from} alone. Nothing changes on the payout.",
      ],
      'arc.empire': [
        "{callsign}, {site} will be reading your tail number soon. {dest} sits outside their range. Skip {from}; the money's the same.",
        "Your call, but {site} is watching {from} closely. {dest} is quiet, and the Syndicate pays you just the same.",
      ],
    },
    // M5 3b turf wars (any arc: rivals only act from L10).
    turfWarStarted: {
      any: [
        "{handler}. {rival} just moved on {dest}. They hold the slip now. You've got {days} days to take it back, {callsign}.",
        "{rival} came into {dest} last night like they own the marina. Fly in and out of there until they don't. {days} days.",
      ],
    },
    turfWarWon: {
      any: [
        '{dest} is ours again and {rival} is licking its wounds. {amount} from the Syndicate, {callsign}.',
        'You pushed {rival} off {dest}. {amount} for the trouble, and the docks will stay quiet a while.',
      ],
    },
    turfWarLost: {
      any: [
        '{dest} went to {rival}. Our people there are asking why nobody came. Find me an answer, {callsign}.',
        'We lost {dest} to {rival}. The Syndicate notices these things. So do the crews posted there.',
      ],
    },
  },
  'faction.hartwald': {
    runAccepted: {
      'arc.hook': ['{handler}. {cargo} to {dest}. Depart now. Report nothing.', 'The {dest} consignment is yours. Arrive on time. That is all.'],
      'arc.rise': ['{dest}, {cargo}, {aircraft}. The schedule assumes you. Do not disappoint it.', '{handler}. The {dest} brokers requested a reliable pilot. I sent you.'],
      'arc.empire': [
        '{dest} is booked under your callsign, {callsign}. The Ring adjusts its timetable to you now.',
        'The {cargo} to {dest}. I will not tell you how to fly it.',
      ],
    },
    jobCompleted: {
      'arc.hook': ['Delivered at {dest}. {amount} credited. Acceptable.', '{amount} for the {dest} run. Do not expect praise for doing your job.'],
      'arc.rise': ['{dest} delivered, {amount} paid. Your record is becoming useful to the Ring.', '{handler}. {amount}. Punctual, quiet, profitable. Continue.'],
      'arc.empire': [
        "{amount} from {dest}. The Ring's ledgers look better with your callsign in them.",
        'Delivered. {amount}. I have stopped checking your arrivals, {callsign}. That is a compliment.',
      ],
    },
    crash: {
      'arc.hook': [
        '{handler}. Your aircraft is in pieces near {dest}, and so is the consignment. This goes on your account.',
        'A crash near {dest}. The Ring invoices failure. Fly better.',
      ],
      'arc.rise': ['The {dest} arrival failed. I expect a reason, not an excuse.', 'A crash near {dest}. Your record had been clean. Make it clean again.'],
      'arc.empire': ['{dest}. Unusual for you. Find out what went wrong before anyone else asks.', 'Even the best schedules break once, {callsign}. Not twice.'],
    },
    // Any arc: the job is still on, so no talk of lost cargo or money owed.
    crashJobOn: { any: ['{handler}. An incident en route. The {dest} delivery stands. Complete it.', 'You are still expected at {dest}. Whatever happened out there, finish the job.'] },
    levelUp: {
      'arc.hook': ['Level {level}. The Ring now files you as {title}. Do not frame it.', '{title}. Level {level}. Your file is a little thicker.'],
      'arc.rise': ['Level {level}: {title}. The Ring extends you more trust. Be worth it.', '{handler}. {title}, level {level}. The brokers have been told.'],
      'arc.empire': ["Level {level}. {title}. Few names sit above yours in the Ring's books now.", '{title}, level {level}. I will have the stationery reprinted.'],
    },
    debtIncurred: {
      'arc.hook': ['Your account with the Ring shows {amount} owing. Payouts settle it first.', '{amount} in debt. The Ring is patient only in the arithmetic sense.'],
      'arc.rise': ['{amount} owing. Settle it. The Ring dislikes open items.', '{handler}. A debt of {amount} is on your file. It will not stay there.'],
      'arc.empire': ['{amount} owing, {callsign}. A rounding error for you. Settle it anyway.', 'The Ring records {amount} against you. Clear it on the next run.'],
    },
    debtCleared: {
      'arc.hook': ['Your debt is cleared. Noted.', 'Nothing owing. Your file is clean.'],
      'arc.rise': ['Debt settled. The Ring appreciates tidy accounts.', '{handler}. Your account is at zero. Keep it there.'],
      'arc.empire': ['Account settled, {callsign}. As expected.', 'Debt cleared. The books balance again.'],
    },
    divertCall: {
      'arc.hook': [
        '{handler}. Revised instruction. {from} is unsafe. Deliver to {dest}. Compensation: {bonus}.',
        'The {from} receiver has withdrawn. {dest} will accept the consignment. The Ring adds {bonus}.',
      ],
      'arc.rise': [
        '{handler}. Inspectors at {from} this hour. Reroute to {dest}; {bonus} is authorised.',
        'Amendment to your schedule, {callsign}: {dest} instead of {from}. The Ring pays {bonus} for flexibility.',
      ],
      'arc.empire': [
        '{callsign}. {from} is no longer suitable. I have arranged {dest}. {bonus} on completion, if you agree.',
        'A change only you can make on short notice: {dest}, not {from}. {bonus} is yours for it.',
      ],
    },
    heatCall: {
      'arc.hook': [
        "{handler}. {site} radar has acquired you. {from} is inside their coverage. Land at {dest}. Payment unchanged.",
        "You are visible to {site}. Leave {from}; {dest} lies outside their coverage. The fee stands.",
      ],
      'arc.rise': [
        "{handler}. {site} is tracking you toward {from}. Alternative: {dest}, beyond their coverage. Terms unchanged.",
        "Correction, {callsign}: {site} has a return on you. Proceed to {dest}, not {from}. The Ring pays as agreed.",
      ],
      'arc.empire': [
        "{callsign}. {site} has you. I can offer {dest}, outside their coverage, in place of {from}. The terms do not change.",
        "{site} is attentive tonight. {dest} instead of {from}, if you prefer. Payment as agreed.",
      ],
    },
    // M5 3b turf wars (any arc: rivals only act from L10).
    turfWarStarted: {
      any: ['{handler}. {rival} has taken a position at {dest}. Recover it within {days} days.', '{dest} is compromised. {rival} is there. Flights in and out of {dest} restore order. {days} days.'],
    },
    turfWarWon: { any: ['{dest} is secured. {rival} withdrew. {amount} transferred.', '{rival} is out of {dest}. The Ring credits you {amount}.'] },
    turfWarLost: { any: ['{dest} is lost to {rival}. The Ring does not forget a failure of this kind.', '{rival} holds {dest}. Our people stationed there are displeased. So am I.'] },
  },
  'faction.corbeau': {
    runAccepted: {
      'arc.hook': [
        '{handler}. The {cargo} goes to {dest}. Handle it like porcelain; it is worth more.',
        '{dest} awaits. The House does not like waiting, {callsign}.',
      ],
      'arc.rise': ['{dest}, {cargo}. Your {aircraft} suits the errand. Go with some style.', '{handler}. Our friends at {dest} asked whether you were free. I said you were.'],
      'arc.empire': ['The {dest} delivery, {callsign}. The House would trust no other hands with it.', '{cargo} for {dest}. Take your time. They will wait for you.'],
    },
    jobCompleted: {
      'arc.hook': ['Delivered at {dest}. {amount} for you. The House pays what it owes, and collects the same way.', '{amount}. Adequate. The House expects adequate to become excellent.'],
      'arc.rise': ['{dest} is pleased, which means I am pleased. {amount}, {callsign}.', '{handler}. {amount} earned, and not one question asked at {dest}. Charming.'],
      'arc.empire': ['{amount} from {dest}. The family speaks of you at dinner now.', "Another {amount}. You have become very good for the House's books, {callsign}."],
    },
    crash: {
      'arc.hook': ['{handler}. A crash near {dest}. The cargo is lost and the House has noted the cost.', 'You broke an aircraft near {dest}. The House forgives nothing, but it does wait.'],
      'arc.rise': ['Near {dest}? How inelegant. Do not let it become a pattern.', 'The House heard about {dest} before you did. Recover, {callsign}.'],
      'arc.empire': [
        'A crash near {dest}. Even the finest houses crack a glass. Do not crack another.',
        '{dest} was unfortunate. The House will keep it quiet. You will keep it from happening again.',
      ],
    },
    // Any arc: the job is still on, so no talk of lost cargo or money owed.
    crashJobOn: { any: ['A stumble on the way to {dest}. The House will pretend it did not see. Carry on.', '{handler}. The errand to {dest} is still yours. Finish it with more grace.'] },
    levelUp: {
      'arc.hook': ['Level {level}. The House will call you {title}, for now.', '{title}, level {level}. A small promotion. Do not mistake it for affection.'],
      'arc.rise': ['Level {level}. {title}. The House has begun to say your name in rooms that matter.', '{handler}. {title} at level {level}. Wear it well.'],
      'arc.empire': ['Level {level}, {title}. The family has asked to meet you. That is rarer than you know.', '{title}. Level {level}. The House is proud, in its quiet way.'],
    },
    debtIncurred: {
      'arc.hook': ['{handler}. You now owe the House {amount}. We will take it from your next payments.', '{amount} owed to the House. Remember who holds the paper.'],
      'arc.rise': ['A debt of {amount}. Untidy. Clear it.', 'The House notes {amount} against you. It would prefer not to.'],
      'arc.empire': ['{amount} owed, {callsign}. A trifle. Still, the House keeps accounts.', 'You owe {amount}. Settle it with your usual grace.'],
    },
    debtCleared: {
      'arc.hook': ['Your debt to the House is cleared. We may yet get along.', 'Nothing owed. The House approves.'],
      'arc.rise': ['The debt is gone. As it should be.', '{handler}. Clean accounts suit you.'],
      'arc.empire': ['Settled, {callsign}. Naturally.', 'No debt. The House never doubted it.'],
    },
    divertCall: {
      'arc.hook': [
        '{handler}. A small change of venue. {from} has attracted attention; {dest} has not. The House adds {bonus}.',
        'Our friends at {from} are entertaining the wrong guests tonight. Go to {dest} instead, for {bonus} more.',
      ],
      'arc.rise': [
        '{handler}. {from} is spoiled, I am afraid. {dest} will receive you, and the House will add {bonus}.',
        'Would you indulge me, {callsign}? {dest} rather than {from}. {bonus} for the courtesy.',
      ],
      'arc.empire': [
        'The House asks, it does not order: {dest} instead of {from}, with {bonus} for your trouble.',
        '{from} has become vulgar company. {dest} is waiting for you, {callsign}, and {bonus} with it.',
      ],
    },
    heatCall: {
      'arc.hook': [
        "{handler}. I fear {site} has noticed you. {from} sits within their gaze; {dest} does not. The House pays the same either way.",
        "A word, {callsign}: {site} is looking your way. Perhaps {dest} rather than {from}? Your fee is unchanged.",
      ],
      'arc.rise': [
        "{handler}. {site} is taking an interest in you. {dest} is beyond their sight; {from} is not. The fee remains as agreed.",
        "Our friends at {site} are curious tonight. Might I suggest {dest} instead of {from}? Your fee will not change.",
      ],
      'arc.empire': [
        "{callsign}, {site} is staring, which is vulgar of them. {dest} is out of view; {from} is not. Your fee is untouched.",
        "The House would rather you went unseen. {dest} in place of {from}, away from {site}, for the same fee.",
      ],
    },
    // M5 3b turf wars (any arc: rivals only act from L10).
    turfWarStarted: {
      any: [
        '{handler}. {rival} has helped itself to {dest}. Rude. You have {days} days to correct their manners.',
        'Someone at {rival} thinks {dest} is theirs now. Fly in, fly out, remind them. {days} days, {callsign}.',
      ],
    },
    turfWarWon: {
      any: ["{dest} is back under the House's roof and {rival} has gone home. {amount}, with our thanks.", 'Charming work at {dest}. {rival} will think twice. The House sends {amount}.'],
    },
    turfWarLost: {
      any: ['{rival} kept {dest}. The House is disappointed, and our people there feel abandoned.', '{dest} belongs to {rival} now. Do not make a habit of this, {callsign}.'],
    },
  },
  'faction.redgum': {
    runAccepted: {
      'arc.hook': ["{handler} here. {cargo} to {dest}. Keep it low, keep it quiet, don't do anything flash.", "Right, {dest}. Load's on. Don't stuff it up, {callsign}."],
      'arc.rise': ["{dest} with the {cargo}. Your {aircraft}'s up to it. You're up to it too, mostly.", "{handler}. The mob at {dest} asked for you special. Don't make me look silly."],
      'arc.empire': ["The {dest} run's yours, {callsign}. Half the coast'll stay off the radio till you're down.", "{cargo} for {dest}. Reckon you could fly this one asleep. Don't."],
    },
    jobCompleted: {
      'arc.hook': ['Landed at {dest}, {amount} in the kitty. Not bad for a new chum.', '{amount}. Good. Now do it again without the wobble on finals.'],
      'arc.rise': ["{dest} sorted, {amount} paid. The Crew's starting to rate you.", '{handler}. {amount}, clean as a whistle. Keep that up.'],
      'arc.empire': ["{amount} from {dest}. You're carrying half the Crew on your back, mate.", "Another {amount}. I'm running out of ways to say good job, {callsign}."],
    },
    crash: {
      'arc.hook': ["Strewth. You've pranged it near {dest}. The cargo's gone and the Crew wants paying.", '{handler}. Bent metal near {dest}. You right? Good. Now you owe us.'],
      'arc.rise': ['Heard you came a cropper near {dest}. Shake it off and get back up there.', "{dest}, mate? You're better than that. Sort it."],
      'arc.empire': ["A prang near {dest}, from you? Happens to the best. Just don't let it happen twice.", "Bad day at {dest}. The Crew's still got your back. Fly the next one tidy."],
    },
    // Any arc: the job is still on, so no talk of lost cargo or money owed.
    crashJobOn: { any: ["Bit of a bingle out there, mate. The job's still on. Get it to {dest}.", "{handler}. You right? Good. {dest} still wants that load."] },
    levelUp: {
      'arc.hook': ["Level {level}. The Crew's calling you {title} now. Don't let it go to your head.", '{title}, eh? Level {level}. Shout the next round.'],
      'arc.rise': ["Level {level}, {callsign}. {title}. You've earned that one.", "{handler}. {title} at level {level}. The old hands are impressed, and they're never impressed."],
      'arc.empire': ['Level {level}. {title}. Reckon you could run this whole show.', "{title}, level {level}. There's a hangar out back with your callsign over the door."],
    },
    debtIncurred: {
      'arc.hook': ["You're {amount} in the hole with the Crew. The next jobs pay it first.", '{amount} owing, mate. Fly it off.'],
      'arc.rise': ['{amount} on the tab. Knock it over quick.', "{handler}. You owe {amount}. Don't let it hang around."],
      'arc.empire': ['{amount} owing, {callsign}. Small change for you. Still gotta pay it.', "The Crew's got {amount} against you. Sort it on the next run."],
    },
    debtCleared: {
      'arc.hook': ["Debt's cleared. You're right with the Crew.", 'Nothing owing. Beauty.'],
      'arc.rise': ['Clean slate, mate. Keep it that way.', "{handler}. Debt's gone. Nice work."],
      'arc.empire': ['No debt, {callsign}. As it should be.', 'Square again. Back to work.'],
    },
    divertCall: {
      'arc.hook': [
        "{handler} here. Bad news at {from}, the coppers are hanging round. Head for {dest} instead. {bonus} extra.",
        "Change of plans, mate. {from}'s no good. Get it to {dest} and the Crew chucks in {bonus}.",
      ],
      'arc.rise': [
        "{handler}. Someone's watching {from}. {dest} is sweet. Take it and that's {bonus} on the pay.",
        "Oi, {callsign}. Skip {from}, set down at {dest}. {bonus} more for the hassle.",
      ],
      'arc.empire': [
        "{callsign}, {from} has gone sour. Reckon you'd rather {dest} anyway. {bonus} says so.",
        "Your call, mate, but {dest} beats {from} tonight. The Crew's good for {bonus}.",
      ],
    },
    heatCall: {
      'arc.hook': [
        "{handler} here. {site}'s got you on the scope, mate. {from}'s in their patch. Put down at {dest} instead, same pay.",
        "Oi, {callsign}, {site} can see you. Skip {from} and head for {dest}; they'll lose you there. Pay's the same.",
      ],
      'arc.rise': [
        "{handler}. {site} radar's onto you. {dest} is clear of 'em; leave {from} be. Same money.",
        "{site}'s watching, mate. Bail on {from} and set down at {dest}. Pay doesn't change.",
      ],
      'arc.empire': [
        "{callsign}, {site} has a fix on you. {dest} is outside their patch; reckon it beats {from}. Same pay.",
        "Your call, mate, but {site} is all over {from}. {dest} is quiet and pays the same.",
      ],
    },
    // M5 3b turf wars (any arc: rivals only act from L10).
    turfWarStarted: {
      any: ["{handler}. {rival}'s having a go at {dest}. Get in there and push back. You've got {days} days.", 'Oi, {callsign}. {rival} just rocked up at {dest} like they own the joint. {days} days to sort it.'],
    },
    turfWarWon: { any: ["{rival}'s cleared off from {dest}. Good on ya. {amount} in the kitty.", 'Sent {rival} packing from {dest}. That is {amount} for you, mate.'] },
    turfWarLost: { any: ["We've lost {dest} to {rival}. The Crew posted there reckon we left them hanging.", "{rival}'s got {dest} now. Not your finest week, {callsign}."] },
  },
};

/** A faction's full script: its pager lines plus the reused welcome and loan lines. */
function scriptOf(id: FactionId): HandlerScript {
  return { ...PAGER_LINES[id], ...reusedLines(id) };
}

/**
 * Each faction's pager script. Spelled out (not built with Object.fromEntries)
 * because the EFB compiles this package for an older ES library; the Record
 * type makes a missing faction a type error.
 */
export const HANDLER_SCRIPTS: Readonly<Record<FactionId, HandlerScript>> = {
  'faction.saltwater': scriptOf('faction.saltwater'),
  'faction.hartwald': scriptOf('faction.hartwald'),
  'faction.corbeau': scriptOf('faction.corbeau'),
  'faction.redgum': scriptOf('faction.redgum'),
};

/** The fallback voice (an unknown faction, or an event a faction doesn't cover): every event, any arc. */
export const GENERIC_HANDLER_SCRIPT: HandlerScript = {
  welcome: { any: ["{handler} here. You fly for us now. Do the work and we'll get along.", 'You are on the books now, {callsign}. Keep your head down and your cargo dry.'] },
  runAccepted: { any: ['{cargo} to {dest}. Fly safe, {callsign}.', 'The {dest} job is yours. Go.'] },
  jobCompleted: { any: ['Delivered at {dest}. {amount} paid.', '{amount} for the {dest} run. Good work.'] },
  crash: { any: ['A crash near {dest}. Regroup and fly the next one clean.', 'Bad news from {dest}, {callsign}. Shake it off.'] },
  crashJobOn: { any: ['A rough moment on the way to {dest}. The job is still on.', 'Still flying, {callsign}? {dest} is waiting.'] },
  levelUp: { any: ['Level {level}: {title}.', "You're {title} now, {callsign}. Level {level}."] },
  debtIncurred: { any: ['You owe {amount}. Payouts clear it first.', '{amount} of debt on the books.'] },
  debtCleared: { any: ['Debt cleared.', 'Nothing owed. Clean books.'] },
  loanTaken: { any: ['The loan is in your account.', 'Funds received. Repayments come off your payouts.'] },
  loanRepaid: { any: ['Loan repaid in full.', 'Your loan is closed.'] },
  divertCall: {
    any: ['Change of destination: {dest} instead of {from}. {bonus} on the payout if you take it.', 'Can you make {dest} rather than {from}? It pays {bonus} more.'],
  },
  heatCall: {
    any: ['Radar at {site} has you. Land at {dest} instead of {from}, outside their ring. The pay is the same.', '{site} is watching {from}. {dest} is out of their sight if you want it; the payout does not change.'],
  },
  turfWarStarted: { any: ['{rival} has moved on {dest}. Win it back within {days} days.', '{dest} is contested by {rival}. Fly in and out of it to push them off. {days} days.'] },
  turfWarWon: { any: ['{dest} is yours again. {rival} pulled back. {amount} paid.', 'You won {dest} back from {rival}. {amount}.'] },
  turfWarLost: { any: ['{dest} is lost to {rival}.', '{rival} holds {dest} now. Your crew there took it badly.'] },
};

/** The pager script of a faction, or undefined (the engine then uses GENERIC_HANDLER_SCRIPT). */
export function handlerScriptOf(factionId: string | null): HandlerScript | undefined {
  if (factionId === null) return undefined;
  return (HANDLER_SCRIPTS as Readonly<Record<string, HandlerScript>>)[factionId];
}
