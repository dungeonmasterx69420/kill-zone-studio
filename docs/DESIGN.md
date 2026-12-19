# Kill-Zone Demo Studio: design notes

A Windows program that opens Counter-Strike 1.6 demos (`.dem`, GoldSrc protocol 48), draws them
itself in 3D from the user's installed game files (the game is never started), and cuts raw clips
from them, with optional editing tools. It looks like CS 1.6's own menus (VGUI2 "Tracker" scheme) and in-game HUD.

## What it does

- Open Demo dialog with two tabs: "On this PC" lists the demos in `cstrike`, the download folder,
  any extra folders, the video folder and earlier kill-zone downloads (newest first); "Browse..."
  or drag and drop opens a `.dem` from anywhere. "kill-zone.net" lists the matches of
  https://nyc.kill-zone.net/stats/ and downloads a match's HLTV demo (a zip, unpacked into the
  download folder) before opening it.
- Network traffic, all of it: the kill-zone.net match list and demo downloads above; server files
  missing from the game folders ("A server's own files"); the update check of the installed
  program; the Trainer's Steam sign-in ("Steam sign-in") and its kill-zone.net pages
  ("kill-zone.net stats"). Nothing else goes out. The SteamID is only in the sign-in's confirmation
  to Steam (Steam's own reply, sent back to it); no request to kill-zone.net carries it.
- Parses the whole demo once (Web Worker, progress bar), then plays it with random access.
- 3D view: the map (BSP + WAD textures + lightmaps + sky), players (studio models with CS
  animations, held weapons), first-person weapon, grenades/bomb/doors, smoke clouds, explosions,
  corpses, and what shots and hits leave: bullet holes, wall puffs, sparks, shell casings,
  blood sprays, headshot blood jets, blood and scorch marks, spray logos, the pieces of broken
  crates, glass and grates, the light of explosions and muzzle flashes, the round shadow under
  players, and the flashbang whiteout (see "Bullets and blood" below). First person of any player (exact camera for the player who recorded), third
  person chase, free camera.
- X-ray toggle: players through walls in team colours (CS2 style glow).
- CS 1.6 HUD drawn from the game's own sprites: health, armor, clock, money, ammo, kill feed with
  weapon icons, crosshair, chat and radio lines, the game's centre messages, plant and defuse bar,
  damage marks, spectator panel, scoreboard.
- Playback bar like the CS2 demo viewer: play/pause, speed 0.25x-8x, previous/next round,
  previous/next kill, a round strip (one cell per round, winner colour, the watched player's kills
  as marks with 3K/4K/ACE badges); click a round to jump to its start (end of freeze time).
- Players panel: "All players" and both teams, K/D, kills this round; click a player to watch them
  and show their highlights, click them again (or "All players") to show everybody's.
- Kills-per-round table for the watched player and the rounds list, as two tabs under the players.
- The Trainer (a fourth screen, apart from the three below): the signed-in player's own play
  reviewed round by round, each finding played in the 3D view; see "The Trainer screen".
- Making a video is three screens, picked in the top bar (`StudioState.screen`): Clips, Edit,
  Export. The project of the open demo (`src/highlights/project.ts`) holds what all three work on.
  - Clips (`src/highlights/`): highlights are found automatically per player (`detect.ts`, numbers
    in `config.ts`): multi-kills (kills in a round at most `MULTIKILL_GAP` apart, one clip: 2K / 3K
    / 4K / ACE), won 1vX clutches, and single kills with a tag from `SPECIAL_KILLS` (headshot,
    wallbang, noscope, through smoke, jump shot). The user adds their own with mark in / mark out
    and "Add clip". A clip only has a rough cut here: its start and end, set with the handles of
    the timeline under the view (`timeline.ts`). A ticked clip is kept: it goes on the movie's
    timeline. A clip can be thrown away (and brought back), or sent straight to Export.
  - Edit (`src/edit/`): the movie timeline (`timeline.ts`) shows the kept clips one after another
    in movie time. It is magnetic: positions come from the render plan, so after a split, trim,
    delete or reorder everything closes up, and an item's effects and markers move with it. Under
    the clips, one lane per effect type (camera, field of view, focus, motion blur, x-ray, HUD) and
    the speed lane with each clip's speed line; between clips, the transition into each (hard cut by default,
    crossfade, fade to black, whip pan, zoom punch, glitch). Kills, deaths and bomb moments of each
    clip's player are marked. The right column (`tools.ts`) has the order of the clips, the camera
    tools (the fly camera, a camera key, a field of view key or a focus key at the playhead, and
    the ready-made camera moves), the effects of the picked clip and their settings, and its speed
    line. Camera paths are drawn in the 3D view (`pathview.ts`); see "Camera paths and field of
    view", "Ready-made camera moves", "The speed line" and "Motion blur and depth of field" below.
  - Export (`src/export/`): what is exported (the movie, or one clip by itself), format, size,
    frame rate, blur quality and the export.
  - Data (`types.ts`): a `Highlight` is a clip with its rough cut; a `MovieItem` is a continuous
    demo range of one clip on the timeline with its effects, its speed line and the transition
    into it; splitting an item makes two. Edits are data, changed by the pure functions of `edit.ts`, saved per demo
    in IndexedDB (`store.ts`, database "kzds-projects") and only rendered at export. Every change
    can be undone (`Project.undo`). Edits saved by 1.x (database "kzds-highlights", the edit on
    the highlight) are converted when the demo is opened (`convert.ts`) and the old database is
    never written, so it stays as a backup. Records are version 6 since 1.6 (an item can have
    motion blur and focus effects). Projects saved by 1.2 (record version 2) had zoom effects and
    still free cameras, and those of 1.2 and 1.3 (record version 3) had speed effects in place of
    the speed line; they are brought up to date when read. A project saved by 1.4 (record version
    4) or 1.5 (record version 5) is read as it is. Each is saved at once as version 6, so it
    happens once, and the record as the old version wrote it is copied first to the database
    "kzds-projects-1.2" (a version 2 record), "kzds-projects-1.3" (a version 3 record),
    "kzds-projects-1.4" (a version 4 record) or "kzds-projects-1.5" (a version 5 record), which the
    program never reads.
- Export to MP4 (H.264 + AAC) in the page: `src/clips/plan.ts` turns a render job (the movie's items)
  into output frames, `src/clips/compositor.ts` draws them (also the
  preview in the main view), WebCodecs encodes, `src/clips/mp4/` writes the MP4 and streams it to
  the server, which only writes the bytes into the video folder (`/api/export/file/*`). ffmpeg on
  the server is a fallback for pages without an H.264 encoder; players' PCs normally have no ffmpeg.

Two kinds of demos:

- Client recordings (the user's own): other players only exist in the demo while the server sent
  them to the recorder (PVS). `PlayerState.present` and `PlayerInfo.coverage` /
  `Highlight.coverage` expose this; the UI must say "not in this demo right now" instead
  of drawing a frozen player.
- HLTV demos (for example from kill-zone.net): `svc_hltv` mode 0 marks the demo as HLTV (`hltv` flag), there is
  no recorder (`recorderSlot` 0) and `svc_clientdata` has no body. Every player's health and money
  come from the HealthInfo, Account and HLTV user messages; `Timeline.healthAt` treats values
  before the end of freeze time as 100.

## Stack and layout

- TypeScript (strict), Three.js 0.187, Vite 8 (dev server + build), Node 22.18+ / 24 server. No
  other runtime dependencies besides electron-updater; please discuss in an issue before adding one.
- Imports use explicit `.ts` extensions. Only erasable TypeScript (no `enum`, `namespace`,
  parameter properties, decorators): `src/demo/**`, `server/**` and `tools/**` must run in plain
  Node (`node file.ts`) too.
- Installed program: Electron (`electron/main.ts`, built into `dist-electron/main.mjs` by
  `vite.electron.config.ts`; installer by electron-builder, settings in `package.json` "build").
  It runs the local API on 127.0.0.1 at a free port and shows the page at the fixed address
  http://kzds.localhost/, whose requests it passes to that server (`protocol.handle`), so the
  page's localStorage (kept per address) survives restarts. `electron/preload.cjs` gives the page
  `window.kzds` (folder pickers, version, updates; `src/ui/updates.ts`). Updates come from GitHub
  Releases through electron-updater (the installer only; the portable zip does not update
  itself); see `docs/RELEASING.md`.
- Without the installer: `server/main.ts` serves the built app on http://127.0.0.1:27080 and opens
  it in an Edge app window (`msedge --app=...`); `Demo Studio.cmd` starts it. During development
  `npm run dev` (Vite on http://127.0.0.1:5173) mounts the same API.
- Where files go (`server/paths.ts`): development keeps settings, temp files and the download
  index in `data/` and downloads in `data/demos` (or the folders set in `.env`, see
  `.env.example`). The installed program sets `KZDS_DATA_DIR` (%APPDATA%\Kill-Zone Demo Studio),
  `KZDS_VIDEOS_DIR` and `KZDS_DOWNLOADS_DIR` (Windows' real Videos and Downloads folders) before it
  loads the server; videos go to `Videos\Kill-Zone Demo Studio`, downloads to
  `Downloads\Kill-Zone Demo Studio`.

```
src/contract/   shared types and module interfaces
src/core/       gamefs.ts (game files over HTTP), goldsrc.ts (angles, camera, colours)
src/demo/       demo parser, timeline, analysis, worker
src/formats/    bsp, wad, tga, spr, hudtxt, mdl, hpk
src/render/map/ map geometry, lightmaps, sky, traces
src/render/     viewer, studio models, players, effects, x-ray
src/app/, src/ui/, index.html, src/main.ts   app shell and the CS 1.6 style UI
  src/app/kzapi.ts        client of the kill-zone routes
server/         the local API
  server/api.ts           routes, settings, demo list, request checks
  server/env.ts           loads .env when running from source
  server/export.ts        /api/export/* and /api/reveal
  server/gamedir.ts       finds the Half-Life folder (Steam registry and libraries, common folders;
                          real folder case, drive letter kept, \\server\share skipped)
  server/paths.ts         data, video and download folders
  server/sources/killzone.ts   kill-zone.net match list and demo downloads
  server/practice.ts      the Trainer's practice config (the one file written into the game folder)
  server/main.ts          the program without the installer (Edge app window)
electron/       installed program: main.ts, updatetext.ts, preload.cjs
src/hud/, src/audio/    CS 1.6 HUD and game sound
src/highlights/ highlight detection, the project (clips, movie, undo, saving), the Clips screen
src/edit/       the Edit screen: movie timeline and tools
src/export/     the Export screen
src/clips/      render and export engine
  src/clips/campath.ts    camera paths and field of view keys: the camera at a demo time
  src/clips/moves.ts      ready-made camera moves: the orbit and follow cameras at a demo time
  src/clips/speed.ts      the speed line: the speed at a demo time, demo time <-> video time
  src/clips/blur.ts       motion blur and depth of field: the pictures a frame is averaged from
  src/clips/focus.ts      depth of field: the focus at a demo time, the lens
  src/clips/mp4/          MP4 writer, WebCodecs encoders, upload to /api/export/file/*
tools/          node scripts (parse-demo.ts, detect-highlights.ts, map checks, make-icon.py)
test/           unit tests (*.test.ts, run with npm test) and browser test pages (served by Vite at /test/...)
```

## Conventions

- GoldSrc coordinates everywhere, also inside Three.js (Z up, inches). See `src/core/goldsrc.ts`:
  `angleVectors`, `orientCamera`, `verticalFov` (CS fov is horizontal at 4:3), `eyeOrigin`.
- Game files come through `GameFS.read(path)` (`src/core/gamefs.ts`); paths are game-relative and
  lower case: `maps/de_dust2.bsp`, `cstrike.wad`, `models/player/gign/gign.mdl`, `sprites/hud.txt`,
  `sound/weapons/ak47-1.wav`, `gfx/env/desup.tga`, `resource/TrackerScheme.res`. The server searches
  `cstrike`, `cstrike_downloads`, `valve`, `valve_downloads` under `StudioConfig.gameDir`, the
  Half-Life folder found by `server/gamedir.ts` or chosen in Settings (usually
  `C:\Program Files (x86)\Steam\steamapps\common\Half-Life`). `/api/config` answers
  `gameFound: false` when no Counter-Strike 1.6 is there.
- Rendering is a pure function of its inputs (snapshot, camera, options.time). Never read
  `performance.now()` inside render/draw code: the exporter renders frames slower or faster than
  real time and must get identical pictures.
- Team colours: T `rgb(255,64,64)`, CT `rgb(153,204,255)` (the game's own). HUD colour
  `rgb(255,160,0)`.
- No placeholder art pretending to be final: if something can't be drawn yet, draw nothing and log it.

## The player's own HUD

`CsHud.draw` draws onto the frame itself. The game adds its HUD sprites to the picture (colour
times alpha / 255, added), and that only comes out right on the picture: the compositor draws the
HUD straight onto the layer, and the live view copies the 3D frame onto the overlay canvas first.
On an empty see-through canvas the same sprites would darken what is under them.

Sizes: the HUD keeps the share of the screen it has in the game at 800x600 (`HudOptions.scale`),
so a 1280x960 export shows sprites 1.6 times the size of a 1280x960 game. Text uses the font size
the game's scheme files give for 600 lines (EngineFont 15, Default 13, CreditsFont 20), which makes
it 1.5 times the game's at 960 lines (16 and 14 there). Places follow the same rule.

What the recorder's game showed besides the numbers comes from the demo (`src/demo/hudextra.ts`,
handed out by the timeline) and is timed by plain functions in `src/hud/hudlogic.ts`. The numbers
were read out of the game's client library; the function they come from is named in the code.

- Chat lines (CHudSayText): chat (SayText), radio lines and chat prints (TextMsg). Five lines, the
  first always at the same height. The top line goes `hud_saytext_time` seconds (5) after the first
  line went onto an empty screen and then every 5 seconds while lines are left, so what is on
  screen depends on the whole demo before it: `chatScroll` replays it from the start. A sender
  number above the player slots is coloured by the team the server gave that number, grey when it
  gave none.
- Middle of the screen (TextMsg for the centre): colour 255 180 30, 0.35 down the screen, 2
  seconds, no fade, the newest wins. A line that is a server's own text (not one of the game's
  strings) takes the place but is not drawn.
- Kill feed: a line stays `hud_deathnotice_time` of the player's config, four lines at most.
- Progress bar (BarTime, BarTime2): half the screen wide, 10 high, 64 below the middle, the frame
  added at 80 of 255 and the filling at 160.
- Damage marks (Damage message, `sprites/640_pain.spr`): a side counts from a share of 0.3, shows
  while its strength is above 0.4 and loses 2 a second; damage from 50 units or nearer lights all
  four.
- Hint line (HudTextArgs): 40 255 40, 0.7 down the screen, a letter every 0.01 s, held 6 s for the
  spectator menu hint and 5 s otherwise, 0.7 s fade.
- Spectator panel while the recorder is dead: bars 64 of 480 high at 196 of 255 black; scores,
  money and clock at the top right; the name line is rewritten only when a health report for the
  watched player arrives (SpecHealth2, SpecHealth), as in the game.
- Scoreboard (`HudOptions.recordedScoreboard`, the Scoreboard box): drawn where the demo's command
  frames have `+showscores` .. `-showscores`. Row height by the number of players (21, 15 or 11
  units of 1/480 of the height). The game puts each team's mean latency in the other team's line;
  so does the Studio.

- Money (CHudAccountBalance, Money message): the change is the new amount less the one the HUD
  had, and ResetHUD sets that back to 0. After a change the colour goes from green (gain) or red
  (spent) back to orange and the brightness from 228 to 100 over 5 s. With the message's second
  byte set the change is drawn above the money with the plus or minus sprite for 2.5 s.
- Round clock (CHudRoundTimer): seconds are cut, not rounded, so 0:00 shows for the last second.
  From 30 seconds it flips to red (255 16 16 at full brightness) and back every 0.8 s, 0.4 s from
  20, 0.2 s from 10, 0.1 s from 5 and 0.05 s from 2. It is not drawn while IsBombPlanted(): from a
  BombDrop with the planted flag to the next ShowTimer, nothing else clears it, so a player's
  demo from a server that sends no ShowTimer has no clock after the first plant, as in the game.
  For an HLTV demo the next RoundTime brings it back. It keeps counting after the round ends.
  The RoundTime message only stores its value and the next Draw adds the time, so only the last
  one in a frame counts. At a round start servers often send the freeze time and then, with the
  player's ResetHUD, the whole seconds left (15, then 14): the game's freeze clock then reaches
  0:00 a second before the freeze ends, and so does the Studio's (`freezeClockEnd`).
- Status icons (CHudStatusIcons, StatusIcon): every icon the server switches on, with the colour it
  sends, in list order: an icon keeps its place or takes the first free one (`statusIconList`),
  drawn upward from the middle at x 5, 5 apart. Status 2 blinks, red 250 0 0 and the icon's colour
  by turns, 0.1 s each (the C4 in a bomb site, the armour reminder after a respawn).
- Status line (CHudStatusBar, StatusText and StatusValue): the server's text has parts split by
  line breaks, each starting with the number of the value that must be set; %p is a player's name
  and gives the line his team colour, %c Friend / Enemy / Hostage, %h Health, %i a number.
  hud_centerid 0: x 10, 2.75 number heights above the bottom; else centred, hud_centerid lines
  below the middle. Yellow 255 178 0 otherwise. Not drawn while spectating.
- Weapon menu (CHudAmmo::DrawWList): the key handling is `weaponMenuSteps`, shared with the menu
  sounds. Row headers at y 10 from x 138 (70 below 640 wide), 5 apart; the open row is as wide as
  its weapon pictures (170), each 45 high and 5 apart, drawn at 192 (128 and red when out of
  ammo) with the selection frame on the picked one, and the rounds bar 20 x 4 at x + 10, y + 3;
  the other rows show a 20 x 20 box per weapon at 128 (red at 96 when empty).
- Pickup list (HistoryResource, AmmoPickup, WeapPickup, ItemPickup): a row per pickup from the
  bottom right, row n at H - (50 n + 162), `hud_drawhistory_time` seconds each, brightness 80 per
  second left (at most 255). Rows restart at the bottom when the list is empty or the next row
  would start less than 100 from the top; ammo of 0 rounds is left out.
- Kill feed names: the game copies both names when the kill message comes, so the names are taken
  in message order, not by time (`deathNoticeNames`), cut to 31 bytes.

The game shows the ammo count of a demo when the server's CurWeapon message arrives, not at the
shot: it does not predict the clip while it plays a demo. The Studio does the same.

Apart from that freeze time second, the round clock of the comparison clips is sometimes a
second off the game's. That is the rig, not the Studio: the rig skips ahead with `startmovie` at 4 frames a second, so the game reads a
RoundTime that arrives during the skip on the next quarter second and its clock runs up to a
quarter second late. The Studio anchors the clock at the message's own time.

## Camera paths and field of view

A camera effect of a movie item is first person of a player (`pov`, `victim`) or a camera path
(`path`). A path is a list of keys, each `{ id, time, origin, angles, fov }`: a demo time, a place,
GoldSrc angles and the CS fov at 4:3 (90 = normal). A field of view effect (`fov`) is a list of
`{ id, time, fov }` for the first person view. Both kinds of effect span from their first key to
their last (`start` / `end` follow the keys, `fitKeys` in `src/highlights/edit.ts`); with a single
key they hold that key over the span they were given, so one camera key is a still camera. Keys
are demo times of their item: they stay put when the item is trimmed or moved, and a split gives
both halves a copy of an effect that crosses it, with every key, so the motion goes on over the cut.

`src/clips/campath.ts` works the camera out, as a pure function of demo time (no clock, no state,
no DOM), so the preview and the export get the same picture:

- place: a centripetal Catmull-Rom curve through the keys' places. How far along it the camera is
  comes from a monotone cubic of time through the keys' times with both ends at rest: the camera
  is on key i at key i's time, the speed has no jumps at the keys, it eases in at the first key
  and out at the last, and it never runs backwards;
- direction: a cubic quaternion curve (Kim, Kim and Shin's Hermite form) between neighbouring
  keys, the shortest way round, with the turning speed at each key taken from its neighbours and
  zero at both ends. Like HLAE's camera paths this can roll the picture a little between two keys
  that differ in both yaw and pitch;
- field of view: a monotone cubic through the keys' values, at rest at both ends, never past a
  key's value.

The planner (`src/clips/plan.ts`) evaluates a path per frame at the frame's demo time and hands
the viewer a free camera with that fov (`CameraSpec` mode `free` with `fov`); a field of view
effect becomes `LayerSpec.fov`, which goes to the viewer as `RenderOptions.fov`. The field of view
changes the 3D picture only: the HUD is drawn over it unchanged.

Scopes: in first person the demo already has a fov of its own while a player is scoped. The key's
field of view multiplies with it (`combineFov`: the two enlargements multiply), so a key of 90
leaves a scoped shot as it is and a key of 45 makes the picture about 2.4 times larger scoped or
not. The first person weapon is hidden by the demo's own fov only (`CameraPlan.demoFov`), never by
a key. A path camera has its fov in its own keys; field of view effects do nothing while one is on.

Zoom effects of 1.x and 1.2 (the 2D picture enlarged into a point) are gone: `convert.ts` turns
each into field of view keys with the same enlargement in the middle of the picture
(fov = 2 atan(tan(45 deg) / amount)), placed so the ease in and out take the same time on screen
(the old ease was counted in output seconds, so the item's speed effects decide where the keys go
in the demo). The point a zoom aimed at cannot be kept, since a field of view always zooms into the
middle. A still free camera becomes a path with one key.

On the Edit screen the fly camera (F, `Project.setFly`) looks at the movie's moment from a camera
the user flies with W A S D and the mouse, as on the Clips screen. It is `StudioState.camera` in
free mode while `StudioApp.flyPreview` is set; the preview asks `JobSourceOptions.lookFrom` every
frame and draws the clip under the playhead from that camera, without HUD or transition, and
`pathview.ts` draws the paths over it: a line, a square per key with a tick the way the key looks,
and a dot where the path camera is. A square can be dragged: the key moves in the view plane. The
exporter never passes `lookFrom`, and while the movie plays the preview is always the movie itself,
so neither an export nor the path camera's own picture can show the paths. "Add camera key" (C)
stores the fly camera at the playhead, replacing a key that is there (`MIN_KEY_GAP`); the first
key of an item makes its path, later ones join the picked path, else the one the playhead is in,
else the nearest. Picking a key puts the playhead on it and the fly camera in it.

## Ready-made camera moves

The Edit screen's "Camera moves" add a camera move at the playhead in one click
(`Project.addMove`, `makeMove` in `src/highlights/edit.ts`). Two of them are camera modes of their
own, set by `move` on the camera effect (`CameraMove`: `distance`, `height`, and for an orbit
`startAngle` and `turn`), on the player in `slot`: the clip's player or a player killed in it.

- Orbit (`orbit`): the camera circles the player `distance` units from the head along the ground
  and `height` units above it, and looks at the head. Angle 0 is behind the player as the player
  faces when the effect starts, 90 at the player's right, 180 in front; the camera starts at
  `startAngle` and turns `turn` degrees over the effect's span at an even speed, counter-clockwise
  seen from above when `turn` is positive. New: 110 units away, 20 up, half a turn from behind.
- Follow from behind (`follow`): the camera is `distance` units behind the head and `height` above
  it and looks the way the player looks, at a point 10 units over the head. Its direction is the
  player's yaw averaged over the half second before the frame (`smoothYaw`: 65 readings, the
  middle of the window counting most), so a flick turns the camera over half a second. New: 90
  units behind, 24 up.
- Push in on a kill: an ordinary field of view effect with three keys around the item's kill
  nearest the playhead (`pushInKeys`: 90 a second and a half before the kill, 60 at the kill, 90
  again 0.6 seconds after it). Without a kill in the item it closes in on the playhead.
- Victim's view: a `victim` camera effect on the player killed in that kill, from 2 seconds before
  the kill to 0.3 seconds after it.

`src/clips/moves.ts` works the orbit and follow cameras out as pure functions of demo time: the
place comes from where the player's head is at that time, and nothing is kept from one frame to
the next, so scrubbing and an export that renders frames in any order get the same camera. What
they need from the demo and the map comes in as a `MoveWorld` (`moveWorld` in
`src/render/camera.ts`): the head is the eye point of that player's first person view, and after
a death it sinks to the body over half a second. Both cameras stay out of walls: a line is traced
through the map from the head to the place the camera wants, and when it hits, the camera stops 8
units in front of what it hit (`pullIn`). Next to a wall that brings the camera close to the
player.

The planner (`planJob(job, world)`) resolves a move per frame into a free camera, as it does a
path, so everything after it (the viewer, the HUD rule for cameras that are not first person, the
listener of the sound) treats both alike: no weapon in hand, no crosshair, and the player's own
body is drawn. A plan made without a `MoveWorld` (layouts) has the same times and shows the
clip's first person in place of a move.

"Turn into a camera path" (`moveToPath`) puts a key about every 0.4 seconds along the move (and at
least one per 90 degrees of an orbit) with the camera the move has there, and makes the effect a
`path`. The path is on the move's camera at every key and eases in and out at its two ends; where
the wall pull-in changes the camera's distance at once, the path runs smoothly between the two
keys instead.

## The speed line

A movie item has one speed line (`MovieItem.speed`, a `SpeedLine`): a list of points, each
`{ id, time, speed, easeIn, easeOut }`, and the flag `keepLength`. A point is a demo time of its
item and a speed in demo seconds per second of video (0.1 to 4, 1 = normal, less = slow motion).
The item plays at the first point's speed before it and at the last point's after it, so one point
sets the speed of the whole item and no points is normal speed. Two points at the same time are a
hard change. Slow motion and speed ramps are the same thing: a slow stretch is four points
(normal, slow, slow, normal).

`src/clips/speed.ts` works the speed out, as a pure function of the line (no clock, no state, no
DOM):

- between two neighbours the speed goes from one to the other and never leaves the range between
  them. `easeOut` of the first and `easeIn` of the second are the handles: the demo seconds over
  which the change picks up after the first point and settles before the second (the rate of
  change rises from nothing, holds, falls back to nothing). Handles of 0 give a straight ramp, two
  handles that fill the stretch one smooth S, and handles too long for the stretch are shortened
  together;
- for the two clocks the line is cut into straight pieces (an ease into pieces of about 4 ms of
  demo). On a straight piece the video seconds are a logarithm of the speeds and the way back is
  an exponential, so demo time <-> video time is exact both ways, continuous and never runs
  backwards. `speedSegments` gives those pieces for a demo range and `outputLength` the video
  seconds the range takes.

The planner (`src/clips/plan.ts`) takes its segments from there (`buildSegments`), so the preview,
the exporter and the sound all use one clock. Every output frame is drawn at its own demo time:
slow motion is more frames of the demo, never frames mixed together. Camera paths, field of view
keys, x-ray and HUD effects, kills and markers are demo times and follow the line through the
plan. The sound plays at the speed of the picture as before (`src/clips/audioplan.ts` hands the
mixer the same clock: pitch follows the speed, and above 2x the game sound is silent).

Edits are the pure functions of `src/highlights/speedline.ts`:

- a point moves in time as far as its neighbours and inside its item, its speed is kept to two
  decimals inside 0.1 to 4, a handle reaches as far as the neighbour on its side;
- a new point takes the speed the line has at its time, so the line stays as it was until the
  point is moved; `slowStretch` makes a range a slow stretch at half the speed it had, eased over
  0.15 s at each end, in place of the points that were inside it;
- a split divides the line at the cut (`splitSpeedLine`): the first half keeps the points before
  the cut and the first one at or after it, the second half the last one at or before it and the
  points after. The point across the cut is what shapes the stretch that is cut, so the two halves
  together play exactly as the whole did. A trim leaves the points where they are, like effects:
  the line is cut where the item now ends, and the points outside come back when the item is
  trimmed out again. Delete and reorder take the line along with its item;
- keep the clip's length (`keepLength`): with the flag on, after any edit of the line (a point's
  speed, time or handle, a point added or removed, a slow stretch) the item must still take the
  video seconds it took before the edit. The points being edited stay as set; the speed of every
  other point is multiplied by one common factor, each kept inside 0.1 to 4, and the factor is the
  one that gives the length back. When no factor can (no other point, the others have no say
  inside the item, or they reach a limit first) they go as far as they can and
  `Project.speedNote` says so: the Edit screen shows the length the item has and the one it had.
  A drag is applied step by step to the line it began with (`Project.speedEditStart` /
  `speedEditStep`), so it can go to a limit and come back without the length drifting. A trim is
  not an edit of the line and changes the length as always.

On the Edit screen the speed lane (`src/edit/timeline.ts`) draws each item's line on a scale where
half and double speed are the same distance from normal, with the speed written on every flat
stretch ("0.25x") and next to the mouse during a drag. A point is dragged up and down for its
speed and sideways for its time (one direction at a time until the mouse has gone 8 pixels the
other way, Shift keeps to one; it snaps to normal speed), the line between two points is dragged
up and down to change both, a double click on the lane or R at the playhead adds a point, Delete
removes the picked one. The picked point has a round handle on each side that has a neighbour:
pulled away from the point the ease gets longer. The tools (`src/edit/tools.ts`) have "Add
point", "Slow the range" (the whole clip without a range), "Reset", the "Keep the clip's length"
box and, for the picked point, its speed and both handles as numbers.

Speed effects of 1.x, 1.2 and 1.3 (`{ type: 'speed', speed, ramp }` over a span, stepped ramps at
its edges, the slowest winning where two overlapped) are gone: `speedLineOf` in `convert.ts`
turns an item's speed effects into its line. Every span at one speed becomes a flat stretch
between two points at the same demo times, a ramp of 0 a hard change, and a stepped ramp the eased
stretch between the flat ones on either side of it, with one handle fitted so that it takes the
same time on screen as the steps did (counted inside the item when the item cuts the ramp). The
item comes out as long as it was to within a millisecond. Where the old plan cannot be told that
way (the ramps of two overlapping effects crossing each other) the line repeats the old steps one
by one, with many points but exactly the old speed at every moment.

## Motion blur and depth of field

Two effects of a movie item, both made the same way: a frame that has one is not one picture of
the demo but the average of several (the samples), each drawn in full by the viewer. That is what
people do with the game itself (record at 1000 frames a second and blend down), and it is right
for everything in the picture by construction: see-through things like smoke and glass, the
x-ray, and the edge of a sharp thing in front of a blurred one. A blur worked out afterwards from
a depth picture gets none of those right, and smoke least of all, since the game draws it as flat
pictures that have no depth.

- Motion blur (`{ type: 'blur', shutter }`): `shutter` is the share of the frame time the shutter
  is open (0.5 = the 180 degree shutter of a film camera, 1 = the whole frame, 0 = off). Each
  sample is a moment inside that time before the frame's own. The moment is counted in video time
  (`sampleTime` in `src/clips/blur.ts`) and taken through the render plan like any video time
  (`JobPlan.sampleLayer`), so the demo time between samples follows the speed line: at 0.25x a
  frame blurs a quarter of the demo time it blurs at normal speed, as a camera filming the slowed
  scene would. A sample is a whole layer of its own moment: the camera of a path or a move, the
  field of view, the x-ray and the place of a player in focus all move with it. Samples stay
  inside their item, and they do not reach back past a switch of camera inside the item
  (`PlannedPiece.cameraSince`), so a cut stays a cut.
- Depth of field (`{ type: 'focus', keys }`): a key is a demo time with what is in focus (`slot`: a
  player, whose head the focus follows; 0: `distance` units in front of the camera) and a
  `strength` (0 to 1). `src/clips/focus.ts` gives the focus at a demo time: on each key's target
  at its time, pulled from one target to the next in between (a cubic at rest at both keys, even
  in 1 / distance as on a real lens, with both targets read at the frame's own time), the strength
  eased through the keys like a field of view. Unlike a field of view effect a focus effect keeps
  the span it was given: its first key holds from its start and its last to its end, so "on this
  player, then pull to that one" is two keys. The planner looks the players up through the same
  `MoveWorld` as the camera moves and hands the viewer the targets as places (`FocusSpec`); the
  viewer, which knows where the camera really is, takes the depth of the target along the way the
  camera looks as the focus distance (`focusDepth`), so the target is sharp wherever it is in the
  picture.
- The lens: each sample is drawn from a point of a disc around the camera, and its picture is
  sheared so that the plane at the focus distance does not move (`lensShift`, applied in
  `Viewer.applyLens`: the camera moves along its own right and up, and the projection's third
  column takes the shear). Averaged, a thing at the focus distance is sharp and a thing at depth z
  is spread over a circle of radius lens * |1/z - 1/focus| times the focal length. The disc's
  radius (`lensRadius`) is the one that blurs far things by 2 % of the picture height at full
  strength, whatever the focus distance and the field of view, but never more than 8 units
  (`LENS_MAX`). That limit is a quarter of a player's width: a wider lens sees round a player in
  front of the focus, who then fades away instead of going soft. So with the focus far away the
  background blurs less than with a near focus, as with a real camera. Next to a wall a sample's
  camera stops 5 units in front of it (`lensRoom`, a trace through the map), so no sample looks
  out of a wall.
- The weapon in hand is not put through the lens. A real lens would smear a thing 20 units from it
  over half the picture, and in first person the weapon is the one thing that has to stay
  readable; it is drawn from the middle of the lens in every sample and stays sharp. It does get
  motion blur, from its own animation. The HUD gets neither: the samples are averaged first and
  the HUD is drawn once on the result.

The samples (`blurSamples`): the shutter time is cut into as many steps as there are samples and
each is used once, so with the shutter fully open the samples of neighbouring frames follow each
other evenly; the lens points are a sunflower, moved so that its middle is the middle of the
lens. Every frame uses the same ones, so nothing shimmers. They are drawn in an order (moments in
bit-reversed order, lens points from the middle outwards) in which any first few cover both the
shutter time and the lens.

How many: the Export screen's "Blur quality" is the count for a frame with depth of field (16, 32
or 64; `RenderJob.output.samples`), because the lens has to be covered whatever is in the picture.
A frame with motion blur alone takes as many as the picture moves while the shutter is open, one
per two pixels at 720 lines, at least 8 and at most the count (`motionSamples`; the compositor
compares the camera at both ends of the shutter time, through a scope too). Most frames of a clip
hardly move, so this is what keeps an export with motion blur fast. Frames with neither effect
are drawn once, as always.

The viewer does the averaging (`ViewerApi.blend`, `src/render/viewer.ts`): each sample is drawn
onto the canvas as any frame, copied into a texture and added to a 32 bit float texture; the sum
divided by the count is drawn back onto the canvas. A sum in floats gives every sample its full
weight however many there are, which mixing 8 bit pictures one over the other does not. The
samples are mixed as the picture's own values (gamma space), as frame blending of recorded frames
does. `RenderOptions.frameTime` tells the viewer how long a frame of the video is, so a muzzle
flash (which the game shows for one drawn frame) lasts one frame of the video however many
samples that frame is made of. Samples that differ only in their point of the lens (depth of
field without motion blur) show the same scene: after the first the viewer leaves the scene as it
is and only moves the camera.

Three ways to draw (`BlendMode` in `src/clips/compositor.ts`): an export draws every sample of
every frame; playback draws one picture per frame without either effect, because it has to keep
up; the paused preview draws that one picture when a frame is first shown (so scrubbing costs
what it did) and then adds samples for 24 ms per screen refresh, showing the average as it grows,
until all are in. It then holds the finished picture and only redraws the HUD on it. A seek is a
new frame and an edit a new source, so both start it again. The paused frame ends as exactly the
picture the export makes, at the size of the view. The fly camera's view has neither effect.

What it costs, measured on the development PC (10 seconds of 1280x720 at 60 frames a second, one
first person clip with a lot of movement; a 1920x1080 export took the same time, the work is in
filling the scene, not in the pixels):

| | Fast (16) | Good (32) | Best (64) |
|---|---|---|---|
| No motion blur or focus | 3 s | 3 s | 3 s |
| Motion blur 50 % | 13 s | 18 s | 20 s |
| Motion blur 100 % | | 25 s | |
| Focus | | 26 s | |
| Motion blur 50 % and focus | 26 s | 40 s | 91 s |

On the Edit screen both are range effects with a lane each. Motion blur has one slider (Amount).
A focus effect shows a diamond per key; G or "Add focus key" puts a key at the playhead with the
target and strength the focus has there, a double click on the Focus lane does the same at the
mouse, and the key's settings pick the player or the distance and the strength. A new focus
effect starts on the player killed first in its range (on the clip's own player under a path or
a move camera), at a fixed distance when nobody was killed.

## Export formats, vertical video and the render queue

What an export makes is `RenderJob.output`: `{ width, height, fps, crf, samples?, hud?, view? }`.
The lists the Export screen offers, and everything else about them that is plain numbers, are in
`src/clips/output.ts` (no DOM, tested in Node).

- Sizes (`OUTPUT_SIZES`): 1280 x 720, 1920 x 1080, 2560 x 1440, 3840 x 2160; 4:3: 1440 x 1080,
  2880 x 2160; vertical (9:16): 1080 x 1920, 2160 x 3840. Frame rates (`OUTPUT_FPS`): 30, 60, 120,
  240.
- Quality (`QUALITY_STEPS`): Normal, High, Highest are `crf` 18, 12 and 6, and each step doubles
  the bit rate (`videoBitrate` in `src/clips/mp4/codec.ts`: 20, 40 and 80 Mbit/s at 1920 x 1080,
  60 fps). No video is asked to spend more than 240 Mbit/s (`MAX_VIDEO_BITRATE`). The level a
  stream declares is the lowest one that allows its size, frame rate and bit rate (`avcLevel`).
- HUD (`output.hud`, `hudForMode`): `edit` leaves the HUD as the clips' own HUD effects make it,
  `feed` keeps the kill feed and the crosshair (with the scope), `off` draws none. The planner
  applies it to every layer after the clip's HUD effects, so it only takes parts away. The radar,
  chat, centre text, scoreboard and spectator panel belong to the status part and go with it.
- Saved settings (`readOutput`): the localStorage entry "kzds.highlights.output" is read field by
  field, and a field that is missing or unknown gets its default. Settings saved by 1.6 have no
  `hud` and no `view` and are read as they are.

Which formats the Export screen offers depends on the PC. The first time the screen is shown,
every size at every frame rate is tried with a real one-frame encode (`encoderOffers` in
`src/clips/mp4/webcodecs.ts`, about twelve seconds in the background on the development PC), and
what the encoder refuses is greyed out, with one line that says why. A size larger than the
graphics card's largest drawing buffer is greyed out too. When nothing at all encodes in the page
(exports then go through ffmpeg) nothing is greyed out.

Measured on the development PC (GeForce RTX 2070, Chromium 156), H.264 High, hardware and software
asked for separately, each with `VideoEncoder.isConfigSupported` and a real encode of six frames.

| Size | 30 fps | 60 fps | 120 fps | 240 fps |
|---|---|---|---|---|
| 1280 x 720 | hardware | hardware | hardware | software |
| 1920 x 1080, 1440 x 1080, 1080 x 1920 | hardware | hardware | hardware | software |
| 2560 x 1440 | hardware | software | software | software |
| 3840 x 2160, 2880 x 2160, 2160 x 3840 | hardware | software | software | software |

"hardware" means both encoders took it and the export uses the hardware one; "software" means the
hardware encoder refused and Chromium's own encoder took it. So every combination works on that
PC, and nothing was refused by both. HEVC (`hvc1`) was accepted by the hardware encoder for
exactly the formats H.264 was and by no software encoder; AV1 (`av01`) by the software encoder
only, for every format. Neither adds a format H.264 lacks, so the MP4 writer still writes H.264
only.

Two things the encoders get wrong are checked for when an export starts (the top of
`webcodecs.ts`):

- a hardware encoder asked for more bits than it can spend may fall back to a low rate without
  saying so (9 Mbit/s for 80 asked at 1920 x 1080, 60 fps; 26 for 133 asked at 120 fps). Above
  the Normal quality a hardware configuration first encodes half a second of noise
  (`deliveredRate`), and one that gives less than half the rate asked for is passed over for the
  software encoder;
- Chromium's software encoder shares the bits out as if a video had at most 60 frames a second,
  so it spent 1.9 times the rate asked for at 120 fps and 3.5 times at 240 fps, and wrote the
  level of the 60 fps video into the stream. `softwareOverspend` measures the factor once per
  frame rate on a small picture and the rate asked for is divided by it; `raiseAvcLevel` puts the
  level the picture needs into the avcC record. An encoder without that limit measures 1 and is
  left alone.

With both in place the files come out at the rate the Quality list shows, to within about 15 %.
Export times for a 5 second first person clip on that PC: 1920 x 1080 at 60 fps 1.8 s (hardware),
1920 x 1080 at 240 fps 9 s, 3840 x 2160 at 60 fps 9.2 s, at 120 fps 16.5 s and at 240 fps 31 s
(software; 146 Mbit/s, level 6.1).

### Vertical pictures

The viewer draws at the output's own shape and keeps the game's vertical field of view whatever
the shape (`verticalFov`: CS fov 90 is horizontal at 4:3). A 9:16 picture is therefore the middle
column of what the player saw, as tall as the game's picture and 46 degrees across, with nothing
cropped out of finished pixels.

- View (`output.view`, `VIEW_STEPS`): "As in the game" is that picture. "Wide" and "Widest" open
  the angle by 4/3 and 16/9 (the tangent of the half angle, both ways): 59 and 74 degrees across.
  At the widest step the picture is as wide as the game's picture is tall, and as tall as a 16:9
  game picture is wide. The compositor hands the factor to the viewer (`RenderOptions.widen`),
  which opens the camera of the scene by it. The picture that is drawn decides, not the job: the
  same job drawn into the 16:9 view of the Edit screen is not widened.
- The weapon in hand keeps the game's own projection at every step. Its model ends just below the
  game's picture, so a wider angle would show where the arm stops. Shell casings and tracers,
  which start at the weapon but are drawn in the scene, start a little nearer the middle of a
  widened picture than the weapon is.
- HUD: the HUD's scale is `min(height / 600, width / 800)` (`hudScale` in `src/hud/hudlogic.ts`),
  so a picture of 4:3 or wider is laid out as before and a narrower one is laid out by its width:
  the virtual screen is 800 wide and as tall as the shape makes it, and every part is placed from
  its own corner or edge. What the game sizes by the screen's height (the fonts, the scoreboard,
  the spectator bars, the kill feed's distance from the top) is sized by `hudLines`, the height
  of the 4:3 screen of that width. The scoreboard is centred top to bottom, and the spectator
  panel's name line is measured from the lower edge.
- The sniper scope is the one part that belongs to the 3D picture: its circle keeps its share of
  the picture's height, so the sides of a vertical picture cut it at "As in the game", and it
  shrinks with the View (`HudOptions.widen`) until the whole circle is inside at "Widest".
- On the Export screen the view is letterboxed to the shape of the video that will be made
  (`StudioApp.viewShape`, set by the project), so the preview shows the framing of the export.
  The small picture in the export dialogs is 144 x 256 for a vertical frame (`thumbSize`).

Transitions, x-ray, motion blur and depth of field work in pixels of the frame or in the viewer
and need nothing for a tall shape.

### The render queue

`src/export/queue.ts` is the queue as data (no DOM, tested in Node), `queuerun.ts` runs it and
`queuestore.ts` keeps it in IndexedDB (database "kzds-export-queue", one record
`{ version: 1, entries }`; a record of another version is not read).

- "Add to queue" makes a `QueueEntry` of what the Export screen shows: the render job of a video,
  or the parts of a demo file export, copied whole. The copy holds every clip, edit and setting,
  so nothing done to the project afterwards changes it. An entry also keeps the path of its demo.
- States: waiting, rendering (with its progress), done (with the file), failed (with the reason),
  cancelled. An entry that was rendering when the program closed is read back as waiting.
- "Render all" renders the waiting entries under one progress dialog. A failed entry is marked and
  the next one starts. Cancel stops the entry that is rendering and leaves the rest waiting.
- Order (`nextToRender`): the entries of the open demo first, in list order, then the first
  waiting entry of another demo, whose demo is opened with `openDemo` between two exports (a demo
  cannot be opened while one runs). So a demo is loaded once however the list is ordered. At the
  end of a run the demo that was open before it is opened again.
- A demo that was dropped into the window has no path to open it from (`reopen: false`). Its
  entries are rendered while that demo is the open one and passed over otherwise, and their line
  in the list says so.

## Other players between updates

What the game's client adds when it draws another player, and where the Studio does the same.

- Place (`Timeline.motionAt` in `src/demo/timeline.ts`). A player's state arrives in updates, in
  these demos one every second frame. The game draws him on the line between two updates, at its
  own clock minus `ex_interp`; that clock runs one update behind the newest one, and the places
  are stamped with the player's animation time, which is a little older than the packet. So in a
  player's own recording another player is drawn one update interval + `ex_interp` - the age of
  the stamp behind the arrival of an update (about 0.02 s with `ex_interp` 0.01). The viewer's
  `ex_interp` comes from their config (`src/app/netcvars.ts`, clamped as the game clamps it:
  at least 1 / `cl_updaterate`, at most 0.1). The player who recorded is not delayed, and in HLTV
  demos nothing is added, because there the watched player is delayed just like the others.
  Measured on the comparison rig (own-glock): the shirt of a running player fits the game's
  recording within a quarter of a frame. Grenades, dropped weapons and doors use the same delay
  (`entitiesAt`); between two states that follow each other within 0.15 s they are on the line
  from one to the next.
- Legs (`src/render/gait.ts`, from the game's StudioEstimateGait and StudioProcessGait). The
  game keeps a state per player: the yaw of the legs, the frame of the leg cycle and where he was
  drawn last. Every drawn frame: the step from the last place gives the speed (three axes; below
  5 units a second it is standing); moving, the legs face the way he moves; standing, they turn
  towards the view by `dt * 4` of the difference; more than 120 degrees from the view they turn
  around and the cycle runs backwards; the cycle advances by distance / the sequence's stride
  when the leg sequence has one and by time otherwise, and wraps at the length of the sequence in
  use. The state is never reset, not even while the player is out of sight. To keep the picture a
  function of demo time the state is worked out once per player along the demo's own frames (the
  frames the recording player's game drew) and looked up from there (`playerGait`). The exact
  stride at a moment depends on every frame drawn before it, so two playbacks of one demo in the
  game do not show the same stride either; the rule is the game's, the phase cannot be.
  `setGaitClock` lets the comparison rig follow the frame times of one particular recording.
- Change of sequence (`playerPoseExt` in `src/render/players.ts`). For 0.2 s after the upper
  body's sequence changes, the pose the old sequence had at that moment is blended out.
- A player without a leg sequence (dying) keeps the plain pose: body at the view yaw.
- An entity that follows a player (movetype 12, the player's slot as its aim entity; some servers
  hang a rifle on the back this way) is drawn with the game's StudioMergeBones: its bones named
  like a bone of the player take that bone's place (`followBones`), only while the player is
  drawn. Its own origin is not used.
- Dead bodies (ClCorpse): the game makes a body from every message and keeps it until the round
  restarts; with the default `cl_corpsestay` nothing fades or sinks before that. The body value
  in the message is the dead player's own (1 = bomb pack or defuse kit). On the comparison rig
  bodies made while the game skips ahead in 0.25 s steps are missing from the game's picture:
  the game lets a new body fall onto the floor with a 36 unit probe, and at steps that long it
  falls through. That is the rig, not the game as anybody plays or watches it.

## Glows and light styles

- A sprite in glow mode (render mode 3, lamps made with `env_glow`) is drawn the way the game's
  GlowBlend does it (`glowBlend` in `src/render/effects.ts`): nothing when more than 8 units of
  the line from the eye to it are blocked, otherwise 19000 / distance squared of its brightness
  (5 % to 100 %) and distance / 200 of its size, without a depth test. Render effect 14 keeps
  brightness and size.
- The demo carries the server's light style patterns (`svc_lightstyle`, `Timeline.lightStyles`).
  The patterns the demo starts with scale each style of a face's lightmap (`lightStyleScale`:
  "m" normal, "a" off, no pattern 256 / 264). A pattern that changes over time is taken at its
  mean, and a light switched during the demo keeps its first state.

## Bullets and blood

The game draws most bullet effects on the client from the weapon event alone, so the viewer does
the same. `ShotEvent` carries the event's spread (`fparam1/2`) and punch angle (`iparam1/2`);
`src/render/bullets.ts` walks each bullet through the map as `EV_HLDM_FireBullets` does (view
angles + punch + spread, penetration per weapon and bullet kind, texture type from
`sound/materials.txt`, players and solid brush entities in the way), and `src/render/effects.ts`
draws what the game's effect code spawns with the engine's numbers: a bullet hole (`{shot1-5`, `{bproof1`, `{break1-3`) plus an exit hole behind thin walls,
dust and sparks, and the wall puff sprite tinted by the material. Shells are `src/render/shells.ts`
(the weapon event, or the game's `Brass` message for AWP / Scout / pump shotgun). The per-shot
work (bullet paths, shell flights) lives in `src/render/shotsim.ts` so the picture and the
sound use the same results.

From the server's own messages: blood spray and drops (`TE_BLOODSPRITE`), the headshot jet
(`TE_BLOODSTREAM`), blood and scorch marks (`TE_WORLDDECAL` / `TE_DECAL`), grenade spark
showers (`TE_SPARKS`), helmet sparks (`TE_STREAK_SPLASH`).

Decals come from `decals.wad` (`src/render/decals.ts`) and are placed like the engine's
`R_DecalNode`: `MapModel.decalPolys` (`src/render/map/surfaces.ts`) cuts the decal to every
face within 4 units, along the face's own texture axes, one decal texel per world unit. They are wiped at the game's
`decal_reset` event and at every round start, and the newest 600 are kept. Marks on doors and
crates are stored in the entity's space and move with it. A mark takes the light of the wall under
it (`MapModel.lightOnLine`), as the game draws decals under the lightmap.

Spray logos (`TE_PLAYERDECAL`): the picture is not in the demo. The server announces each
player's logo by the MD5 of its file (`svc_customization`, kept as effect `logo`), and the game
stores the files it received in `cstrike/custom.hpk` (`src/formats/hpk.ts`). `SprayLogos` in
`src/render/decals.ts` draws a logo when the demo names the MD5 and this PC's `custom.hpk` has
it, which is also when the game would draw it on playback; the recorder's own logo, when it was
not announced, is `cstrike/tempdecal.wad`. A logo stays through round restarts until the same
player sprays again.

Broken crates, glass and vent grates (`TE_BREAKMODEL`): `breakPieces` in `src/render/shells.ts`
follows `R_BreakModel` (one piece per 12 x 12 units of surface, 100 at most, a random submodel
of the gib model, half gravity, fade out after their life).

Light: `src/render/dlights.ts`. Every `TE_EXPLOSION` makes the engine's two dynamic lights (a
200 unit flash for one frame, a 150 unit glow that shrinks by 200 a second) and `TE_DLIGHT` is
drawn as sent; they brighten the lightmap in the world shader (`R_AddDynamicLights`, before the
light curve) and the models near them (`ModelLighting.dlights`). A firing gun makes an entity
light at its muzzle (24 units, 255 192 64, 0.05 s) that lights models only, per vertex in the
studio shader; a gun with its silencer on makes none. An explosion also throws 15 bright specks
upward (`R_FlickerParticles`).

Flashbang whiteout: the recorded `ScreenFade` is used when the camera is the recorder's screen.
For every other view (all of an HLTV demo), `src/render/flashblind.ts` works the fade out the way
the server does (`RadiusFlash`: 1500 units, line of sight, facing or not, stacking). On
a real de_inferno client demo it gives the five recorded fades within 1 % (durations 4.10 / 5.64 / 11.24 s
against 4.05 / 5.58 / 11.16 recorded). The game shows no whiteout where the demo holds none, so
the worked-out one can be switched off (`RenderOptions.flashWhiteout`, the Whiteout box).

Blood of a hit (`TE_BLOODSPRITE`): `src/render/blood.ts` follows the engine's `R_BloodSprite`.
One roll of 1 to 3 is added to the palette colour sent; the spray takes that entry and the drops
the one before it. The drops: the sent size plus two rolls of 1 to 8 of them, from the hit at
-96 to 95 units a second sideways and -32 to 95 up, half gravity, size / 25 to size / 15 large,
1 to 2 seconds. A drop loses all its speed where it touches the world: it stays on a floor and
falls straight down from a wall. Both sprites face the camera without roll.

Client-made sounds (`src/audio/worldsounds.ts`, added to the sound list while preloading): the
material sound of every bullet that lands (`EV_HLDM_PlayTextureSound`: concrete uses
`player/pl_step1-2`, wood `debris/wood1-3`, ...) and a ricochet for every second one on average,
the bounces of shells and broken pieces (`CL_TempEntPlaySound`), and the `weapons/explode3-5`
bang of `TE_EXPLOSION`. The flesh sound is played only when blood was sent near the bullet's end.

The recorder's own sounds the demo holds no sound for (`src/audio/ownsounds.ts`, also added while
preloading). The weapon in hand: event 5004 of the weapon model's sequences, placed from the
demo's weapon animation frames as `R_StudioClientEvents` does it (frame / fps after the animation
started, dropped when another animation took over first or the weapon is not drawn). The weapon
menu of the HUD: the tones of `WeaponsResource::SelectSlot` and `CHudAmmo::Think`, replayed from
the demo's command frames (`slotN`, `+attack`, `cancelselect`) with the weapons carried (client
data `weapons`), the text menus that take the number keys (`ShowMenu`) and the viewer's
`hud_fastswitch`. Radio: every `SendAudio` message as the line or file it names.

The map's sounds (`svc_spawnstaticsound`, ambient_generic) are ordinary entries of the sound
list; the ones that came while the map loaded start with the demo. A file with a loop point
plays until the server stops it, so `GameAudio` keeps the stretch each loop plays and joins it
in progress when playback or an export starts in the middle. Channel rule (`silences` in
`catalog.ts`): a new sound replaces the one on its entity and channel, except on `CHAN_AUTO` and
`CHAN_STATIC`; a stop ends only the file it names.

Random rolls are hashed from the event's index, never `Math.random`, so a frame is the same
every time. Not drawn: the flashlight (`EF_DIMLIGHT`), `TE_ELIGHT`, decals lit by dynamic lights,
and a spray logo whose picture this PC never received.

## A server's own files

A demo starts with the list of files the server required of the player (`svc_resourcelist`) and,
when the server has one, the address players download missing files from (`svc_resourcelocation`,
the server's `sv_downloadurl`). The parser keeps both: `DemoTimeline.resources.files` (every file
with its type, its name in the server's own spelling and its size) and `resources.downloadUrl`.

`src/core/serverfiles.ts` holds the rules, with no DOM and no Node in it so the page, the local
server and the tests share them:

- `neededFiles(resources)`: the files the program can use, each once. Sounds are listed without
  their `sound/` folder; decals (texture names of decals.wad), event scripts, `*N` map parts and
  `!` sentence names are not files.
- `kindOf(path)`: map (`maps/*.bsp`), wad (`*.wad`), model (`models/**.mdl`), sprite
  (`sprites/**.spr`), sound (`sound/**.wav`), sky (`gfx/env/*.tga|bmp`), or null. Only these kinds
  are ever fetched. A program, script or config file has no kind.
- `looksLike(kind, firstBytes)`: a fetched file must start the way its kind does (BSP version 30,
  `WAD3`, `IDST` / `IDSQ`, `IDSP`, `RIFF....WAVE`, `BM` or a plausible TGA header). A web server's
  error page sent with status 200 fails this.
- `stockModelPath(path)` and `teamModelPath(team)`: what stands in for a model that is not there.

Opening a demo (`src/app/loaddemo.ts`, step 3 of 6, `src/app/serverfiles.ts`): the page posts the
needed paths to `/api/content/check`, which answers the ones no search folder has. With a download
address and the setting on, it posts those to `/api/content/fetch` and polls the job until it ends;
Cancel in the loading dialog stops the job. The result is `StudioApp.serverFiles`: the address, the
files still missing (with the reason and the stand-in) and the files fetched. Texture files are
only reported as missing when the loaded map lacks textures, because servers list texture files
that nobody has and no map needs. The top bar shows "N server files missing" (or "fetched"); a
click opens the list (`src/ui/serverfiles.ts`).

The local server (`server/content.ts`) saves fetched files in `<data>/server-files/<game path>`
(lower case) and `/api/file` searches that folder after cstrike, cstrike_downloads, valve and
valve_downloads. It is one folder for every server, like the game's own cstrike_downloads: the
first file saved under a path is the one used. `<data>/server-files.json` records where each file
came from. Fetched files never go into the game folders.

The address comes out of a file from somewhere else, so it is not trusted:

- http and https only, no user name in it, and only hosts on the internet. An IP address of this
  PC or the local network is refused, a redirect is checked again (three at most), and the
  connection itself only goes to public addresses (the DNS lookup of the request filters them), so
  a name that resolves to a local address cannot be reached either.
- A file is asked for under the exact name the server wrote (its case matters on a file host) and
  saved under the lower case game path, which must be the same path. The path has to be of a
  fetchable kind and stay inside the folder (no `..`, drive letters or reserved names).
- 64 MB a file and 512 MB a demo at most, 4 files at a time, written as `<file>.part` and renamed
  after the check of its first bytes.
- The request is made the way the game makes it when a player joins: `User-Agent: Half-Life` and
  `Cache-Control: no-cache` (`GAME_REQUEST_HEADERS`, read from the engine's hw.dll), because file
  hosts of game servers are set up for that client. Nothing about the PC, the demo or the player
  is sent. Some hosts still refuse (403): they only serve players who are on the game server at
  that moment. Their files are listed as missing.

Stand-ins (`src/render/studio/cache.ts`, `src/render/players.ts`): a weapon model that is not there
loads the stock `v_` / `p_` / `w_` model of the weapon it is named after
(`models/x/p_knife_gold.mdl` gives `models/p_knife.mdl`); a player whose model is not there is
drawn with the model of his entity when that is another one, else with the stock model of his team
(urban, terror). Sprites and sounds have no stand-in. Every time a demo opens, files that were
missing before are asked for again (`GameFS.forgetMissing`, `StudioCache.retryMissing`,
`SpriteCache.retryMissing`).

Sounds by command: servers also play sounds by running a command in the player's game
(`svc_stufftext`). The parser keeps `spk`, `speak` and `play` (`DemoTimeline.commandSounds`), and
`commandSounds()` in `src/audio/ownsounds.ts` plans them as the engine plays them: on the player
himself, full volume, never cut. The text after `spk` is a sentence: a `!NAME` of sentences.txt, or
words of sound files without `.wav`, each in the folder of the last word that named one. `mp3`
commands are left out.

## Module interfaces (see src/contract/modules.ts for the exact types)

- **A demo**: `parseDemo(bytes, opts) -> TimelineData`, `createTimeline(data) -> DemoTimeline`,
  `timelineTransferables(data)`, `parseDemoInWorker(bytes, opts) -> Promise<DemoTimeline>`
  (`src/demo/client.ts` + `src/demo/worker.ts`), `killsByRound(tl, slot)`,
  `coverageOf(tl, slot, start, end)` (`src/demo/analysis.ts`).
- **B map**: `loadMap(fs, mapName, onProgress?) -> Promise<MapModel>` (`src/render/map/index.ts`);
  `parseSprite` (`src/formats/spr.ts`), `parseHudTxt` (`src/formats/hudtxt.ts`), `decodeTga`
  (`src/formats/tga.ts`), plus `bsp.ts`, `wad.ts`.
- **C viewer**: `class Viewer implements ViewerApi` (`src/render/viewer.ts`), constructor
  `(canvas: HTMLCanvasElement, fs: GameFS)`; `src/formats/mdl.ts`.
- **D app/UI/server**: `src/main.ts` boots the app; `src/app/` holds the `AppContext`
  implementation and `src/app/api.ts` (`ServerApiClient`); `src/ui/vgui.css` + widgets; `server/`.
- **E HUD/audio**: `loadHud(fs) -> Promise<CsHud>` (`src/hud/index.ts`); `class GameAudio
  implements GameAudioApi` (`src/audio/gameaudio.ts`), constructor `(fs: GameFS, tl: DemoTimeline)`.
- **F clips, edit, export**: `mountHighlights(hosts, app) -> Project` (`src/highlights/index.ts`)
  fills the panel hosts of the three screens; `detectHighlights(tl, map?) -> Highlight[]`
  (`src/highlights/detect.ts`); render jobs from movie items in `src/highlights/edit.ts`
  (`jobForItems`, `jobForClip`); `planJob(job)` (`src/clips/plan.ts`),
  `createJobSource(job, app) -> FrameSource` (`src/clips/compositor.ts`),
  `exportJob(job, app, onProgress, signal) -> Promise<ExportResult>` (`src/clips/exporter.ts`).

## Server API (`server/api.ts`, `server/export.ts`, `server/sources/killzone.ts`)

| Method | Path | Body / query | Result |
|---|---|---|---|
| GET | `/api/file?path=maps/de_dust2.bsp` | | game file bytes (the game folders, then the fetched server files) or 404; with `&optional=1` a missing file gives 204 with no body (`GameFS.readTextIfExists`, for the player's `.cfg` files) |
| GET | `/api/demos` | | `DemoEntry[]` newest first (cstrike, download folder, demo folders, video folder, earlier kill-zone downloads) |
| GET | `/api/demo?path=<full path or name>` | | demo bytes, only for demos in `/api/demos` |
| GET | `/api/config` | | `StudioConfig` plus `gameFound` |
| PUT | `/api/config` | JSON `Partial<StudioConfig>` | saved `StudioConfig` plus `gameFound`; 400 with a message for the Settings dialog |
| GET | `/api/gamedirs` | | Half-Life folders found on this PC, best first |
| POST | `/api/hello?id=` / `/api/bye?id=` | | 204; the page is open / closed (`server/main.ts` quits 10 s after the last one) |
| POST | `/api/export/file/begin` | JSON `ExportFileBegin` | `{ id, file }`; creates `<file>.part` in the video folder |
| POST | `/api/export/file/append?id=&at=` | bytes | 204; `at` must equal the bytes written so far |
| POST | `/api/export/file/write?id=&at=` | bytes | 204; rewrites bytes already written (MP4 header fields) |
| POST | `/api/export/file/finish?id=` | | `{ file, bytes }`; renames `.part` to the final name |
| POST | `/api/export/file/cancel?id=` | | 204; `.part` deleted (also sent as a beacon when the page closes) |
| POST | `/api/export/begin` | JSON `ExportBegin` | ffmpeg fallback: `{ id }`, starts ffmpeg reading image frames from a pipe |
| POST | `/api/export/frame?id=&n=` | JPEG or PNG bytes | 204; frames may arrive out of order, server writes them in order |
| POST | `/api/export/audio?id=` | WAV bytes | 204 |
| POST | `/api/export/end?id=` | | `{ file }` MP4 in `StudioConfig.outputDir` (H.264 crf 18 yuv420p, AAC 192k) |
| POST | `/api/export/cancel?id=` | | 204, temp files removed |
| GET | `/api/export/ffmpeg` | | `{ available }`: whether the server can start ffmpeg (asked once per server run) |
| POST | `/api/reveal?path=` | | opens Explorer with the file selected (`&dry=1` returns the command) |
| POST | `/api/content/check` | JSON `{ files: string[] }` (game paths) | `{ missing: string[], fetchAllowed }`: the paths no search folder has |
| POST | `/api/content/fetch` | JSON `{ address, files: [{ path, name }] }` | `ContentJob`; fetches the missing files from the demo's download address (422 with a sentence when the address is refused, 409 when the setting is off) |
| GET | `/api/content/job?id=` | | `ContentJob`: `state`, `done` of `total`, `fetched`, `failed` with a short reason each |
| POST | `/api/content/cancel?id=` | | 204; stops the job |
| GET / DELETE | `/api/content/cache` | | `{ files, bytes }` of the folder of fetched files; DELETE empties it (409 while a job runs) |
| GET | `/api/kz/sites` | | `KzSite[]` |
| GET | `/api/kz/matches?site=nyc[&refresh=1]` | | `KzMatch[]` (read from the site's stats page, cached 60 s; `localFile` when downloaded) |
| POST | `/api/kz/download?site=nyc&id=` | JSON `{}` | `KzJob`; downloads and unpacks the match's HLTV demo |
| GET | `/api/kz/job?id=` | | `KzJob` (`downloading`, `unpacking`, `done` with `file`, `error` with a plain sentence) |
| POST | `/api/kz/cancel?id=` | JSON `{}` | `KzJob` once the download has stopped and its `.part` files are deleted (`error` "Stopped."); a finished job stays as it is; 404 for an unknown job |
| GET | `/api/kz/sitelink?site=nyc&name=&map=&player=...[&path=]` | | `{ link, reason }`: for a demo with no Steam IDs, the name kill-zone.net shows for the signed-in account in the demo's match (see "Steam sign-in"); 409 when nobody is signed in |
| GET | `/api/kz/trainer?site=nyc&name=&map=&player=...[&path=][&me=]` | | `{ match, player, problems }`: the demo's match page and the signed-in player's own page, read into sections (see "kill-zone.net stats"); 409 when nobody is signed in |
| GET | `/api/trainer/practice` | | `{ path, state }`: where the practice config goes and whether one is there (`none`, `ours`, `other`) |
| PUT | `/api/trainer/practice` | JSON `{ text }` | `{ path }`: writes `cstrike\kz_practice.cfg` after `checkPracticeCfg` (400); 409 for a file the program did not write (see "The practice config") |
| GET | `/api/steam` | | `{ steamId64, steamId, waiting, result }`: the signed-in account (or null), a sign-in waiting, how the last one ended |
| POST | `/api/steam/signin` | JSON `{}` | `{ url, expires }`: the Steam address to open in the player's browser |
| POST | `/api/steam/cancel` / `/api/steam/signout` | JSON `{}` | the status; stops the waiting sign-in / deletes the saved account |
| GET | `/api/steam/return?state=&openid...` | | Steam's redirect: a short HTML page (the one route another site may reach, only while a sign-in waits) |

Request rules: only the app's own pages may call the API. Requests with `Origin: null`, an Origin
other than the server's own address (or the installed program's page address), or
`Sec-Fetch-Site` other than `same-origin` / `none` get 403; requests from programs without those
headers (tests, tools) are allowed. The one exception is Steam's redirect to `/api/steam/return` while a sign-in
waits (see "Steam sign-in"). `PUT /api/config`, the two export `begin` routes,
`/api/kz/download`, `/api/kz/cancel`, `PUT /api/trainer/practice` and the `/api/steam` POST routes take `Content-Type: application/json` only (415 otherwise). Network paths
(`\\server\share`) are refused in settings and in `/api/reveal`. Unfinished exports: a quitting
program deletes their `.part` files, and markers in `<data>/tmp` let the next start delete what a
crash left behind.

kill-zone downloads: the zip is streamed to `<download folder>\<name>.zip.part`, the `.dem` entry is
inflated as a stream and checked against the size and CRC in the zip, then the zip is deleted. Any
failure or a stop deletes the partial files, and so does quitting (the installed program's
`will-quit` and update restart, `server/main.ts` when the window is gone or on Ctrl+C:
`stopAllDownloads()`). Each running download names its `.part` files in
`<data>/kz-parts/<pid>-<job>.json`; the next start (`cleanStaleDownloads()`) deletes the files of
markers whose program is no longer running. Two downloads of the same match share one job;
after a stop, a new download of it starts once the stopped one has deleted its files.
`KZDS_KZ_OFFLINE=1` (set by the installed program's test runs) keeps the server off kill-zone.net:
the match list is empty and downloads fail.
`KillZoneApi.fetchDemo(site, id, onProgress, signal)` calls `/api/kz/cancel` when `signal` aborts. `<data>/killzone-downloads.json` maps `nyc/<match>` to the
`.dem` path.


ffmpeg is optional (fallback only); with it installed, `ffprobe` is handy to check exported files.

## Steam sign-in (`server/steam.ts`, `src/trainer/who.ts`, `src/ui/trainer.ts`)

The Trainer reviews only the signed-in player's own play. This is a rule of the app, not
security: the code is open source and the demos are public, so anyone can read any player's
demo with other tools. The sign-in only decides which player the Trainer opens. Watching demos,
Clips, Edit and Export never ask for it and work with no connection.

How it works (Steam OpenID 2.0, no Steam Web API key):

1. The Trainer screen's "Sign in through Steam" button (with the note "Opens steamcommunity.com in
   your browser. This program never sees your password.") calls `POST /api/steam/signin`. The
   server makes a one-time random state (24 bytes) that expires after 10 minutes and answers the
   address of `https://steamcommunity.com/openid/login` with `checkid_setup`, realm
   `http://127.0.0.1:<port>/` and return address `http://127.0.0.1:<port>/api/steam/return?state=<state>`.
   The port is the server's own (the installed program picks a free one on every start), read
   from the request's socket, not from its Host header.
2. The page opens that address in the player's own browser (`shell.openExternal` through the
   desktop bridge, or a new tab without Electron). Steam's page is never shown inside the app.
3. Steam sends the browser back to `/api/steam/return`. The browser marks that request
   cross-site, which the request rules refuse. Exactly this one route is let through for it: a
   GET page load (`Sec-Fetch-Mode: navigate`, no `Origin`) to a local address, and only while a
   sign-in waits. Nothing else is loosened.
4. Any reply carrying the waiting state ends that sign-in (the state is good once); a reply
   without it changes nothing. `openid.mode=cancel` is "Sign-in cancelled". Otherwise every one
   of these must hold, or nothing is saved: namespace OpenID 2.0, `op_endpoint` exactly
   `https://steamcommunity.com/openid/login`, `return_to` exactly the address sent, `claimed_id`
   and `identity` equal and exactly `https://steamcommunity.com/openid/id/7656119` plus 10 digits,
   a `response_nonce` that starts with a time and was not accepted before, and a signature over
   `op_endpoint`, `claimed_id`, `identity`, `return_to`, `response_nonce` and `assoc_handle`.
   Then the same fields go back to Steam with `openid.mode=check_authentication`, and only
   `is_valid:true` saves the account. No answer from Steam is "no connection".
5. Only the SteamID64 is kept, in `<data>/steam-account.json` (`{ "steamId64": "..." }`), until
   "Sign out" deletes it. A player who signed in once can review demos with no connection.
6. The page Steam's redirect lands on says how it ended, removes the reply from the address bar
   and sends no referrer.

Never asked for, shown, logged or saved: a Steam password, login name, Steam Guard code, cookie or
session token. The reply and its full address are never written to a log, an error message or a
crash report (`test/steam-signin.test.ts` checks the console).

Which player is the signed-in account (`findSignedInPlayer`): the player whose `PlayerInfo.steamId`
is the same account (the universe digit of `STEAM_X:Y:Z` is ignored; a player who reconnected into
another slot: the slot seen most). A demo with Steam IDs where none is the account: "You are not
in this demo", even when a player has the same name. A demo with no Steam IDs at all: the server
looks the demo up on kill-zone.net (`GET /api/kz/sitelink`): the match the download index names
for it, or else the match in the site's list on the same map, within two days of the date in the
file name, whose match page lists at least 6 of the demo's player names and clearly more than any
other (the site shows times in its own time zone, so the time alone does not decide). The match
page links each player to a player page, and the one whose header shows the signed-in SteamID
gives the name; exactly one player in the demo must have used that name. A name alone is never
enough. The match found for a demo (`<data>/kz-demo-matches.json`) and the pages read
(`<data>/kz-pages/`) are kept, so the next time needs no network. The SteamID never leaves the
program: the server reads the saved one and compares it with the pages.

One person can have several Steam accounts (kill-zone.net lists them as different players); the
Trainer opens the demos of the account signed in.

## kill-zone.net stats (`src/trainer/sitestats.ts`, `src/trainer/sitecompare.ts`, `server/sources/killzone.ts`)

The site has no JSON feed: the Trainer reads its HTML pages. It never needs them: a review works
with no connection and with no page at all.

- Match page `/stats/match/<id>`: the scoreboard (the tables before the first heading, one per
  team) and the sections Sides, Rounds, Damage, Duels, Weapons, Utility, Economy, Bomb and Misc.
- Player page `/stats/player/<id>`: the summary cards (with their hover text, such as "321 kills,
  448 deaths"), and sections such as Aim, Duels, Utility and Misc. The Aim table has Avg, N (the
  samples behind the average), Pct (the share of ranked players with a worse value, so higher is
  better) and Trend (a small chart, read as its points from 0 to 1). The note under the heading
  ("Average of the last 20 analyzed matches.") is shown with it.

Reading rules: sections are found by their heading text and columns by their header text, never
by position. Each section is read on its own: one the site dropped, or one without a table, is
named in `problems` and the rest still read. A cell keeps its text as shown and the numbers in it
(`"2 (12%)"` gives 2 and 12); `"-"` or an empty cell is no data, never zero. The hover text of
headers and first cells (the site's own definitions) is kept.

When it reads: only when the Trainer opens, and only for a demo the signed-in player is in
(`GET /api/kz/trainer`). The demo's match comes from the download index, or from the match list
by map and player names (see "Steam sign-in"); the signed-in player's site page is the one whose
header shows their SteamID (the player with their demo name is tried first). Pages are saved in
`<data>/kz-pages/`. A match page is read once, as it does not change after the match. A player
page is read again when the saved copy is older than 30 minutes; when the site cannot be reached
the saved copy is used and the Trainer says from when. With `KZDS_KZ_OFFLINE=1` only saved pages
are used. Requests go only to the site's own host, time out after 20 s, and fail as plain
sentences.

The demo next to the site (`compareWithSite`): only counts both define the same way are listed:
kills, deaths, headshot kills, untraded deaths, deaths traded, flashbangs, HE and smoke grenades
thrown, died reloading, died holding a grenade. A round's counts run until the next round starts,
since the game and the site also count kills after a round was won. Each side keeps its own number
and source (`kill-zone.net, <section>, "<column>"`); they are never averaged or mixed into one.
When they differ both are shown. On a real match the two agreed on 70 of the 72 counts that had
data on both sides.

Test pages: `test/fixtures/killzone/` holds real match and player pages with made-up player names
and Steam IDs, a copy without the Duels section, and copies with columns moved, a column added
and a section without a table.

## The Trainer screen (`src/ui/trainer.ts`, `src/trainer/play.ts`, `src/app/trainerinput.ts`)

The Trainer button in the top bar sits apart from Clips, Edit and Export and opens a fourth
screen (`StudioState.screen` is `'trainer'`; `SCREENS` still lists only the three a video is made
on). It shows the demo itself, so the transport bar, the round strip, the scrubber and the
watching keys stay; the Clips screen's picked clip does not play there.

Entering it remembers the time, camera, watched player, speed and x-ray; leaving (another
screen's button, or the Trainer button again) puts them back, unless another demo was opened in
the meantime. Signed in and found in the demo (see "Steam sign-in"), the view goes to that
player's first person.

The review: the map's traces and bomb sites (`traceMap`, the same code as the tests and
`tools/trainer-review.ts`, so the app and the tool give the same review) and the sequence names
of the player models are read through the game files (`trainerInput`), then `analyzeInSlices`
runs a round at a time with a progress bar. The review is kept per demo for as long as the demo
is open. kill-zone.net is read at the same time and never waited for.

- Left column, "Rounds" tab: a filter for the four groups (with counts), the data notes of the
  demo, then every live round with side, result, kills and whether the player died, and its
  findings, the most costly first ("No mistakes found" for a round with none; "None in the groups
  shown" when the filter hides them). Habits over the whole match come last. Under the list, the
  rules that were not checked with their reason, and those checked only in part, once each.
  Clicking a round goes to its start.
- "Practice" tab: the practice plan (see "The practice plan"), its drill cards in the right column.
- Right column: the picked finding (what happened with every number and its limit, what it cost,
  the players, what to do instead, measured or estimated) and its buttons: Play again, Slow motion
  (0.25x), Enemy's view (the first enemy of the finding, in first person), Previous finding, Next
  finding, and the Proof overlay check box. With no finding picked: the picked drill card, or the
  demo's counts next to kill-zone.net's (see "kill-zone.net stats").
- Clicking a finding plays it (`playWindow`): from 3 s before its start or key moment, whichever
  is earlier, until 1.5 s after its end or key moment, inside its round; playback stops there by
  itself. Seeking more than a second outside that stretch lets it go.
- Proof overlay: while a finding plays, top centre of the picture, the rule, the time to the key
  moment, the first four numbers with their limits and the reviewed player's speed at that frame;
  a box and name over each player the finding is about (and over the reviewed player in the
  enemy's view), placed with `project` from the frame's camera; a frame round the picture at the
  key moment. It is drawn through `StudioApp.overlayDraw`, which only the main view's demo
  picture calls: never on another screen, a preview or an export.
- Marks: `StudioApp.findingMarks` (the findings in the groups shown) are drawn on the Trainer
  screen only: a second row of marks in each round strip cell, and ticks on the scrubber's track
  (orange for a high cost, dimmer for medium, grey for low).
- Keys: N plays the next finding, Shift+N the one before (from the picked finding, or from the
  playhead with none picked). The Clips screen's watching keys work here too.

## The practice plan (`src/trainer/practice.ts`, `src/trainer/drills.ts`)

The "Practice" tab turns the review into what to practise. A habit is one drill and every rule
that leads to it (each finding names its drill: shooting while moving and stopping too late are
both "Shooting before you have stopped"). Team notes are left out and counted on their own: they
are about how the team played.

- Ranking: cost times how often. Each finding adds `PRACTICE_WEIGHT` of its cost (a lost round 3,
  the player's death 2, a lost fight 1, no cost seen 0.5; `src/trainer/config.ts`); ties go to the
  more frequent habit. The tab lists every habit with its count and score, worst first; the worst
  three (`PRACTICE_DRILLS`) get a drill card in the right column.
- A drill card: the habit, how many times in how many of the match's rounds and what those cost,
  the rules that found it, why it costs, up to three of the player's own moments (the most costly,
  from different rounds while there are enough; clicking one plays it, and "Back to the drill"
  returns), the steps with minutes, what counts as passed, and what to watch for next match with
  this match's count and half of it as the aim.
- The drills are written by hand in `drills.ts`, one per drill id: stock CS 1.6 on a local server
  on the map just played, no bots, nothing to download. Aim drills may name the kill-zone.net aim
  servers as text. Their text has no `;`, `"` or `//` (it is printed with `echo`; a test checks).

## The practice config (`src/trainer/practicecfg.ts`, `server/practice.ts`)

"Save practice config..." (Practice tab and drill card) opens a window with the whole file, the
path it goes to, and the console commands that start the practice on the map just played
(`disconnect`, `maxplayers 2`, `sv_lan 1`, `map <map>`, then `exec kz_practice.cfg` in the game).
Nothing is written until Save is pressed.

- The file is `cstrike\kz_practice.cfg` in the game folder; the server picks the name, the page
  only sends the text. It is the only file the program writes into the game folder.
- Its first line is `PRACTICE_MARKER`. Before writing, the server reads the first line of a file
  already there: one without the marker (or a folder) was not written by this program and is
  never replaced (409); a new file is created with `wx`, so one that appears in the meantime is
  not overwritten either. `config.cfg`, `autoexec.cfg`, `userconfig.cfg` and `server.cfg` are
  never written.
- What may be in it (`checkPracticeCfg`, run by the server on every write): comments, `echo` with
  one quoted text (the drill steps), and these settings at these values only, each with a comment
  above it: `mp_freezetime 0`, `mp_roundtime 9`, `mp_buytime 9`, `mp_startmoney 16000`,
  `mp_timelimit 0`, `mp_limitteams 0`, `mp_autoteambalance 0`, `mp_autokick 0`, `sv_restart 1`.
  No binds, aliases, mouse, video or sound settings, and no `;`. Each command was found in the
  game's own files (the settings in `cstrike\dlls\mp.dll`, the console commands in `hw.dll` and
  `swds.dll`), so none of them gives an unknown-command error.

## The CS 1.6 look

Colours from the game's own `valve/resource/TrackerScheme.res`:

| name | rgb | use |
|---|---|---|
| ControlBG | 76 88 68 | panels, buttons, frames |
| ControlDarkBG | 90 106 80 | scrollbar tracks |
| WindowBG / ListBG | 62 70 55 | text entries, lists |
| SelectionBG | 149 136 49 | selected row / armed menu item |
| BaseText / ControlText | 216 222 211 | normal text |
| BrightBaseText | 255 255 255 | armed / selected text |
| DimBaseText / LabelDimText | 160 170 149 | secondary text |
| BrightControlText | 196 181 80 | check marks, selected control text |
| DisabledText1 / 2 | 117 128 111 / 40 46 34 | disabled (2 = 1px inset shadow) |
| BorderBright | 136 145 128 | lit edge (top/left of raised) |
| BorderDark | 40 46 34 | unlit edge (bottom/right of raised) |
| SliderTrackColor / SliderTickColor | 31 31 31 / 127 140 127 | sliders |

Font: Tahoma (Verdana fallback), 12-13px, no rounded corners, no shadows, no gradients except
what the game has, 1px bevels (raised = bright top/left + dark bottom/right; sunken = reverse).
Read `valve/resource/TrackerScheme.res`, `cstrike/resource/ClientScheme.res` and the `.res`
layouts (e.g. `DemoPlayerDialog.res`) through `/api/file?path=resource/...` for fonts and sizes.

CSS classes (defined in `src/ui/vgui.css`; the UI code builds DOM with them):
`vg-frame` (+ `vg-frame-title`, `vg-frame-body`), `vg-panel`, `vg-inset` (sunken WindowBG box),
`vg-button` (+ `is-default`, `is-active`, `:disabled`), `vg-check` (label around a checkbox),
`vg-input`, `vg-select`, `vg-slider` (input type=range), `vg-list` (+ `vg-list-header`,
`vg-list-row`, `is-selected`), `vg-tabs` (+ `vg-tab`, `is-active`, `vg-tabpanel`),
`vg-progress` (+ `vg-progress-bar` with inline width), `vg-label`, `vg-label-dim`, `vg-divider`,
`vg-scroll`, `vg-field` (label + control row), `vg-group` (titled group box, `vg-group-title`),
`team-t`, `team-ct`, `vg-badge` (small sunken tag for "3K"/"ACE").

Main window layout. The top bar is the same on every screen; the rest depends on the screen.

```
+--------------------------------------------------------------------------------------+
| Open Demo... [Clips][Edit][Export]  <demo file> · de_inferno · server      Settings  |
+--------------------+------------------------------------------+----------------------+
| Players            |                                          | Clips                |
|  All players       |          3D view + CS 1.6 HUD            |  [thumb] [thumb]     |
|  CT list (blue)    |        (16:9 or 4:3 letterboxed)         |  [thumb] [thumb]     |
|  T list (red)      |                                          |  picked clip: keep,  |
| Rounds list        +------------------------------------------+  throw away, export |
|                    | rough cut timeline: clip, trim handles   |  Movie: Edit movie   |
+--------------------+------------------------------------------+----------------------+
| |> ||  |<< round  >>| round  <kill  kill>  speed  12:34 / 36:10  X-ray [x] HUD [x] cam |
| [1][2][3]...[30]  round strip: winner tint, watched player's kill marks, 3K/4K/ACE      |
| ===========|================================= scrubber with kill ticks                |
+--------------------------------------------------------------------------------------+
                                     Clips

+---------------------------------------------------------------+----------------------+
|                                                               | Edit                 |
|                  3D view playing the movie                    |  Movie: clip order,  |
|                                                               |  transitions         |
+---------------------------------------------------------------+  picked clip:        |
| movie timeline: ruler, clips, effect lanes, marks, playhead   |  effects, settings   |
+---------------------------------------------------------------+----------------------+
                                     Edit

Export: the view playing what is exported, the Export panel on the right, play bar and scrubber below.
```

"Back to the demo" in the top bar (`StudioApp.backToDemo`) shows whenever the view is not the demo
itself (the Edit and Export screens, a clip playing on the Clips screen) and returns to the demo
on the Clips screen at the time it was left. The Trainer screen shows the demo, so it has none.

Keys. Every screen: Space play/pause, Ctrl+Z / Ctrl+Y undo / redo. Clips: Left/Right 5 s,
Shift+Left/Right previous/next kill, PgUp/PgDn previous/next round, X x-ray, H HUD, F free camera
(WASD + mouse drag, Shift faster), C chase camera, 1-0 watch player, Tab scoreboard (held), I / O
start / end of the picked clip at the playhead (mark in / out without one), comma / period one
frame back / forward, Escape clears the marks. Edit: J / K / L play backwards / stop / forwards
(again doubles the speed), Left/Right one frame, Shift+Left/Right previous/next mark, Up/Down
previous/next clip edge, Home/End, I / O range for new effects, Q / W trim the start / end of the
clip under the playhead to the playhead, S split, M marker, Delete removes the picked clip, effect,
key, speed point or marker, Escape clears the picks, F fly camera on / off, C camera key at the
playhead (fly camera on), V field of view key at the playhead (fly camera off), R speed point at
the playhead. While the fly camera is on, W A S D Q E move it, so Q, W and S do not trim or split.
Trainer: the Clips keys for watching (not I / O, comma, period), N next finding, Shift+N previous.

## Testing

- `npm test` runs every unit test in `test/*.test.ts` with plain Node (no game files needed).
  `npm run typecheck` checks all TypeScript.
- `npm run dev` starts Vite on http://127.0.0.1:5173 with the local API; the browser test pages
  `test/*.html` are served at http://127.0.0.1:5173/test/<page>.html. `test/ui.html`,
  `test/ui-kz.html` (Open Demo with a made-up kill-zone site; nothing reaches the network) and
  `test/reel.html` work with made-up data; `test/demo.html`, `test/viewer.html` and
  `test/audio.html` need Counter-Strike 1.6 and at least one demo in the demo list
  (`?demo=<name prefix>` picks one).
- Some tests also check the installed game when it is there (for example
  `node test/viewer.bullets.test.ts --maps` with de_dust2), and `node test/demo-writer.test.ts`
  trims the demos it finds; they skip what is missing.
- Installed program without a window: with `KZDS_SMOKE=1` it loads the page hidden, prints one
  `KZDS_SMOKE {json}` line and quits; with `KZDS_SMOKE=hold` it prints
  `KZDS_SMOKE_READY <server url>?mute=1 page=http://kzds.localhost/?mute=1` and keeps running for a
  test that drives the page over `--remote-debugging-port`. Each run gets its own throwaway settings
  folder (`KZDS_SMOKE_DIR`, or `%TEMP%\kzds-smoke-<pid>`), several runs may go at once, updates are
  off, kill-zone.net is not contacted (empty match list) and no message box is shown. Requests from the test process go straight to the server url.
  CI runs this on every build.
- Tests must not start the game or play sound: audio tests render offline and inspect the numbers.
