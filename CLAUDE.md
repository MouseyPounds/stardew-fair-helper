# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

This repo is the **Stardew Cooking Optimizer**: a static, client-side web app that reads a Stardew Valley save file and finds the cooking plan with the highest gain over selling the ingredients raw (dish sell prices minus the sell value of the ingredients used), solved as an integer linear program with HiGHS. It started as MouseyPounds' Stardew Fair Helper (Grange Display scorer); the fair-helper panels, scoring and perks code were removed in v3.3, though files and generated data still carry the old name.

There is no build system, package manager, linter config, or test suite. The app uses plain JavaScript (jQuery and Select2 were removed in v3.1). The one third-party dependency is HiGHS (`highs` on npm, WASM), loaded from jsDelivr in `index.html` for the Cooking Optimizer.

## Running

Open `index.html` directly in a browser, or serve the folder (e.g. `python3 -m http.server`) and load it. Testing save parsing requires a real Stardew Valley save file (XML) chosen through the file input.

## Architecture

- `index.html` — static layout: save-file input, progress bar, Cooking Optimizer panel, changelog. It loads HiGHS from jsDelivr, then `recipe-data.js`, `recipe-optimizer.js`, and `stardew-fair-helper.js?v=X.Y`; **bump the `?v=` query strings on each release** so browsers don't use a cached script.
- `stardew-fair-helper.js` — one `window.onload` closure: `parseFile(xmlDoc)` reads the save XML (handles `xsi` vs `p3` namespace prefixes for PC vs iOS saves), tallies every item in the player/farmhand inventories and chests, and collects learned recipes; then the cooking panel code (below). At the bottom is generated data from `array-gen.pl`: `obj_info` (1.5-era item names/prices/categories, still used for dish prices and ingredient categories), plus `perk`, `cat_name`, `artisanIDs` left over from the fair helper (unused).

## Cooking Optimizer

- `recipe-data.js` — `cooking_recipes` (81 recipes decoded once from the game's `Data/CookingRecipes.xnb`, Stardew 1.6.15, with the `xnb` npm package) and `extra_objects` (1.6 string-id items). Recipe format: ingredients `{ id: count }` (negative ids are categories: -4 fish, -5 egg, -6 milk), `yieldId`, `yieldCount`. Moss Soup (price 80) was added by hand because `Objects.xnb` could not be decoded.
- `recipe-optimizer.js` — `RecipeOptimizer.optimize(recipes, objects, stock)` builds a CPLEX-LP integer program (maximize sum of dish price * count minus the sell price of every ingredient used, stock constraints per ingredient, counts >= 0 integer; category slots get per-item variables) and solves it with HiGHS. Prices/categories come from `obj_info` (1.5-era) merged with `extra_objects`.
- `parseFile` in `stardew-fair-helper.js` tallies `cook_stock` (totals), `cook_qual` (per item and quality, which the optimizer uses), `cook_learned` (all players pooled) and `cook_profs` (main player's professions), and `runCooking()` drives the panel. Ingredient sell prices use quality (x1/1.25/1.5/2) and the Rancher/Tiller/Artisan/Fisher/Angler bonuses; no profession changes cooked dish prices. The options are two radio groups: "Measure by" Profit/Sales (Profit includes the ingredient-cost term in the objective; Sales does not; default Sales) and "Goal" Earn as much as possible / Reach at least X g, using the least dishes, ingredients or ingredient value (default: earn as much as possible). The target goal (in the chosen measure) turns the model into "reach at least the target while minimizing dishes cooked, ingredients used or ingredient cost"; the target becomes a constraint and the chosen quantity the objective (solved in two stages: minimize it, then pin it and minimize a tiebreak such as ingredient cost; merging both into one weighted objective took 27 s on a real save and froze the page). A target above the maximum falls back to the best plan. Stack size is read from `<Stack>` (1.5) or `<stack>` (1.6).

## Updating for a new game version

`array-gen.pl` contains the game's ObjectInformation JSON dump after its `__DATA__` marker. It filters invalid IDs (`@invalid`), maps raw categories to the 9 fair categories, and prints JS for `cat_name`, `obj_info`, and the Select2 `data` array:

```bash
perl array-gen.pl > /tmp/arrays.js
```

Then paste the output over the corresponding blocks in `stardew-fair-helper.js` by hand. A game update usually also means: refreshing the `__DATA__` dump, extending `@invalid`, updating the changelog in both `README.md` and `index.html`, and bumping the `?v=` script version.
