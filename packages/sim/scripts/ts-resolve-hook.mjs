/**
 * Node module resolve hook for the dev scripts in this folder, which run on
 * Node's built-in type stripping (`node --experimental-strip-types`, like the
 * airportdb generator). The workspace sources import their siblings as
 * `./x.js` (the TypeScript convention), but only `./x.ts` exists on disk; when
 * a relative `.js` import isn't found, retry it as `.ts`. Nothing else changes.
 *
 * Registered by register-ts-resolve.mjs via `node --import`.
 * https://nodejs.org/docs/latest-v22.x/api/module.html#resolvespecifier-context-nextresolve
 */
export async function resolve(specifier, context, nextResolve) {
  try {
    return await nextResolve(specifier, context);
  } catch (err) {
    const relative = specifier.startsWith('./') || specifier.startsWith('../');
    if (relative && specifier.endsWith('.js') && err && err.code === 'ERR_MODULE_NOT_FOUND') {
      return nextResolve(`${specifier.slice(0, -3)}.ts`, context);
    }
    throw err;
  }
}
