# Contributing

Thanks for helping with Kill-Zone Demo Studio. Bug reports, ideas and pull requests are all welcome.
By taking part you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Reporting a bug

Open an [issue](https://github.com/dungeonmasterx69420/kill-zone-studio/issues/new/choose) with the
bug report template. The most useful reports say:

- the program version (Settings shows it) and whether it is the installer or the portable zip;
- your Windows version;
- what you did, what you expected and what happened instead;
- for a demo that does not open or plays wrong: the map, whether it is your own recording or an HLTV
  demo, and if you can, a link to the demo file.

Please do not post security problems in issues: see [SECURITY.md](SECURITY.md).

## Suggesting a feature

Open an issue with the feature request template. The program is built around raw clips first, with
editing tools that are only used when the player asks for them; ideas that fit that direction are
the easiest to take in.

## Working on the code

You need [Node.js](https://nodejs.org/) 22.18 or newer (24 recommended), Git, and for running the
program with real demos, Counter-Strike 1.6 installed.

```powershell
git clone https://github.com/dungeonmasterx69420/kill-zone-studio.git
cd kill-zone-studio
npm ci
npm run dev        # http://127.0.0.1:5173
```

Before you open a pull request:

```powershell
npm run typecheck
npm test
npm run build
```

[docs/DESIGN.md](docs/DESIGN.md) explains how the program is put together. A few rules the code
follows:

- TypeScript with only erasable syntax (no `enum`, `namespace`, parameter properties or
  decorators), imports with explicit `.ts` extensions. `src/demo/**`, `server/**` and `tools/**`
  must also run in plain Node (`node file.ts`).
- Rendering is a pure function of its inputs: never read the clock or `Math.random()` in drawing
  code, so an exported frame is the same every time.
- No new runtime dependencies without discussing them in an issue first.
- No game content in the repository: maps, models, sounds, sprites and fonts always come from the
  user's own game folder.
- Plain hyphens only in text (no long dashes), and keep comments short and factual.

## Pull requests

- One topic per pull request, with a short description of what changes and why.
- Add or update tests in `test/*.test.ts` when you change logic that can be tested without the game.
- Make sure the CI build passes; it type-checks, runs the tests and builds the Windows installer.
- By submitting a pull request you agree that your contribution is licensed under the
  [MIT License](LICENSE) of this project.
