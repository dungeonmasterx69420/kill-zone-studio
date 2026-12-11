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

Releases are signed through the [SignPath Foundation](https://signpath.org) free open-source
program; the rules the project follows are in [CODE_SIGNING_POLICY.md](../CODE_SIGNING_POLICY.md).
No certificate or key is kept in this repository or on any computer: SignPath holds the key and
signs files that the Release workflow uploads.

### How a signed release is built

1. `npm run dist:program` builds the program folder `release\win-unpacked` (no installer yet) and
   writes `resources\app-update.yml` into it (`tools/write-update-config.ts`). electron-builder
   only writes that file while it makes an installer in one go, and without it the installed
   program cannot check for updates.
2. The workflow uploads `Kill-Zone Demo Studio.exe` and sends a signing request to SignPath.
3. The owner approves the request on signpath.io (each request waits up to an hour). The signed
   file is checked and copied back into `release\win-unpacked`.
4. `npm run dist:packages` builds the installer and the portable zip around the signed program.
5. The installer goes through steps 2 and 3 the same way.
6. `node tools/refresh-update-info.ts <version>` rebuilds the installer's `.blockmap` and the sha512
   and size in `latest.yml`, because signing changed the installer after electron-builder wrote them.
7. The tests start the program, install it, check that the installed program is signed, and the
   release is published.

So every signed release needs two approvals on signpath.io while the workflow runs.

### Settings

When the repository variable `SIGNPATH_ORGANIZATION_ID` is empty, the signing steps are skipped and
the release is published unsigned. To turn signing on, add under Settings, Secrets and variables,
Actions:

| Kind | Name | Value |
|---|---|---|
| Secret | `SIGNPATH_API_TOKEN` | API token of a SignPath user that may submit signing requests |
| Variable | `SIGNPATH_ORGANIZATION_ID` | the organization id shown on signpath.io |
| Variable | `SIGNPATH_PROJECT_SLUG` | the project slug, for example `kill-zone-studio` |
| Variable | `SIGNPATH_SIGNING_POLICY_SLUG` | `release-signing` (or `test-signing` while testing) |
| Variable | `SIGNPATH_ARTIFACT_CONFIGURATION_SLUG` | the artifact configuration below |

The artifact configuration on signpath.io (both uploads are a zip with one `.exe` in it):

```xml
<?xml version="1.0" encoding="utf-8"?>
<artifact-configuration xmlns="http://signpath.io/artifact-configuration/v1">
  <parameters>
    <parameter name="version" required="true" />
  </parameters>
  <zip-file>
    <pe-file path="*.exe" product-name="Kill-Zone Demo Studio">
      <authenticode-sign />
    </pe-file>
  </zip-file>
</artifact-configuration>
```

If SignPath asks for the version to be checked too: both files carry the file version `<version>`
(for example `1.0.0`), but the product version is `1.0.0.0` in the program and `1.0.0` in the
installer, so check the file version, not the product version.

### Build a test copy without signing

`npm run dist` still builds everything in one go, unsigned, as before.
