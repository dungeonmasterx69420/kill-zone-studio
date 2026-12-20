# Changelog

All notable changes to this project are listed here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [3.1.0] - 2026-12-20

### Removed

- The Trainer, with its Steam sign-in, kill-zone.net stats, Practice tab and practice config.
  The program is the same as 2.0.0 again, with no sign-in. A Steam ID saved by 3.0.0 stays in
  the data folder unused, and a `kz_practice.cfg` it wrote stays in `cstrike` until you delete it.

## [3.0.0] - 2026-12-18

### Added

- The Trainer, a fourth screen next to Clips, Edit and Export. It reviews the signed-in player's
  own play in the open demo and finds what went wrong in every round, with 22 fixed rules in four
  groups:
  - aim and movement: shooting while moving, stopping too late, shooting in the air, crosshair
    away from the enemy, long sprays at range, slow reaction;
  - deaths and duels: peeking more than one enemy, peeking again while hurt, dying while
    reloading, dying with a grenade in hand, losing a fight you had the edge in, peeking a held
    angle without utility;
  - teamplay: deaths nobody traded, missed trades, stacking one bomb site, late rotations;
  - utility and economy: flashing your team, flashes that blinded nobody, dying with grenades
    unused, HE grenades that did no damage, buys out of step with the team, weapons lost in a lost
    round.
  No AI and no API keys: the same demo always gives the same review. Every finding shows its
  numbers and the limits they were held against, keeps what happened apart from what to do
  instead, says whether it is measured or estimated, and only blames what the player could know
  at the time. A rule a demo has no data for is listed as "not checked" with the reason.
  Warmup, knife and restart rounds are skipped.
- Steam sign-in for the Trainer (Steam OpenID in the player's own browser, no Steam Web API key).
  The program never sees the password; only the Steam ID is kept, on the PC, until "Sign out".
  The Trainer finds the player by the Steam ID in the demo, or for a demo without Steam IDs by
  kill-zone.net's player pages, never by name alone, and opens only the signed-in player's own
  review. Someone not in the demo, or not signed in, gets a plain message and no review.
- The Rounds tab: every round with side, result, kills and whether the player died, and its
  findings, the most costly first, with a filter for the four groups. Clicking a finding plays it
  from about 3 s before until shortly after, in first person, with Play again, Slow motion, the
  enemy's view and the next and previous finding (N and Shift+N). A proof overlay draws the
  finding's numbers and boxes the players it is about while it plays; it is never in a video.
  Findings are marked on the round strip and the scrubber on this screen only.
- kill-zone.net stats next to the review: the demo's counts beside the match page's, each side
  counted its own way, and the player's own page. The pages are read from the site's HTML, saved,
  and used again without a connection; the review never needs them.
- The Practice tab: habits ranked by cost times how often, and a drill card for the worst three
  with the player's own moments to play, steps with minutes, what counts as passed and what to
  watch for next match. "Save practice config..." shows `kz_practice.cfg` and writes it into
  `cstrike` only on Save, for a local server on the map just played: stock CS 1.6 commands only,
  each with a comment, no bots and no key, mouse, video or sound changes. It never replaces a file
  it did not write and never touches `config.cfg`, `autoexec.cfg`, `userconfig.cfg` or
  `server.cfg`.

### Changed

- Leaving the Trainer puts back the time, camera, watched player, speed and x-ray of the demo.
  Watching demos, Clips, Edit and Export work as in 2.0.0, with no sign-in and no connection.

## [2.0.0] - 2026-12-17

### Added

- A start-up splash: a small camcorder screen with a REC light, a tape counter and loading lines,
  which tears out like a tape when the main window is ready. While it plays, the installed
  version checks for a new release for up to 3 seconds. If there is one it asks "Update now" or
  "Later"; "Update now" shows the download on the splash, then installs and restarts, and a
  failed download offers "Retry". Settings has a switch to turn the splash off.
- Grenades the demo never shows are put back. A demo carries at most 256 objects at a time, and on
  maps full of props a newly thrown grenade often does not fit: the game then plays its bounces
  and the pop but draws nothing. The Studio now draws it from the thrower's throw (16 units ahead
  of the eye) through every bounce the demo recorded to where it went off, for flashbangs, HE and
  smoke grenades, in HLTV demos and your own recordings.
- The radio icon over a team mate's head when they use a radio command, as the server sends it:
  it stays over the player, plays its frames once a second and goes when its time is up or when
  the server takes it away.
- The map's own painted marks and signs (its infodecals). The game puts them on while the map
  loads and keeps them through every round, under bullet marks and sprays; the Studio left them
  out.

### Changed

- Updates no longer download or install on their own, and nothing pops up while the program is
  open. The check every 4 hours only changes the update line in Settings, which now has a
  "Download update" button.
- The view in your own recordings now trails the demo the way the game's playback does: the game
  reads each recorded frame on the first frame it draws after it and shows the view from 20 ms
  before that, so how far it trails depends on how often it draws. The Studio works this out for
  the frame rate of the video it makes, which brings the view to within a few milliseconds of the
  game's. Shots, sounds and weapon animations still come when they are read, ahead of the view, as
  in the game.
- Lighting of players and weapons:
  - The sun comes from the light settings the demo's server sent, not from the map file. The two
    can disagree: on de_tuscan the map's keys give a steep sun, but the game's is flat.
  - Away from the sun, models take the floor's light before any brightness curve, one light cell
    under them, as the engine does, instead of a smoothed and curved value.
  - Dynamic lights (muzzle flashes, explosions) add to that light as the engine does: the shade
    follows the strength of the combined light direction, not its brightest colour.
- Maps with random tiling textures (names starting with "-0" to "-9") now pick a variant for each
  surface from the engine's table, by the surface's place on the texture, instead of the one named
  in the map file. The game draws that table at random each time it starts, so the variants can
  still differ from one game launch to the next.
- Zooming in your own recordings follows your own game, which the demo keeps in your recorded view
  frames, instead of the server: the AWP now stays zoomed as long as it did for you. The scope
  goes with your HUD's zoom, one frame before the picture's, so for one frame the picture is still
  zoomed without the scope, as in the game.
- Your own shells fly out with the speed your game gave them, which the demo keeps in your own
  shot events, instead of the speed worked out from your movement.
- Explosion fire sprites (HE grenades, the C4 and the ones a server sends) start 10 units up and
  rise 8 units a second, as in the game.

- The HUD of your own recordings follows the game in more places, each read from the game's
  client library and checked against clips of the game:
  - The money turns green after a gain and red after a purchase and fades back to orange over
    5 seconds, with the amount gained or spent shown above it for 2.5 seconds when the server
    asks for it (the kill reward, a purchase).
  - The weapon menu is drawn while you pick a weapon by number key: the five rows along the top,
    the open row with its weapons and how many rounds of each you carry, the picked one
    highlighted. It follows your hud_fastswitch.
  - What you buy or pick up is listed on the right for hud_drawhistory_time seconds (5 when your
    config does not set it): ammo with the number of rounds, weapons, armour and other items.
  - The line about the player under your crosshair ("Enemy: arc", "Friend: name  Health: 87%"),
    bottom left or in the middle as your hud_centerid says, in that player's team colour.
  - The kill feed shows the names as they were when the kill happened, so a server's kill-assist
    name ("jean + zywoo") is shown like in the game.
  - The icons on the left are the ones the server sends, in the game's order and colours, so
    the armour reminder after a respawn is shown too, and an icon the server sets to blink (the
    C4 in a bomb site, the armour reminder) blinks red.
  - The round clock is not drawn from the plant until the next round, as in the game, instead of
    a blinking C4 or a red 0:00. From 30 seconds left it flips between full red and orange, faster
    as the time runs out, and it keeps counting down after a round ends.
  - In the freeze time the round clock counts down to the last time the server sent, as the game
    does, so at some round starts it no longer shows a second more than the game.
- The weapon menu sounds: with hud_fastswitch on, the next and previous weapon keys switch at once
  with the sound of picking a row, as in the game.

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
