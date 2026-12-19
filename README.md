# Stardew Cooking Optimizer

A web app that reads a [Stardew Valley](http://stardewvalley.net/) save file and works out which dishes to cook to earn the most money from the ingredients you own (inventories and chests), using only the recipes you have learned.

It is solved exactly as an integer linear program with [HiGHS](https://highs.dev/). Everything runs in your browser and the save file is never uploaded.

## Options

- **Measure by:** *Sales* (what the dishes sell for) or *Profit* (sales minus what the ingredients would have sold for raw).
- **Goal:** *Earn as much as possible*, or *Reach at least* an amount while using the fewest dishes cooked, the fewest ingredients, or the lowest ingredient value.

Ingredient values account for item quality and the Rancher, Tiller, Artisan, Fisher and Angler professions.

## Running it

It is plain JavaScript with no build step. Open `index.html` in a browser, or serve the folder (for example `python3 -m http.server`) and load it. HiGHS is loaded from a CDN, so an internet connection is needed.

## Tests

```bash
npm install
npm test
```

The tests cover the solver (hand-worked cases, edge cases, brute-force cross-checks) and the page itself (every option combination, accuracy, run time and the automatic re-run) using the real sample save in `tests/fixtures/`.

## Acknowledgements

This project was built on top of [Stardew Fair Helper](https://github.com/MouseyPounds/stardew-fair-helper) by MouseyPounds (MIT licensed; see `LICENSE`). Stardew Valley is developed by ConcernedApe.
