'use strict';
// Loads the real index.html in jsdom, with HiGHS served from node_modules instead of the CDN,
// so the tests run the same recipe-data.js, recipe-optimizer.js and cooking-optimizer.js the site ships.
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const ROOT = path.resolve(__dirname, '..', '..');
const SAVE = path.join(__dirname, '..', 'fixtures', 'sample-save.xml');

async function loadApp() {
	const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
	// runScripts 'outside-only': the page's <script> tags are not run (no CDN); we evaluate the local files ourselves.
	const dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true });
	const w = dom.window;
	const highsFactory = require('highs');
	const buildDir = path.join(path.dirname(require.resolve('highs')));
	w.Highs = function (opts) {
		return highsFactory({ locateFile: (f) => path.join(buildDir, f) });
	};
	['recipe-data.js', 'recipe-optimizer.js', 'cooking-optimizer.js'].forEach((f) => {
		w.eval(fs.readFileSync(path.join(ROOT, f), 'utf8') + '\n//# sourceURL=' + f);
	});
	// jsdom fires `load` by itself once the document is ready, which runs the app's window.onload exactly once
	await new Promise((resolve) => { if (w.document.readyState === 'complete') { resolve(); } else { w.addEventListener('load', resolve); } });
	await new Promise((r) => setTimeout(r, 0));
	w.alert = (msg) => { w.__alerts.push(String(msg)); };
	w.__alerts = [];
	// Count and time every solve the page starts
	w.__solves = [];
	const real = w.RecipeOptimizer.optimize;
	w.RecipeOptimizer.optimize = function (recipes, objects, stock, options) {
		const t0 = Date.now();
		const entry = { options: JSON.parse(JSON.stringify(options)), ms: null, args: { recipes, objects, stock }, error: null };
		w.__solves.push(entry);
		return real.apply(this, arguments).then((res) => { entry.ms = Date.now() - t0; entry.result = JSON.parse(JSON.stringify(res)); return res; },
			(err) => { entry.ms = Date.now() - t0; entry.error = String(err && err.message || err); throw err; });
	};
	return dom;
}

function loadSave(dom, file) {
	const w = dom.window;
	const buf = fs.readFileSync(file || SAVE);
	const f = new w.File([buf], 'sample-save', { type: 'text/xml' });
	const input = w.document.getElementById('file_select');
	Object.defineProperty(input, 'files', { value: [f], configurable: true });
	input.dispatchEvent(new w.Event('change', { bubbles: true }));
	return waitFor(() => /Found/.test(w.document.getElementById('cooking_info').textContent), 120000, 'save to load');
}

function waitFor(cond, timeoutMs, what) {
	const t0 = Date.now();
	return new Promise((resolve, reject) => {
		(function poll() {
			let ok = false;
			try { ok = cond(); } catch (e) { /* not ready */ }
			if (ok) { return resolve(Date.now() - t0); }
			if (Date.now() - t0 > timeoutMs) { return reject(new Error('Timed out waiting for ' + (what || 'condition'))); }
			setTimeout(poll, 5);
		}());
	});
}

// ---- driving the page like a user ----
function controls(dom) {
	const w = dom.window, d = w.document, $ = (id) => d.getElementById(id);
	const fire = (el) => el.dispatchEvent(new w.Event('change', { bubbles: true }));
	return {
		$,
		text: () => $('cooking_result').textContent,
		html: () => $('cooking_result').innerHTML,
		button: () => $('cooking_button'),
		click: () => $('cooking_button').click(),
		// a user ticking a radio button
		pick(name, value) { const r = d.querySelector(`input[name="${name}"][value="${value}"]`); r.checked = true; fire(r); },
		setTarget(v) { const t = $('target_amount'); t.value = String(v); fire(t); },
		setMetric(v) { const m = $('target_metric'); m.value = v; fire(m); },
		// set the controls without firing events (so no re-run) to get a known starting state
		quietReset() {
			d.querySelector('input[name="measure"][value="sales"]').checked = true;
			d.querySelector('input[name="goal"][value="max"]').checked = true;
			$('target_amount').value = ''; $('target_metric').value = 'dishes';
			$('target_options').style.display = 'none';
		},
		// wait until nothing is solving
		idle: () => waitFor(() => !$('cooking_button').disabled && !/Solving/.test($('cooking_result').textContent), 120000, 'solver to finish'),
		radio: (name) => d.querySelector(`input[name="${name}"]:checked`).value
	};
}

module.exports = { loadApp, loadSave, waitFor, controls, ROOT, SAVE };
