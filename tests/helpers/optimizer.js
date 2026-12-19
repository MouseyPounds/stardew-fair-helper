'use strict';
// Loads recipe-optimizer.js on its own (no browser) with HiGHS from node_modules.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..', '..');
const highsFactory = require('highs');
const buildDir = path.dirname(require.resolve('highs'));

function loadOptimizer() {
	const ctx = vm.createContext({
		Highs: () => highsFactory({ locateFile: (f) => path.join(buildDir, f) }),
		Promise, Math, Object, Number, Array, JSON, RegExp, Error, String
	});
	vm.runInContext(fs.readFileSync(path.join(ROOT, 'recipe-optimizer.js'), 'utf8') + '\nthis.RecipeOptimizer = RecipeOptimizer;', ctx);
	return ctx.RecipeOptimizer;
}

function loadRecipeData() {
	const ctx = vm.createContext({});
	vm.runInContext(fs.readFileSync(path.join(ROOT, 'recipe-data.js'), 'utf8') + '\nthis.cooking_recipes = cooking_recipes; this.extra_objects = extra_objects;', ctx);
	return { cooking_recipes: ctx.cooking_recipes, extra_objects: ctx.extra_objects };
}

// Independent checker: does a result respect the stock and the recipes? Returns a list of problems (empty = valid).
function validate(res, recipes, objects, stock) {
	const problems = [];
	const usedQ = res.usedByQuality || {};
	Object.keys(usedQ).forEach((id) => {
		Object.keys(usedQ[id]).forEach((q) => {
			const have = (stock[id] && stock[id][q]) || 0;
			if (usedQ[id][q] > have) { problems.push(`uses ${usedQ[id][q]} of item ${id} quality ${q}, owns ${have}`); }
		});
	});
	let revenue = 0;
	res.plan.forEach((p) => {
		const r = recipes[p.name];
		if (!r) { problems.push('unknown recipe ' + p.name); return; }
		if (!(p.count > 0) || !Number.isInteger(p.count)) { problems.push(`${p.name}: count ${p.count} is not a positive integer`); }
		const need = Object.keys(r.ingredients).reduce((s, k) => s + r.ingredients[k] * p.count, 0);
		const got = Object.keys(p.ingredients).reduce((s, k) => s + p.ingredients[k], 0);
		if (need !== got) { problems.push(`${p.name}: needs ${need} ingredients, plan supplies ${got}`); }
		// every specific-item slot must be filled with exactly that item, every category slot with items of the category
		Object.keys(r.ingredients).filter((k) => Number(k) >= 0 || !/^-/.test(k)).forEach((k) => {
			if ((p.ingredients[k] || 0) !== r.ingredients[k] * p.count) { problems.push(`${p.name}: slot ${k} filled ${p.ingredients[k] || 0}, needs ${r.ingredients[k] * p.count}`); }
		});
		Object.keys(p.ingredients).forEach((id) => {
			const slots = Object.keys(r.ingredients);
			const ok = slots.some((k) => (/^-\d+$/.test(k) ? objects[id] && objects[id].real_cat === Number(k) : k === id));
			if (!ok) { problems.push(`${p.name}: item ${id} fits no slot`); }
		});
		revenue += p.count * objects[r.yieldId].price * (r.yieldCount || 1);
	});
	if (revenue !== res.revenue) { problems.push(`revenue ${res.revenue} != recomputed ${revenue}`); }
	if (res.net !== res.revenue - res.ingredientValue) { problems.push('net != revenue - ingredientValue'); }
	for (let i = 1; i < res.plan.length; i++) {
		if (res.plan[i - 1].count * res.plan[i - 1].price < res.plan[i].count * res.plan[i].price) { problems.push('plan is not sorted by subtotal'); break; }
	}
	return problems;
}

module.exports = { loadOptimizer, loadRecipeData, validate };
