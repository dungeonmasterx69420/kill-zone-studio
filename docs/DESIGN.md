# Kill-Zone Demo Studio: design notes

A Windows program that opens Counter-Strike 1.6 demos (`.dem`, GoldSrc protocol 48), draws them
itself in 3D from the user's installed game files (the game is never started), and cuts raw clips
from them, with optional editing tools. It looks like CS 1.6's own menus (VGUI2 "Tracker" scheme) and in-game HUD.

## What it does

- Open Demo dialog with two tabs: "On this PC" lists the demos in `cstrike`, the download folder,
  any extra folders, the video folder and earlier kill-zone downloads (newest first); "Browse..."
  or drag and drop opens a `.dem` from anywhere. "kill-zone.net" lists the matches of
  https://nyc.kill-zone.net/stats/ and downloads a match's HLTV demo (a zip, unpacked into the
  download folder) before opening it. These requests and the update check of the installed program
  are the only network traffic.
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
  weapon icons, crosshair, round-end text, scoreboard.
- Playback bar like the CS2 demo viewer: play/pause, speed 0.25x-8x, previous/next round,
  previous/next kill, a round strip (one cell per round, winner colour, the watched player's kills
  as marks with 3K/4K/ACE badges); click a round to jump to its start (end of freeze time).
- Players panel: "All players" and both teams, K/D, kills this round; click a player to watch them
  and show their highlights, click them again (or "All players") to show everybody's.
- Kills-per-round table for the watched player and the rounds list, as two tabs under the players.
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
    the clips, one lane per effect type (camera, field of view, speed, x-ray, HUD); between clips,
    the transition into each (hard cut by default, crossfade, fade to black, whip pan, zoom punch,
    glitch). Kills, deaths and bomb moments of each clip's player are marked. The right column
    (`tools.ts`) has the order of the clips, the camera tools (the fly camera, a camera key or a
    field of view key at the playhead), the effects of the picked clip and their settings. Camera
    paths are drawn in the 3D view (`pathview.ts`); see "Camera paths and field of view" below.
  - Export (`src/export/`): what is exported (the movie, or one clip by itself), format, size,
    frame rate and the export.
  - Data (`types.ts`): a `Highlight` is a clip with its rough cut; a `MovieItem` is a continuous
    demo range of one clip on the timeline with its effects and the transition into it; splitting
    an item makes two. Edits are data, changed by the pure functions of `edit.ts`, saved per demo
    in IndexedDB (`store.ts`, database "kzds-projects") and only rendered at export. Every change
    can be undone (`Project.undo`). Edits saved by 1.x (database "kzds-highlights", the edit on
    the highlight) are converted when the demo is opened (`convert.ts`) and the old database is
    never written, so it stays as a backup. Projects saved by 1.2 (record version 2) had zoom
    effects and still free cameras; they are brought up to date when read (record version 3, saved
    at once so it happens once), and the record as 1.2 wrote it is copied to the database
    "kzds-projects-1.2" first, which the program never reads.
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
  server/main.ts          the program without the installer (Edge app window)
electron/       installed program: main.ts, updatetext.ts, preload.cjs
src/hud/, src/audio/    CS 1.6 HUD and game sound
src/highlights/ highlight detection, the project (clips, movie, undo, saving), the Clips screen
src/edit/       the Edit screen: movie timeline and tools
src/export/     the Export screen
src/clips/      render and export engine
  src/clips/campath.ts    camera paths and field of view keys: the camera at a demo time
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
against 4.05 / 5.58 / 11.16 recorded).

Client-made sounds (`src/audio/worldsounds.ts`, added to the sound list while preloading): the
material sound of every bullet that lands (`EV_HLDM_PlayTextureSound`: concrete uses
`player/pl_step1-2`, wood `debris/wood1-3`, ...) and a ricochet for every second one on average,
the bounces of shells and broken pieces (`CL_TempEntPlaySound`), and the `weapons/explode3-5`
bang of `TE_EXPLOSION`. The flesh sound is played only when blood was sent near the bullet's end.

Random rolls are hashed from the event's index, never `Math.random`, so a frame is the same
every time. Not drawn: the flashlight (`EF_DIMLIGHT`), `TE_ELIGHT`, decals lit by dynamic lights,
and a spray logo whose picture this PC never received.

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
| GET | `/api/file?path=maps/de_dust2.bsp` | | game file bytes or 404; with `&optional=1` a missing file gives 204 with no body (`GameFS.readTextIfExists`, for the player's `.cfg` files) |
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
| GET | `/api/kz/sites` | | `KzSite[]` |
| GET | `/api/kz/matches?site=nyc[&refresh=1]` | | `KzMatch[]` (read from the site's stats page, cached 60 s; `localFile` when downloaded) |
| POST | `/api/kz/download?site=nyc&id=` | JSON `{}` | `KzJob`; downloads and unpacks the match's HLTV demo |
| GET | `/api/kz/job?id=` | | `KzJob` (`downloading`, `unpacking`, `done` with `file`, `error` with a plain sentence) |
| POST | `/api/kz/cancel?id=` | JSON `{}` | `KzJob` once the download has stopped and its `.part` files are deleted (`error` "Stopped."); a finished job stays as it is; 404 for an unknown job |

Request rules: only the app's own pages may call the API. Requests with `Origin: null`, an Origin
other than the server's own address (or the installed program's page address), or
`Sec-Fetch-Site` other than `same-origin` / `none` get 403; requests from programs without those
headers (tests, tools) are allowed. `PUT /api/config`, the two export `begin` routes,
`/api/kz/download` and `/api/kz/cancel` take `Content-Type: application/json` only (415 otherwise). Network paths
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
on the Clips screen at the time it was left.

Keys. Every screen: Space play/pause, Ctrl+Z / Ctrl+Y undo / redo. Clips: Left/Right 5 s,
Shift+Left/Right previous/next kill, PgUp/PgDn previous/next round, X x-ray, H HUD, F free camera
(WASD + mouse drag, Shift faster), C chase camera, 1-0 watch player, Tab scoreboard (held), I / O
start / end of the picked clip at the playhead (mark in / out without one), comma / period one
frame back / forward, Escape clears the marks. Edit: J / K / L play backwards / stop / forwards
(again doubles the speed), Left/Right one frame, Shift+Left/Right previous/next mark, Up/Down
previous/next clip edge, Home/End, I / O range for new effects, Q / W trim the start / end of the
clip under the playhead to the playhead, S split, M marker, Delete removes the picked clip, effect,
key or marker, Escape clears the picks, F fly camera on / off, C camera key at the playhead (fly
camera on), V field of view key at the playhead (fly camera off). While the fly camera is on,
W A S D Q E move it, so Q, W and S do not trim or split.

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
