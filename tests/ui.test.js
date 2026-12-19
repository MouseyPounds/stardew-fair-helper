'use strict';
// End-to-end tests of the page: loads index.html in jsdom, loads the sample save through the file input and
// clicks through every option. Covers results, accuracy, run time and the automatic re-run.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const highsFactory = require('highs');
const { loadApp, loadSave, waitFor, controls } = require('./helpers/load-app');
const { validate } = require('./helpers/optimizer');

// Time budgets in ms. The page solves on the main thread, so these are also "how long the page is frozen".
const BUDGET = { load: 20000, maximize: 5000, target: 12000, rerun: 12000 };

let dom, ui, w;
const timings = [];
const lastSolve = () => w.__solves[w.__solves.length - 1];
const num = (re) => { const m = ui.text().match(re); return m ? Number(m[1].replace(/,/g, '')) : null; };
const dishesShown = () => num(/Dishes cooked: ([\d,]+)/);
const itemsShown = () => num(/Ingredients used: ([\d,]+)/);

async function run(label, budget) {
	const before = w.__solves.length, t0 = Date.now();
	ui.click();
	await ui.idle();
	assert.equal(w.__solves.length, before + 1, label + ': one solve per click');
	const s = lastSolve();
	assert.equal(s.error, null, label + ': ' + s.error);
	timings.push({ label, ms: s.ms });
	assert.ok(s.ms < budget, `${label}: solve took ${s.ms} ms, budget ${budget} ms`);
	return s;
}
const problems = (s) => validate(s.result, s.args.recipes, s.args.objects, s.args.stock);

test.before(async () => {
	dom = await loadApp();
	w = dom.window;
	ui = controls(dom);
});
test.after(() => {
	console.log('\nSolve times (ms):');
	timings.forEach((t) => console.log('  ' + String(t.ms).padStart(6) + '  ' + t.label));
	process.exit(process.exitCode || 0); // HiGHS keeps a worker alive; the run is over
});

// ---- before anything is loaded -------------------------------------------------------------------------------
test('before a save is loaded: defaults are Sales + Earn as much as possible, run button disabled', () => {
	assert.equal(ui.radio('measure'), 'sales');
	assert.equal(ui.radio('goal'), 'max');
	assert.equal(ui.button().disabled, true);
	assert.equal(ui.$('target_options').style.display, 'none');
	assert.match(ui.$('cooking_info').textContent, /Load a save/);
});

test('changing options before any save is loaded does nothing and does not crash', async () => {
	ui.pick('measure', 'profit');
	ui.pick('goal', 'target');
	ui.setTarget(500);
	ui.setMetric('items');
	assert.equal(w.__solves.length, 0);
	ui.quietReset();
	ui.pick('goal', 'max'); // fires change, still nothing to solve
	assert.equal(w.__solves.length, 0);
});

test('choosing something that is not a save file shows a message and loads nothing', async () => {
	const input = ui.$('file_select');
	const f = new w.File(['this is not xml <<<'], 'notes.txt', { type: 'text/plain' });
	Object.defineProperty(input, 'files', { value: [f], configurable: true });
	input.dispatchEvent(new w.Event('change', { bubbles: true }));
	await waitFor(() => w.__alerts.length > 0, 5000, 'alert');
	assert.match(w.__alerts[0], /Could not parse/);
	assert.equal(ui.button().disabled, true);
});

// ---- loading the sample save ---------------------------------------------------------------------------------
test('loading the sample save finds the expected recipes and ingredients, quickly', async () => {
	const ms = await loadSave(dom);
	timings.push({ label: 'load + parse sample save', ms });
	assert.ok(ms < BUDGET.load, `loading took ${ms} ms, budget ${BUDGET.load} ms`);
	assert.equal(ui.$('cooking_info').textContent, 'Found 81 learned recipes and 134 ingredients you own.');
	assert.equal(ui.button().disabled, false);
	assert.equal(ui.text(), '');
});

test('changing options after a save is loaded but before the first run does not solve', async () => {
	ui.pick('measure', 'profit');
	ui.pick('goal', 'target');
	ui.setTarget(1000);
	ui.setMetric('cost');
	ui.pick('measure', 'sales');
	ui.pick('goal', 'max');
	await new Promise((r) => setTimeout(r, 100));
	assert.equal(w.__solves.length, 0, 'no solve until the user clicks the button');
	assert.equal(ui.text(), '');
	ui.quietReset();
});

// ---- every combination of options ----------------------------------------------------------------------------
const R = {}; // results by key, reused by the consistency tests below

test('Sales, earn as much as possible', async () => {
	ui.quietReset();
	const s = await run('sales / max', BUDGET.maximize);
	R.sales = s;
	assert.deepEqual(problems(s), []);
	assert.deepEqual(s.options, { countIngredientCost: false, professions: s.options.professions, target: null, targetMetric: 'dishes' });
	assert.match(ui.text(), /^Best total sales: [\d,]+g/);
	assert.match(ui.text(), /Ingredients cost: [\d,]+g/, 'sales mode lists the cost of the ingredients under the counts');
	assert.doesNotMatch(ui.text(), /Profit/);
	assert.equal(num(/Best total sales: ([\d,]+)g/), s.result.revenue);
	assert.equal(dishesShown(), s.result.plan.reduce((a, p) => a + p.count, 0));
	assert.equal(itemsShown(), Object.values(s.result.used).reduce((a, b) => a + b, 0));
	assert.equal(num(/Ingredients cost: ([\d,]+)g/), s.result.ingredientValue);
});

test('Profit, earn as much as possible', async () => {
	ui.quietReset();
	ui.pick('measure', 'profit'); // no run yet in this state? a run happened already, so this re-solves
	await ui.idle();
	const s = lastSolve();
	timings.push({ label: 'profit / max (auto re-run)', ms: s.ms });
	R.profit = s;
	assert.equal(s.options.countIngredientCost, true);
	assert.deepEqual(problems(s), []);
	assert.match(ui.text(), /Dishes sell for[\d,]+g.Ingredients cost[\d,]+gProfit[\d,]+g/);
	assert.equal(num(/Dishes sell for([\d,]+)g/), s.result.revenue);
	assert.equal(num(/Ingredients cost([\d,]+)g/), s.result.ingredientValue);
	assert.equal(num(/Profit([\d,]+)g/), s.result.net);
	assert.equal(s.result.net, s.result.revenue - s.result.ingredientValue);
	assert.ok(s.ms < BUDGET.maximize);
});

test('the Sales plan earns at least as many sales as the Profit plan, and the Profit plan at least as much profit', () => {
	assert.ok(R.sales.result.revenue >= R.profit.result.revenue);
	const salesPlanProfit = R.sales.result.revenue - R.sales.result.ingredientValue;
	assert.ok(R.profit.result.net >= salesPlanProfit, `profit ${R.profit.result.net} < profit of the sales plan ${salesPlanProfit}`);
	assert.ok(R.profit.result.net > 0);
});

test('results are optimal: within 0.5% of the LP relaxation bound (and never above it)', async () => {
	const highs = await highsFactory({ locateFile: (f) => path.join(path.dirname(require.resolve('highs')), f) });
	for (const [key, s, countCost] of [['sales', R.sales, false], ['profit', R.profit, true]]) {
		const m = w.RecipeOptimizer.buildLP(s.args.recipes, s.args.objects, s.args.stock, countCost,
			Object.fromEntries(s.options.professions.map((p) => [p, true])), null);
		const relaxed = m.lp.replace(/General[\s\S]*End\n$/, 'End\n');
		const bound = highs.solve(relaxed, { output_flag: false }).ObjectiveValue;
		const got = countCost ? s.result.net : s.result.revenue;
		assert.ok(got <= bound + 1e-6, `${key}: ${got} exceeds the relaxation bound ${bound}`);
		assert.ok(got >= bound * 0.995, `${key}: ${got} is more than 0.5% below the bound ${bound}`);
	}
});

const METRICS = ['dishes', 'items', 'cost'];
for (const measure of ['sales', 'profit']) {
	for (const metric of METRICS) {
		test(`${measure}, reach a target, using the least ${metric}`, async () => {
			const top = measure === 'sales' ? R.sales.result.revenue : R.profit.result.net;
			ui.quietReset();
			ui.pick('measure', measure); await ui.idle();           // (re-runs the max plan: has_run is true)
			ui.pick('goal', 'target'); await ui.idle();             // (no amount yet: just a prompt)
			assert.equal(ui.$('target_options').style.display, '', 'target controls are shown');
			for (const frac of [0.001, 0.5, 1]) {
				const target = Math.max(1, Math.floor(top * frac));
				const before = w.__solves.length;
				ui.setMetric(metric);
				ui.setTarget(target);
				await ui.idle();
				const s = lastSolve();
				assert.ok(w.__solves.length > before, 'changing the amount re-solves');
				timings.push({ label: `${measure} / target ${target.toLocaleString()} / min ${metric}`, ms: s.ms });
				assert.ok(s.ms < BUDGET.target, `solve took ${s.ms} ms`);
				assert.equal(s.error, null);
				assert.deepEqual(problems(s), []);
				assert.equal(s.options.target, target);
				assert.equal(s.options.targetMetric, metric);
				assert.equal(s.options.countIngredientCost, measure === 'profit');
				const got = measure === 'profit' ? s.result.net : s.result.revenue;
				assert.equal(s.result.unreachable, false, 'the target is at most the maximum');
				assert.ok(got >= target, `${got} < target ${target}`);
				assert.match(ui.text(), measure === 'profit' ? /Profit[\d,]+g/ : /^Total sales: [\d,]+g/);
				assert.doesNotMatch(ui.text(), /can't be reached|Best total sales/);
				assert.ok(dishesShown() > 0 && itemsShown() > 0);
				R[`${measure}|${metric}|${frac}`] = s;
			}
		});
	}
}

test('targets are consistent: a bigger target never needs less of the minimized quantity', () => {
	const used = (s, metric) => metric === 'dishes' ? s.result.plan.reduce((a, p) => a + p.count, 0) :
		metric === 'items' ? Object.values(s.result.used).reduce((a, b) => a + b, 0) : s.result.ingredientValue;
	for (const measure of ['sales', 'profit']) {
		const maxPlan = measure === 'sales' ? R.sales : R.profit;
		for (const metric of METRICS) {
			const [a, b, c] = [0.001, 0.5, 1].map((f) => used(R[`${measure}|${metric}|${f}`], metric));
			assert.ok(a <= b && b <= c, `${measure}/${metric}: ${a}, ${b}, ${c} should not decrease`);
			// the full-maximum target cannot need more than what the maximum plan itself used
			assert.ok(c <= used(maxPlan, metric), `${measure}/${metric}: ${c} > max plan's ${used(maxPlan, metric)}`);
		}
	}
});

test('targets are minimal: fewest dishes <= any other metric\'s plan dish count, etc.', () => {
	const dishes = (s) => s.result.plan.reduce((a, p) => a + p.count, 0);
	const items = (s) => Object.values(s.result.used).reduce((a, b) => a + b, 0);
	for (const measure of ['sales', 'profit']) {
		for (const f of [0.001, 0.5, 1]) {
			const d = R[`${measure}|dishes|${f}`], i = R[`${measure}|items|${f}`], c = R[`${measure}|cost|${f}`];
			assert.ok(dishes(d) <= dishes(i) && dishes(d) <= dishes(c), `${measure} ${f}: dishes plan is not the fewest dishes`);
			assert.ok(items(i) <= items(d) && items(i) <= items(c), `${measure} ${f}: items plan is not the fewest items`);
			assert.ok(c.result.ingredientValue <= d.result.ingredientValue && c.result.ingredientValue <= i.result.ingredientValue,
				`${measure} ${f}: cost plan is not the cheapest`);
		}
	}
});

test('a target above the maximum shows the "can\'t be reached" note and the best plan', async () => {
	for (const measure of ['sales', 'profit']) {
		ui.pick('measure', measure); await ui.idle();
		const top = measure === 'sales' ? R.sales.result.revenue : R.profit.result.net;
		ui.setTarget(top + 1);
		await ui.idle();
		const s = lastSolve();
		timings.push({ label: `${measure} / unreachable target`, ms: s.ms });
		assert.ok(s.ms < BUDGET.target);
		assert.equal(s.result.unreachable, true);
		assert.match(ui.text(), new RegExp(`A ${measure === 'sales' ? 'sales' : 'profit'} of ${(top + 1).toLocaleString()}g can't be reached`));
		assert.equal(measure === 'sales' ? s.result.revenue : s.result.net, top, 'falls back to the maximum plan');
		assert.deepEqual(problems(s), []);
	}
});

test('a target of exactly the maximum is reachable (no note)', async () => {
	ui.setTarget(R.profit.result.net);
	await ui.idle();
	assert.equal(lastSolve().result.unreachable, false);
	assert.doesNotMatch(ui.text(), /can't be reached/);
});

test('going back to "Earn as much as possible" restores the maximum plan and clears the note', async () => {
	ui.setTarget(R.profit.result.net + 5);
	await ui.idle();
	assert.match(ui.text(), /can't be reached/);
	ui.pick('goal', 'max');
	await ui.idle();
	assert.equal(lastSolve().options.target, null);
	assert.doesNotMatch(ui.text(), /can't be reached/);
	assert.equal(ui.$('target_options').style.display, 'none');
	assert.equal(lastSolve().result.net, R.profit.result.net, 'same plan as the first Profit run');
});

// ---- invalid target amounts ----------------------------------------------------------------------------------
test('target goal with no amount shows a prompt instead of solving', async () => {
	ui.quietReset(); ui.pick('goal', 'max'); await ui.idle();
	const before = w.__solves.length;
	ui.pick('goal', 'target');
	await ui.idle();
	assert.equal(w.__solves.length, before, 'no solve without an amount');
	assert.match(ui.text(), /Enter the amount you want to reach/);
	assert.equal(w.document.activeElement, ui.$('target_amount'), 'focus moves to the amount box');
	assert.equal(ui.button().disabled, false);
});

test('zero, negative and non-numeric amounts show the prompt and never solve', async () => {
	for (const bad of ['0', '-100', '', 'abc', '   ']) {
		const before = w.__solves.length;
		ui.setTarget(bad);
		await ui.idle();
		assert.equal(w.__solves.length, before, `"${bad}" must not solve`);
		assert.match(ui.text(), /Enter the amount/, `"${bad}"`);
	}
});

test('clicking the button with an invalid amount shows the prompt; with a valid one it solves', async () => {
	ui.setTarget('');
	ui.click();
	assert.match(ui.text(), /Enter the amount/);
	ui.setTarget(250);
	await ui.idle();
	assert.ok(lastSolve().result.revenue >= 250);
});

test('a decimal amount is accepted', async () => {
	ui.setTarget('999.5');
	await ui.idle();
	assert.equal(lastSolve().options.target, 999.5);
	assert.ok(lastSolve().result.revenue >= 999.5);
});

test('a very large amount (beyond any save) is unreachable and still quick', async () => {
	ui.setTarget('99999999999');
	await ui.idle();
	const s = lastSolve();
	timings.push({ label: 'target 99,999,999,999 (unreachable)', ms: s.ms });
	assert.equal(s.result.unreachable, true);
	assert.ok(s.ms < BUDGET.target);
});

// ---- automatic re-run ----------------------------------------------------------------------------------------
test('auto re-run: every option control re-solves exactly once with the new setting', async () => {
	ui.quietReset();
	ui.pick('goal', 'max'); await ui.idle();
	const steps = [
		['measure -> profit', () => ui.pick('measure', 'profit'), (o) => o.countIngredientCost === true && o.target === null],
		['measure -> sales', () => ui.pick('measure', 'sales'), (o) => o.countIngredientCost === false && o.target === null],
		['goal -> target (with amount already typed)', () => { ui.$('target_amount').value = '3000'; ui.pick('goal', 'target'); }, (o) => o.target === 3000],
		['amount 3000 -> 4000', () => ui.setTarget(4000), (o) => o.target === 4000],
		['metric -> items', () => ui.setMetric('items'), (o) => o.targetMetric === 'items' && o.target === 4000],
		['metric -> cost', () => ui.setMetric('cost'), (o) => o.targetMetric === 'cost'],
		['metric -> dishes', () => ui.setMetric('dishes'), (o) => o.targetMetric === 'dishes'],
		['goal -> max', () => ui.pick('goal', 'max'), (o) => o.target === null]
	];
	for (const [label, act, expectOptions] of steps) {
		const before = w.__solves.length, t0 = Date.now();
		act();
		await ui.idle();
		const took = Date.now() - t0;
		assert.equal(w.__solves.length, before + 1, label + ': exactly one new solve');
		assert.ok(expectOptions(lastSolve().options), label + ': options ' + JSON.stringify(lastSolve().options));
		assert.ok(took < BUDGET.rerun, `${label}: re-run took ${took} ms`);
		timings.push({ label: 'auto re-run: ' + label, ms: took });
	}
});

test('auto re-run produces the same result as pressing the button', async () => {
	ui.quietReset();
	ui.pick('measure', 'profit'); await ui.idle();
	const viaOption = ui.html();
	ui.click(); await ui.idle();
	assert.equal(ui.html(), viaOption);
});

test('auto re-run disables the button while solving and re-enables it afterwards', async () => {
	ui.quietReset(); ui.pick('measure', 'sales'); await ui.idle();
	ui.pick('measure', 'profit');
	assert.equal(ui.button().disabled, true, 'disabled immediately');
	assert.match(ui.text(), /Solving/);
	await ui.idle();
	assert.equal(ui.button().disabled, false);
	assert.doesNotMatch(ui.text(), /Solving/);
});

test('clicking the button while a solve is running does not start a second solve', async () => {
	const before = w.__solves.length;
	ui.pick('measure', 'sales');       // starts a solve, button disabled
	ui.click(); ui.click();            // disabled buttons ignore clicks
	await ui.idle();
	assert.equal(w.__solves.length, before + 1);
});

test('changing options repeatedly while a solve runs queues one re-run that uses the final settings', async () => {
	ui.quietReset(); ui.pick('measure', 'sales'); await ui.idle();
	const before = w.__solves.length;
	ui.pick('measure', 'profit');           // starts solve #1
	ui.pick('goal', 'target');              // queued (no amount yet: will show the prompt)
	ui.setTarget(1234);                     // queued
	ui.setMetric('items');                  // queued
	ui.pick('measure', 'sales');            // queued
	ui.setTarget(2345);                     // queued
	await ui.idle();
	await new Promise((r) => setTimeout(r, 50)); await ui.idle();
	const made = w.__solves.slice(before);
	assert.ok(made.length <= 2, `expected at most 2 solves (the first, then one re-run), got ${made.length}`);
	const last = made[made.length - 1].options;
	assert.deepEqual([last.countIngredientCost, last.target, last.targetMetric], [false, 2345, 'items'], 'final state wins');
	assert.ok(ui.text().length > 0 && !/Solving/.test(ui.text()));
	assert.equal(ui.button().disabled, false);
	assert.ok(lastSolve().result.revenue >= 2345);
});

test('rapid toggling back and forth always ends on the last choice', async () => {
	ui.quietReset(); ui.pick('goal', 'max'); await ui.idle();
	for (let i = 0; i < 6; i++) { ui.pick('measure', i % 2 ? 'sales' : 'profit'); }
	await ui.idle(); await new Promise((r) => setTimeout(r, 50)); await ui.idle();
	assert.equal(ui.radio('measure'), 'sales');
	assert.equal(lastSolve().options.countIngredientCost, false);
	assert.match(ui.text(), /^Best total sales/);
});

test('every option change left the page without errors or alerts', () => {
	assert.equal(timings.length > 15, true);
	assert.deepEqual(w.__alerts.slice(1), [], 'only the invalid-file alert from the first test');
	assert.equal(w.document.querySelectorAll('#cooking_result .error').length, 0);
});

// ---- result page integrity -----------------------------------------------------------------------------------
test('the in-page links in the result all point at elements that exist', async () => {
	ui.quietReset(); ui.pick('measure', 'profit'); await ui.idle();
	const d = w.document, links = [...d.querySelectorAll('#cooking_result a[href^="#"]')];
	assert.ok(links.length > 20);
	const missing = links.filter((a) => !d.getElementById(a.getAttribute('href').slice(1)));
	assert.deepEqual(missing.map((a) => a.getAttribute('href')), []);
	const ids = [...d.querySelectorAll('#cooking_result [id]')].map((e) => e.id);
	assert.equal(new Set(ids).size, ids.length, 'ids are unique');
});

test('the ingredients table adds up: per-quality columns sum to Used, and Used + Left equals what the save holds', async () => {
	const rows = [...w.document.querySelectorAll('#cooking_result h3 + table tbody tr')];
	assert.ok(rows.length > 10);
	const stock = lastSolve().args.stock;
	for (const tr of rows) {
		const c = [...tr.children].map((td) => Number(td.textContent.replace(/,/g, '')) || 0);
		const [, n, s, g, i, used, left] = c;
		assert.equal(n + s + g + i, used, tr.id + ': quality columns');
		const id = Object.keys(lastSolve().args.objects).find((k) => lastSolve().args.objects[k].name === tr.children[0].textContent && stock[k]);
		const owned = Object.values(stock[id]).reduce((a, b) => a + b, 0);
		assert.equal(used + left, owned, tr.id + ': used + left = owned');
	}
});

// ---- loading another save resets the panel -------------------------------------------------------------------
test('loading a save again clears the old result and stops auto re-run until the next click', async () => {
	assert.ok(ui.text().length > 0);
	await loadSave(dom);
	assert.equal(ui.text(), '', 'old plan is cleared');
	const before = w.__solves.length;
	ui.pick('measure', 'profit');
	await new Promise((r) => setTimeout(r, 100));
	assert.equal(w.__solves.length, before, 'option change does not solve before the first click');
	ui.click(); await ui.idle();
	assert.equal(w.__solves.length, before + 1);
	ui.pick('measure', 'sales'); await ui.idle();
	assert.equal(w.__solves.length, before + 2, 'and after the first click it auto re-runs again');
});
