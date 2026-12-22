# Cindercone Kart Cup

[![make.fun · best-kart-racer-game-20261222-1600](https://make.fun/badge/best-kart-racer-game-20261222-1600.svg)](https://make.fun/bounty/best-kart-racer-game-20261222-1600?utm_source=github&utm_medium=readme&utm_campaign=best-kart-racer-game-20261222-1600)
[![rank](https://make.fun/badge/best-kart-racer-game-20261222-1600/atu098/kart-racer-dec22/rank.svg)](https://make.fun/bounty/best-kart-racer-game-20261222-1600/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=best-kart-racer-game-20261222-1600)
[![reward](https://make.fun/badge/best-kart-racer-game-20261222-1600/atu098/kart-racer-dec22/reward.svg)](https://make.fun/bounty/best-kart-racer-game-20261222-1600?utm_source=github&utm_medium=readme&utm_campaign=best-kart-racer-game-20261222-1600)

Eight karts, three laps, one smoking volcano. **Cindercone Kart Cup** is an
original top-down kart racer on a tropical island circuit: a chequered start
grid under a gantry, red-and-white kerbs, palm trees, lava pools, and seven
rivals who all want the cup more than you do.

![The grid under the gantry](screenshots/1-grid.jpg)

## How to play

- **Drive** with `W A S D` or the arrow keys. Hold the **mouse** down and the
  kart steers toward your cursor.
- **Drift** by holding `Shift` through a corner; release once the charge bar
  turns orange for a boost.
- **Items**: drive through a glowing `?` crate, then fire it with `Space`,
  `E`, or a click on the item box. Crates hold a **Comet Dash** (speed),
  **Bubble Aegis** (shield), **Bramble Peel** (spiny trap dropped behind
  you) or **Gale Horn** (shoves nearby rivals).
- Grass and sand slow you down; the asphalt is where the lap times live.
- `P` pauses, `M` mutes, `R` restarts. First across the line after lap 3
  takes the cup; the results board shows everyone's time.

The HUD keeps the lap counter, your position, live standings, a minimap and
a speedometer on screen at all times, and the countdown lights get you off
the grid fairly.

## Run it

Static files, no build step, no network requests — every sound is synthesized
with WebAudio and every sprite is drawn with canvas shapes.

```sh
node serve.ts          # then open http://localhost:8080
```

Or open `game/index.html` through any static file server.

## Hand-in

`main.ts` copies `game/` and `screenshots/` to the output directory and
writes `dossier.json` with the vendored make.fun library:

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
```

Screenshots are real renders of the game's own code, posed through its
`?shot=grid|race|corner|finish` scenes (see `shots.json`).
