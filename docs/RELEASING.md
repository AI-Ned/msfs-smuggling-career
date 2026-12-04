# Releasing

How a release of the desktop app, **Dark Strip**, is signed, built and
published on
[GitHub Releases](https://github.com/AI-Ned/msfs-smuggling-career/releases),
where the app's auto-updater finds it.

Nothing in the build uploads anything. Every build script passes
`--publish never`, and a release is created by hand with the GitHub CLI.

## 1. Make the signing certificate (once)

Releases are signed with a **self-signed** code-signing certificate.

```powershell
powershell -ExecutionPolicy Bypass -File tools\signing\new-selfsigned-cert.ps1
```

The script:

- creates the certificate `CN=AI-Ned (msfs-smuggling-career)`, valid for 5
  years. Windows can only create it inside a certificate store, so it is
  made in `Cert:\CurrentUser\My`;
- asks for a password and exports a password-protected (AES-256/SHA-256)
  `msfs-smuggling-career-signing.pfx` plus the public
  `msfs-smuggling-career-signing.cer` to
  `%APPDATA%\msfs-smuggling-career-signing\` (outside the repository; it
  follows junctions and links, and refuses a folder inside it);
- then deletes the certificate and its private key from
  `Cert:\CurrentUser\My`, so the `.pfx` is the only copy of the key;
- prints the two environment variables the build needs.

It stops if `msfs-smuggling-career-signing.pfx` already exists in the output
folder (`-Force` replaces it).

**Keep the .pfx and its password safe and backed up.** It is the only copy of
the signing key. The app pins this certificate for its updates (see "How
updates are checked" below). A release signed with another certificate cannot
auto-update installs signed with this one, so those players would have to
reinstall by hand.

`.pfx`, `.p12` and `.cer` files are git-ignored. The public sync script
refuses key files (`.pfx`, `.p12`, `.key`, `.pem`, `.snk`, `id_rsa`,
`id_ed25519`), `.env` files, `.npmrc` credentials and any private-key block.

## 2. Build a signed installer

1. Set the version in `apps/desktop/package.json` (`version`), and add the
   release's notes to the What's New entries in `packages/content`.
2. Run the checks: `pnpm lint`, `pnpm -r typecheck`, `pnpm test`.
3. In a PowerShell session, point electron-builder at the certificate (the
   second line asks for the password and keeps it in this session only):

   ```powershell
   $env:CSC_LINK = "$env:APPDATA\msfs-smuggling-career-signing\msfs-smuggling-career-signing.pfx"
   $env:CSC_KEY_PASSWORD = [System.Runtime.InteropServices.Marshal]::PtrToStringBSTR([System.Runtime.InteropServices.Marshal]::SecureStringToBSTR((Read-Host -AsSecureString -Prompt 'pfx password')))
   ```

4. Build the installer:

   ```powershell
   pnpm dist
   ```

   (`pnpm dist` runs `pnpm --filter desktop dist`: the app build, the airport,
   map and terrain data, then `electron-builder --win nsis --publish never`.)

   The output in `apps/desktop/release/` is:
   - `smuggler-setup-<version>.exe`, the signed installer;
   - `smuggler-setup-<version>.exe.blockmap`, used for smaller (differential)
     update downloads;
   - `latest.yml`, which tells the auto-updater the newest version, file name
     and SHA-512 hash.

   Build from a short folder path. The NSIS step fails when a path inside
   `node_modules` passes Windows' 260-character limit.

5. Check the signature:

   ```powershell
   Get-AuthenticodeSignature apps\desktop\release\smuggler-setup-<version>.exe | Format-List Status, StatusMessage, SignerCertificate
   ```

   On a PC that doesn't trust the certificate, `Status` is `UnknownError`
   ("terminated in a root certificate which is not trusted"). That is expected
   for a self-signed certificate. The signer must be
   `CN=AI-Ned (msfs-smuggling-career)`, with the thumbprint the script printed.
   `NotSigned` means `CSC_LINK` wasn't set; `HashMismatch` means the file
   changed after signing.

## 3. Publish the source

Publish the public source tree first, so the release tag points at it. The
remote is added once, with
`git remote add github https://github.com/AI-Ned/msfs-smuggling-career.git`.

```powershell
node tools/publish/sync-public.mjs --dry-run   # file count, excluded paths, guard results; writes nothing
node tools/publish/sync-public.mjs             # builds the squashed commit on the local `public` branch
git push github refs/heads/public:refs/heads/main   # the command the script prints
```

The guards stop the sync, and write nothing, when the public tree would
contain:

- a private path;
- an author or committer address from the history, or `git user.email`;
- the OS user name or the home folder path;
- the reference-game name outside its deny-list file;
- a key or credential file;
- a file over 50 MB.

They also stop it when an existing `public` branch has a commit by anyone
but the public identity, or shares history with the source ref. The values
they look for are never printed. `--push` pushes
`refs/heads/public:refs/heads/main` without force, and only when every push
URL of the `github` remote is this repository.

## 4. Create the GitHub release

The tag must be `v` plus the version in `apps/desktop/package.json`, and the
release must be a normal, published release (the updater ignores drafts and
pre-releases). Upload all three files from step 2. The updater needs
`latest.yml` and the installer; the blockmap enables smaller downloads.

```powershell
$v = (Get-Content -Raw apps\desktop\package.json | ConvertFrom-Json).version
gh release create "v$v" `
  "apps/desktop/release/smuggler-setup-$v.exe" `
  "apps/desktop/release/smuggler-setup-$v.exe.blockmap" `
  "apps/desktop/release/latest.yml" `
  "$env:APPDATA/msfs-smuggling-career-signing/msfs-smuggling-career-signing.cer" `
  --repo AI-Ned/msfs-smuggling-career --target main --title "v$v" --notes-file <notes.md>
```

Attaching the public `.cer` is optional. It lets players check or trust the
certificate (see below). Never attach the `.pfx`.

**Optional: the EFB tablet app.** If you have built the EFB package yourself
with the MSFS SDK's packaging tool (see `apps/efb/README.md`; this step starts
MSFS 2024 in a build mode, so it is always done by hand), zip the package
folder (`apps/efb/package-out/Packages/<package name>`) and attach the zip,
for example with `gh release upload "v$v" <efb>.zip --repo AI-Ned/msfs-smuggling-career`.
Players unzip it into their Community folder. Without the zip, the README
tells players to build the EFB app themselves.

Don't rename the files: `latest.yml` names the installer and the blockmap.
The installer name has no spaces, so GitHub keeps it as is.

## The rename to Dark Strip (0.0.3)

Up to 0.0.2 the app was called "Smuggler (working title)". The installer,
uninstaller, Apps & features entry, shortcuts, window title and program file
(`Dark Strip.exe`) now say Dark Strip. To let 0.0.2 installs update in place,
these did **not** change, and must not change in later releases either:

- `appId` (`com.placeholder.smuggler`): the installer finds the old install,
  runs its uninstaller and reuses its Apps & features entry through registry
  keys derived from it.
- The install folder, `%LOCALAPPDATA%\Programs\desktop`. electron-builder
  would name it after the new product name, so `apps/desktop/build/installer.nsh`
  pins it. The same file points the uninstaller's `--delete-app-data` at the
  data folder below, and keeps the app out of folders that aren't its own
  (see "Install folder safety" below).
- The data folder, `%APPDATA%\Smuggler (working title)` (player.db, backups,
  logs, recordings, images, charts). `apps/desktop/src/main/user-data.ts`
  pins it; Electron would otherwise follow the product name.
- The update feed, the publisher name, the signing certificate and the
  updater cache folder (`%LOCALAPPDATA%\desktop-updater`, from the package
  name `desktop`).
- The installer file name, `smuggler-setup-<version>.exe`. The updater finds
  the installed version's blockmap by putting the old version number into the
  new file name; with a new file name that lookup fails and every 0.0.2
  player would download the whole installer (about 420 MB) instead of the
  changed blocks.

When a 0.0.2 install updates, its old uninstaller runs first. It removes the
old program files and the old Start menu and desktop shortcuts; the new
installer then creates them as Dark Strip. `apps/desktop/test/main/user-data.test.ts`
checks the pinned values.

### Install folder safety

An uninstall empties and removes the whole install folder, and an update
first moves everything out of it, so the installer must never put the app in
a folder that holds anything else. `apps/desktop/build/installer.nsh` decides
by the folder's contents, for normal and silent (`/S /D=...`) installs:

- A folder that doesn't exist yet, is empty, or already holds Dark Strip
  (`Dark Strip.exe`, the 0.0.2 `Smuggler (working title).exe`, or either
  uninstaller) is used as it is, if its path contains `desktop` and it is not
  a drive root or a shell folder (Desktop, Documents, Downloads, the user
  folder, OneDrive\Desktop, the Public Desktop and Documents).
- Anything else gets `\desktop` added once (`D:\Apps` becomes
  `D:\Apps\desktop`, a chosen `C:\Users\<you>\Desktop` becomes
  `...\Desktop\desktop`). If that folder also holds other files, setup
  refuses: the normal installer shows a "Choose another folder" page (Back
  only), and a silent install exits with code 2 and installs nothing.
- Updates (`--updated`) and a reinstall into the registered install folder
  are left alone.
- Silent installs that are, or may become, per-machine (`/allusers`, or a
  per-machine install already exists) get one extra condition. electron-builder's
  install section works out the folder again for them, from the registered
  per-machine folder or `Program Files\desktop` plus the raw `/D=`, and so
  undoes any `\desktop` the rule added. Such an install only goes ahead when
  it really is per-machine and the rule kept the folder exactly as given;
  otherwise it exits with code 2 and installs nothing. For example,
  `/S /allusers /D=C:\Users\<you>\Desktop` is refused, while
  `/S /allusers /D=C:\Program Files\desktop` (missing, empty or ours) is
  installed.

**Known limit: 0.0.2 installs in a folder that isn't their own.** Every
install and update first runs the installed version's own uninstaller on its
registered folder, and for 0.0.2 that uninstaller empties the folder. The new
installer can't change what the old uninstaller does. It can only refuse to
start it: when the registered folder is a drive root or one of the shell
folders above, setup stops before anything runs (exit code 2). Its message
names the Apps entry, "Smuggler (working title)". For a shell folder it tells
the player to move their own files out first, then uninstall that entry and
run setup again. For a drive root it says not to uninstall at all (that would
empty the drive) and to ask for help on the GitHub issues page. A 0.0.2
install in any other shared folder (for example `D:\Desktop` or
`D:\Games\Desktop`, which 0.0.2 accepted because the path contains "desktop")
is not detected, and its uninstaller will still empty that folder on the next
update or uninstall. Such a player should move their own files out of that
folder first.

**Known limit: one program file is enough to count as "ours".** A folder that
holds `Dark Strip.exe`, `Smuggler (working title).exe` or one of their
uninstallers is treated as the app's folder even if it also holds other
files. That can only happen when someone copies their own files into the
install folder, or the app's files into a shared folder; the uninstaller
would remove those files too.

## Dependency overrides and patches

Added on 2026-12-04 to clear the Dependabot security alerts on the public repository. electron-builder
26.18.0 (`app-builder-lib`) still asks for tar ^7.5.7 and minimatch ^10.2.5, and `@electron/universal`
2.0.3 asks for minimatch ^9.0.3, so the root `package.json` forces the fixed versions:

- `pnpm.overrides`: `app-builder-lib>tar` and `node-gyp>tar` to ^8.0.2; `app-builder-lib>minimatch` and
  `@electron/universal>minimatch` to ^11.0.8.
- `pnpm.patchedDependencies`: `patches/node-gyp@12.4.0.patch`. tar 8 dropped stream extraction without an
  `input`, which node-gyp's header download used; the patch passes the download to `tar.extract({ input })`
  and leaves the SHASUMS256 check and the extract folder unchanged. Our build doesn't run node-gyp today
  (`npmRebuild: false` in `apps/desktop/electron-builder.yml`), but other tools may.

When to remove them:

- `app-builder-lib>tar` and `app-builder-lib>minimatch`: once electron-builder depends on tar 8.0.2 or later and
  minimatch 11.0.8 or later itself. `@electron/universal>minimatch` the same way.
- `node-gyp>tar` and the patch: once node-gyp uses tar 8 itself.
- On any node-gyp version change, `pnpm install` fails while the patch still names 12.4.0: regenerate the patch
  (`pnpm patch node-gyp@<version>`) or remove it with its override.
- If `npmRebuild` is ever turned on, first check that node-gyp's header download still works and matches
  SHASUMS256.

## How updates are checked

- The app checks GitHub Releases at launch (only in an installed build, and
  only while "check for updates" is on in Settings). It downloads a newer
  release in the background and installs it when the app quits.
- `electron-builder.yml` has the feed (`publish: github`, `AI-Ned`,
  `msfs-smuggling-career`). The build writes it, plus the certificate subject
  (`win.signtoolOptions.publisherName`), into the app's
  `resources/app-update.yml`.
- **Signature verification stays on.** electron-updater's default check
  needs Windows to fully trust the signer, which a self-signed certificate
  never is on a player's PC, so it would refuse every update. The app
  replaces it with a pinned check (`apps/desktop/src/main/updater/signature-pin.ts`).
  A downloaded installer is accepted only if:
  - its signature is intact (Windows reports it as valid, or as valid except
    that the self-signed root is not trusted on this PC);
  - its signer subject matches the publisher name;
  - its signing certificate is the same one (same thumbprint) that signed
    the installed app.

  The file path is handed to PowerShell through an environment variable,
  never as command text, so a file name can't inject commands.

  A changed file or a certificate made by someone else is refused, even if it
  copies the subject. The update itself also has to match the SHA-512 hash in
  `latest.yml`.

## SmartScreen and trusting the certificate

A self-signed certificate does not give the installer a reputation with
Microsoft, so **Windows SmartScreen still warns** ("Windows protected your
PC", unknown publisher) when players run it. They choose **More info → Run
anyway**. This is expected, and the README says so.

Players who want Windows to recognise the publisher can trust the
certificate. This is optional, and it is their decision: a trusted root
certificate is trusted for everything it signs. First check that the
thumbprint matches the one published with the release:

```powershell
Get-PfxCertificate .\msfs-smuggling-career-signing.cer | Format-List Subject, Thumbprint, NotAfter
Import-Certificate -FilePath .\msfs-smuggling-career-signing.cer -CertStoreLocation Cert:\CurrentUser\Root
Import-Certificate -FilePath .\msfs-smuggling-career-signing.cer -CertStoreLocation Cert:\CurrentUser\TrustedPublisher
```

Windows asks for confirmation when adding the root certificate. To undo it,
delete the certificate from both stores (`certmgr.msc`). SmartScreen may
still warn about a new download until it builds a reputation. Trusting the
certificate is not needed for auto-updates.

## When the certificate expires

The certificate is valid for 5 years. Builds are timestamped, so installers
signed before expiry stay valid. Before it expires, make a new certificate
(`-Force`; back up the old `.pfx` first, because `-Force` overwrites it) and
tell players in the release notes that this one release must
be installed by hand from the Releases page. Auto-update works again from
then on.
