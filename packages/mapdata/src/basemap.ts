/**
 * The bundled offline basemap: a low-zoom planet extract of the Protomaps
 * daily OpenStreetMap build (ODbL; https://docs.protomaps.com/basemaps/downloads).
 * Pure: file names, the [D] max zoom, the manifest shape and build selection,
 * shared by the generator script and the desktop main process.
 */

/** Generated files, in packages/mapdata/generated/ (dev) or the app's resources/ (packaged). */
export const BASEMAP_FILE = 'basemap.pmtiles';
export const BASEMAP_MANIFEST_FILE = 'basemap.json';
export const GLYPHS_DIR = 'glyphs';

/**
 * [D] Highest zoom bundled (BUILD_PLAN §0 M4 basemap, budget ~300 MB).
 * Measured on the 2026-12-02 build (v4.15.2): z0–6 ≈ 45 MB, z0–7 ≈ 191 MB,
 * z0–8 ≈ 565 MB. MapLibre overzooms z7 tiles above zoom 7.
 */
export const BASEMAP_MAX_ZOOM = 7;

/** The chart style is written against the Protomaps v4 tile schema (layer names and kinds). */
export const PROTOMAPS_SCHEMA_MAJOR = 4;

export const PROTOMAPS_BUILDS_INDEX_URL = 'https://build-metadata.protomaps.dev/builds.json';
export const PROTOMAPS_BUILDS_BASE_URL = 'https://build.protomaps.com/';

/** Bumped when the generator's output changes for the same build (forces a rebuild). */
export const BASEMAP_GENERATOR_VERSION = 1;

/** One row of the Protomaps builds index. */
export interface ProtomapsBuild {
  key: string;
  size?: number;
  version?: string;
  uploaded?: string;
}

/** Written next to basemap.pmtiles; the app reads it for the attribution and status line. */
export interface BasemapManifest {
  generatorVersion: number;
  /** The Protomaps build file the extract came from, e.g. "20261202.pmtiles". */
  build: string;
  /** Its tile schema version, e.g. "4.15.2". */
  schemaVersion: string;
  maxZoom: number;
  /** Size of basemap.pmtiles in bytes. */
  bytes: number;
  /** UTC date the extract was made (YYYY-MM-DD). */
  generatedOn: string;
  glyphsCommit: string;
}

/**
 * The newest build of the given schema major from the builds index (keys are
 * date-named, so the latest upload sorts last), or null when there is none.
 * `wanted` picks a specific key instead (it must still have that major).
 */
export function pickBuild(builds: readonly ProtomapsBuild[], major: number, wanted?: string): ProtomapsBuild | null {
  const ok = builds.filter((b) => typeof b.key === 'string' && /^\d{8}\.pmtiles$/.test(b.key) && majorOf(b.version) === major);
  if (wanted !== undefined) return ok.find((b) => b.key === wanted) ?? null;
  return [...ok].sort((a, b) => a.key.localeCompare(b.key)).at(-1) ?? null;
}

function majorOf(version: string | undefined): number | null {
  const m = /^(\d+)\./.exec(version ?? '');
  return m ? Number(m[1]) : null;
}

/** True when a manifest describes an extract this generator would make for `build` (null: rebuild). */
export function isManifestCurrent(manifest: unknown, build: string | null, fileBytes: number | null): boolean {
  if (typeof manifest !== 'object' || manifest === null || fileBytes === null) return false;
  const m = manifest as Partial<BasemapManifest>;
  return (
    m.generatorVersion === BASEMAP_GENERATOR_VERSION &&
    m.maxZoom === BASEMAP_MAX_ZOOM &&
    m.bytes === fileBytes &&
    (build === null || m.build === build)
  );
}
