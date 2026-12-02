import type { SimConnectConnection } from 'node-simconnect';

/**
 * The read allowlist: every node-simconnect 4.2.1 SimConnectConnection method
 * that reads from the sim, or only manages this client's own connection,
 * definitions, subscriptions and listeners. Nothing here changes the sim
 * (CLAUDE.md hard rule: SimConnect is read-only).
 *
 * The other half is packages/sim/sim-write-api.json (writes and control).
 * test/sim-api-coverage.test.ts checks that every method in the 4.2.1 .d.ts
 * is in exactly one of the two, and tools/lint-guards that every name here
 * lints clean. SimReadHandle (adapter.ts) is Pick<SimConnectConnection, SimReadName>,
 * so a write call on the handle does not compile.
 */
export const SIM_READ_METHODS = [
  // Connection lifecycle and local listeners (EventEmitter; nothing is sent).
  'connect',
  'close',
  'on',
  'once',
  'off',
  'addListener',
  'removeListener',
  'removeAllListeners',
  'emit',
  'getLastSentPacketID',
  // Data reads, and the data definitions they use (our own client-side definitions).
  'addToDataDefinition',
  'clearDataDefinition',
  'requestDataOnSimObject',
  'requestDataOnSimObjectType',
  'requestSystemState',
  'requestResponseTimes',
  'requestNotificationGroup',
  // Client data: reading another add-on's area (creating or writing an area is a write).
  'mapClientDataNameToID',
  'addToClientDataDefinition',
  'clearClientDataDefinition',
  'requestClientData',
  // Facilities (airports, navaids, jetways).
  'addToFacilityDefinition',
  'addFacilityDataDefinitionFilter',
  'clearAllFacilityDataDefinitionFilters',
  'requestFacilityData',
  'requestFacilitiesList',
  'requestFacilitiesListEx1',
  'requestAllFacilities',
  'requestJetwayData',
  'subscribeToFacilities',
  'subscribeToFacilitiesEx1',
  'unSubscribeToFacilities',
  'unSubscribeToFacilitiesEx1',
  // Our own event subscriptions and notification groups.
  'subscribeToSystemEvent',
  'unsubscribeFromSystemEvent',
  'setSystemEventState',
  'addClientEventToNotificationGroup',
  'removeClientEvent',
  'clearNotificationGroup',
  'setNotificationGroupPriority',
  'subscribeToFlowEvent',
  'unsubscribeToFlowEvent',
  'subscribeToCommBusEvent',
  'unsubscribeToCommBusEvent',
  'subscribeToCameraStatusUpdate',
  'unsubscribeToCameraStatusUpdate',
  // Input events: reading values, listing, subscribing (setting a value is a write).
  'getInputEvent',
  'subscribeInputEvent',
  'unsubscribeInputEvent',
  'enumerateInputEvents',
  'enumerateInputEventParams',
  // Undoing our own input-group mappings only (creating or enabling them is a write).
  'clearInputGroup',
  'removeInputEvent',
  // Camera, weather and object reads; listings.
  'cameraGet',
  'cameraGetStatus',
  'weatherRequestCloudState',
  'weatherRequestInterpolatedObservation',
  'weatherRequestObservationAtNearestStation',
  'weatherRequestObservationAtStation',
  'enumerateCameraDefinitions',
  'enumerateControllers',
  'enumerateSimObjectsAndLiveries',
] as const satisfies readonly (keyof SimConnectConnection)[];

export type SimReadName = (typeof SIM_READ_METHODS)[number];

/** The real connection with its read methods only: what the adapter, the facilities client and the opener hand around. */
export type SimReadConnection = Pick<SimConnectConnection, SimReadName>;
