# Security policy

## Supported versions

Only the latest release gets security fixes. The installed version updates itself; portable copies
need to be replaced by hand.

## Reporting a vulnerability

Please do not open a public issue for a security problem. Report it privately through GitHub:
[Report a vulnerability](https://github.com/dungeonmasterx69420/kill-zone-studio/security/advisories/new)
(Security tab of this repository, "Report a vulnerability").

Include what you found, how to reproduce it (for example a crafted demo file), and what an attacker
could do with it. Once a fix is released, the advisory is published with credit to you unless you
ask not to be named.

## Scope

Things that are in scope:

- the local server the program runs on 127.0.0.1 (for example a web page that can reach it);
- parsing of demo files and game files (crashes are bugs; code execution or file access outside the
  folders the program uses is a vulnerability);
- the update mechanism of the installed version;
- the kill-zone.net match list and demo downloads (for example a crafted zip or page).

The builds are not code-signed yet. Only download them from this repository's Releases page, or
build them yourself from source.
