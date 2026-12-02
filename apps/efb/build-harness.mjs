// Builds the browser harness for the EFB cards and moving map (M8; dev only)
// into harness-out/. Same esbuild + Sass + prefix pipeline as build.mjs, but a
// plain browser bundle: no MSFS SDK or EFB API, and never part of the package
// (package.mjs stages only dist/).
//
// Usage: node build-harness.mjs
// Then open harness-out/index.html?port=<port> from disk in a browser while the
// desktop app (or `pnpm --filter desktop efb:demo`) runs.

import { copyFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { sassPlugin } from 'esbuild-sass-plugin';
import postcss from 'postcss';
import postcssPrefixSelector from 'postcss-prefix-selector';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, 'harness-out');

await esbuild.build({
  absWorkingDir: here,
  entryPoints: { harness: 'harness/harness.ts' },
  bundle: true,
  outdir: out,
  target: 'es2017',
  logLevel: 'info',
  plugins: [
    sassPlugin({
      async transform(source) {
        const { css } = await postcss([postcssPrefixSelector({ prefix: '.efb-view.SmugglerEfbApp' })]).process(source, { from: undefined });
        return css;
      },
    }),
  ],
});
await mkdir(out, { recursive: true });
await copyFile(join(here, 'harness', 'index.html'), join(out, 'index.html'));
