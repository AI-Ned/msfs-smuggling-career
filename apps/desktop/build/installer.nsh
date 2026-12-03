; Custom NSIS include for the electron-builder installer (electron-builder.yml
; nsis.include). electron-builder puts it in the script header, after its
; command-line defines and before its own installer templates
; (app-builder-lib 26.18.0, NsisTarget computeCommonInstallerScriptHeader).
; test/main/user-data.test.ts checks this file.

; 1. Keep the install folder %LOCALAPPDATA%\Programs\desktop after the rename
; to "Dark Strip" (2026-12-03). electron-builder names the folder APP_FILENAME:
; the product name when it only has the characters [-_+0-9a-zA-Z .], otherwise
; the package name. "Smuggler (working title)" has brackets, so installs up to
; 0.0.2 went to "desktop"; "Dark Strip" would switch it to "Dark Strip"
; (app-builder-lib out/targets/targetUtil.js, getWindowsInstallationDirName).
; An upgrade then reads the old folder from the registry, but the assisted
; installer's instFilesPre (templates/nsis/assistedInstaller.nsh) appends
; APP_FILENAME to any folder that doesn't contain it, so a manual 0.0.3 install
; over 0.0.2 would land in "desktop\Dark Strip". Pinning APP_FILENAME keeps
; one folder for old and new installs.
!ifdef APP_FILENAME
  !undef APP_FILENAME
!endif
!define APP_FILENAME "desktop"

; 2. Point the uninstaller's --delete-app-data at the pinned data folder
; (src/main/user-data.ts), as 0.0.2 did. templates/nsis/uninstaller.nsh removes
; $APPDATA\${APP_FILENAME}, $APPDATA\${APP_PRODUCT_FILENAME} (if defined) and
; $APPDATA\${APP_PACKAGE_NAME}. electron-builder defines APP_PRODUCT_FILENAME
; only when its own APP_FILENAME differs from the product file name
; (NsisTarget configureDefinesForAllTypeOfInstaller): in 0.0.2 that was
; "Smuggler (working title)", the data folder; with "Dark Strip" it is no
; longer defined, so the data folder would be left behind.
!ifdef APP_PRODUCT_FILENAME
  !undef APP_PRODUCT_FILENAME
!endif
!define APP_PRODUCT_FILENAME "Smuggler (working title)"

; 3. Never install into a folder that holds anything but Dark Strip. The
; uninstaller empties and removes its install folder (RMDir /r $INSTDIR,
; templates/nsis/uninstaller.nsh), and an update first moves everything out of
; it (un.atomicRMDir), so whatever else is in that folder is lost.
; electron-builder's own guard, instFilesPre (assistedInstaller.nsh), only
; appends \${APP_FILENAME} when the folder's path doesn't contain that text,
; ignoring case (its StrContains uses StrCmp), so C:\Users\me\Desktop,
; D:\Desktop or C:\Users\me\OneDrive - Org\Desktop would be used as they are.
;
; Rule (darkStripFixInstDir), for a new install or a reinstall, not an update:
; - a reinstall into the folder of the registered install (InstallLocation) is
;   left alone; customInit has already stopped when that folder is a shell
;   folder (see below);
; - otherwise the chosen folder is kept only if it is free (doesn't exist yet,
;   is empty, or already holds Dark Strip: Dark Strip.exe, the 0.0.2
;   "Smuggler (working title).exe", or either version's uninstaller), is not a
;   shell folder or a drive root, and contains "desktop" (so instFilesPre won't
;   append anything after this check);
; - otherwise \desktop is appended once, and that folder must itself be free
;   and not a shell folder. If it isn't, nothing is appended again: the
;   interactive installer shows a page that says why and sends the user Back
;   to the directory page (Next is disabled), and a silent install quits with
;   exit code 2 without installing anything.
; Free is decided by the folder's contents, not its name. A folder that can't
; be read (e.g. access denied) or a file of that name counts as not free.
;
; Hooks:
; - customPageAfterChangeDir: the macro assistedInstaller.nsh inserts after
;   MUI_PAGE_DIRECTORY and before MUI_PAGE_INSTFILES. It adds a custom page
;   that runs the rule and skips itself (Abort) unless the folder is refused.
;   A leave function on the directory page is not used: the template says
;   $INSTDIR is not yet set there ("pageDirectory leave doesn't work"), and its
;   MUI_PAGE_CUSTOMFUNCTION_PRE is already skipPageIfUpdated. The pending
;   MUI_PAGE_CUSTOMFUNCTION_PRE instFilesPre belongs to MUI_PAGE_INSTFILES; a
;   plain "Page custom" doesn't take it, so instFilesPre still runs after this
;   page (and finds "desktop" in the folder, so changes nothing).
; - customInit: inserted in .onInit right after initMultiUser, which has set
;   $INSTDIR from the registry or the default and then from /D=
;   (multiUser.nsh, GetDParameter). Silent installs (/S) skip every page, so
;   the page above and instFilesPre never run for them; customInit runs the
;   same rule instead. Updates are skipped: electron-updater 6.8.11 always
;   passes --updated (NsisUpdater.doInstall: const args = ["--updated"]) and
;   passes /D= only when the app sets autoUpdater.installDirectory, which this
;   app never does (if (this.installDirectory) { args.push(`/D=...`) }).
; - Silent per-machine installs: when $hasPerMachineInstallation is "1" (an
;   HKLM install exists, or /allusers was given), the template's
;   Section "install" (installer.nsi) runs setInstallModePerAllUsers again,
;   in this instance or in an elevated copy (UAC_RunElevated). That rebuilds
;   $INSTDIR from HKLM InstallLocation or $PROGRAMFILES64\desktop plus the raw
;   /D=, undoing whatever customInit changed. So customInit lets such an
;   install go on only when it is per-machine ($installMode "all") and the
;   rule kept the raw folder unchanged (the section then rebuilds the same
;   folder); otherwise it quits with exit code 2.
;
; Registered install in a shell folder: every install and update first runs
; the installed version's own uninstaller on the registered folder
; (installUtil.nsh uninstallOldVersion, _?=$installationDir). A 0.0.2 install
; that sits directly in a shell folder or a drive root (possible when the
; folder's path contained "desktop", e.g. C:\Users\me\Desktop) would have that
; folder emptied by its 0.0.2 uninstaller, which this installer can't change.
; customInit therefore stops before anything runs (exit code 2), with a
; message unless it is a silent install that isn't an update. A registered
; folder that is not a recognisable shell folder (e.g. D:\Desktop) is a known
; limit (docs/RELEASING.md).
!define DARK_STRIP_V002_FILENAME "Smuggler (working title)"

!macro customPageAfterChangeDir
  !ifndef allowToChangeInstallationDirectory
    !error "installer.nsh expects nsis.allowToChangeInstallationDirectory (StrContains.nsh, instFilesPre)"
  !endif

  ; The folder darkStripFixInstDir refused (the \desktop folder it tried last), else "".
  Var darkStripRefused

  ; Push a folder; pops it without trailing backslashes (a drive root keeps its own).
  Function darkStripTrimSlash
    Exch $R0
    Push $R1
    Push $R2
    ${do}
      StrCpy $R1 $R0 1 -1
      StrLen $R2 $R0
      ${if} $R1 != "\"
      ${orIf} $R2 <= 3
        ${exitDo}
      ${endIf}
      StrCpy $R0 $R0 -1
    ${loop}
    Pop $R2
    Pop $R1
    Exch $R0
  FunctionEnd

  ; Push a trimmed folder; pops "1" for a drive root or a shell folder, else "".
  ; Defensive for a new folder: shell folders are normally not empty
  ; (desktop.ini), so the content check refuses them first. It is the whole
  ; test for a registered install (darkStripStopIfShellInstall).
  Function darkStripIsShellFolder
    Exch $R0
    Push $R1
    StrLen $R1 $R0
    ${if} $R1 <= 3
      StrCpy $R1 "1"
    ${else}
      StrCpy $R1 ""
      SetShellVarContext current
      ${if} $R0 == $DESKTOP
      ${orIf} $R0 == "$PROFILE\Desktop"
      ${orIf} $R0 == "$PROFILE\OneDrive\Desktop"
      ${orIf} $R0 == $DOCUMENTS
      ${orIf} $R0 == "$PROFILE\Downloads"
      ${orIf} $R0 == $PROFILE
        StrCpy $R1 "1"
      ${endIf}
      SetShellVarContext all
      ${if} $R0 == $DESKTOP
      ${orIf} $R0 == $DOCUMENTS
        StrCpy $R1 "1"
      ${endIf}
      ${if} $installMode == "all"
        SetShellVarContext all
      ${else}
        SetShellVarContext current
      ${endIf}
    ${endIf}
    StrCpy $R0 $R1
    Pop $R1
    Exch $R0
  FunctionEnd

  ; Push a folder; pops "1" when it doesn't exist, is empty, or already holds
  ; Dark Strip (or its 0.0.2 install), else "".
  Function darkStripFolderIsFree
    Exch $R0
    Push $R1
    Push $R2
    Push $R3
    StrCpy $R3 ""
    ; GetFileAttributesW tells "not there" (ERROR_FILE_NOT_FOUND 2,
    ; ERROR_PATH_NOT_FOUND 3) apart from "can't look" (e.g. access denied,
    ; 5), which IfFileExists doesn't. ?e pushes GetLastError (System plugin).
    System::Call 'kernel32::GetFileAttributesW(w R0) i .R1 ?e'
    Pop $R2
    ${if} $R1 = -1
      ${if} $R2 = 2
      ${orIf} $R2 = 3
        StrCpy $R3 "1"
      ${endIf}
    ${else}
      IntOp $R1 $R1 & 0x10 ; FILE_ATTRIBUTE_DIRECTORY
      ${if} $R1 <> 0
        ${if} ${FileExists} "$R0\${APP_EXECUTABLE_FILENAME}"
        ${orIf} ${FileExists} "$R0\${UNINSTALL_FILENAME}"
        ${orIf} ${FileExists} "$R0\${DARK_STRIP_V002_FILENAME}.exe"
        ${orIf} ${FileExists} "$R0\Uninstall ${DARK_STRIP_V002_FILENAME}.exe"
          StrCpy $R3 "1"
        ${else}
          ; Empty means nothing but "." and "..". FindFirst returns an empty
          ; handle when the folder can't be listed: not free.
          ClearErrors
          FindFirst $R1 $R2 "$R0\*"
          ${if} $R1 != ""
            StrCpy $R3 "1"
            ${doWhile} $R2 != ""
              ${if} $R2 != "."
              ${andIf} $R2 != ".."
                StrCpy $R3 ""
                ${exitDo}
              ${endIf}
              FindNext $R1 $R2
            ${loop}
            FindClose $R1
          ${endIf}
        ${endIf}
      ${endIf}
    ${endIf}
    StrCpy $R0 $R3
    Pop $R3
    Pop $R2
    Pop $R1
    Exch $R0
  FunctionEnd

  ; The rule above. Sets $INSTDIR, or leaves it as chosen and sets
  ; $darkStripRefused.
  Function darkStripFixInstDir
    StrCpy $darkStripRefused ""
    ${if} ${isUpdated}
      Return
    ${endIf}
    Push $R0
    Push $R1
    Push $R2

    ReadRegStr $R0 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLocation
    ${if} $R0 != ""
    ${andIf} $R0 == $INSTDIR
      ; Reinstall into the registered install's folder: left alone.
    ${else}
      Push $INSTDIR
      Call darkStripTrimSlash
      Pop $R0

      StrCpy $R2 "keep"
      Push $R0
      Call darkStripIsShellFolder
      Pop $R1
      ${if} $R1 == "1"
        StrCpy $R2 "append"
      ${endIf}
      ; What instFilesPre would append later, done here so the result is checked.
      ${StrContains} $R1 "${APP_FILENAME}" $R0
      ${if} $R1 == ""
        StrCpy $R2 "append"
      ${endIf}
      ${if} $R2 == "keep"
        Push $R0
        Call darkStripFolderIsFree
        Pop $R1
        ${if} $R1 != "1"
          StrCpy $R2 "append"
        ${endIf}
      ${endIf}

      ${if} $R2 == "append"
        StrCpy $R1 $R0 1 -1
        ${if} $R1 == "\"
          StrCpy $R0 "$R0${APP_FILENAME}"
        ${else}
          StrCpy $R0 "$R0\${APP_FILENAME}"
        ${endIf}
        ; One level only: the \desktop folder must be usable as it is.
        Push $R0
        Call darkStripIsShellFolder
        Pop $R1
        ${if} $R1 == "1"
          StrCpy $darkStripRefused $R0
        ${else}
          Push $R0
          Call darkStripFolderIsFree
          Pop $R1
          ${if} $R1 != "1"
            StrCpy $darkStripRefused $R0
          ${endIf}
        ${endIf}
      ${endIf}

      ${if} $darkStripRefused == ""
        StrCpy $INSTDIR $R0
      ${endIf}
    ${endIf}

    Pop $R2
    Pop $R1
    Pop $R0
  FunctionEnd

  ; Push a registered InstallLocation (may be ""); stops setup when it is a
  ; shell folder or a drive root. Only 0.0.2 (Smuggler (working title)) can be
  ; registered there: this installer never puts an install in such a folder.
  ; InstallLocation is enough: uninstallOldVersion falls back to the parent of
  ; UninstallString only when it is empty, and electron-builder's
  ; registryAddInstallInfo always writes it.
  Function darkStripStopIfShellInstall
    Exch $R0
    Push $R1
    ${if} $R0 != ""
      Push $R0
      Call darkStripTrimSlash
      Pop $R0
      Push $R0
      Call darkStripIsShellFolder
      Pop $R1
      ${if} $R1 == "1"
        ${ifNot} ${Silent}
        ${orIf} ${isUpdated}
          ; No /SD, so it shows during an update too (updates run silently).
          StrLen $R1 $R0
          ${if} $R1 <= 3
            MessageBox MB_OK|MB_ICONSTOP "${DARK_STRIP_V002_FILENAME}, the earlier version of ${PRODUCT_NAME}, is installed directly on drive $R0, not in a folder of its own. Its uninstaller deletes everything in its install folder, which here is the whole drive. Setup would have to run it, so setup has stopped and changed nothing.$\r$\n$\r$\nDo not uninstall ${DARK_STRIP_V002_FILENAME} in Windows Settings > Apps: that would also delete everything on drive $R0. Keep using the installed version and ask for help at github.com/AI-Ned/msfs-smuggling-career/issues."
          ${else}
            MessageBox MB_OK|MB_ICONSTOP "${DARK_STRIP_V002_FILENAME}, the earlier version of ${PRODUCT_NAME}, is installed directly in $R0, not in a folder of its own. Its uninstaller deletes everything in that folder, including your own files. Setup would have to run it, so setup has stopped and changed nothing.$\r$\n$\r$\nTo fix this, first move your own files out of $R0 into another folder. Only then uninstall ${DARK_STRIP_V002_FILENAME} in Windows Settings > Apps, and run this setup again."
          ${endIf}
        ${endIf}
        SetErrorLevel 2
        Quit
      ${endIf}
    ${endIf}
    Pop $R1
    Pop $R0
  FunctionEnd

  ; The custom page: runs the rule; shows itself only when the folder is refused.
  Function darkStripInstDirPage
    Call darkStripFixInstDir
    ${if} $darkStripRefused == ""
      Abort
    ${endIf}
    Push $R0
    !insertmacro MUI_HEADER_TEXT "Choose another folder" "${PRODUCT_NAME} needs a folder of its own."
    nsDialogs::Create 1018
    Pop $R0
    ${if} $R0 == error
      MessageBox MB_OK|MB_ICONSTOP "${PRODUCT_NAME} can't be installed in $INSTDIR. Run setup again and choose an empty folder."
      Quit
    ${endIf}
    ${NSD_CreateLabel} 0 0 100% 100% "${PRODUCT_NAME} can't be installed in $INSTDIR: that folder, and the folder $darkStripRefused, already hold other files or can't be read.$\r$\n$\r$\nUninstalling or updating ${PRODUCT_NAME} empties its whole install folder, so it needs a new or empty folder of its own.$\r$\n$\r$\nClick Back and choose another folder."
    Pop $R0
    ; Next would start the install. NSIS enables it again on the next page change.
    GetDlgItem $R0 $HWNDPARENT 1
    EnableWindow $R0 0
    Pop $R0
    nsDialogs::Show
  FunctionEnd

  Page custom darkStripInstDirPage
!macroend

; Runs in .onInit right after initMultiUser, so $INSTDIR already holds the
; registered folder or the default, overridden by /D=.
!macro customInit
  Push $R0
  ReadRegStr $R0 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
  Push $R0
  Call darkStripStopIfShellInstall
  ReadRegStr $R0 HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
  Push $R0
  Call darkStripStopIfShellInstall
  Pop $R0

  ; Silent installs skip the pages (and instFilesPre): apply the rule here.
  ${if} ${Silent}
    ${ifNot} ${isUpdated}
      Push $R0
      Push $R1
      Push $INSTDIR
      Call darkStripTrimSlash
      Pop $R0
      Call darkStripFixInstDir
      ${if} $darkStripRefused != ""
        SetErrorLevel 2
        Quit
      ${endIf}
      ; Section "install" rebuilds the raw folder for a silent install when
      ; $hasPerMachineInstallation is "1" (see the comment at the top of 3):
      ; only a per-machine install whose raw folder passed unchanged is safe.
      ; Same conditions as the template's branch (installer.nsi).
      !ifndef INSTALL_MODE_PER_ALL_USERS
        !ifndef ONE_CLICK
          ${if} $hasPerMachineInstallation == "1"
            Push $INSTDIR
            Call darkStripTrimSlash
            Pop $R1
            ${if} $installMode != "all"
            ${orIf} $R1 != $R0
              SetErrorLevel 2
              Quit
            ${endIf}
          ${endIf}
        !endif
      !endif
      Pop $R1
      Pop $R0
    ${endIf}
  ${endIf}
!macroend
