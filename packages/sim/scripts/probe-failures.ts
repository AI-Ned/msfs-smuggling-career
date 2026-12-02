/**
 * The failure spike (BUILD_PLAN §6 M2 "Condition-based failures"). For the
 * USER to run by hand, with MSFS 2024 already running and a default aircraft
 * parked with the parking brake set:
 *
 *   pnpm --filter @smuggler/sim probe:failures            dry run, sends nothing
 *   pnpm --filter @smuggler/sim probe:failures --send     toggles each failure on and off
 *   ... --send --airborne                                  allow it in flight (not recommended)
 *
 * Agents must never run it with --send or against a live sim. It never starts
 * the sim or any other process. See src/probe/failure-probe.ts.
 *
 * Runs on Node's built-in type stripping with the resolve hook in
 * register-ts-resolve.mjs (no tsx dependency), like probe:airports.
 */
import { openNodeSimConnect } from '../src/open-node-simconnect.ts';
import { FAILURE_PROBE_EXIT, parseFailureProbeArgs, runFailureProbe } from '../src/probe/failure-probe.ts';

const parsed = parseFailureProbeArgs(process.argv.slice(2));
if (!parsed.ok) {
  console.log(parsed.error);
  process.exitCode = FAILURE_PROBE_EXIT.badArgument;
} else {
  // First Ctrl+C: finish the current event's toggle back, clear, disconnect. Second: leave now.
  const stop = new AbortController();
  process.on('SIGINT', () => {
    if (!stop.signal.aborted) {
      console.log('Ctrl+C: finishing the current event, then clearing and disconnecting...');
      stop.abort();
      return;
    }
    console.log('Second Ctrl+C: exiting now. CHECK THE SIM for a failure still set (Esc > Assistance/Failures, or reload the flight).');
    process.exit(130);
  });
  process.exitCode = await runFailureProbe({
    ...parsed.args,
    open: openNodeSimConnect,
    now: () => Date.now(),
    out: (line) => console.log(line),
    signal: stop.signal,
  });
  // The adapter is stopped; nothing else keeps the process alive.
  process.removeAllListeners('SIGINT');
}
