/**
 * @smuggler/balance-sim: the headless career simulator for the M8 balance
 * pass (BUILD_PLAN §2 `/tools/balance-sim`, §6 M8 item 4). Pure TypeScript on
 * @smuggler/engine and @smuggler/content; never touches the sim.
 */
export { LEVEL_BANDS, PLAYER } from './assumptions.js';
export {
  COST_KINDS,
  INCOME_SOURCES,
  labNetPerBatch,
  simulateCareer,
  simulateCareers,
  targetAircraft,
  type BandRow,
  type ClassBuy,
  type LevelRow,
  type SimResult,
} from './career.js';
export { economyTables, type EconomyTables } from './economy.js';
export { formatEconomy, formatSim } from './report.js';
export { SIM_ORIGIN, syntheticCandidates } from './world.js';
