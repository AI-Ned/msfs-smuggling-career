/**
 * Built-in pilot portraits (deep dive §1 step 3 [C]: name, callsign, portrait).
 * Simple generated placeholder art: each portrait is a set of shapes and
 * colours the renderer draws as an inline SVG (no image files). Uploaded
 * photos are a pending scope request (BUILD_PLAN §0), not part of this list.
 */

export type PortraitHair = 'short' | 'long' | 'bun' | 'shaved' | 'cap';
export type PortraitAccessory = 'none' | 'glasses' | 'aviators' | 'headset';

export interface Portrait {
  id: string;
  /** Accessible label (the picker's button title). */
  label: string;
  /** Background colour (CSS hex). */
  background: string;
  skin: string;
  hairColour: string;
  hair: PortraitHair;
  accessory: PortraitAccessory;
  /** Jacket colour. */
  jacket: string;
}

export const PORTRAITS = [
  { id: 'portrait.01', label: 'Portrait 1', background: '#2d3b4f', skin: '#f1c9a5', hairColour: '#3b2a1e', hair: 'short', accessory: 'aviators', jacket: '#6b4f2e' },
  { id: 'portrait.02', label: 'Portrait 2', background: '#4a2d3b', skin: '#8d5a3b', hairColour: '#1b1410', hair: 'long', accessory: 'none', jacket: '#2f4f4f' },
  { id: 'portrait.03', label: 'Portrait 3', background: '#2f4a35', skin: '#c58c5c', hairColour: '#121212', hair: 'shaved', accessory: 'headset', jacket: '#3a3a52' },
  { id: 'portrait.04', label: 'Portrait 4', background: '#4f4530', skin: '#f5d6c0', hairColour: '#b5763a', hair: 'bun', accessory: 'glasses', jacket: '#5a2e2e' },
  { id: 'portrait.05', label: 'Portrait 5', background: '#33304f', skin: '#5c3a26', hairColour: '#0e0b09', hair: 'cap', accessory: 'none', jacket: '#4b5a2a' },
  { id: 'portrait.06', label: 'Portrait 6', background: '#3f2f26', skin: '#e0ac84', hairColour: '#8a8a8a', hair: 'short', accessory: 'glasses', jacket: '#26323f' },
  { id: 'portrait.07', label: 'Portrait 7', background: '#264046', skin: '#a8704a', hairColour: '#2a1a12', hair: 'long', accessory: 'aviators', jacket: '#5c4a6b' },
  { id: 'portrait.08', label: 'Portrait 8', background: '#46263a', skin: '#ffe0c7', hairColour: '#d9b45c', hair: 'cap', accessory: 'headset', jacket: '#7a3b22' },
] as const satisfies readonly Portrait[];

export type PortraitId = (typeof PORTRAITS)[number]['id'];

/** The portrait with this id, or undefined. */
export function portraitById(id: string): Portrait | undefined {
  return PORTRAITS.find((p) => p.id === id);
}

/** Pilot name and callsign rules (input validation, not gameplay numbers). */
export const PILOT_RULES = {
  nameMinLength: 1,
  nameMaxLength: 32,
  callsignMinLength: 2,
  callsignMaxLength: 12,
} as const;
