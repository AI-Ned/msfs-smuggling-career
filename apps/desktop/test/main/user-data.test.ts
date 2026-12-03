import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { APP_TITLE } from '@smuggler/content';
import { describe, expect, it } from 'vitest';
import { pinUserDataPath, USER_DATA_DIR_NAME, userDataPathOf } from '../../src/main/user-data';

// The rename to Dark Strip (user, 2026-12-03) must not break existing installs:
// saves stay in %APPDATA%\Smuggler (working title), the installer upgrades the
// same install in %LOCALAPPDATA%\Programs\desktop, and the update feed, appId
// and updater cache don't change.

const DESKTOP = join(__dirname, '../..');
const BUILDER_YML = readFileSync(join(DESKTOP, 'electron-builder.yml'), 'utf8');
const PKG = JSON.parse(readFileSync(join(DESKTOP, 'package.json'), 'utf8')) as { name: string; productName: string };
const MAIN_INDEX = readFileSync(join(DESKTOP, 'src', 'main', 'index.ts'), 'utf8');
const INSTALLER_NSH = readFileSync(join(DESKTOP, 'build', 'installer.nsh'), 'utf8');
/** installer.nsh without comments and blank lines, each line trimmed. */
const NSH_CODE = INSTALLER_NSH.split(/\r?\n/)
  .map((l) => l.trim())
  .filter((l) => l !== '' && !l.startsWith(';'));

/** A template of the NSIS installer electron-builder builds with (app-builder-lib). */
function nsisTemplate(file: string): string {
  const fromBuilder = createRequire(createRequire(join(DESKTOP, 'package.json')).resolve('electron-builder'));
  return readFileSync(join(dirname(fromBuilder.resolve('app-builder-lib/package.json')), 'templates', 'nsis', file), 'utf8');
}

/** The code lines of an installer.nsh `!macro name` ... `!macroend` block. */
function nshMacro(name: string): string[] {
  const start = NSH_CODE.indexOf(`!macro ${name}`);
  if (start < 0) throw new Error(`no macro ${name}`);
  return NSH_CODE.slice(start, NSH_CODE.indexOf('!macroend', start) + 1);
}

/** The code lines of an installer.nsh `Function name` ... `FunctionEnd` block. */
function nshFunction(name: string): string[] {
  const start = NSH_CODE.indexOf(`Function ${name}`);
  if (start < 0) throw new Error(`no function ${name}`);
  return NSH_CODE.slice(start, NSH_CODE.indexOf('FunctionEnd', start) + 1);
}

/** A top-level `key: value` scalar of electron-builder.yml. */
function topLevel(key: string): string | undefined {
  return new RegExp(`^${key}: (.*?)\\r?$`, 'm').exec(BUILDER_YML)?.[1];
}

const APP_DATA = join('C:', 'Users', 'pilot', 'AppData', 'Roaming');

describe('the userData folder', () => {
  it('keeps the pre-rename folder name, not the product name', () => {
    expect(USER_DATA_DIR_NAME).toBe('Smuggler (working title)');
    expect(userDataPathOf(APP_DATA)).toBe(join(APP_DATA, 'Smuggler (working title)'));
    // What Electron would pick from the new product name without the pin.
    expect(userDataPathOf(APP_DATA)).not.toBe(join(APP_DATA, APP_TITLE));
  });

  it('pinUserDataPath sets userData from appData and returns it', () => {
    const calls: [string, string][] = [];
    const fakeApp = {
      getPath: (name: string): string => {
        if (name !== 'appData') throw new Error(`unexpected getPath(${name})`);
        return APP_DATA;
      },
      setPath: (name: string, path: string): void => {
        calls.push([name, path]);
      },
    };
    expect(pinUserDataPath(fakeApp as Parameters<typeof pinUserDataPath>[0])).toBe(join(APP_DATA, 'Smuggler (working title)'));
    expect(calls).toEqual([['userData', join(APP_DATA, 'Smuggler (working title)')]]);
  });

  it('is pinned in main before the single-instance lock, the log file and ready', () => {
    const pin = MAIN_INDEX.indexOf('pinUserDataPath(app);');
    expect(pin).toBeGreaterThan(0);
    // Only imports come before it.
    const before = MAIN_INDEX.slice(0, pin).split(/\r?\n/).filter((l) => l.trim() !== '' && !l.trim().startsWith('//'));
    for (const line of before) expect(line, line).toMatch(/^(import\b|\s|\}|[A-Za-z_]+,?$)/);
    for (const later of ['app.requestSingleInstanceLock()', 'installAppLogging()', 'app.whenReady()', "app.getPath('userData')"]) {
      expect(MAIN_INDEX.indexOf(later), later).toBeGreaterThan(pin);
    }
  });
});

describe('the installer across the rename', () => {
  it('names the app Dark Strip in the installer, the shortcuts and the window', () => {
    expect(APP_TITLE).toBe('Dark Strip');
    expect(topLevel('productName')).toBe(APP_TITLE);
    expect(PKG.productName).toBe(APP_TITLE);
  });

  it('keeps the appId (registry and uninstall keys), the package name (updater cache desktop-updater) and the installer file name', () => {
    expect(topLevel('appId')).toBe('com.placeholder.smuggler');
    expect(PKG.name).toBe('desktop');
    expect(topLevel('artifactName')).toBe('smuggler-setup-${version}.${ext}');
  });

  it('keeps the install folder "desktop" through the NSIS include', () => {
    expect(BUILDER_YML).toMatch(/^nsis:\r?\n(?: {2}.*\r?\n)*? {2}include: installer\.nsh\r?$/m);
    // electron-builder would name the folder after a product name made only of these characters
    // (app-builder-lib targetUtil getWindowsInstallationDirName), which "Dark Strip" is.
    expect(/^[-_+0-9a-zA-Z .]+$/.test(APP_TITLE)).toBe(true);
    expect(NSH_CODE.slice(0, 4)).toEqual(['!ifdef APP_FILENAME', '!undef APP_FILENAME', '!endif', '!define APP_FILENAME "desktop"']);
    expect(NSH_CODE.filter((l) => l.startsWith('!define APP_FILENAME'))).toEqual(['!define APP_FILENAME "desktop"']);
  });

  it('points --delete-app-data at the pinned data folder (APP_PRODUCT_FILENAME)', () => {
    expect(NSH_CODE.slice(4, 8)).toEqual([
      '!ifdef APP_PRODUCT_FILENAME',
      '!undef APP_PRODUCT_FILENAME',
      '!endif',
      `!define APP_PRODUCT_FILENAME "${USER_DATA_DIR_NAME}"`,
    ]);
    // The uninstaller removes $APPDATA\${APP_PRODUCT_FILENAME} only with --delete-app-data.
    const uninstaller = nsisTemplate('uninstaller.nsh');
    const removal = uninstaller.indexOf('RMDir /r "$APPDATA\\${APP_PRODUCT_FILENAME}"');
    const guard = uninstaller.lastIndexOf('${if} $isDeleteAppData == "1"', removal);
    expect(removal).toBeGreaterThan(0);
    expect(guard).toBeGreaterThan(0);
    expect(uninstaller.slice(guard, removal)).toContain('!ifdef APP_PRODUCT_FILENAME');
  });

  it('uses the hook electron-builder inserts between the directory page and the install page', () => {
    const assisted = nsisTemplate('assistedInstaller.nsh');
    const dir = assisted.indexOf('!insertmacro MUI_PAGE_DIRECTORY');
    const pre = assisted.indexOf('!define MUI_PAGE_CUSTOMFUNCTION_PRE instFilesPre');
    const hook = assisted.indexOf('!insertmacro customPageAfterChangeDir');
    const files = assisted.indexOf('!insertmacro MUI_PAGE_INSTFILES');
    expect(dir).toBeGreaterThan(0);
    // instFilesPre is still pending when our page is added, so it belongs to MUI_PAGE_INSTFILES ...
    expect(pre).toBeGreaterThan(dir);
    expect(hook).toBeGreaterThan(pre);
    expect(files).toBeGreaterThan(hook);
    // ... as long as our macro adds a plain page, not an MUI page macro that would take the define.
    const macro = nshMacro('customPageAfterChangeDir');
    expect(macro.filter((l) => /\bMUI_PAGE_/.test(l))).toEqual([]);
    expect(macro.filter((l) => l.startsWith('Page '))).toEqual(['Page custom darkStripInstDirPage']);
    expect(macro).toContain('!ifndef allowToChangeInstallationDirectory');
    // instFilesPre appends \APP_FILENAME when the path lacks it; our rule makes the same test first.
    expect(assisted).toContain('${StrContains} $0 "${APP_FILENAME}" $INSTDIR');
    expect(nshFunction('darkStripFixInstDir')).toContain('${StrContains} $R1 "${APP_FILENAME}" $R0');
  });
});

describe('the install folder rule (installer.nsh darkStripFixInstDir)', () => {
  it('decides "free" by contents: missing, empty, or already holding Dark Strip or the 0.0.2 install', () => {
    expect(NSH_CODE).toContain(`!define DARK_STRIP_V002_FILENAME "${USER_DATA_DIR_NAME}"`);
    const free = nshFunction('darkStripFolderIsFree');
    // Missing: GetFileAttributesW fails with ERROR_FILE_NOT_FOUND or ERROR_PATH_NOT_FOUND; any
    // other failure (access denied) is not free.
    expect(free).toContain("System::Call 'kernel32::GetFileAttributesW(w R0) i .R1 ?e'");
    expect(free).toContain('${if} $R1 = -1');
    expect(free).toContain('${if} $R2 = 2');
    expect(free).toContain('${orIf} $R2 = 3');
    // A file of that name is not a folder.
    expect(free).toContain('IntOp $R1 $R1 & 0x10 ; FILE_ATTRIBUTE_DIRECTORY');
    // Ours: the exe or the uninstaller of this version or of 0.0.2.
    for (const name of [
      '${APP_EXECUTABLE_FILENAME}',
      '${UNINSTALL_FILENAME}',
      '${DARK_STRIP_V002_FILENAME}.exe',
      'Uninstall ${DARK_STRIP_V002_FILENAME}.exe',
    ]) {
      expect(free.some((l) => l.endsWith(`\${FileExists} "$R0\\${name}"`)), name).toBe(true);
    }
    // Empty: a listing with nothing but "." and ".."; a folder that can't be listed is not free.
    const find = free.indexOf('FindFirst $R1 $R2 "$R0\\*"');
    expect(find).toBeGreaterThan(0);
    expect(free.slice(find + 1, find + 4)).toEqual(['${if} $R1 != ""', 'StrCpy $R3 "1"', '${doWhile} $R2 != ""']);
    expect(free).toContain('${if} $R2 != "."');
    expect(free).toContain('${andIf} $R2 != ".."');
    expect(free).toContain('FindNext $R1 $R2');
    expect(free).toContain('FindClose $R1');
  });

  it('keeps a folder only if free, not a shell folder and named for instFilesPre; else appends \\desktop once or refuses', () => {
    const rule = nshFunction('darkStripFixInstDir');
    // Updates are never touched.
    expect(rule.slice(1, 5)).toEqual(['StrCpy $darkStripRefused ""', '${if} ${isUpdated}', 'Return', '${endIf}']);
    // A reinstall into the registered folder is left alone.
    expect(rule).toContain('ReadRegStr $R0 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLocation');
    expect(rule).toContain('${andIf} $R0 == $INSTDIR');
    // Every reason to move on to \desktop.
    const calls = rule.filter((l) => l.startsWith('Call '));
    expect(calls).toEqual([
      'Call darkStripTrimSlash',
      'Call darkStripIsShellFolder',
      'Call darkStripFolderIsFree',
      'Call darkStripIsShellFolder',
      'Call darkStripFolderIsFree',
    ]);
    expect(rule.filter((l) => l === 'StrCpy $R2 "append"')).toHaveLength(3);
    // \desktop is appended in one place only (a drive root gets no second backslash) ...
    expect(rule.filter((l) => l.includes('${APP_FILENAME}"') && l.startsWith('StrCpy $R0'))).toEqual([
      'StrCpy $R0 "$R0${APP_FILENAME}"',
      'StrCpy $R0 "$R0\\${APP_FILENAME}"',
    ]);
    // ... and if that folder is a shell folder or not free, it is refused, never appended again.
    expect(rule.filter((l) => l === 'StrCpy $darkStripRefused $R0')).toHaveLength(2);
    const end = rule.lastIndexOf('${if} $darkStripRefused == ""');
    expect(rule.slice(end, end + 2)).toEqual(['${if} $darkStripRefused == ""', 'StrCpy $INSTDIR $R0']);
    expect(rule.filter((l) => /^StrCpy \$INSTDIR /.test(l))).toEqual(['StrCpy $INSTDIR $R0']);
  });

  it('treats drive roots and the shell folders as never usable', () => {
    const shell = nshFunction('darkStripIsShellFolder');
    expect(shell).toContain('${if} $R1 <= 3');
    for (const folder of ['$DESKTOP', '"$PROFILE\\Desktop"', '"$PROFILE\\OneDrive\\Desktop"', '$DOCUMENTS', '"$PROFILE\\Downloads"', '$PROFILE']) {
      expect(shell.some((l) => l.endsWith(`$R0 == ${folder}`)), folder).toBe(true);
    }
    // Both contexts are checked, then the install mode's context is restored.
    expect(shell.filter((l) => l.startsWith('SetShellVarContext'))).toEqual([
      'SetShellVarContext current',
      'SetShellVarContext all',
      'SetShellVarContext all',
      'SetShellVarContext current',
    ]);
    expect(shell).toContain('${if} $installMode == "all"');
  });

  it('shows the refusal page (Next disabled) only when the folder is refused', () => {
    const page = nshFunction('darkStripInstDirPage');
    expect(page.slice(1, 5)).toEqual(['Call darkStripFixInstDir', '${if} $darkStripRefused == ""', 'Abort', '${endIf}']);
    expect(page).toContain('nsDialogs::Create 1018');
    expect(page).toContain('GetDlgItem $R0 $HWNDPARENT 1');
    expect(page).toContain('EnableWindow $R0 0');
    expect(page[page.length - 2]).toBe('nsDialogs::Show');
    // If the page can't be made, setup quits instead of installing.
    const err = page.indexOf('${if} $R0 == error');
    expect(page.slice(err, err + 4)).toContain('Quit');
  });

  it('runs the same rule for silent installs from customInit, after /D= is applied', () => {
    const init = nshMacro('customInit');
    const silent = init.indexOf('${if} ${Silent}');
    expect(silent).toBeGreaterThan(0);
    expect(init.slice(silent, silent + 12)).toEqual([
      '${if} ${Silent}',
      '${ifNot} ${isUpdated}',
      'Push $R0',
      'Push $R1',
      'Push $INSTDIR',
      'Call darkStripTrimSlash',
      'Pop $R0',
      'Call darkStripFixInstDir',
      '${if} $darkStripRefused != ""',
      'SetErrorLevel 2',
      'Quit',
      '${endIf}',
    ]);
    // .onInit inserts customInit right after initMultiUser, which sets $INSTDIR and then applies /D=.
    const installer = nsisTemplate('installer.nsi');
    const onInit = installer.slice(installer.indexOf('Function .onInit'));
    const multi = onInit.indexOf('!insertmacro initMultiUser');
    expect(multi).toBeGreaterThan(0);
    expect(onInit.indexOf('!insertmacro customInit')).toBeGreaterThan(multi);
    const multiUser = nsisTemplate('multiUser.nsh');
    for (const mode of ['!macro setInstallModePerUser', '!macro setInstallModePerAllUsers']) {
      const body = multiUser.slice(multiUser.indexOf(mode), multiUser.indexOf('!macroend', multiUser.indexOf(mode)));
      expect(body, mode).toMatch(/!insertmacro GetDParameter \$R0\s+\$\{If\} \$R0 != ""\s+StrCpy \$INSTDIR \$R0/);
    }
  });

  it('leaves updates alone: electron-updater passes --updated, and /D= only for an installDirectory the app never sets', () => {
    const fromDesktop = createRequire(join(DESKTOP, 'package.json'));
    const updater = readFileSync(join(dirname(fromDesktop.resolve('electron-updater')), 'NsisUpdater.js'), 'utf8');
    expect(updater).toContain('const args = ["--updated"];');
    expect(updater).toMatch(/if \(this\.installDirectory\) \{\s*\/\/[^\n]*\n\s*args\.push\(`\/D=\$\{this\.installDirectory\}`\);/);
    const sources = readdirSync(join(DESKTOP, 'src'), { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f));
    expect(sources.length).toBeGreaterThan(10);
    expect(sources.filter((f) => readFileSync(join(DESKTOP, 'src', f), 'utf8').includes('installDirectory'))).toEqual([]);
  });

  it('stops before the old uninstaller runs when the registered install is a shell folder or a drive root', () => {
    // installSection.nsh runs the installed version's uninstaller on its registered folder.
    expect(nsisTemplate('installSection.nsh')).toContain('!insertmacro uninstallOldVersion SHELL_CONTEXT');
    const init = nshMacro('customInit');
    expect(init.slice(1, 9)).toEqual([
      'Push $R0',
      'ReadRegStr $R0 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation',
      'Push $R0',
      'Call darkStripStopIfShellInstall',
      'ReadRegStr $R0 HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation',
      'Push $R0',
      'Call darkStripStopIfShellInstall',
      'Pop $R0',
    ]);
    const stop = nshFunction('darkStripStopIfShellInstall');
    expect(stop).toContain('Call darkStripIsShellFolder');
    const show = stop.indexOf('${ifNot} ${Silent}');
    expect(stop.slice(show, show + 4)).toEqual(['${ifNot} ${Silent}', '${orIf} ${isUpdated}', 'StrLen $R1 $R0', '${if} $R1 <= 3']);
    const boxes = stop.filter((l) => l.startsWith('MessageBox MB_OK|MB_ICONSTOP'));
    expect(boxes).toHaveLength(2);
    const [root, folder] = boxes as [string, string];
    for (const box of boxes) {
      // No /SD: an update runs silently and must still say why it stopped.
      expect(box).not.toContain('/SD');
      // Only 0.0.2 can be registered there; its Settings > Apps entry has the old name.
      expect(box).toContain('${DARK_STRIP_V002_FILENAME}, the earlier version of ${PRODUCT_NAME}');
      expect(box).toContain('in Windows Settings > Apps');
    }
    // A drive root: never uninstall it; any other shell folder: move your files out first.
    expect(root).toContain('Do not uninstall ${DARK_STRIP_V002_FILENAME}');
    expect(root).toContain('everything on drive $R0');
    expect(folder).toContain('first move your own files out of $R0');
    expect(folder).toContain('Only then uninstall ${DARK_STRIP_V002_FILENAME}');
    const end = stop.indexOf(folder);
    expect(stop.slice(end + 1, end + 5)).toEqual(['${endIf}', '${endIf}', 'SetErrorLevel 2', 'Quit']);
  });

  it('refuses a silent install that Section "install" would move back to the raw folder (per-machine)', () => {
    // The template: for a silent install with a per-machine install (or /allusers), the section
    // runs setInstallModePerAllUsers again (or an elevated copy does), which rebuilds $INSTDIR from
    // HKLM InstallLocation or Program Files plus the raw /D=.
    const installer = nsisTemplate('installer.nsi');
    const section = installer.slice(installer.indexOf('Section "install"'), installer.indexOf('SectionEnd'));
    expect(section).toMatch(
      /\$\{if\} \$hasPerMachineInstallation == "1"[^\n]*\r?\n\s*\$\{andIf\} \$\{Silent\}[\s\S]*?!insertmacro UAC_RunElevated[\s\S]*?!insertmacro setInstallModePerAllUsers/,
    );
    const multiUser = nsisTemplate('multiUser.nsh');
    const perMachine = multiUser.slice(multiUser.indexOf('!macro setInstallModePerAllUsers'));
    expect(perMachine).toContain('ReadRegStr $perMachineInstallationFolder HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation');
    // Our guard: after the rule, such an install goes on only per-machine with the raw folder unchanged.
    const init = nshMacro('customInit');
    const raw = init.indexOf('Push $INSTDIR');
    expect(init.slice(raw, raw + 4)).toEqual(['Push $INSTDIR', 'Call darkStripTrimSlash', 'Pop $R0', 'Call darkStripFixInstDir']);
    const guard = init.indexOf('${if} $hasPerMachineInstallation == "1"');
    expect(guard).toBeGreaterThan(raw);
    expect(init.slice(guard - 2, guard)).toEqual(['!ifndef INSTALL_MODE_PER_ALL_USERS', '!ifndef ONE_CLICK']);
    expect(init.slice(guard, guard + 10)).toEqual([
      '${if} $hasPerMachineInstallation == "1"',
      'Push $INSTDIR',
      'Call darkStripTrimSlash',
      'Pop $R1',
      '${if} $installMode != "all"',
      '${orIf} $R1 != $R0',
      'SetErrorLevel 2',
      'Quit',
      '${endIf}',
      '${endIf}',
    ]);
  });
});
