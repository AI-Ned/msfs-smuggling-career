// Bundles the EFB app into dist/ (esbuild + Sass + PostCSS).
// Adapted from build.js in the MSFS 2024 SDK "EFB Template App" sample
// (Samples/DevmodeProjects/EFB/PackageSources/TemplateApp); see
// THIRD_PARTY_NOTICES.md. Changes from the sample: ESM, our names, options
// read from the environment with the sample's .env defaults instead of dotenv,
// typechecking done by `tsc` in the package's build script, and no watch/serve
// modes beyond `--watch`.
//
// Usage: node build.mjs [--watch]
// Env:   SOURCE_MAPS (default "true"), MINIFY (default "false")

import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { globalExternals } from '@fal-works/esbuild-plugin-global-externals';
import * as esbuild from 'esbuild';
import copyStaticFiles from 'esbuild-copy-static-files';
import { sassPlugin } from 'esbuild-sass-plugin';
import postcss from 'postcss';
import postcssPrefixSelector from 'postcss-prefix-selector';

const here = dirname(fileURLToPath(import.meta.url));

/**
 * The App class name. The EFB wraps each app in `.efb-view.<App class name>`,
 * so CSS is prefixed with it, and it is also the app's folder name in the
 * package (html_ui/efb_ui/efb_apps/<APP_ID>). It must match the class in
 * src/SmugglerEfbApp.tsx and the OutputDir in msfs/PackageDefinitions.
 */
const APP_ID = 'SmugglerEfbApp';

const env = {
  sourcemaps: (process.env.SOURCE_MAPS ?? 'true') === 'true',
  minify: (process.env.MINIFY ?? 'false') === 'true',
};

/** @type {import('esbuild').BuildOptions} */
const config = {
  absWorkingDir: here,
  entryPoints: [`src/${APP_ID}.tsx`],
  keepNames: true, // App.internalName is the class name; keep it.
  bundle: true,
  outdir: 'dist',
  sourcemap: env.sourcemaps,
  minify: env.minify,
  logLevel: 'info',
  // Coherent GT is roughly Chrome 49; the sample targets ES2017.
  target: 'es2017',
  define: { BASE_URL: JSON.stringify(`coui://html_ui/efb_ui/efb_apps/${APP_ID}`) },
  plugins: [
    copyStaticFiles({ src: './src/Assets', dest: './dist/Assets' }),
    // The sim provides the MSFS SDK at runtime as the global `msfssdk`.
    globalExternals({
      '@microsoft/msfs-sdk': { varName: 'msfssdk', type: 'cjs' },
    }),
    sassPlugin({
      async transform(source) {
        const { css } = await postcss([postcssPrefixSelector({ prefix: `.efb-view.${APP_ID}` })]).process(source, {
          from: undefined,
        });
        return css;
      },
    }),
  ],
};

if (process.argv.includes('--watch')) {
  const ctx = await esbuild.context(config);
  await ctx.watch();
} else {
  await esbuild.build(config);
}
