# Releasing a new version

Releases are built by GitHub Actions (`.github/workflows/release.yml`) on a Windows runner. Pushing a
tag `v<version>` builds the installer and the portable zip and publishes them as a GitHub Release.
Installed copies of the program read this repository's Releases (`build.publish` in
`package.json`) when they start and every 4 hours while open; a new release is downloaded in the
background and the player is asked before the program restarts. Portable copies do not update
themselves.

## Steps

1. Update `CHANGELOG.md` with the changes of the new version.
2. Set the version in `package.json` and `package-lock.json`. It must be higher than the last release,
   because installed copies never move to a lower or equal version:

   ```powershell
   npm version 1.0.1 --no-git-tag-version
   ```

3. Write the release notes into `docs/release-notes/v1.0.1.md`. They become the text of the GitHub
   Release and the "What's new" note in the update box.
4. Commit, tag and push:

   ```powershell
   git commit -am "Release 1.0.1"
   git tag v1.0.1
   git push origin main v1.0.1
   ```

The workflow checks that the tag matches the version in `package.json`, type-checks, runs the tests,
builds, starts the built program once without a window to see that it launches, and then publishes
the release with `Kill-Zone-Demo-Studio-Setup-<version>.exe`, its `.blockmap`, `latest.yml` (read by
the updater) and `Kill-Zone-Demo-Studio-<version>-portable.zip`.

## Build without publishing

```powershell
npm run dist
```

The installer and the zip land in `release\`. Nothing is uploaded.

## Check a build without opening a window

```powershell
npm run build; npm run build:electron; $env:KZDS_SMOKE = '1'; npx electron .; Remove-Item Env:KZDS_SMOKE
```

It starts the program hidden, loads the app page, prints one `KZDS_SMOKE {...}` line (title,
settings, console errors) and quits. With `KZDS_SMOKE = 'hold'` it keeps running hidden and prints
`KZDS_SMOKE_READY <server url>?mute=1 page=http://kzds.localhost/?mute=1` for a test that drives
the page over `--remote-debugging-port`. Each test run keeps its settings in its own temp folder
(`%TEMP%\kzds-smoke-<pid>`, or the folder in `KZDS_SMOKE_DIR`), never checks for updates, never
contacts kill-zone.net (the match list is empty; `KZDS_KZ_OFFLINE = '0'` allows it) and never
shows a window or message box.

## What the installer does

- Installs per user (no admin prompt) into `%LOCALAPPDATA%\Programs\killzone-demo-studio` (the
  package name; electron-builder uses it for one-click per-user installs), with Start menu and
  desktop shortcuts named Kill-Zone Demo Studio.
- Settings, the kill-zone download list and `updates.log` live in `%APPDATA%\Kill-Zone Demo Studio`.
- Downloaded demos go to `Downloads\Kill-Zone Demo Studio`, videos to `Videos\Kill-Zone Demo Studio`
  (Windows' own Downloads and Videos folders, also when they were moved; both can be changed in
  Settings).
- The game folder is found by itself (Steam registry entries and libraries, then common folders);
  Counter-Strike 1.6 must be installed because maps, models and sounds come from it.
- `LICENSE.txt` and `THIRD_PARTY_NOTICES.md` are installed next to the program.
- Only the English Chromium language pack is included (`electronLanguages` in `package.json`).

## Code signing

The builds are not code-signed, so Windows SmartScreen shows "Windows protected your PC" the first
time; "More info" then "Run anyway" starts it. A code-signing certificate removes that. If one is
added later, keep it out of the repository: store it as GitHub Actions secrets (`CSC_LINK`,
`CSC_KEY_PASSWORD`) and pass them to electron-builder in the release workflow.
