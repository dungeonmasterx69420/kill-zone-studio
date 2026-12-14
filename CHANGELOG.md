# Changelog

All notable changes to this project are listed here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## [1.7.0] - 2026-12-14

### Added

- A server's own files. A demo lists the maps, models, sounds and sprites its server required.
  They are read from your game folders as before (cstrike_downloads included). Files that are in
  no game folder are now fetched from the download address the demo names, while the demo opens,
  so a demo from a server you never joined shows that server's map, weapon models and sprites and
  plays its sounds. Fetched files go into the program's own folder, never into the game folder.
  Only maps, models, sounds, sprites, a map's texture files and its sky pictures are fetched,
  never programs or scripts, at most 64 MB a file, and only from addresses on the internet.
  "Get missing server files" in Settings turns it off, and "Delete fetched files" next to it
  removes what was fetched.
- What cannot be found falls back to the stock file: a weapon model becomes the stock model of
  that weapon, a player model the stock model of the player's team. "Server files missing" at the
  top of the window opens the list: each missing file, what is shown in its place and why it
  could not be fetched.
- Sounds a server plays through a command in the player's game (a round end jingle, an intro, a
  beep before the match: spk, speak and play) are heard in your own recordings. On the comparison
  clips the round end sound of one server now starts at the same moment as in the game and within
  about 1 dB of it.
- A render queue on the Export screen. "Add to queue" lines up the movie or the clip with the
  format and settings picked at that moment, and "Render all" renders everything in the queue,
  one export after another, under one progress bar. An entry keeps what it was when it was
  added, so you can go on editing. Entries can be moved up and down, removed and tried again; a
  failed one does not stop the others, and Cancel stops the one that is rendering and leaves the
  rest in line. The queue is kept when the program closes, and it can hold exports of several
  demos: it opens each demo itself when its turn comes. (A demo you dropped into the window
  has to be open for its entries to render.)
- Footage settings for people who finish in their own editor: sizes up to 3840 x 2160, 30, 60,
  120 or 240 frames a second, three quality steps (Normal is what exports had before; High and
  Highest double the bit rate each), and the HUD of the whole video as edited, as kill feed and
  crosshair only, or off. Only what your PC can encode is offered: the program tries every size
  and frame rate once when the Export screen is first shown and greys out the rest.
- Vertical video: 1080 x 1920 and 2160 x 3840, drawn from the 3D scene at that shape, not cut out
  of a wide picture. By default it is the middle of what the player saw, as tall as the game's
  picture; "View" opens the angle in two steps. The HUD is laid out for the tall screen at the
  size it has in the game, and the view on the Export screen shows the framing you will get.

## [1.6.0] - 2026-12-14

### Added

- Motion blur on the Edit screen, as a camera makes it. Every frame of the video is the average
  of up to 64 moments of the demo, the way people record the game at 1000 frames a second and
  blend it down, so fast turns smear and what stands still stays sharp. One slider, Amount, sets
  how long the shutter is open: 50% is the look of a film camera, 100% the most blur. It follows
  the speed line (slow motion blurs less, as it would through a camera), and the HUD is never
  blurred.
- Focus on the Edit screen: real depth of field. A player or a fixed distance is in focus and
  things nearer and farther blur as through a lens, also behind smoke and glass and with the x-ray
  on. Locked on a player, the focus follows their head. Focus keys pull it from one player or
  distance to another, easing in and out: G or "Add focus key" puts a key at the playhead, a
  double click on the Focus lane puts one at the mouse, and each key has its own strength. The
  weapon in hand stays sharp.
- Both are effects with a lane of their own on the timeline: add them to the picked clip or to a
  range like x-ray and HUD, drag them to move and resize them, and they go with their clip.
- While the movie is paused, the frame under the playhead is drawn the way the export will make
  it: first as before, then it sharpens up over a few moments. Playback on the Edit screen leaves
  motion blur and focus out so that it keeps up.
- "Blur quality" on the Export screen: Fast, Good or Best (16, 32 or 64 pictures a frame). More is
  smoother and takes longer. Only frames with motion blur or focus take longer to export: 10
  seconds of video with both took about 40 seconds at Good on the development PC, against 3
  seconds without, and motion blur alone about 18 seconds.
- The sounds your own weapon makes while its animation plays, in your own recordings: magazine out
  and in and the bolt on a reload, the bolt of the AWP after a shot, the clicks of
  the C4 keypad while planting, the pin of a grenade, the slide and the silencer. The game makes
  these itself from the weapon model, so a demo holds no sound for them and the Studio played
  none.
- The sound of the weapon menu: the short tone on every number key that changes weapon, the step
  and the confirm sound when a row holds several weapons. It follows your own hud_fastswitch
  setting, as the game does when it plays the demo.
- Every radio call of your team ("Fire in the hole!", "Enemy spotted", "Roger that"). Until now
  only the lines at the start and the end of a round and the bomb lines were played, and the line
  at the start of a round was a guess.
- The map's own sounds: crickets on de_nuke, wind, machines. They loop as in the game and are
  picked up in the middle wherever playback or a clip starts.

### Changed

- Edits are saved in a new version, because 1.5 does not know motion blur and focus. An edit made
  in 1.5 opens unchanged, and the data as 1.5 saved it is left on the PC as a backup.

### Fixed

- The beeps of the planted bomb were cut short by bullet impacts and by each other, and the long
  beep before the explosion ended early. They now ring out as in the game.
- Your own footsteps were louder than everybody else's. The Studio read their volume and their
  reach the wrong way round.
- In an exported video the sound stayed at your body after you died. It now goes with the picture
  to the team mate you watch, so their shots are heard and shots near your body are not.
- A sound that the server stops by name no longer stops other sounds on the same channel.
- At the start of a new round the Studio played your team mates picking up their weapons at the
  spawn while you were still somewhere else. The game never starts a sound that is out of earshot
  at the moment it begins, and now the Studio does not either.

## [1.5.0] - 2026-12-14

### Added

- Ready-made camera moves on the Edit screen, under "Camera moves" next to the fly camera. One
  click adds the move at the playhead, with no keys to set:
  - "Orbit": the camera circles the player and keeps looking at them. Distance, height, how many
    degrees it turns, where it starts and which way round are sliders in its settings.
  - "Follow from behind": the camera stays behind and above the player and looks the way they
    look. Quick flicks of the player turn it over half a second instead of whipping it round.
  - "Push in on a kill": the first person view closes in on the kill nearest the playhead and
    opens up again after it. It is an ordinary field of view effect with three keys, so it can be
    changed like any other.
  - "Victim's view": the kill nearest the playhead through the eyes of the player who is killed.
- Orbit and follow go with the player as they move, can be put on the clip's player or on a player
  killed in the clip, and stay out of walls: next to one the camera moves in front of it. Like a
  camera path they show the player's own body, without the weapon in hand and the crosshair.
- "Turn into a camera path" in the settings of an orbit or a follow camera makes it a camera path
  that flies the same way, with a key about every 0.4 seconds, to change by hand.
- A Whiteout box next to the Scoreboard box. An HLTV demo does not hold what a player saw when a
  flashbang went off, so the game shows no whiteout there; the Studio works one out from the
  grenade. With the box off the picture stays as the game shows it. It is on unless you switch it
  off, and it works in the view and in exported videos. A whiteout the demo does hold (your own
  recordings) is always shown.

### Changed

- Edits are saved in a new version, because 1.4 does not know the orbit and follow cameras. An
  edit made in 1.4 opens unchanged, and the data as 1.4 saved it is left on the PC as a backup.

### Fixed

- Blood from a hit looks like the game's. A hit used to throw 14 small drops that stayed close to
  it. It now throws as many as the game does (more for a harder hit), they fly out as fast and as
  wide, are the game's size, one shade darker than the spray, and are gone after 1 to 2 seconds. A
  drop that reaches a wall falls down along it and stays on the floor.

## [1.4.0] - 2026-12-13

### Added

- A speed line for every clip on the Edit screen, in the timeline's Speed lane. Double click the
  lane (or press R at the playhead) to add a point, drag a point up or down for its speed and
  sideways for its time, drag the line between two points to change both. The speed goes from
  0.1x to 4x and is written on every flat stretch and next to the mouse while you drag.
- Each point has a handle on both sides that sets how long the speed eases into and out of it, so
  a change of speed can be a hard cut, a straight ramp or a soft curve.
- "Keep the clip's length": with the box ticked, changing one part of the speed line makes the
  rest of the clip faster or slower so that the clip stays as long as it was. When the 0.1x and
  4x limits do not allow it, the Edit screen says how long the clip is now and how long it was.
- "Slow the range" puts ready slow motion on the picked range (the whole clip without one), and
  "Reset" takes a clip back to normal speed.
- A Scoreboard box next to the Radar box. With it on, the game's scoreboard is drawn wherever the
  player held it open while recording, in the view and in exported videos. It is off unless you
  switch it on. The board is the game's own: server name, HP, Money, Score, Deaths and Latency, both
  teams and the spectators. The Steam avatar next to your own name is not drawn.

### Changed

- Slow motion and speed ramps are now the speed line instead of separate speed effects. Every
  frame of the video is still drawn from the demo at its own moment, so slow motion stays sharp
  at any speed.
- Speed effects in edits from earlier versions become speed lines the first time the demo is
  opened: the same speed over the same part of the clip, and the clip as long as it was. The old
  data is left on the PC as a backup.

### Fixed

Second batch of fixes from comparing the Studio with the game itself, frame by frame, on the same
moments of the same demos: other players, the map, and the player's own HUD.

- Other players move evenly. Between two updates from the server they used to stand still for a
  moment and then jump the whole step, which showed as a stutter in a 60 frames a second video.
  They are now on the line from one update to the next, as the game draws them.
- In your own recordings other players are drawn as far behind as the game draws them: one update
  plus your own `ex_interp` setting (read from your config, as the game clamps it). Against the
  game's recording of the same moment a running player was up to four frames ahead; now he is
  within a quarter of a frame.
- Thrown grenades, dropped weapons and other moving things follow the same rule, so a grenade in
  flight no longer moves in small jumps.
- Legs of other players follow the game's own rule. The game keeps a running state for every
  player's legs: the cycle goes on by the distance moved in all directions, wraps at the length of
  whichever leg animation is in use, runs on time while standing or in the air, and the legs turn
  towards the view gradually when the player stops. The Studio worked the stride out from the
  distance walked on the ground, which gave a different pose from the game at the same moment.
- A change of animation (aiming to shooting, shooting to reloading) blends over 0.2 seconds
  instead of snapping.
- Lamp glows fade with distance, keep their size on screen and are hidden when something is in
  front of them. On de_tuscan a lamp seen from far away washed a whole passage end out in white.
- Lights that the server has switched off stay dark. The Studio drew every light of a map as
  switched on. A flickering light is steady at its mean brightness.
- A model that a server hangs on a player (the rifle on the back that some servers add) is drawn
  on that player. It was drawn at the middle of the map instead.
- A dead body keeps the bomb pack or the defuse kit the player was carrying.
- HUD numbers and icons are as bright as the game's. The game adds them to the picture; the Studio
  laid them over it, which dimmed them most on bright ground. While you are blinded by a flashbang
  they now fade into the white as they do in the game.
- Kill feed lines stay as long as your own `hud_deathnotice_time` says (the game's 6 seconds when
  it is not set).
- Radio lines ("jean (RADIO): Fire in the hole!") and chat lines are drawn in exported videos, at
  the lower left, five at most, and they leave the screen when the game takes them away. Lines
  that a server prints with a sender of its own get the colour the game gives them.
- The game's lines in the middle of the screen are all there ("You must be standing on the ground
  to plant the C4!", "Defusing bomb WITH Defuse kit.", "darkk dropped the bomb"), in the game's
  colour, and each stays 2 seconds as in the game. They used to stay 3 to 5 seconds.
- The plant and defuse progress bar is drawn.
- The red marks around the crosshair that show where damage comes from are drawn.
- After you die: the black bars are the game's height, the top right also shows your money and
  the game's stopwatch, the clock reads as the game writes it (1:07), and the name line at the
  bottom follows the game ("jean (61)", then the team mate you watch with their health). "Press
  DUCK for Spectator Menu" is shown. The "Map:" line the game does not have is gone.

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
