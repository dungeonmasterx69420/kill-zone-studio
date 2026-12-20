# Code signing policy

Free code signing provided by [SignPath.io](https://about.signpath.io), certificate by
[SignPath Foundation](https://signpath.org).

## What is signed

Only files built from this repository's own source code are signed:

- `Kill-Zone Demo Studio.exe`, the program itself (in the installer and in the portable zip);
- `Kill-Zone-Demo-Studio-Setup-<version>.exe`, the installer.

Files that come from other open-source projects, such as Electron's own libraries next to the
program, are shipped as their authors published them and are not signed with this certificate.

Every signed file is built by the [Release workflow](.github/workflows/release.yml) on a
GitHub-hosted runner from a tagged commit of this repository. Nothing built on a personal computer
is ever signed.

## Team roles

- Committers and reviewers: [dungeonmasterx69420](https://github.com/dungeonmasterx69420). Changes
  from anyone else come in as pull requests and are reviewed by a committer before they are merged.
- Approvers: [dungeonmasterx69420](https://github.com/dungeonmasterx69420), the owner of this
  repository. Every signing request is approved by hand before it is signed.

All team members use two-factor sign-in on GitHub and on SignPath.

## Privacy policy

This program will not transfer any information to other networked systems unless specifically
requested by the user or the person installing or operating it.

The only network requests it makes are listed in the [Privacy section of the README](README.md#privacy):
the kill-zone.net tab of Open Demo reads the public match list and downloads a demo when you ask for
one, and the installed version checks this repository's GitHub Releases for updates. No information
about you, your demos or your videos is sent anywhere.
