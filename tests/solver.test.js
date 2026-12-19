'use strict';
// Unit tests for recipe-optimizer.js: small problems with answers worked out by hand, edge cases, and a
// brute-force cross-check on random instances. Run with: npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadOptimizer, loadRecipeData, validate } = require('./helpers/optimizer');

const RO = loadOptimizer();
const { cooking_recipes, extra_objects } = loadRecipeData();

// ---- tiny builders -------------------------------------------------------------------------------------------
const item = (name, price, cat) => ({ name, price, real_cat: cat === undefined ? -75 : cat });
const recipe = (ingredients, yieldId, yieldCount) => ({ ingredients, yieldId, yieldCount: yieldCount || 1 });
const stockOf = (o) => { // { id: amount } -> all normal quality
	const s = {};
	Object.keys(o).forEach((k) => { s[k] = { 0: o[k] }; });
	return s;
};
const dishes = (res) => res.plan.reduce((s, p) => s + p.count, 0);
const itemsUsed = (res) => Object.keys(res.used).reduce((s, k) => s + res.used[k], 0);
const count = (res, name) => (res.plan.find((p) => p.name === name) || { count: 0 }).count;

async function solve(recipes, objects, stock, options) {
	// round trip through JSON: the optimizer runs in its own vm realm, whose arrays and objects deepEqual would reject
	const res = JSON.parse(JSON.stringify(await RO.optimize(recipes, objects, stock, options)));
	assert.deepEqual(validate(res, recipes, objects, stock), [], 'result must respect stock and recipes');
	return res;
}

// ---- basics --------------------------------------------------------------------------------------------------
test('cooks as many of a single recipe as the stock allows', async () => {
	const objects = { a: item('A', 5), d: item('Dish', 40) };
	const res = await solve({ R: recipe({ a: 2 }, 'd') }, objects, stockOf({ a: 7 }));
	assert.equal(count(res, 'R'), 3);           // floor(7 / 2)
	assert.equal(res.revenue, 120);
	assert.equal(res.used.a, 6);
});

test('picks the more valuable use of a shared ingredient', async () => {
	// 6 eggs: Omelet (2 eggs, 100g) is worth 50g/egg, Salad (1 egg, 30g) only 30g/egg
	const objects = { e: item('Egg', 1), o: item('Omelet', 100), s: item('Salad', 30) };
	const res = await solve({ Omelet: recipe({ e: 2 }, 'o'), Salad: recipe({ e: 1 }, 's') }, objects, stockOf({ e: 6 }));
	assert.equal(res.revenue, 300);
	assert.equal(count(res, 'Omelet'), 3);
	assert.equal(count(res, 'Salad'), 0);
});

test('mixes recipes when leftovers allow it (integer solution, not just the best ratio)', async () => {
	// 5 units: A uses 2 (sells 11), B uses 3 (sells 17). Best is A + B = 28; 2*A alone = 22, B alone = 17.
	const objects = { u: item('U', 1), a: item('A', 11), b: item('B', 17) };
	const res = await solve({ A: recipe({ u: 2 }, 'a'), B: recipe({ u: 3 }, 'b') }, objects, stockOf({ u: 5 }));
	assert.equal(res.revenue, 28);
	assert.equal(count(res, 'A'), 1);
	assert.equal(count(res, 'B'), 1);
});

test('yieldCount multiplies the dish price', async () => {
	const objects = { a: item('A', 1), d: item('Dish', 25) };
	const res = await solve({ R: recipe({ a: 1 }, 'd', 2) }, objects, stockOf({ a: 3 }));
	assert.equal(res.revenue, 150);
	assert.equal(res.plan[0].price, 50);
});

test('a recipe needing several different ingredients is limited by the scarcest one', async () => {
	const objects = { a: item('A', 1), b: item('B', 1), c: item('C', 1), d: item('Dish', 60) };
	const res = await solve({ R: recipe({ a: 1, b: 2, c: 3 }, 'd') }, objects, stockOf({ a: 10, b: 10, c: 7 }));
	assert.equal(count(res, 'R'), 2); // c: floor(7/3)
});

test('string item ids (game 1.6 items) work', async () => {
	const objects = { Moss: item('Moss', 5, -16), MossSoup: item('Moss Soup', 80, -7) };
	const res = await solve({ 'Moss Soup': recipe({ Moss: 20 }, 'MossSoup') }, objects, stockOf({ Moss: 45 }));
	assert.equal(count(res, 'Moss Soup'), 2);
	assert.equal(res.revenue, 160);
});

test('moss soup in the shipped data uses 20 moss and sells for 80', () => {
	const r = cooking_recipes['Moss Soup'];
	assert.ok(r, 'Moss Soup is in recipe-data.js');
	assert.equal(r.ingredients.Moss, 20);
	assert.equal(extra_objects[r.yieldId].price, 80);
});

// ---- empty and degenerate inputs -----------------------------------------------------------------------------
test('no stock gives an empty plan, not an error', async () => {
	const res = await solve({ R: recipe({ a: 1 }, 'd') }, { a: item('A', 1), d: item('D', 9) }, {});
	assert.deepEqual(res.plan, []);
	assert.equal(res.revenue, 0);
});

test('no recipes gives an empty plan', async () => {
	const res = await solve({}, { a: item('A', 1) }, stockOf({ a: 5 }));
	assert.deepEqual(res.plan, []);
	assert.equal(res.net, 0);
});

test('no recipes with a target is flagged unreachable and empty', async () => {
	const res = await solve({}, {}, {}, { target: 100, targetMetric: 'dishes' });
	assert.deepEqual(res.plan, []);
	assert.equal(res.unreachable, true);
	assert.equal(res.target, 100);
});

test('stock too small for any recipe cooks nothing', async () => {
	const res = await solve({ R: recipe({ a: 5 }, 'd') }, { a: item('A', 1), d: item('D', 9) }, stockOf({ a: 4 }));
	assert.deepEqual(res.plan, []);
});

test('zero and missing stock amounts are ignored', async () => {
	const objects = { a: item('A', 1), d: item('D', 9) };
	const res = await solve({ R: recipe({ a: 1 }, 'd') }, objects, { a: { 0: 0, 2: 0 } });
	assert.deepEqual(res.plan, []);
});

test('recipes whose dish has no known price are skipped', async () => {
	const objects = { a: item('A', 1), d: { name: 'D', price: null, real_cat: -7 } };
	const res = await solve({ R: recipe({ a: 1 }, 'd'), S: recipe({ a: 1 }, 'missing') }, objects, stockOf({ a: 9 }));
	assert.deepEqual(res.plan, []);
});

test('items missing from the price table (mods) are treated as free to buy but never crash', async () => {
	const objects = { a: { name: 'Modded', price: 0, real_cat: 0 }, d: item('D', 9) };
	const res = await solve({ R: recipe({ a: 1 }, 'd') }, objects, stockOf({ a: 3 }), { countIngredientCost: true });
	assert.equal(count(res, 'R'), 3);
	assert.equal(res.ingredientValue, 0);
});

test('a very large stock stays exact', async () => {
	const objects = { a: item('A', 1), d: item('D', 7) };
	const res = await solve({ R: recipe({ a: 3 }, 'd') }, objects, stockOf({ a: 300001 }));
	assert.equal(count(res, 'R'), 100000);
	assert.equal(res.revenue, 700000);
});

test('is deterministic: same input, same answer', async () => {
	const objects = { a: item('A', 3), b: item('B', 4), x: item('X', 40), y: item('Y', 55) };
	const recipes = { X: recipe({ a: 2, b: 1 }, 'x'), Y: recipe({ a: 1, b: 2 }, 'y') };
	const stock = stockOf({ a: 9, b: 8 });
	const r1 = await solve(recipes, objects, stock, { countIngredientCost: true });
	const r2 = await solve(recipes, objects, stock, { countIngredientCost: true });
	assert.deepEqual(r1, r2);
});

test('does not modify its inputs', async () => {
	const objects = { a: item('A', 3), d: item('D', 20) };
	const recipes = { R: recipe({ a: 1 }, 'd') };
	const stock = { a: { 0: 4, 2: 2 } };
	const copy = JSON.stringify([objects, recipes, stock]);
	await solve(recipes, objects, stock, { countIngredientCost: true, professions: [0, 1], target: 40 });
	assert.equal(JSON.stringify([objects, recipes, stock]), copy);
});

// ---- profit vs sales -----------------------------------------------------------------------------------------
test('sales mode ignores ingredient cost; a dish worth less than its ingredients still gets cooked', async () => {
	const objects = { a: item('Pricey', 100), d: item('Cheap dish', 10) };
	const res = await solve({ R: recipe({ a: 1 }, 'd') }, objects, stockOf({ a: 4 }), { countIngredientCost: false });
	assert.equal(count(res, 'R'), 4);
	assert.equal(res.revenue, 40);
	assert.equal(res.ingredientValue, 400); // still reported
	assert.equal(res.countIngredientCost, false);
});

test('profit mode never cooks a dish that loses money', async () => {
	const objects = { a: item('Pricey', 100), d: item('Cheap dish', 10) };
	const res = await solve({ R: recipe({ a: 1 }, 'd') }, objects, stockOf({ a: 4 }), { countIngredientCost: true });
	assert.deepEqual(res.plan, []);
	assert.equal(res.net, 0);
	assert.equal(res.countIngredientCost, true);
});

test('profit mode only cooks the profitable part of a mix', async () => {
	// 1 gem (60g raw): Good sells 100 (net +40), Bad sells 50 (net -10)
	const objects = { g: item('Gem', 60), good: item('Good', 100), bad: item('Bad', 50) };
	const res = await solve({ Good: recipe({ g: 1 }, 'good'), Bad: recipe({ g: 1 }, 'bad') }, objects, stockOf({ g: 3 }), { countIngredientCost: true });
	assert.equal(count(res, 'Good'), 3);
	assert.equal(count(res, 'Bad'), 0);
	assert.equal(res.net, 120);
});

test('profit can prefer a different plan than sales', async () => {
	// Fancy: 100g from 1 truffle (raw 90) = +10. Plain: 40g from 1 egg (raw 5) = +35. One of each ingredient.
	const objects = { t: item('Truffle', 90), e: item('Egg', 5), fancy: item('Fancy', 100), plain: item('Plain', 40) };
	const recipes = { Fancy: recipe({ t: 1 }, 'fancy'), Plain: recipe({ e: 1 }, 'plain') };
	const stock = stockOf({ t: 1, e: 1 });
	const sales = await solve(recipes, objects, stock, { countIngredientCost: false });
	const profit = await solve(recipes, objects, stock, { countIngredientCost: true });
	assert.equal(sales.revenue, 140);   // both dishes
	assert.equal(profit.net, 45);       // both are still positive here: 10 + 35
	// make Fancy lose money instead
	objects.t.price = 130;
	const profit2 = await solve(recipes, objects, stock, { countIngredientCost: true });
	assert.equal(count(profit2, 'Fancy'), 0);
	assert.equal(profit2.net, 35);
});

// ---- categories and quality ----------------------------------------------------------------------------------
test('a category slot uses only items of that category', async () => {
	const objects = { f1: item('Carp', 30, -4), v1: item('Leek', 60, -75), d: item('Fish dish', 100) };
	const res = await solve({ R: recipe({ '-4': 1 }, 'd') }, objects, stockOf({ f1: 2, v1: 9 }));
	assert.equal(count(res, 'R'), 2);
	assert.deepEqual(res.used, { f1: 2 });
});

test('profit mode fills a category slot with the cheapest items', async () => {
	const objects = { cheap: item('Cheap fish', 30, -4), dear: item('Dear fish', 90, -4), d: item('Dish', 200) };
	const res = await solve({ R: recipe({ '-4': 1 }, 'd') }, objects, stockOf({ cheap: 2, dear: 5 }), { countIngredientCost: true });
	assert.equal(count(res, 'R'), 7);
	assert.equal(res.used.cheap, 2);   // cheap ones go first
	assert.equal(res.used.dear, 5);
	// one dish fewer than the stock: the dearest fish stays unused
	const res2 = await solve({ R: recipe({ '-4': 2 }, 'd') }, objects, stockOf({ cheap: 2, dear: 5 }), { countIngredientCost: true });
	assert.equal(count(res2, 'R'), 3);
	assert.equal(res2.used.cheap, 2);
	assert.equal(res2.used.dear, 4);
});

test('profit mode spends the lowest quality first; sales mode may use any quality', async () => {
	const objects = { a: item('A', 100), d: item('D', 500) };
	const stock = { a: { 0: 1, 1: 1, 2: 1, 4: 1 } };
	const profit = await solve({ R: recipe({ a: 1 }, 'd') }, objects, stock, { countIngredientCost: true });
	assert.equal(count(profit, 'R'), 4);
	assert.equal(profit.ingredientValue, 100 + 125 + 150 + 200);  // everything must go: each dish still nets a profit
	const profit1 = await solve({ R: recipe({ a: 1 }, 'd') }, objects, stock, { countIngredientCost: true, target: 300, targetMetric: 'cost' });
	assert.equal(profit1.ingredientValue, 100);                   // a single dish uses the normal-quality one
	assert.deepEqual(profit1.usedByQuality, { a: { 0: 1 } });
	const sales = await solve({ R: recipe({ a: 1 }, 'd') }, objects, stock, { countIngredientCost: false });
	assert.equal(sales.revenue, 2000);
});

test('quality multipliers: silver 1.25, gold 1.5, iridium 2 (rounded down)', async () => {
	const objects = { a: item('A', 33), d: item('D', 1000) };
	const cases = [[0, 33], [1, 41], [2, 49], [4, 66]];   // floor(33*1.25)=41, floor(33*1.5)=49
	for (const [q, expected] of cases) {
		const res = await solve({ R: recipe({ a: 1 }, 'd') }, objects, { a: { [q]: 1 } }, { countIngredientCost: true });
		assert.equal(res.ingredientValue, expected, 'quality ' + q);
	}
});

test('professions raise what ingredients would sell for (and so the cost in profit mode)', async () => {
	const dish = item('Dish', 1000);
	const run = async (cat, id, profs) => {
		const objects = { x: Object.assign(item('X', 100, cat), {}), d: dish };
		if (id) { objects[id] = objects.x; delete objects.x; }
		const key = id || 'x';
		const res = await solve({ R: recipe({ [key]: 1 }, 'd') }, objects, stockOf({ [key]: 1 }), { countIngredientCost: true, professions: profs });
		return res.ingredientValue;
	};
	assert.equal(await run(-4, null, []), 100);
	assert.equal(await run(-4, null, [6]), 125);     // Fisher
	assert.equal(await run(-4, null, [8]), 150);     // Angler
	assert.equal(await run(-4, null, [6, 8]), 150);  // Angler replaces Fisher, no stacking
	assert.equal(await run(-18, null, [0]), 120);    // Rancher: animal products
	assert.equal(await run(-5, null, [0]), 120);     // eggs
	assert.equal(await run(-6, null, [0]), 120);     // milk
	assert.equal(await run(-75, null, [1]), 110);    // Tiller: vegetables
	assert.equal(await run(-79, null, [1]), 110);    // fruit
	assert.equal(await run(-80, null, [1]), 110);    // flowers
	assert.equal(await run(-26, null, [4]), 140);    // Artisan goods
	assert.equal(await run(-26, '247', [4]), 100);   // oil gets no Artisan bonus
	assert.equal(await run(-4, null, [0, 1, 4]), 100);  // wrong professions change nothing
	assert.equal(await run(-18, null, [0, 6]), 120);
});

test('professions never change what a dish sells for', async () => {
	const objects = { a: item('A', 1), d: item('D', 77, -7) };
	const none = await solve({ R: recipe({ a: 1 }, 'd') }, objects, stockOf({ a: 2 }));
	const all = await solve({ R: recipe({ a: 1 }, 'd') }, objects, stockOf({ a: 2 }), { professions: [0, 1, 4, 6, 8] });
	assert.equal(none.revenue, all.revenue);
});

test('ingredient cost with professions can turn a profitable dish into a loss', async () => {
	// A fish costing 100 raw, 1.5x with Angler = 150; dish sells 120. Without Angler profit +20, with Angler -30.
	const objects = { f: item('Fish', 100, -4), d: item('Dish', 120) };
	const r = { R: recipe({ f: 1 }, 'd') };
	const without = await solve(r, objects, stockOf({ f: 1 }), { countIngredientCost: true });
	const withAngler = await solve(r, objects, stockOf({ f: 1 }), { countIngredientCost: true, professions: [8] });
	assert.equal(without.net, 20);
	assert.deepEqual(withAngler.plan, []);
});

// ---- targets -------------------------------------------------------------------------------------------------
test('a target at or below what one dish earns cooks the minimum', async () => {
	const objects = { a: item('A', 1), d: item('D', 50) };
	const res = await solve({ R: recipe({ a: 1 }, 'd') }, objects, stockOf({ a: 100 }), { target: 50, targetMetric: 'dishes' });
	assert.equal(res.unreachable, false);
	assert.equal(count(res, 'R'), 1);
	const res2 = await solve({ R: recipe({ a: 1 }, 'd') }, objects, stockOf({ a: 100 }), { target: 51, targetMetric: 'dishes' });
	assert.equal(count(res2, 'R'), 2);   // 51 needs a second dish
});

test('a target exactly equal to the maximum is reachable', async () => {
	const objects = { a: item('A', 1), d: item('D', 50) };
	const res = await solve({ R: recipe({ a: 1 }, 'd') }, objects, stockOf({ a: 4 }), { target: 200, targetMetric: 'dishes' });
	assert.equal(res.unreachable, false);
	assert.equal(res.revenue, 200);
});

test('a target one above the maximum falls back to the best plan and says so', async () => {
	const objects = { a: item('A', 1), d: item('D', 50) };
	const res = await solve({ R: recipe({ a: 1 }, 'd') }, objects, stockOf({ a: 4 }), { target: 201, targetMetric: 'dishes' });
	assert.equal(res.unreachable, true);
	assert.equal(res.target, 201);
	assert.equal(res.revenue, 200);
});

test('a huge target is unreachable and still returns the maximum plan', async () => {
	const objects = { a: item('A', 1), d: item('D', 50) };
	for (const metric of ['dishes', 'items', 'cost']) {
		const res = await solve({ R: recipe({ a: 1 }, 'd') }, objects, stockOf({ a: 4 }), { target: 1e12, targetMetric: metric });
		assert.equal(res.unreachable, true, metric);
		assert.equal(res.revenue, 200, metric);
	}
});

test('target of 0, negative or NaN is ignored (normal maximize)', async () => {
	const objects = { a: item('A', 1), d: item('D', 50) };
	for (const target of [0, -5, NaN, undefined, null]) {
		const res = await solve({ R: recipe({ a: 1 }, 'd') }, objects, stockOf({ a: 4 }), { target });
		assert.equal(res.target, null, String(target));
		assert.equal(res.unreachable, false, String(target));
		assert.equal(res.revenue, 200, String(target));
	}
});

test('target metrics choose different plans: dishes vs items vs cost', async () => {
	// Big: 1 dish for 100g using 5 cheap units (price 1 each). Small: 1 dish for 30g using 1 dear unit (price 10).
	const objects = { c: item('Cheap', 1), p: item('Dear', 10), big: item('Big', 100), small: item('Small', 30) };
	const recipes = { Big: recipe({ c: 5 }, 'big'), Small: recipe({ p: 1 }, 'small') };
	const stock = stockOf({ c: 50, p: 50 });
	const dishesRes = await solve(recipes, objects, stock, { target: 100, targetMetric: 'dishes' });
	assert.equal(dishes(dishesRes), 1);
	assert.equal(count(dishesRes, 'Big'), 1);
	const itemsRes = await solve(recipes, objects, stock, { target: 100, targetMetric: 'items' });
	assert.equal(itemsRes.revenue >= 100, true);
	assert.equal(itemsRes.revenue, 120);                 // 4 Small dishes use 4 items, Big uses 5
	assert.equal(itemsUsed(itemsRes), 4);
	assert.equal(count(itemsRes, 'Small'), 4);
	const costRes = await solve(recipes, objects, stock, { target: 100, targetMetric: 'cost' });
	assert.equal(costRes.ingredientValue, 5);            // one Big dish costs 5 raw, four Small dishes cost 40
	assert.equal(count(costRes, 'Big'), 1);
});

test('cost metric can differ from the dishes metric', async () => {
	// A: 1 dish, 100g, uses one 50g item. B: 1 dish, 30g, uses a 1g item. Target 100.
	const objects = { pa: item('Pa', 50), pb: item('Pb', 1), a: item('A', 100), b: item('B', 30) };
	const recipes = { A: recipe({ pa: 1 }, 'a'), B: recipe({ pb: 1 }, 'b') };
	const stock = stockOf({ pa: 5, pb: 20 });
	const byDishes = await solve(recipes, objects, stock, { target: 100, targetMetric: 'dishes' });
	assert.equal(dishes(byDishes), 1);
	assert.equal(count(byDishes, 'A'), 1);
	const byCost = await solve(recipes, objects, stock, { target: 100, targetMetric: 'cost' });
	assert.equal(byCost.ingredientValue, 4);     // 4 x B for 120g
	assert.equal(count(byCost, 'B'), 4);
});

test('tie break: among plans with the fewest dishes, the cheapest ingredients are spent', async () => {
	const objects = { cheap: item('Cheap', 5, -4), dear: item('Dear', 50, -4), d: item('D', 100) };
	const res = await solve({ R: recipe({ '-4': 1 }, 'd') }, objects, stockOf({ cheap: 3, dear: 3 }), { target: 200, targetMetric: 'dishes' });
	assert.equal(dishes(res), 2);
	assert.equal(res.used.cheap, 2);
	assert.equal(res.used.dear || 0, 0);
});

test('target in profit terms means profit, not sales', async () => {
	// Each dish sells 100 but its ingredient would sell for 60: profit 40 per dish, so profit 100 needs 3 dishes.
	const objects = { a: item('A', 60), d: item('D', 100) };
	const r = { R: recipe({ a: 1 }, 'd') };
	const stock = stockOf({ a: 10 });
	const sales = await solve(r, objects, stock, { target: 100, targetMetric: 'dishes', countIngredientCost: false });
	const profit = await solve(r, objects, stock, { target: 100, targetMetric: 'dishes', countIngredientCost: true });
	assert.equal(dishes(sales), 1);
	assert.equal(dishes(profit), 3);
	assert.ok(profit.net >= 100);
});

test('profit target is unreachable when no dish makes a profit', async () => {
	const objects = { a: item('A', 100), d: item('D', 10) };
	const res = await solve({ R: recipe({ a: 1 }, 'd') }, objects, stockOf({ a: 5 }), { target: 1, countIngredientCost: true, targetMetric: 'dishes' });
	assert.equal(res.unreachable, true);
	assert.deepEqual(res.plan, []);
});

test('an unknown targetMetric defaults sensibly (dishes)', async () => {
	const objects = { a: item('A', 1), d: item('D', 50) };
	const res = await solve({ R: recipe({ a: 1 }, 'd') }, objects, stockOf({ a: 10 }), { target: 120 });
	assert.equal(res.metric, 'dishes');
	assert.equal(dishes(res), 3);
});

test('a fractional target rounds up in effect (revenue must be at least the target)', async () => {
	const objects = { a: item('A', 1), d: item('D', 50) };
	const res = await solve({ R: recipe({ a: 1 }, 'd') }, objects, stockOf({ a: 10 }), { target: 100.5, targetMetric: 'dishes' });
	assert.equal(dishes(res), 3);
});

// ---- model shape ---------------------------------------------------------------------------------------------
test('the LP text maximizes without a target and minimizes with one, with every variable integer and non-negative', () => {
	const objects = { a: item('A', 3), d: item('D', 20) };
	const recipes = { R: recipe({ a: 1 }, 'd') };
	const maxLp = RO.buildLP(recipes, objects, { a: { 0: 4 } }, false, {}, null).lp;
	assert.match(maxLp, /^Maximize/);
	assert.match(maxLp, /General\n v0 v1\nEnd/);
	assert.match(maxLp, /0 <= v0/);
	const minLp = RO.buildLP(recipes, objects, { a: { 0: 4 } }, false, {}, { target: 20, metric: 'dishes' }).lp;
	assert.match(minLp, /^Minimize/);
	assert.match(minLp, />= 20/);
});

test('profit objective has a negative term per ingredient use; sales does not', () => {
	const objects = { a: item('A', 3), d: item('D', 20) };
	const recipes = { R: recipe({ a: 1 }, 'd') };
	const sales = RO.buildLP(recipes, objects, { a: { 0: 4 } }, false, {}, null).lp;
	const profit = RO.buildLP(recipes, objects, { a: { 0: 4 } }, true, {}, null).lp;
	assert.match(sales.split('\n')[1], /^ obj: \+ 20 v0$/);
	assert.match(profit.split('\n')[1], /obj: \+ 20 v0 - 3 v1/);
});

// ---- brute-force cross-check ---------------------------------------------------------------------------------
// Random small instances (single quality, specific items) solved by enumerating every possible plan.
function rng(seed) { let s = seed; return () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; }; }
const ri = (rand, lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));

function instance(rand) {
	const nItems = 3, nRecipes = ri(rand, 2, 3), objects = {}, recipes = {}, stock = {};
	for (let i = 0; i < nItems; i++) { objects['i' + i] = item('I' + i, ri(rand, 1, 30)); stock['i' + i] = { 0: ri(rand, 0, 7) }; }
	for (let r = 0; r < nRecipes; r++) {
		const ing = {};
		for (let i = 0; i < nItems; i++) { if (rand() < 0.6) { ing['i' + i] = ri(rand, 1, 3); } }
		if (!Object.keys(ing).length) { ing.i0 = ri(rand, 1, 3); }
		objects['y' + r] = item('Y' + r, ri(rand, 10, 120), -7);
		recipes['R' + r] = recipe(ing, 'y' + r, ri(rand, 1, 2));
	}
	return { objects, recipes, stock };
}

// Every feasible x vector with its revenue, cost (raw value of ingredients), dishes and items.
function enumerate(inst) {
	const names = Object.keys(inst.recipes), out = [];
	const cap = names.map((n) => Math.min(...Object.keys(inst.recipes[n].ingredients).map((k) => Math.floor(inst.stock[k][0] / inst.recipes[n].ingredients[k]))));
	(function rec(i, x) {
		if (i === names.length) {
			const use = {};
			let ok = true, revenue = 0, cost = 0, itemsN = 0, d = 0;
			names.forEach((n, j) => {
				const r = inst.recipes[n];
				d += x[j];
				revenue += x[j] * inst.objects[r.yieldId].price * r.yieldCount;
				Object.keys(r.ingredients).forEach((k) => {
					const u = r.ingredients[k] * x[j];
					use[k] = (use[k] || 0) + u; itemsN += u; cost += u * inst.objects[k].price;
				});
			});
			Object.keys(use).forEach((k) => { if (use[k] > inst.stock[k][0]) { ok = false; } });
			if (ok) { out.push({ revenue, cost, items: itemsN, dishes: d, profit: revenue - cost }); }
			return;
		}
		for (let v = 0; v <= cap[i]; v++) { rec(i + 1, x.concat(v)); }
	}(0, []));
	return out;
}

test('matches brute force on 60 random instances: maximize sales and maximize profit', async () => {
	const rand = rng(12345);
	for (let n = 0; n < 60; n++) {
		const inst = instance(rand), all = enumerate(inst);
		const bestSales = Math.max(...all.map((p) => p.revenue)), bestProfit = Math.max(...all.map((p) => p.profit));
		const sales = await solve(inst.recipes, inst.objects, inst.stock, { countIngredientCost: false });
		const profit = await solve(inst.recipes, inst.objects, inst.stock, { countIngredientCost: true });
		assert.equal(sales.revenue, bestSales, 'sales, instance ' + n);
		assert.equal(profit.net, bestProfit, 'profit, instance ' + n);
	}
});

test('matches brute force on 60 random instances: every target metric, in both measures', async () => {
	const rand = rng(777);
	let reachable = 0, unreachable = 0;
	for (let n = 0; n < 60; n++) {
		const inst = instance(rand), all = enumerate(inst);
		for (const profitMode of [false, true]) {
			const score = (p) => (profitMode ? p.profit : p.revenue);
			const best = Math.max(...all.map(score));
			if (best <= 0) { continue; }
			// targets: a fraction of the maximum, exactly the maximum, and one above it
			const targets = [Math.max(1, Math.floor(best * rand())), best, best + 1];
			for (const target of targets) {
				for (const metric of ['dishes', 'items', 'cost']) {
					const res = await solve(inst.recipes, inst.objects, inst.stock, { countIngredientCost: profitMode, target, targetMetric: metric });
					const feasible = all.filter((p) => score(p) >= target);
					if (!feasible.length) {
						unreachable++;
						assert.equal(res.unreachable, true, `instance ${n} target ${target} should be unreachable`);
						assert.equal(profitMode ? res.net : res.revenue, best, 'fallback is the best plan');
						continue;
					}
					reachable++;
					assert.equal(res.unreachable, false, `instance ${n} ${metric} target ${target} should be reachable`);
					const primary = (p) => (metric === 'dishes' ? p.dishes : metric === 'items' ? p.items : p.cost);
					const tie = (p) => (metric === 'cost' ? p.items : p.cost);
					const minPrimary = Math.min(...feasible.map(primary));
					const minTie = Math.min(...feasible.filter((p) => primary(p) === minPrimary).map(tie));
					const got = { dishes: dishes(res), items: itemsUsed(res), cost: res.ingredientValue };
					assert.ok((profitMode ? res.net : res.revenue) >= target, `instance ${n}: target ${target} not met`);
					assert.equal(got[metric], minPrimary, `instance ${n} ${profitMode ? 'profit' : 'sales'} ${metric} target ${target}: not minimal`);
					assert.equal(metric === 'cost' ? got.items : got.cost, minTie, `instance ${n} ${metric} target ${target}: tie break`);
				}
			}
		}
	}
	assert.ok(reachable > 200 && unreachable > 20, `covered both outcomes (reachable ${reachable}, unreachable ${unreachable})`);
});

// Larger optimum values (hundreds of dishes), so a solver gap that is too loose would show up.
test('matches brute force on 25 larger instances: fewest dishes and fewest items to reach a big target', async () => {
	const rand = rng(2024);
	for (let n = 0; n < 25; n++) {
		const u = ri(rand, 150, 300);                    // units of the one shared ingredient
		const objects = { u: item('U', ri(rand, 1, 9)) }, recipes = {}, spec = [];
		for (let r = 0; r < 3; r++) {
			const need = ri(rand, 1, 6), price = ri(rand, 7, 99);
			objects['y' + r] = item('Y' + r, price, -7);
			recipes['R' + r] = recipe({ u: need }, 'y' + r);
			spec.push({ need, price });
		}
		const stock = stockOf({ u });
		// two passes over every plan (no big arrays): first the best revenue, then the fewest dishes / items reaching the target
		const each = (fn) => {
			for (let a = 0; a * spec[0].need <= u; a++) {
				for (let b = 0; a * spec[0].need + b * spec[1].need <= u; b++) {
					const used = a * spec[0].need + b * spec[1].need;
					const cMax = Math.floor((u - used) / spec[2].need);
					for (let c = 0; c <= cMax; c++) {
						fn(a + b + c, used + c * spec[2].need, a * spec[0].price + b * spec[1].price + c * spec[2].price);
					}
				}
			}
		};
		let best = 0;
		each((d, it, rev) => { if (rev > best) { best = rev; } });
		const target = Math.floor(best * (0.6 + 0.4 * rand()));
		const min = { dishes: Infinity, items: Infinity };
		each((d, it, rev) => { if (rev >= target) { min.dishes = Math.min(min.dishes, d); min.items = Math.min(min.items, it); } });
		for (const metric of ['dishes', 'items']) {
			const res = await solve(recipes, objects, stock, { target, targetMetric: metric });
			const want = min[metric];
			assert.equal(metric === 'dishes' ? dishes(res) : itemsUsed(res), want, `instance ${n}, ${metric}, target ${target}`);
		}
	}
});
