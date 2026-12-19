/* recipe-optimizer.js
 * Integer linear program for the best cooking plan, solved with HiGHS (highs-js, WebAssembly).
 *
 *   maximize    sum_r  c_r * x_r  [ -  sum_{i,q}  p_{i,q} * y_{i,q} ]       (bracketed term optional)
 *   subject to  sum_{r,slot}  y_{r,slot,i,q} <= s_{i,q}    for every item i and quality q owned (stock)
 *               sum_{i,q}  y_{r,slot,i,q} = need_{r,slot} * x_r    for every ingredient slot of every recipe
 *               x_r, y >= 0, integer
 *
 * x_r = times recipe r is cooked, c_r = sell price of its yield, y = how many of item i at quality q fill an ingredient
 * slot of recipe r (a slot is one specific item, or "any fish/egg/milk/..." where negative ids are item categories),
 * s_{i,q} = amount owned, p_{i,q} = what one such item would sell for raw. The optional second term
 * (options.countIngredientCost) is the opportunity cost: whatever is cooked can no longer be sold raw, so the objective
 * becomes profit over selling every ingredient as is. A dish that sells for less than its ingredients is then never
 * chosen, and category slots pick the cheapest items.
 *
 * Inputs
 *   recipes: learned subset of cooking_recipes (recipe-data.js)
 *   objects: obj_info merged with extra_objects, { "194": { name: "Fried Egg", price: 35, real_cat: -7 }, ... }
 *   stock:   { "176": { "0": 10, "2": 3 }, ... }   item id -> quality (0 normal, 1 silver, 2 gold, 4 iridium) -> amount owned
 *   options: { countIngredientCost: bool,   include the ingredient cost term in the objective
 *              professions: [ids],           saved profession ids; they raise what ingredients would sell for
 *              target: number,               optional; instead of maximizing, reach at least this much (profit when
 *                                            countIngredientCost, else sales) while minimizing targetMetric
 *              targetMetric: 'dishes' | 'items' | 'cost' }   dishes cooked / ingredient items used / what they would sell for
 * If the target is above the maximum, the best plan is returned with unreachable = true.
 * Every ingredient use is a variable per (item, quality), so the solver decides which quality to spend. The game lets
 * you do this too: items held in the bag are used before the fridge or chests.
 * Output: { countIngredientCost, revenue, ingredientValue, net, plan: [{ name, count, price, ingredients: { id: amount } }],
 *           used: { id: amount }, usedByQuality: { id: { quality: amount } } }
 *   revenue = what the dishes sell for, ingredientValue = what the used ingredients would have sold for, net = the difference.
 */
/*global Highs, Module*/
var RecipeOptimizer = (function () {
	"use strict";

	// highs.js (loaded in index.html) fetches highs.wasm from the same place
	var HIGHS_BASE = 'https://cdn.jsdelivr.net/npm/highs@1.16.0/build/',
		highsPromise = null;
	function loadHighs() {
		if (!highsPromise) {
			// In the browser highs.js defines a global factory named `Module` (older builds: `Highs`)
			var factory = (typeof Highs !== 'undefined') ? Highs : Module;
			highsPromise = factory({ locateFile: function (f) { return HIGHS_BASE + f; } });
		}
		return highsPromise;
	}
	// Negative ids are item categories; anything else (numeric or 1.6 string id) is a specific item.
	function isCategory(id) {
		return /^-\d+$/.test(id);
	}

	// Sell price multipliers. Quality: normal, silver, gold, (3 unused), iridium.
	var QUALITY_MULT = { 0: 1, 1: 1.25, 2: 1.5, 4: 2 };
	// Profession ids as saved in <professions>. None of them change what a cooked dish sells for; they change what the
	// raw ingredients would sell for (Rancher: animal products, Tiller: crops, Artisan: artisan goods, Fisher/Angler: fish).
	var PROF = { rancher: 0, tiller: 1, artisan: 4, fisher: 6, angler: 8 };

	function professionMult(id, cat, profs) {
		var m = 1;
		if (profs[PROF.rancher] && (cat === -18 || cat === -5 || cat === -6)) { m *= 1.2; }
		if (profs[PROF.tiller] && (cat === -75 || cat === -79 || cat === -80)) { m *= 1.1; }
		if (profs[PROF.artisan] && cat === -26 && id !== '247') { m *= 1.4; } // oil (247) gets no Artisan bonus
		if (cat === -4) {
			if (profs[PROF.angler]) { m *= 1.5; } else if (profs[PROF.fisher]) { m *= 1.25; }
		}
		return m;
	}
	// What one item of this quality sells for raw (this is its cost when it gets cooked instead).
	function unitPrice(objects, id, q, profs) {
		var o = objects[id];
		if (!o || !o.price) { return 0; }
		return Math.floor(o.price * (QUALITY_MULT[q] || 1) * professionMult(id, o.real_cat, profs));
	}
	function term(coef, name) {
		return (coef < 0 ? '- ' : '+ ') + Math.abs(coef) + ' ' + name;
	}

	// goal (optional): { target, metric } turns the model into "reach at least `target` with as little `metric` as
	// possible": the objective above becomes a constraint (>= target) and the minimized quantity is the number of dishes
	// cooked ('dishes'), the number of ingredient items used ('items') or what those items would sell for ('cost').
	function buildLP(recipes, objects, stock, countCost, profs, goal) {
		var vars = [],       // { name, kind: 'recipe'|'use', recipe, item, quality, price }
			obj = [],        // objective terms
			rows = [],       // constraint strings
			supply = {},     // "item|quality" -> { amount, terms: [ "1 name" ] }
			n = 0;
		function newVar(kind, recipe, item, quality, price) {
			var v = 'v' + (n++);
			vars.push({ name: v, kind: kind, recipe: recipe, item: item, quality: quality, price: price || 0 });
			return v;
		}
		function candidates(ing) {
			// specific item, or every owned item in the category
			return Object.keys(stock).filter(function (item) {
				return isCategory(ing) ? (objects[item] && objects[item].real_cat === Number(ing)) : item === ing;
			});
		}
		Object.keys(recipes).forEach(function (rname) {
			var r = recipes[rname];
			if (!objects[r.yieldId] || objects[r.yieldId].price === null) { return; } // unknown price
			var x = newVar('recipe', rname, null, null);
			obj.push(term(objects[r.yieldId].price * (r.yieldCount || 1), x));
			Object.keys(r.ingredients).forEach(function (ing) {
				// sum of everything used for this ingredient/slot (all items, all qualities) = need * x
				var terms = [];
				candidates(ing).forEach(function (item) {
					Object.keys(stock[item]).forEach(function (q) {
						if (!(stock[item][q] > 0)) { return; }
						var price = unitPrice(objects, item, Number(q), profs),
							y = newVar('use', rname, item, Number(q), price),
							key = item + '|' + q;
						terms.push('+ 1 ' + y);
						supply[key] = supply[key] || { amount: stock[item][q], terms: [] };
						supply[key].terms.push('1 ' + y);
						if (countCost) { obj.push(term(-price, y)); }
					});
				});
				rows.push(terms.join(' ') + ' - ' + r.ingredients[ing] + ' ' + x + ' = 0');
			});
		});
		// (A row with no candidate items reduces to -need*x = 0, which correctly forces x = 0.)
		Object.keys(supply).forEach(function (key) {
			rows.push(supply[key].terms.join(' + ') + ' <= ' + supply[key].amount);
		});
		var lp;
		if (goal && vars.length > 0) {
			// Minimize the chosen quantity (stage 1: goal.cap unset). Stage 2 pins that quantity at its minimum (goal.cap) and
			// minimizes a tiebreak instead: ingredient cost, or the item count when the chosen quantity is the cost. Two small
			// solves are far faster than one solve with the two quantities merged by weights.
			var primaryTerms = [], tieTerms = [];
			vars.forEach(function (v) {
				var primary = goal.metric === 'dishes' ? (v.kind === 'recipe' ? 1 : 0) :
						goal.metric === 'items' ? (v.kind === 'use' ? 1 : 0) : (v.kind === 'use' ? v.price : 0),
					tie = v.kind === 'use' ? (goal.metric === 'cost' ? 1 : v.price) : 0;
				if (primary) { primaryTerms.push(term(primary, v.name)); }
				if (tie) { tieTerms.push(term(tie, v.name)); }
			});
			rows.push(obj.join(' ') + ' >= ' + goal.target);
			var min = primaryTerms;
			if (goal.cap != null) {
				if (primaryTerms.length) { rows.push(primaryTerms.join(' ') + ' <= ' + goal.cap); }
				min = tieTerms;
			}
			lp = 'Minimize\n obj: ' + (min.length ? min.join(' ') : '0 ' + vars[0].name) + '\nSubject To\n';
		} else {
			lp = 'Maximize\n obj: ' + obj.join(' ') + '\nSubject To\n';
		}
		rows.forEach(function (row, k) { lp += ' c' + k + ': ' + row.replace(/^\s*\+ /, '') + '\n'; });
		// Non-negativity of every count (the default lower bound is 0; stated explicitly for clarity)
		lp += 'Bounds\n';
		vars.forEach(function (v) { lp += ' 0 <= ' + v.name + '\n'; });
		lp += 'General\n ' + vars.map(function (v) { return v.name; }).join(' ') + '\nEnd\n';
		return { lp: lp, vars: vars };
	}

	function optimize(recipes, objects, stock, options) {
		options = options || {};
		var countCost = !!options.countIngredientCost,
			profs = {},
			empty = { countIngredientCost: countCost, revenue: 0, ingredientValue: 0, net: 0, plan: [], used: {}, usedByQuality: {} };
		(options.professions || []).forEach(function (p) { profs[p] = true; });
		var target = options.target > 0 ? Number(options.target) : null,
			goal = target ? { target: target, metric: options.targetMetric || 'dishes' } : null,
			model = buildLP(recipes, objects, stock, countCost, profs, goal);
		empty.target = target;
		empty.metric = goal ? goal.metric : null;
		empty.unreachable = !!target;
		if (model.vars.length === 0) { return Promise.resolve(empty); }
		return loadHighs().then(function (highs) {
			var sol, unreachable = false;
			if (goal) {
				// stage 1: the smallest possible value of the chosen quantity (integer data, so a gap below 1 is exact)
				sol = highs.solve(model.lp, { output_flag: false, mip_abs_gap: 0.99, mip_rel_gap: 0, time_limit: 30 });
				if (/infeasible/i.test(sol.Status)) {
					// target above what is possible: fall back to the best plan
					unreachable = true;
					model = buildLP(recipes, objects, stock, countCost, profs, null);
					sol = highs.solve(model.lp, { output_flag: false });
				} else if (sol.Status === 'Optimal') {
					// stage 2: keep that minimum and spend the cheapest ingredients; if this takes too long the stage 1 plan stays
					var model2 = buildLP(recipes, objects, stock, countCost, profs,
						{ target: goal.target, metric: goal.metric, cap: Math.round(sol.ObjectiveValue) });
					var sol2 = highs.solve(model2.lp, { output_flag: false, mip_rel_gap: 0.001, time_limit: 10 });
					if (sol2.Status === 'Optimal') { model = model2; sol = sol2; }
				}
			} else {
				sol = highs.solve(model.lp, { output_flag: false });
			}
			if (sol.Status !== 'Optimal') { throw new Error('Solver status: ' + sol.Status); }
			var plan = [], used = {}, usedByQuality = {}, byRecipe = {}, revenue = 0, ingredientValue = 0;
			function add(map, id, amount) { map[id] = (map[id] || 0) + amount; }
			model.vars.forEach(function (v) {
				var count = Math.round(sol.Columns[v.name].Primal);
				if (!count || v.kind !== 'recipe') { return; }
				var r = recipes[v.recipe],
					entry = { name: v.recipe, count: count, ingredients: {}, price: objects[r.yieldId].price * (r.yieldCount || 1) };
				byRecipe[v.recipe] = entry;
				plan.push(entry);
				revenue += count * entry.price;
			});
			// 'use' variables say which concrete items (and qualities) filled each ingredient slot
			model.vars.forEach(function (v) {
				var count = Math.round(sol.Columns[v.name].Primal);
				if (!count || v.kind !== 'use' || !byRecipe[v.recipe]) { return; }
				add(byRecipe[v.recipe].ingredients, v.item, count);
				add(used, v.item, count);
				usedByQuality[v.item] = usedByQuality[v.item] || {};
				add(usedByQuality[v.item], v.quality, count);
				ingredientValue += count * unitPrice(objects, v.item, v.quality, profs);
			});
			plan.sort(function (a, b) { return b.count * b.price - a.count * a.price; });
			return { countIngredientCost: countCost, revenue: revenue, ingredientValue: ingredientValue,
				net: revenue - ingredientValue, plan: plan, used: used, usedByQuality: usedByQuality,
				target: target, metric: goal ? goal.metric : null, unreachable: unreachable };
		});
	}

	return { optimize: optimize, buildLP: buildLP };
}());
