# Contributing to JACo's Soundcloud

Thanks for helping make the world's most obvious SoundCloud copy slightly less obvious.

## Getting going

```bash
npm install
npm run dev
```

Check your work before opening a PR:

```bash
npm run typecheck   # tsc --noEmit
npm run build       # vite build
```

CI runs both on every PR against Node 20 and 22.

## Ground rules

- **SoundCloud's design language is the spec.** `#ff5500` orange, Inter (stand-in for Interstate),
  hairline `#e5e5e5` borders, 3–6 px radii. No green accent dots, no purple gradients, no glassmorphism.
- **No fake data.** If a number or artwork is missing, render the fallback, not an invented value.
- **Playback always wins over caching.** Cache failures must degrade to plain streaming, never to silence.
- **Keep it account-free.** Features requiring a SoundCloud login don't belong in core.
- **Don't add green.** Seriously.

## Reporting bugs

Open an issue at https://github.com/bufferclick/JACos/issues with:

- what you pasted (URL shape, not necessarily the full private link),
- what happened vs. what you expected,
- browser + console output if playback was involved.

## Versioning & release PRs

- Every update ships as its own PR titled with its version (e.g. `v0.1.4`).
- Bump the version by **0.0.1** per update: `0.1.4` → `0.1.5`. When a patch bump would reach `0.1.10`, roll to the
  next minor instead (`0.1.9` → `0.2.0`).
- Keep `package.json`, `package-lock.json`, the README version badge, the `index.html` generator meta tag and the
  in-app footer (which reads `package.json`) in sync in the same PR.
- Add a matching entry under **Changelog** in the README.

## Pull requests

1. Fork and branch from `main`.
2. Keep PRs focused — one feature or fix per PR.
3. Fill in the PR template and link any related issue.

## Every release gets a phone pass

Not optional, and not "the desktop layout, narrower". Before a version ships, open every screen it touched at
390 × 844 and check it: the header (picture, name, handle), each new stat or badge, every list row with its
controls, the tabs, the forms, and the player with the tab bar and the safe area underneath it.

Things that have bitten before, in this order:

- **A grid with more children than columns.** The extra one wraps onto its own line and nobody notices on a
  wide screen. Count the children against `grid-template-columns`.
- **A row that fits at 1200px.** Three controls in a `justify-content: space-between` row squeeze to nothing
  at 390px; make it a column, or a two-column grid.
- **Hover-only controls.** A remove button at `opacity: 0` is invisible until you hover, and a phone cannot
  hover. `@media (hover: none)` or a real, visible target.
- **The fixed player and the tab bar.** Anything at the bottom of a page or a sheet has to clear both, plus
  `env(safe-area-inset-bottom)`.
- **Inputs under 16px.** iOS zooms the whole page when one takes focus.

## A deploy has to reach a browser that already has the app

The site is a hashed bundle behind a service worker, so an open tab keeps the code it was given. A release that
does not deal with that looks like a release that never happened. Three things make a deploy land:

1. `public/_headers` — `sw.js`, `index.html` and `/` are `no-cache`; `/assets/*` is immutable.
2. `public/sw.js` — bump `VERSION` on a release. The activate handler deletes every older `jacos-v*-shell`.
3. `version.json` (written by the build) plus `src/lib/updateWatch.ts` — an open tab compares its own version
   with the server's and offers a reload. Never reload a tab by itself; someone may be mid-song.
