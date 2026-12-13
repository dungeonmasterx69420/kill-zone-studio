# Changelog

All notable changes to this project are listed here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## [1.3.0] - 2026-12-13

### Added

- Camera paths on the Edit screen. Turn on the fly camera (F), fly to a spot with W A S D and the
  mouse, and press C (or "Add camera key") to drop a key at the playhead. Move the playhead, fly
  somewhere else, drop another: the camera flies from key to key, easing in at the first and out
  at the last. Place, direction and field of view all move smoothly through the keys. One key by
  itself is a still camera, and there is no minimum number of keys.
- The path is drawn in the 3D view while the fly camera is on: a line through the keys, a square
  for each key and a dot where the camera is at the playhead. Drag a square to move that key.
  Press Play to see the movie through the path camera, exactly as it will be exported.
- Keys show as diamonds on the camera lane of the timeline. Click one to go to it, drag it to
  change its time (it stops at its neighbours), press Delete to remove it. With the playhead on a
  key, "Add camera key" stores the fly camera over it. Undo and redo cover all of it.
- Each camera key has its own field of view (10 to 150, 90 is the game's normal view).

### Changed

- Zoom is now field of view keys ("Add field of view key", or V, on the Edit screen in first
  person). The picture is drawn at the zoomed field of view instead of being enlarged afterwards,
  so it stays sharp, and it stacks with a scope's own zoom. The "Field of view" effect button adds
  a ready zoom in, hold and zoom out that you can reshape key by key.
- Zooms in edits from earlier versions become field of view keys the first time the demo is
  opened, with the same amount of zoom and the same ease in and out. A zoom that aimed at a point
  away from the middle of the picture now zooms into the middle, because a field of view cannot
  aim off centre. Still free cameras become camera paths with one key. The old data is left on
  the PC as a backup.

### Fixed

First batch of fixes from comparing the Studio with the game itself, frame by frame, on the same
moments of the same demos.

- Your own weapon now plays its firing animation and shows its muzzle flash. The game plays both
  from the shot itself, which the Studio did not read. The USP without its silencer flashes too,
  and a pistol's last round leaves the slide back.
- The weapon in hand sits where the game draws it: one unit lower, it stays put on the screen while
  the recoil settles instead of sinking, and it sways with your steps.
- The weapon and sleeve glow for a moment after each shot, the way the game lights them.
- A muzzle flash lasts one frame, as in the game.
- The Galil and the Famas no longer throw black blobs and yellow streaks into the air: their
  bullets went off in random directions because these two weapons store their recoil differently.
- No more bright bullet trails. The game draws none for ordinary shots.
- Sparks and wall dust from bullet hits are the size and brightness the game shows.
- Grenade blasts are no longer too bright, their smoke is nearly black and hides the fire behind
  it, as in the game.
- The radar is drawn in exported videos. It follows your `cl_radartype` (solid or see-through) and
  shows what the game shows: your team mates, the bomb carrier in red, and for terrorists the bomb.
- The ammo count is back on demos from servers that send an empty weapon message after every shot.
- HUD pictures go through the game's gamma setting like everything else, so the solid radar has
  the game's green.
- The weapon and hands take the colour of the sunlight they are in, as in the game. In the sun of
  de_mirage they came out nearly white.
- When you die, the view shows your own body and the black bars top and bottom, as the game does.
- The sniper scope's circle is the game's size, with black all round it.
- Blood no longer hangs in front of the camera after you are hit: the drops scatter and fall.
- Smoke grenade clouds thin out and end when the game's do: the outer puffs after about 16 seconds,
  the inner ones after about 26, and they are never fully solid. Small puffs rise from the grenade
  while it smokes.
- Shell casings fly the way the game throws them: your own leave the weapon's ejection port and
  cross the view, each weapon with its own speed and spin. The numbers are the game's own.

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
