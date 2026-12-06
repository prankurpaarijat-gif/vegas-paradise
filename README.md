# Vegas Paradise

Luxury virtual gambling lounge featuring a persistent **Paradise Points (PP)** economy, Paradise Vault, VIP loyalty tiers, daily streak bonuses, promo redemption, transaction ledger, and **5 live casino suites** (`Velvet Jackpot Slots`, `Royal Strip Blackjack`, `Emerald Wheel Roulette`, `Skyline Crash`, and `Golden Baccarat`), with **Paradise Hold’em** (Poker) staged in `coming_soon` status for future release.

## Quick Start

```bash
node server/index.js
```

Then open `http://127.0.0.1:3888`.

Run the automated test suite:

```bash
node --test tests/*.test.js
```

## Architecture

- `server/pointsEngine.js` — Atomic point transactions, daily streak logic, promo codes, VIP tiers, Vault transfers, career stats, and `placeWager` / `settlePayout` hooks.
- `server/gameEngines.js` — Server-authoritative engines for Slots, Blackjack, Roulette, Crash, and Baccarat.
- `server/gameRegistry.js` — Catalog of registered games and status gating (`coming_soon` vs `active`/`beta`).
- `server/app.js` — Zero-dependency Node.js HTTP server & REST API (`/api/*` and `/api/play/*`).
- `public/js/gameHost.js` — `VegasGameHost` frontend SDK for mounting game modules into `#game-stage-mount`.
- `public/games/<game-id>/index.js` — Modular ES game UIs (`velvet-slots`, `royal-blackjack`, `emerald-roulette`, `skyline-crash`, `golden-baccarat`).
