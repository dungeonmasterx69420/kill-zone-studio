# Changelog

All notable changes to this project are listed here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## [1.2.0] - 2026-12-12

### Changed

- Making a video is now three screens, picked at the top of the window: Clips, Edit and Export.
  - Clips: watch the demo, set where each clip starts and ends, keep the ones you want for the
    movie or throw them away. A single clip can go straight to Export.
  - Edit: the kept clips on one timeline. Split, trim, delete and reorder them; the clips after a
    change close up by themselves, and a clip's effects move with it. The effects (x-ray, zoom,
    speed, HUD, camera) and the transitions between clips live here. Kills, deaths and bomb moments
    are marked on the timeline.
  - Export: format, size, frame rate and the export itself, for the movie or for one clip.
- Editor keys on the Edit screen: J / K / L to play backwards, stop and play forwards, I / O for a
  range, Q / W to trim to the playhead, M for a marker, the arrow keys for one frame, Delete to
  remove and close up.
- Edits saved by earlier versions are converted the first time a demo is opened: trims stay on the
  clips, a stitched list becomes the movie, and effects and cuts go with their clip. The old data
  is left on the PC as a backup.

### Added

- Undo and redo (Ctrl + Z, Ctrl + Y) for everything done to clips and the movie.
- The pieces of a clip can be put in any order on the timeline.

## [1.1.0] - 2026-12-11

### Added

- First-person weapon animations for every player, not only the one who recorded the demo: drawing
  a weapon, reloads (shotguns shell by shell), pulling the pin and throwing grenades, knife slashes
  and stabs, and planting the bomb. Shots cycle through the weapon's shot animations.

### Changed

- Lighting uses the gamma and brightness from your own Counter-Strike config, with the game's own
  formula, so dark corners look as bright as they do in the game.
- Smoke grenade clouds are built like the game builds them: puffs thrown outward plus two rings
  around the grenade. They last about 30 seconds and thin out at the edges as in the game. Each
  grenade used to draw two clouds on top of each other.

## [1.0.2] - 2026-12-11

### Fixed

- Checking for updates no longer fails with "unexpected error". Copies of 1.0.0 and 1.0.1 cannot
  find this update by themselves: install 1.0.2 once by hand, later updates arrive on their own.

## [1.0.1] - 2026-12-11

### Fixed

- X-ray now shows players hidden inside or behind smoke, not only players behind walls.
- Dropped guns and the bomb no longer float in the air; they rest on the floor.

## [1.0.0] - 2026-12-10

First public open-source release.

### Added

- 3D demo viewer for Counter-Strike 1.6 demos (own recordings and HLTV demos, protocol 48), drawn
  from the user's installed game files: map, players, weapons, grenades, effects and the CS 1.6 HUD.
  First person, chase and free cameras, x-ray, round strip, kill and round navigation.
- Automatic clip detection per player: multi-kills (2K, 3K, 4K, ACE), won clutches and special kills
  (headshot, wallbang, noscope, through smoke, jump shot), plus clips marked by hand.
- Raw clip export to MP4 (H.264 + AAC) at 1920x1080, 1280x720 or 1440x1080, 60 or 30 fps, and export
  as a trimmed `.dem` demo file.
- Optional editing tools: trim, split, delete pieces, x-ray, zoom, slow motion and speed ramps, HUD
  and camera changes over a range, and stitching clips with transitions.
- Windows installer (per user, updates itself from GitHub Releases) and portable zip.
- kill-zone.net tab in Open Demo: lists the matches of the kill-zone.net pug stats site and downloads
  and opens their HLTV demos, with progress and Stop.
- No account or sign-in needed. Own demos open and export without any connection; the only network
  requests are the kill-zone.net tab and the update check of the installed version.

[1.0.1]: https://github.com/dungeonmasterx69420/kill-zone-studio/releases/tag/v1.0.1
[1.0.0]: https://github.com/dungeonmasterx69420/kill-zone-studio/releases/tag/v1.0.0
