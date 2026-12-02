import { open, Protocol } from 'node-simconnect';
import type { SimOpener, SimReadHandle } from './adapter.js';

/**
 * The real SimOpener: node-simconnect's open().
 *
 * Protocol: KittyHawk (MSFS 2020+). The protocol is the *lowest* version the
 * client needs and is forward compatible, so KittyHawk works on MSFS 2024
 * (node-simconnect README, "Protocol" table). SunRise (MSFS 2024 only) would
 * only be needed for 2024-only APIs, and every call the adapter makes
 * (AddToDataDefinition, RequestDataOnSimObject, SubscribeToSystemEvent) exists
 * since FSX SP2. LIVERY NAME is a SimVar, not an API, so it does not need SunRise.
 *
 * With no options, open() auto-detects the MSFS named pipe / registry port,
 * and rejects when the sim is not running.
 */
export const openNodeSimConnect: SimOpener = async (appName) => {
  const { recvOpen, handle } = await open(appName, Protocol.KittyHawk);
  // Narrowed to the read methods (sim-read-api.ts) before it leaves this file: a write call on it does not compile.
  const readOnly: SimReadHandle = handle;
  return { handle: readOnly, simName: recvOpen.applicationName };
};
