/**
 * Pilot photo and custom-aircraft images (M8 polish; deep dive §2 "Custom
 * aircraft": optional image, JPG/PNG/WebP). Approved 2026-12-02 (BUILD_PLAN §0
 * "User decisions on the open questions"). The images stay on this computer:
 * they are never sent to any online service.
 *
 * Every number here is [D] (no confirmed value in the spec).
 */
export const IMAGE_RULES = {
  /** [D] The largest file accepted, before any decoding (5 MiB). */
  maxInputBytes: 5 * 1024 * 1024,
  /** [D] The largest side the header may declare, px (refused before decoding: a decompression-bomb guard). */
  maxSourceSidePx: 12_000,
  /** [D] The most pixels the header may declare (40 MP). */
  maxSourcePixels: 40_000_000,
  /** [D] The stored pilot photo's longest side, px (shown at 20–96 px). */
  pilotMaxPx: 256,
  /** [D] The stored aircraft image's longest side, px (shown as a card thumbnail). */
  aircraftMaxPx: 512,
  /** [D] The largest stored (re-encoded) image, bytes: refused before saving, and never served above it (2 MiB). */
  maxStoredBytes: 2 * 1024 * 1024,
  /** [D] JPEG quality for stored images without transparency (images with transparency are stored as PNG). */
  jpegQuality: 85,
  /** [D] How long decoding may take before it counts as failed (and its window is closed), ms. */
  decodeTimeoutMs: 15_000,
} as const;

/** The limits as plain numbers (tests may pass their own). */
export type ImageRules = { readonly [K in keyof typeof IMAGE_RULES]: number };

export const IMAGE_TEXT = {
  /** The file dialog's title and filter name. */
  dialog: {
    pilotTitle: 'Choose a pilot photo',
    aircraftTitle: 'Choose an aircraft image',
    filterName: 'Images (PNG, JPEG, WebP)',
  },
  pilot: {
    heading: 'Pilot',
    label: 'Your pilot',
    photoAlt: (name: string) => `Photo of ${name}`,
    nameLine: (name: string, callsign: string) => `${name} “${callsign}”`,
    set: 'SET PHOTO',
    change: 'CHANGE PHOTO',
    remove: 'REMOVE PHOTO',
    hint: 'PNG, JPEG or WebP, up to 5 MB. The photo stays on this computer and is never uploaded.',
  },
  aircraft: {
    imageAlt: (name: string) => `Image of ${name}`,
    set: 'SET IMAGE',
    change: 'CHANGE IMAGE',
    remove: 'REMOVE IMAGE',
    hint: 'PNG, JPEG or WebP, up to 5 MB. Shown on every card of this aircraft type; it stays on this computer.',
  },
  busy: 'Working...',
  failure: {
    tooLarge: 'That file is larger than 5 MB.',
    badType: 'That file is not a PNG, JPEG or WebP image.',
    tooManyPixels: 'That image is too large in pixels to use.',
    undecodable: 'That image could not be read. It may be damaged.',
    noCareer: 'Start a career first.',
    unknownAircraft: 'That aircraft is not in the catalogue any more.',
    error: (message: string) => `The image could not be saved: ${message}`,
  },
} as const;
