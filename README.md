<p align="center"><img src="public/icon-192.png" width="128" height="128" alt="Kill-Zone Demo Studio icon"></p>

# Kill-Zone Demo Studio

Open your Counter-Strike 1.6 demos, watch them in 3D without starting the game, and cut raw clips
out of them. Editing tools are there when you want them, and never applied unless you ask.

It is a free, open-source Windows program. No account and no sign-in: demos you already have open
without any connection, using the game files of your own Counter-Strike 1.6 install. A built-in
kill-zone.net tab also lists the public pug matches of the kill-zone.net stats site and downloads
their HLTV demos for you.

![Main window: an HLTV demo of de_inferno in first person, x-ray on, with the players, rounds and highlights lists](docs/screenshots/main-window.png)

![Highlights editor: a 4K highlight picked, with x-ray and slow motion ranges on the effect lanes](docs/screenshots/highlights-editor.png)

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
  at 1920x1080, 1280x720 or 1440x1080 (4:3), 60 or 30 fps, or as a trimmed `.dem` demo file you can
  play in the game.
- **Optional edits.** Trim, split and delete pieces of a clip; add x-ray, zoom, slow motion and speed
  ramps, HUD on or off, or another camera for chosen moments; stitch several clips into one video
  with cuts, crossfades or other transitions. Edits are saved per demo and only rendered when you
  export. "Reset to raw" takes them all off again.

## What you need

- Windows 10 or 11, 64-bit.
- Counter-Strike 1.6 installed (for example through Steam). Maps, models, sprites and sounds are
  read from your game folder; none of them ship with this program. The folder is found by itself,
  and you can set it in Settings if it isn't.

## Install

Download the latest version from the
[Releases page](https://github.com/dungeonmasterx69420/kill-zone-studio/releases/latest):

- **Installer** (recommended): `Kill-Zone-Demo-Studio-Setup-<version>.exe`. Installs for your
  Windows user only (no admin prompt), adds Start menu and desktop shortcuts, and updates itself
  from this repository's Releases.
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
2. **Find clips.** The **Highlights** column on the right shows a thumbnail for every clip found
   automatically. Click a player on the left to see only theirs, or "All players" for everybody's.
   To add your own, move to the moment, press **I** (mark in) and **O** (mark out), then click
   **Add highlight**.
3. **Export raw.** Click a thumbnail to play it, pick the format, size and frame rate under
   **Export**, and click **Export clip**. Videos go to `Videos\Kill-Zone Demo Studio` (change it in
   Settings).
4. **Edit (optional).** With a highlight picked, the timeline under the view lets you trim, split
   (**S**) and delete (**Delete**) pieces, and add effects over a range. To join clips into one
   video, tick two or more thumbnails and choose a transition between each pair in **Stitch
   clips**.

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
| I / O | Mark in / mark out |
| S | Split the clip at the playhead |
| Delete | Remove the picked piece, cut or effect |
| , / . | One frame back / forward |
| Esc | Clear the picks |

### Where files go

- Settings: `%APPDATA%\Kill-Zone Demo Studio`
- Exported videos and demo files: `Videos\Kill-Zone Demo Studio` (changeable in Settings)
- Demos downloaded from kill-zone.net: `Downloads\Kill-Zone Demo Studio` (changeable in Settings)
- Highlight edits: saved inside the program, per demo

### Privacy

The program does not collect or send anything about you, your demos or your videos. It makes
these network requests only:

- the **kill-zone.net** tab of Open Demo reads the public match list from nyc.kill-zone.net when the
  tab is shown, and downloads a match's demo when you ask for it;
- the installed version checks this repository's GitHub Releases for updates (the portable version
  does not).

Everything else, including opening your own demos and exporting clips, works without a connection.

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
No. It only reads maps, models, sprites, sounds and settings from your Counter-Strike 1.6 folder.
It never starts the game and never writes into the game folder.

**Why do I need Counter-Strike 1.6 installed?**
The game's maps, models, sounds and HUD graphics belong to Valve and cannot be shipped with this
program. It uses the copies on your PC instead.

**Which demos work?**
Counter-Strike 1.6 demos with network protocol 48 (the Steam version): your own recordings and HLTV
demos. In your own recordings, other players only appear while the server sent them to you, so the
program says when a player is "not in this demo right now" instead of guessing.

**Does it upload my demos or videos anywhere?**
No. Nothing is uploaded; there is no account. Downloads from kill-zone.net only go one way, onto your
PC.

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
