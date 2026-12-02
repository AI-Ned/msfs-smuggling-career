# Recorded fixtures

Real flights recorded in MSFS 2024 with the dev telemetry recorder
(`SMUGGLER_RECORD_TELEMETRY=1`, see `../README.md`). Copy a recording here and
`pnpm --filter @smuggler/sim test` replays it through the tracker, prints its
events and checks it has a takeoff, a touchdown and a stop, in that order.
