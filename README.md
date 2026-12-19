<p align="center"><img src="public/icon-192.png" width="128" height="128" alt="Kill-Zone Demo Studio icon"></p>

# Kill-Zone Demo Studio

Open your Counter-Strike 1.6 demos, watch them in 3D without starting the game, and cut raw clips
out of them. Editing tools are there when you want them, and never applied unless you ask. The
Trainer reviews your own play in a match, round by round, and turns your most costly habits into
practice drills.

It is a free, open-source Windows program. Watching demos and making videos need no account and no
sign-in: demos you already have open without any connection, using the game files of your own
Counter-Strike 1.6 install. Only the Trainer asks you to sign in with Steam, once, so it knows which
player is you. A built-in kill-zone.net tab also lists the public pug matches of the
kill-zone.net stats site and downloads their HLTV demos for you.

<p align="center"><img src="docs/screenshots/splash.png" width="480" height="300" alt="Start-up splash: a camcorder screen with a blinking REC light, a tape counter, the Kill-Zone Studio title, a made-up loading line and a filling bar"></p>

![Clips screen: an HLTV demo of de_inferno with a 4K clip picked, its start and end on the timeline under the view, and four clips kept for the movie](docs/screenshots/clips-screen.png)

![Edit screen: the four kept clips on the movie timeline, with x-ray, slow motion, camera, HUD and field of view ranges on the effect lanes and a transition between each pair](docs/screenshots/edit-screen.png)

![Trainer, Rounds tab: a slow reaction in round 2 of an HLTV demo on de_dust2 playing in first person, with its numbers drawn over the picture, the enemy boxed and an orange frame at the key moment, and on the right what happened, what it cost and what to do instead](docs/screenshots/trainer-rounds.png)

## What it does

- **Plays any CS 1.6 demo in 3D.** Your own `.dem` recordings and HLTV demos (GoldSrc protocol 48),
  drawn on the real map from your game files: players and their animations, weapons, grenades,
  smoke, flashes, bullet holes, blood and the CS 1.6 HUD (health, money, ammo, kill feed, radar,
  scoreboard). Watch in first person, with a chase camera or with a free camera. X-ray shows
  players through walls.
- **Opens kill-zone.net matches.** The Open Demo dialog lists the matches of the kill-zone.net
  pug stats site (https://nyc.kill-zone.net/stats/). Pick one and it downloads the match's HLTV demo
  and opens it. No account is needed.
- **Finds clips for you.** For every player it lists multi-kills (2K, 3K, 4K, ACE), won clutches and
  special kills (headshot, wallbang, noscope, through smoke, jump shot). Mark your own moments with
  mark in / mark out too.
- **Exports raw first.** A clip exports exactly as it was played: MP4 (H.264 + AAC, with game sound)
  from 1280x720 up to 3840x2160, in 16:9, 4:3 or vertical 9:16, at 30, 60, 120 or 240 fps, or as a
  trimmed `.dem` demo file you can play in the game.
- **Footage for your own editor, and a render queue.** Three quality steps up to a high bit rate,
  the HUD as edited, as kill feed and crosshair only, or off, and vertical video drawn from the
  3D scene at that shape. Line up several exports, also from different demos, and render them
  all in one go.
- **Three screens: Clips, Edit, Export.** On **Clips** you set where each clip starts and ends and
  keep the ones you want. **Edit** puts the kept clips on one timeline: split, trim, delete and
  reorder them (the rest closes up by itself), add x-ray, slow motion and speed ramps, HUD on or
  off, field of view keys to zoom, another player's view or a camera path you fly and key yourself,
  ready-made camera moves (orbit, follow from behind, push in on a kill, the victim's view),
  motion blur as a camera makes it (every frame averaged from many moments of the demo) and real
  depth of field with focus on a player or a distance and keyed focus pulls,
  and pick a transition between clips. **Export**
  makes the video. Edits are saved per demo, can be undone, and are only rendered when you export.
- **The Trainer: what you did wrong, and what to practise.** Sign in with Steam and it reviews
  your own play in the open demo, round by round: aim and movement, deaths and duels, teamplay,
  utility and economy. Each mistake plays in the 3D view from a few seconds before, with its
  numbers drawn over the picture, and says what to do instead. The habits that cost you most
  become drills, with a practice config for a local server on the map you played. Mistakes are
  found by fixed rules, not AI: the same demo always gives the same review, every finding shows
  its numbers, and checks a demo has no data for are listed as "not checked" instead of guessed.

## What you need

- Windows 10 or 11, 64-bit.
- Counter-Strike 1.6 installed (for example through Steam). Maps, models, sprites and sounds are
  read from your game folder; none of them ship with this program. The folder is found by itself,
  and you can set it in Settings if it isn't.
- A server's own maps, models and sounds are read from the game's downloads folder when you have
  played there. When you have not, the program fetches them from the download address in the demo
  and lists what it could not get ("Get missing server files" in Settings turns this off).

## Install

Download the latest version from the
[Releases page](https://github.com/dungeonmasterx69420/kill-zone-studio/releases/latest):

- **Installer** (recommended): `Kill-Zone-Demo-Studio-Setup-<version>.exe`. Installs for your
  Windows user only (no admin prompt), adds Start menu and desktop shortcuts, and checks this
  repository's Releases for a new version while its start-up splash plays. If there is one, it asks
  whether to update now or later; Settings can update any time.
- **Portable**: `Kill-Zone-Demo-Studio-<version>-portable.zip`. Unzip anywhere and run
  `Kill-Zone Demo Studio.exe`. It does not update itself; download new versions from the Releases
  page.

**Windows SmartScreen:** the builds are not code-signed yet, so the first time you run them Windows
may show "Windows protected your PC". Click **More info**, then **Run anyway**. If you would rather
not trust a prebuilt file, [build it from source](#build-from-source).

**Code signing policy:** free code signing provided by [SignPath.io](https://about.signpath.io),
certificate by [SignPath Foundation](https://signpath.org). What gets signed, who approves it and
the privacy policy are in [CODE_SIGNING_POLICY.md](CODE_SIGNING_POLICY.md).

## How to use it

1. **Load a demo.** Click **Open Demo...** at the top left. It has two tabs:
   - **On this PC** shows the demos in your `cstrike` folder, your download folder, any extra demo
     folders you add in Settings, and your video folder. Double-click one to open it.
     **Browse...** opens a `.dem` from anywhere, and you can also drag a `.dem` file onto the window.
   - **kill-zone.net** lists the matches of the kill-zone.net pug stats site. Double-click a match
     (or pick it and click **Download and open**) to download its HLTV demo and open it; **Match
     page** opens the match stats in your browser. Matches you already downloaded open straight away.
2. **Clips.** The **Clips** column on the right shows a thumbnail for every clip found
   automatically. Click a player on the left to see only theirs, or "All players" for everybody's.
   Click a thumbnail to play it; drag the handles on the timeline under the view (or press **I**
   and **O**) to set where it starts and ends. Tick a clip to keep it for the movie, or throw it
   away. To add your own, go back to the demo, move to the moment, press **I** (mark in) and **O**
   (mark out), then click **Add clip**. **Export this clip...** sends one clip straight to Export.
3. **Edit (optional).** The kept clips sit on one timeline. Click a clip to pick it; drag its edges
   to trim it, drag it sideways to move it, split it at the playhead (**S**) or delete it
   (**Delete**): everything after it closes up. Add effects to the picked clip or to a range you
   drag on the timeline, and pick the transition into each clip on the right. Kills, deaths and
   bomb moments are marked on the timeline.
4. **Export.** Pick the format, size and frame rate (and, for motion blur and focus, the blur
   quality) and click the export button. Videos go to
   `Videos\Kill-Zone Demo Studio` (change it in Settings).
   **Add to queue** lines the export up instead, and **Render all** renders everything in the
   queue. Sizes and frame rates your PC cannot encode are greyed out.

5. **Trainer (optional).** Click **Trainer** at the top. The first time, click **Sign in through
   Steam**: Steam's own page opens in your browser, and the program never sees your password. Once
   you are signed in, open a demo you played in; the Trainer finds you by your Steam ID and reviews
   your play. The **Rounds** tab lists every round with its mistakes, the most costly first; click
   one to play it, with **Slow motion**, **Enemy's view** and the next and previous mistake.
   The **Practice** tab ranks your habits and shows a drill for the worst three. **Save practice
   config...** shows you the file and writes `kz_practice.cfg` into `cstrike` when you press
   Save, with the console commands to start it on the map you played. Leaving the Trainer puts the
   demo back as you were watching it. Demos that are not yours show "You are not in this demo".

![Trainer, Practice tab: the habits of the match ranked by cost, and the drill card for the worst one, "Shooting before you have stopped", with three moments to play, four steps with minutes, what counts as passed and what to watch for next match](docs/screenshots/trainer-practice.png)

![Save practice config window: the whole kz_practice.cfg with a comment above each command, where it is saved, and the five console commands that start it on de_dust2](docs/screenshots/trainer-save.png)

**Back to the demo**, next to the three screen buttons, returns to watching the demo from any
screen, at the time you left it.

### Keyboard shortcuts

| Key | Action |
|---|---|
| Space | Play / pause |
| Left / Right | Back / forward 5 seconds |
| Shift + Left / Right | Previous / next kill |
| Page Up / Page Down | Previous / next round |
| 1 ... 9, 0 | Watch player 1 to 10 |
| F | Free camera (WASD and mouse drag, Shift for faster) |
| C | Chase camera |
| X | X-ray on / off |
| H | HUD on / off |
| Tab (hold) | Scoreboard |
| I / O | Start / end of the picked clip at the playhead (no clip picked: mark in / mark out) |
| , / . | One frame back / forward |
| Ctrl + Z / Ctrl + Y | Undo / redo |

On the Edit screen:

| Key | Action |
|---|---|
| Space | Play / pause |
| J / K / L | Play backwards / stop / play forwards (again for 2x, 4x, 8x) |
| Left / Right | One frame back / forward |
| Shift + Left / Right | Previous / next kill, death, bomb moment or marker |
| Up / Down | Previous / next clip edge |
| Home / End | Start / end of the movie |
| I / O | Start / end of the range for new effects |
| Q / W | Trim the start / end of the clip to the playhead |
| S | Split the clip at the playhead |
| M | Add a marker |
| F | Fly camera on / off (WASD and mouse drag, Q / E down / up, Shift for faster) |
| C | Add a camera key at the playhead (fly camera on) |
| V | Add a field of view key at the playhead (fly camera off) |
| G | Add a focus key at the playhead |
| Delete | Remove the picked clip, effect, key or marker and close the gap |
| Esc | Clear the picks |

While the fly camera is on, W A S D Q E move it, so Q, W and S do not trim or split until it is off.

On the Trainer screen the watching keys above work, and:

| Key | Action |
|---|---|
| N | Play the next mistake |
| Shift + N | Play the mistake before |

### Where files go

- Settings: `%APPDATA%\Kill-Zone Demo Studio`
- Exported videos and demo files: `Videos\Kill-Zone Demo Studio` (changeable in Settings)
- Demos downloaded from kill-zone.net: `Downloads\Kill-Zone Demo Studio` (changeable in Settings)
- Rough cuts and the movie: saved inside the program, per demo. Edits made in a version before 1.2
  are converted the first time the demo is opened; the old data stays on the PC
- The Trainer's Steam sign-in: `steam-account.json` in the settings folder, holding only your
  Steam ID; **Sign out** deletes it
- kill-zone.net pages the Trainer read: `kz-pages` in the settings folder, so a review still
  shows them without a connection
- The practice config: `cstrike\kz_practice.cfg` in your game folder, only when you press Save

### Privacy

The program does not collect or send anything about you, your demos or your videos. It makes
these network requests only:

- the **kill-zone.net** tab of Open Demo reads the public match list from nyc.kill-zone.net when the
  tab is shown, and downloads a match's demo when you ask for it;
- opening a demo fetches the server files that are in none of your game folders (maps, models,
  sounds and sprites only) from the download address that server gave its players, which is
  written in the demo. The request is the one the game itself makes for such a file (it names
  the file and says "Half-Life"), with nothing about you in it. "Get missing server files" in Settings turns it off;
- the installed version checks this repository's GitHub Releases for updates (the portable version
  does not);
- **Sign in through Steam** (Trainer) opens `https://steamcommunity.com/openid/login` in your own
  browser. You sign in on Steam's page; the program never asks for, sees or keeps your password,
  login name, Steam Guard code, cookies or session. Steam then sends your browser back to the
  program's own address on your PC (`127.0.0.1`), and the program sends that reply (which names
  your Steam account, as Steam gave it) back to the same Steam address once to confirm Steam
  really sent it. No Steam Web API key is used. Only your
  Steam ID is kept, on your PC, until you sign out. Your browser keeps that return address in its
  history like any page you visit, and it has your Steam ID in it;
- when you are signed in and the Trainer opens a demo you are in (or one without Steam IDs, to
  find you in it), it reads public pages of nyc.kill-zone.net: the match list, to find the demo's
  match (not needed for a demo downloaded here or matched before), the match pages of matches on
  that map and day, and the player pages of the demo's match until one shows your Steam ID (your
  name in the demo first, so usually one). Your own player page is read again when the saved copy
  is over 30 minutes old. These requests only name page numbers: your Steam ID is compared on your
  PC and never sent. Pages are saved and used again, also without a connection.

Everything else, including exporting clips, the Trainer's review itself and the practice config,
works without a connection, and so does opening a demo whose files are all on your PC.

## Build from source

You need [Node.js](https://nodejs.org/) 22.18 or newer (24 recommended) and Git. Building the
Windows installer needs Windows.

```powershell
git clone https://github.com/dungeonmasterx69420/kill-zone-studio.git
cd kill-zone-studio
npm ci
```

| Command | What it does |
|---|---|
| `npm run dev` | Development server with hot reload at http://127.0.0.1:5173 (open it in Edge or Chrome) |
| `npm start` | Builds the page and runs it like the program, in an Edge app window, at http://127.0.0.1:27080 |
| `npm run app` | Builds and starts the Electron program |
| `npm run dist` | Builds the Windows installer and portable zip into `release\` |
| `npm test` | Runs the unit tests (no game files needed) |
| `npm run typecheck` | Type-checks all TypeScript |

Optional settings for running from source (game folder, data folder, port, ffmpeg) go in a `.env`
file: copy `.env.example` to `.env` and edit it. The installed program uses its Settings dialog
instead.

More about how it works is in [docs/DESIGN.md](docs/DESIGN.md), and how releases are made is in
[docs/RELEASING.md](docs/RELEASING.md).

## FAQ

**Does it start the game or touch my game files?**
It never starts the game. It reads maps, models, sprites, sounds and settings from your
Counter-Strike 1.6 folder. The one file it can write there is `cstrike\kz_practice.cfg`, the
Trainer's practice config, and only after it shows you the file and you press Save. It never
replaces a file of that name it did not write, and never touches `config.cfg`, `autoexec.cfg`,
`userconfig.cfg` or `server.cfg`. Server files it fetches go into its own data folder.

**Why do I need Counter-Strike 1.6 installed?**
The game's maps, models, sounds and HUD graphics belong to Valve and cannot be shipped with this
program. It uses the copies on your PC instead.

**Which demos work?**
Counter-Strike 1.6 demos with network protocol 48 (the Steam version): your own recordings and HLTV
demos. In your own recordings, other players only appear while the server sent them to you, so the
program says when a player is "not in this demo right now" instead of guessing.

**Does it upload my demos or videos anywhere?**
No. Nothing is uploaded. The only sign-in is the Trainer's Steam sign-in, and only your Steam ID is
kept, on your PC. Downloads from kill-zone.net only go one way, onto your PC.

**Why does the Trainer need a Steam sign-in?**
To know which player in a demo is you, by the Steam ID the demo or kill-zone.net shows for each
player (never by name alone). It opens only your own review; there is no way to pick another
player. That is a rule of the program, not a security wall: the code is open and the demos are
public, so anyone can read any player's demo with other tools.

**Does the Trainer use AI or need an API key?**
No. Mistakes are found by fixed rules with their limits written in the source
(`src/trainer/config.ts`), so the same demo always gives the same review. Every finding shows its
numbers, small samples show how many cases a percentage is out of, and checks a demo has no data
for are listed as "not checked" with the reason.

**Does the Trainer work with my own recordings?**
Yes. Your own recordings only have other players while the server sent them to you, and no
enemy health, so some checks are listed as "not checked" or "checked in part" for them. HLTV demos
from kill-zone.net have everything.

**Do I need a kill-zone.net account?**
No. The kill-zone.net tab reads the public match list of the stats site, and the demos are public
downloads. You can ignore the tab entirely and only open your own demos.

**Windows says "Windows protected your PC". Is it safe?**
The builds are not code-signed, which is what triggers that message. Click **More info**, then
**Run anyway**. You can also check the source and build it yourself.

**Do I need ffmpeg?**
No. Videos are encoded inside the program with its built-in H.264 encoder (WebCodecs). ffmpeg is
only used, when it is installed, as a fallback on PCs where that encoder is not available.

**Is this made by or affiliated with Valve?**
No. Counter-Strike and Half-Life are trademarks of Valve Corporation. This project is not affiliated
with or endorsed by Valve.

## Contributing

Bug reports, ideas and pull requests are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md)
and the [Code of Conduct](CODE_OF_CONDUCT.md). Security problems: see [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE). Third-party software included in the builds is listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
