# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Despite the directory name, this repo is **Stardew Fair Helper**: a static, client-side web app that scores Grange Display entries for the Stardew Valley Fall Festival and, given an uploaded save file, recommends the highest-scoring 9-item combination. Hosted on GitHub Pages (upstream: MouseyPounds/stardew-fair-helper). Current release is v3.0 (Stardew Valley 1.5).

There is no build system, package manager, linter config, or test suite. The app uses plain JavaScript with no third-party libraries (jQuery and Select2 were removed in v3.1).

## Running

Open `index.html` directly in a browser, or serve the folder (e.g. `python3 -m http.server`) and load it. Testing save parsing requires a real Stardew Valley save file (XML) chosen through the file input.

## Architecture

- `index.html` — static layout: save-file input, 9 item rows (populated by JS), profession/event perk checkboxes, profit-margin field, results panel, and changelog. It loads `stardew-fair-helper.js?v=X.Y`; **bump that query string on each release** so browsers don't use a cached script.
- `stardew-fair-helper.js` — everything runs inside one `window.onload` closure:
  - `parseFile(xmlDoc)` reads the save XML (handles `xsi` vs `p3` namespace prefixes for PC vs iOS saves), walks every container for items, maps game category IDs to fair categories via `cat_translate`, reads professions/events to set perks, keeps the best item per fair category plus best "extras", and fills the form.
  - `adjustPrice` / `calculateItemScore` compute per-item points from base price, quality, perks, and profit margin; `calculateScore` sums item points + item-count bonus + category bonus (5/category, max 30) + 14 free points and reports placement.
  - Mod items (not in `obj_info`) are supported via display-name and manual category fields.
- **Generated data at the bottom of the JS** (`perk`, `cat_name`, `obj_info` around line 1517+) and the grouped item `data` array (used to fill native `<select>` optgroups) (around line 651) are output by `array-gen.pl`.

## Updating for a new game version

`array-gen.pl` contains the game's ObjectInformation JSON dump after its `__DATA__` marker. It filters invalid IDs (`@invalid`), maps raw categories to the 9 fair categories, and prints JS for `cat_name`, `obj_info`, and the Select2 `data` array:

```bash
perl array-gen.pl > /tmp/arrays.js
```

Then paste the output over the corresponding blocks in `stardew-fair-helper.js` by hand. A game update usually also means: refreshing the `__DATA__` dump, extending `@invalid`, updating the changelog in both `README.md` and `index.html`, and bumping the `?v=` script version.
