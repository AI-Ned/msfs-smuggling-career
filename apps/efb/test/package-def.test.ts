import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_TITLE } from '@smuggler/content';
import { describe, expect, it } from 'vitest';

// The app id appears in five places that are not TypeScript-linked: the App
// class name (the EFB scopes CSS by it), build.mjs, the package definition and
// the two package scripts. This keeps them in step, and the package title in step
// with the content's app title (APP_TITLE). The package folder name
// (placeholder-smuggler-efb) stays across the rename to Dark Strip, so an update
// replaces the installed package instead of adding a second one.

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (path: string) => readFileSync(join(root, path), 'utf8');
const APP_ID = 'SmugglerEfbApp';

describe('EFB package definition', () => {
  const def = read('msfs/PackageDefinitions/placeholder-smuggler-efb.xml');

  it('uses the content app title', () => {
    expect(def).toContain(`<Title>${APP_TITLE} EFB</Title>`);
    expect(APP_TITLE).toBe('Dark Strip');
  });

  it('keeps the package name placeholder-smuggler-efb (renaming it would leave two packages in Community)', () => {
    expect(read('scripts/community-package.mjs')).toContain("const PACKAGE_NAME = 'placeholder-smuggler-efb';");
  });

  it('places the app under html_ui/efb_ui/efb_apps/<App class name>', () => {
    expect(def).toContain(`<AssetDir>PackageSources\\${APP_ID}\\dist\\</AssetDir>`);
    expect(def).toContain(`<OutputDir>.\\html_ui\\efb_ui\\efb_apps\\${APP_ID}\\</OutputDir>`);
    expect(read(`src/${APP_ID}.tsx`)).toContain(`class ${APP_ID} extends App`);
    expect(read('build.mjs')).toContain(`const APP_ID = '${APP_ID}';`);
    expect(read('scripts/package.mjs')).toContain(`const APP_ID = '${APP_ID}';`);
    expect(read('scripts/community-package.mjs')).toContain(`const APP_ID = '${APP_ID}';`);
  });

  it('is listed in the project file', () => {
    expect(read('msfs/SmugglerEfbProject.xml')).toContain('PackageDefinitions\\placeholder-smuggler-efb.xml');
  });
});
