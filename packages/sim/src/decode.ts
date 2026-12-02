import { SIM_VARS, type RawTelemetry } from './simvars.js';

/** The subset of node-simconnect's RawBuffer the decoder needs (easy to fake in tests). */
export interface TaggedReader {
  readInt32(): number;
  readFloat64(): number;
  readString64(): string;
  readString128(): string;
}

export interface DecodeResult {
  raw: RawTelemetry;
  /**
   * Set when a datum ID outside SIM_VARS was read. The value size is then
   * unknown, so decoding stops there and `raw` holds what came before it.
   */
  unknownDatumId: number | null;
}

/**
 * Decodes a SIMCONNECT_DATA_REQUEST_FLAG_TAGGED payload: `count` pairs of
 * (int32 datum ID, value). Datum IDs are indexes into SIM_VARS.
 * See the tagged sample in node-simconnect: samples/typescript/simulationVariablesReadTagged.ts
 */
export function decodeTagged(reader: TaggedReader, count: number): DecodeResult {
  // Built as a plain record, then typed: each key's value type is fixed by its
  // SIM_VARS kind, which is exactly what RawTelemetry encodes.
  const out: Record<string, number | string> = {};
  for (let i = 0; i < count; i++) {
    const datumId = reader.readInt32();
    const def = SIM_VARS[datumId];
    if (!def) return { raw: out as RawTelemetry, unknownDatumId: datumId };
    switch (def.kind) {
      case 'f64':
        out[def.key] = reader.readFloat64();
        break;
      case 'string64':
        out[def.key] = reader.readString64();
        break;
      case 'string128':
        out[def.key] = reader.readString128();
        break;
    }
  }
  return { raw: out as RawTelemetry, unknownDatumId: null };
}
