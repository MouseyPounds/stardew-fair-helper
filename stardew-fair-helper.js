/* stardew-fair-helper.js  (now the Stardew Cooking Optimizer)
 * Reads a Stardew Valley save, then finds the cooking plan with the highest total sell price
 * (see recipe-optimizer.js for the integer linear program).
 * Started from MouseyPounds' Stardew Fair Helper: https://mouseypounds.github.io/stardew-fair-helper/
 */

/*jslint indent: 4, maxerr: 50, passfail: false, browser: true, regexp: true, plusplus: true */
/*global FileReader, RecipeOptimizer, cooking_recipes, extra_objects, obj_info*/

window.onload = function () {
	"use strict";

	// Check for required File API support.
	if (!(window.File && window.FileReader)) {
		document.getElementById('out').innerHTML = '<span class="error">Fatal Error: Could not load the File & FileReader APIs</span>';
		return;
	}

	// Minimal DOM helpers
	function $id(id) {
		return document.getElementById(id);
	}
	function show(el) {
		if (el) { el.style.display = 'block'; }
	}
	function hide(el) {
		if (el) { el.style.display = 'none'; }
	}
	function each(list, fn) {
		Array.prototype.forEach.call(list, fn);
	}
	// Text/HTML of the first descendant matching a selector ('' / undefined if none)
	function firstText(root, sel) {
		var n = root.querySelector(sel);
		return n ? n.textContent : '';
	}
	function firstHtml(root, sel) {
		var n = root.querySelector(sel);
		return n ? n.innerHTML : undefined;
	}
	function childText(root, tag) {
		for (var c = root.firstElementChild; c; c = c.nextElementSibling) {
			if (c.tagName === tag) { return c.textContent; }
		}
		return '';
	}
	function htmlDecode(s) {
		// Wladimir Palant @ https://stackoverflow.com/questions/1912501/unescape-html-entities-in-javascript
		var doc = new DOMParser().parseFromString(s, "text/html");
		return doc.documentElement.textContent;
	}
	function esc(str) {
		return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
	}

	// Data taken from the save, refilled on every load: item id -> amount owned / category / name
	var cook_stock = {},
		cook_qual = {},   // item id -> { quality: amount }
		cook_profs = [],  // profession ids of the main player
		cook_cat = {},
		cook_name = {},
		cook_learned = [],
		cook_seen = new WeakSet();

	// Stack size: 1.5 saves write <Stack>, 1.6 saves write <stack>; missing means a single item.
	function stackOf(e) {
		var n = Number(firstText(e, 'Stack') || firstText(e, 'stack'));
		return n > 0 ? n : 1;
	}

	function isValidFarmhand(player) {
		// A blank userID field means the farmhand slot is empty
		return childText(player, 'userID') !== '';
	}

	function parseFile(xmlDoc) {
		var ns_prefix = xmlDoc.documentElement.hasAttribute('xmlns:xsi') ? 'xsi' : 'p3', // PC vs iOS saves
			player = xmlDoc.querySelector('player');

		cook_stock = {};
		cook_qual = {};
		cook_profs = [];
		cook_cat = {};
		cook_name = {};
		cook_learned = [];
		cook_seen = new WeakSet();

		// Professions of the main player: they change what raw ingredients sell for
		each(xmlDoc.querySelectorAll('player > professions > int'), function (e) {
			cook_profs.push(Number(e.textContent));
		});

		// Recipes learned by any player
		each(xmlDoc.querySelectorAll('cookingRecipes > item > key > string'), function (e) {
			if (cook_learned.indexOf(e.textContent) < 0) { cook_learned.push(e.textContent); }
		});

		function tally(e) {
			// each XML item is counted once even if two containers overlap
			if (cook_seen.has(e)) { return; }
			cook_seen.add(e);
			var iid = firstText(e, 'itemId') || firstText(e, 'parentSheetIndex');
			var q = Number(firstText(e, 'quality')) || 0,
				amount = stackOf(e);
			cook_stock[iid] = (cook_stock[iid] || 0) + amount;
			cook_qual[iid] = cook_qual[iid] || {};
			cook_qual[iid][q] = (cook_qual[iid][q] || 0) + amount;
			cook_cat[iid] = Number(firstText(e, 'category'));
			cook_name[iid] = htmlDecode(firstHtml(e, 'DisplayName') || firstHtml(e, 'name') || iid);
		}

		// Roe is a 'ColoredObject' rather than an 'Object', so count both types.
		function tallyContainer(c) {
			each(c.getElementsByTagName('Item'), function (e) {
				var type = e.getAttribute(ns_prefix + ':type');
				if (type === 'Object' || type === 'ColoredObject') { tally(e); }
			});
		}

		tallyContainer(player);
		each(xmlDoc.querySelectorAll('farmhand'), function (hand) {
			if (isValidFarmhand(hand)) { tallyContainer(hand); }
		});
		// Chests, fridges, and chest-like machine contents
		each(xmlDoc.querySelectorAll('playerChest'), function (chest) {
			if (chest.textContent === 'true' || chest.parentNode.tagName === 'heldObject') {
				tallyContainer(chest.parentNode);
			}
		});
		showCooking();
	}

	function handleFileSelect(evt) {
		var file = evt.target.files[0],
			reader = new FileReader(),
			prog = $id('progress');

		prog.value = 0;
		show($id('progress-container'));
		reader.onloadstart = function () {
			prog.value = 20;
		};
		reader.onprogress = function (e) {
			if (e.lengthComputable) {
				prog.value = 20 + (e.loaded / e.total * 60);
			}
		};
		reader.onload = function (e) {
			var xmlDoc = new DOMParser().parseFromString(e.target.result, 'text/xml');

			if (xmlDoc.getElementsByTagName('parsererror').length > 0) {
				hide($id('progress-container'));
				window.alert('Could not parse this file as a Stardew Valley save. Please select the full save file (not SaveGameInfo).');
				return;
			}
			parseFile(xmlDoc);
			prog.value = 100;
			hide($id('progress-container'));
		};
		reader.readAsText(file);
	}

	// ---- Cooking optimizer panel ----

	function knownRecipes() {
		var r = {};
		cook_learned.forEach(function (n) {
			if (cooking_recipes.hasOwnProperty(n)) { r[n] = cooking_recipes[n]; }
		});
		return r;
	}

	function cookObjects() {
		var o = Object.assign({}, obj_info, extra_objects);
		Object.keys(cook_stock).forEach(function (id) {
			// Items unknown to obj_info (mods): use what the save says about them
			if (!o[id]) { o[id] = { name: cook_name[id], price: 0, real_cat: cook_cat[id] }; }
		});
		return o;
	}

	function showCooking() {
		var n = Object.keys(knownRecipes()).length;
		$id('cooking_info').innerHTML = 'Found <b>' + n + '</b> learned recipes and <b>' + Object.keys(cook_stock).length +
			'</b> kinds of items (' + Object.keys(cook_stock).reduce(function (a, k) { return a + cook_stock[k]; }, 0) + ' total).';
		$id('cooking_result').innerHTML = '';
		cooking_has_run = false;
		$id('cooking_button').disabled = false;
		show($id('cooking-container'));
	}

	function renderCooking(res, recipes, objects) {
		var taken = {};
		function clean(t) {
			return String(t == null ? '' : t).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
		}
		function slug(prefix, name, fallback) {
			var base = prefix + '-' + (clean(name) || clean(fallback) || 'item'),
				a = base, n = 2;
			while (taken[a]) { a = base + '-' + n++; }
			taken[a] = true;
			return a;
		}
		var QUALITIES = [0, 1, 2, 4],
			QINFO = { 0: ['Normal', null], 1: ['Silver', '#c9ced6'], 2: ['Gold', '#f5b800'], 4: ['Iridium', '#a64dff'] };
		// Quality star drawn here (the game's own icons are not redistributable): silver, gold and iridium
		function qualityHead(q) {
			var info = QINFO[q];
			if (!info[1]) { return info[0]; }
			return '<svg class="qstar" viewBox="0 0 20 20" width="14" height="14" aria-hidden="true"><path fill="' + info[1] +
				'" stroke="#5b4a2e" stroke-width="1.2" stroke-linejoin="round" d="M10 1.5l2.6 5.6 6 .7-4.5 4.1 1.2 6L10 14.9 4.7 17.9l1.2-6L1.4 7.8l6-.7z"/></svg> ' + info[0];
		}
		var ingIdx = {}, usedIn = {};
		Object.keys(res.used).forEach(function (id) { ingIdx[id] = slug('ingredient', objects[id].name, id); usedIn[id] = []; });
		res.plan.forEach(function (p) {
			p.anchor = slug('recipe', p.name, '');
			Object.keys(p.ingredients).forEach(function (id) { if (usedIn[id]) { usedIn[id].push(p); } });
		});
		var out;
		if (res.countIngredientCost) {
			// Laid out like a column sum: sales, minus ingredient cost, line, profit
			out = '<table class="ledger"><tbody>' +
				'<tr><td></td><td>Dishes sell for</td><td class="num">' + res.revenue.toLocaleString() + 'g</td></tr>' +
				'<tr><td class="op">&minus;</td><td>Ingredients cost</td><td class="num">' + res.ingredientValue.toLocaleString() + 'g</td></tr>' +
				'<tr class="total"><td></td><td>Profit</td><td class="num"><span class="pts">' + res.net.toLocaleString() + 'g</span></td></tr>' +
				'</tbody></table>';
		} else {
			out = '<p>' + (res.target && !res.unreachable ? 'Total sales' : 'Best total sales') + ': <span class="pts">' +
				res.revenue.toLocaleString() + 'g</span></p>';
		}
		if (res.target) {
			if (res.unreachable) {
				out += '<p class="note">A ' + (res.countIngredientCost ? 'profit' : 'sales') + ' of ' + res.target.toLocaleString() +
					'g can\'t be reached with these ingredients, so this is the best plan possible.</p>';
			} else {
				// the headline above already shows the target was reached; add what it takes
				var dishCount = res.plan.reduce(function (a, p) { return a + p.count; }, 0),
					itemCount = Object.keys(res.used).reduce(function (a, id) { return a + res.used[id]; }, 0);
				out += '<p class="counts">Dishes cooked: <b>' + dishCount.toLocaleString() + '</b><br>Ingredients used: <b>' +
					itemCount.toLocaleString() + '</b></p>';
			}
		}
		if (res.plan.length === 0) {
			out += '<p>No learned recipe can be made with these ingredients.</p>';
		} else {
			out += '<table><thead><tr><th>Dish</th><th class="num">Times</th><th class="num">Each</th><th class="num">Subtotal</th><th>Ingredients used (total)</th></tr></thead><tbody>';
			res.plan.forEach(function (p) {
				var ings = Object.keys(p.ingredients).sort(function (a, b) {
					return p.ingredients[b] - p.ingredients[a] || String(objects[a].name).localeCompare(String(objects[b].name));
				}).map(function (id) {
					return '<a href="#' + ingIdx[id] + '">' + esc(objects[id].name) + '</a> &times;' + p.ingredients[id].toLocaleString();
				}).join(', ');
				out += '<tr id="' + p.anchor + '"><td>' + esc(p.name) + '</td><td class="num">' + p.count + '</td><td class="num">' + p.price +
					'g</td><td class="num">' + (p.count * p.price).toLocaleString() + 'g</td><td class="ings">' + ings + '</td></tr>';
			});
			out += '</tbody></table><h3>Ingredients used</h3><table><thead><tr><th>Ingredient</th>' +
				QUALITIES.map(function (q) { return '<th class="num">' + qualityHead(q) + '</th>'; }).join('') +
				'<th class="num">Used</th><th class="num">Left</th><th>Used in</th></tr></thead><tbody>';
			Object.keys(res.used).sort(function (a, b) {
				return String(objects[a].name).localeCompare(String(objects[b].name));
			}).forEach(function (id) {
				var dishes = usedIn[id].map(function (p) {
					return '<a href="#' + p.anchor + '">' + esc(p.name) + '</a>';
				}).join(', ');
				var byQ = res.usedByQuality[id] || {}, cells = '';
				QUALITIES.forEach(function (q) {
					cells += '<td class="num">' + (byQ[q] ? byQ[q].toLocaleString() : '') + '</td>';
				});
				out += '<tr id="' + ingIdx[id] + '"><td>' + esc(objects[id].name) + '</td>' + cells +
					'<td class="num"><b>' + res.used[id].toLocaleString() + '</b></td><td class="num left">' +
					((cook_stock[id] || 0) - res.used[id]).toLocaleString() + '</td><td class="ings">' + dishes + '</td></tr>';
			});
			out += '</tbody></table>';
		}
		var skipped = Object.keys(recipes).filter(function (n) {
			var y = objects[recipes[n].yieldId];
			return !y || y.price === null;
		});
		if (skipped.length > 0) {
			out += '<p class="note">Skipped (sell price unknown): ' + skipped.map(esc).join(', ') + '</p>';
		}
		var PNAMES = { 0: 'Rancher', 1: 'Tiller', 4: 'Artisan', 6: 'Fisher', 8: 'Angler' },
			active = cook_profs.filter(function (p) { return PNAMES[p]; }).map(function (p) { return PNAMES[p]; });
		out += '<p class="note">Ingredient prices include item quality' +
			(active.length ? ' and your ' + active.join(', ') + ' profession' + (active.length > 1 ? 's' : '') : '') +
			'.</p>';
		$id('cooking_result').innerHTML = out;
	}

	var cooking_has_run = false, cooking_busy = false, cooking_again = false;

	function runCooking() {
		var recipes = knownRecipes(),
			objects = cookObjects(),
			btn = $id('cooking_button');
		cooking_has_run = true;
		var target = null;
		if (goalIsTarget()) {
			target = parseFloat($id('target_amount').value);
			if (!(target > 0)) {
				$id('cooking_result').innerHTML = '<p class="note">Enter the amount you want to reach.</p>';
				return;
			}
		}
		cooking_busy = true;
		btn.disabled = true;
		$id('cooking_result').innerHTML = '<p>Solving...</p>';
		Promise.resolve().then(function () {
			return RecipeOptimizer.optimize(recipes, objects, cook_qual, {
				countIngredientCost: measureIsProfit(),
				professions: cook_profs,
				target: target,
				targetMetric: $id('target_metric').value
			});
		}).then(function (res) {
			renderCooking(res, recipes, objects);
		}).catch(function (err) {
			$id('cooking_result').innerHTML = '<span class="error">Could not solve: ' + esc(err.message || err) + '</span>';
		}).then(function () {
			cooking_busy = false;
			btn.disabled = false;
			if (cooking_again) { cooking_again = false; runCooking(); }
		});
	}

	function measureIsProfit() { return document.querySelector('input[name="measure"]:checked').value === 'profit'; }
	function goalIsTarget() { return document.querySelector('input[name="goal"]:checked').value === 'target'; }
	function syncOptions() {
		$id('measure_help').textContent = measureIsProfit() ?
			'Profit is what the dishes sell for minus what the ingredients would have sold for raw.' :
			'Sales is what the dishes sell for, ignoring what the ingredients are worth.';
		$id('target_options').style.display = goalIsTarget() ? '' : 'none';
	}
	syncOptions();

	// Changing an option after a plan is shown re-solves it (a solve takes well under a second)
	each(document.querySelectorAll('.cooking_options input, .cooking_options select'), function (el) {
		el.addEventListener('change', function () {
			syncOptions();
			if (el.name === 'goal' && goalIsTarget() && !(parseFloat($id('target_amount').value) > 0)) { $id('target_amount').focus(); }
			if (!cooking_has_run) { return; }
			if (cooking_busy) { cooking_again = true; } else { runCooking(); }
		});
	});

	$id('file_select').addEventListener('change', handleFileSelect, false);
	$id('cooking_button').addEventListener('click', runCooking);
	each(document.querySelectorAll('.copy_path'), function (btn) {
		btn.addEventListener('click', function () {
			var path = btn.getAttribute('data-path');
			function done() {
				btn.textContent = 'Copied!';
				setTimeout(function () { btn.textContent = 'Copy path'; }, 1500);
			}
			function fallback() {
				var t = document.createElement('textarea');
				t.value = path;
				document.body.appendChild(t);
				t.select();
				try { document.execCommand('copy'); done(); } catch (e) { btn.textContent = 'Copy failed'; }
				document.body.removeChild(t);
			}
			if (navigator.clipboard && navigator.clipboard.writeText) {
				navigator.clipboard.writeText(path).then(done, fallback);
			} else {
				fallback();
			}
		});
	});
	show($id('input-container'));
};

perk = {
	'Rancher': false,
	'Tiller': false,
	'Artisan': false,
	'Fisher': false,
	'Angler': false,
	'Forester': false,
	'Tapper': false,
	'Blacksmith': false,
	'Gemologist': false,
	'BearsKnowledge': false,
	'SpringOnionMastery': false,
	'DifficultyModifier': 1.00,
	};

// items which might be prefixes in a compound ID
artisanIDs = [ 340, 344, 348, 342, 350, 812, 447 ];
	
// Paste cat_name and obj_info structures here
cat_name = [
	'Animal Prod.',
	'Artisan Goods',
	'Cooked Items',
	'Fish',
	'Forage/Flowers',
	'Fruits',
	'Gems/Minerals',
	'Vegetables',
	'(No Category)',
	];
obj_info = {
	'none': { name: "(No Item)", price: 0, fair_cat: 8, real_cat: 0 },
	16: { name: "Wild Horseradish", price: 50, fair_cat: 4, real_cat: -81 },
	18: { name: "Daffodil", price: 30, fair_cat: 4, real_cat: -81 },
	20: { name: "Leek", price: 60, fair_cat: 4, real_cat: -81 },
	22: { name: "Dandelion", price: 40, fair_cat: 4, real_cat: -81 },
	24: { name: "Parsnip", price: 35, fair_cat: 7, real_cat: -75 },
	30: { name: "Lumber", price: 2, fair_cat: 8, real_cat: 0 },
	60: { name: "Emerald", price: 250, fair_cat: 6, real_cat: -2 },
	62: { name: "Aquamarine", price: 180, fair_cat: 6, real_cat: -2 },
	64: { name: "Ruby", price: 250, fair_cat: 6, real_cat: -2 },
	66: { name: "Amethyst", price: 100, fair_cat: 6, real_cat: -2 },
	68: { name: "Topaz", price: 80, fair_cat: 6, real_cat: -2 },
	70: { name: "Jade", price: 200, fair_cat: 6, real_cat: -2 },
	71: { name: "Trimmed Lucky Purple Shorts", price: 0, fair_cat: 8, real_cat: 0 },
	72: { name: "Diamond", price: 750, fair_cat: 6, real_cat: -2 },
	74: { name: "Prismatic Shard", price: 2000, fair_cat: 6, real_cat: -2 },
	78: { name: "Cave Carrot", price: 25, fair_cat: 4, real_cat: -81 },
	80: { name: "Quartz", price: 25, fair_cat: 6, real_cat: -2 },
	82: { name: "Fire Quartz", price: 100, fair_cat: 6, real_cat: -2 },
	84: { name: "Frozen Tear", price: 75, fair_cat: 6, real_cat: -2 },
	86: { name: "Earth Crystal", price: 50, fair_cat: 6, real_cat: -2 },
	88: { name: "Coconut", price: 100, fair_cat: 5, real_cat: -79 },
	90: { name: "Cactus Fruit", price: 75, fair_cat: 5, real_cat: -79 },
	92: { name: "Sap", price: 2, fair_cat: 4, real_cat: -81 },
	93: { name: "Torch", price: 5, fair_cat: 8, real_cat: 0 },
	94: { name: "Spirit Torch", price: 5, fair_cat: 8, real_cat: 0 },
	95: { name: "Stone", price: 50, fair_cat: 8, real_cat: 0 },
	96: { name: "Dwarf Scroll I", price: 1, fair_cat: 8, real_cat: 0 },
	97: { name: "Dwarf Scroll II", price: 1, fair_cat: 8, real_cat: 0 },
	98: { name: "Dwarf Scroll III", price: 1, fair_cat: 8, real_cat: 0 },
	99: { name: "Dwarf Scroll IV", price: 1, fair_cat: 8, real_cat: 0 },
	100: { name: "Chipped Amphora", price: 40, fair_cat: 8, real_cat: 0 },
	101: { name: "Arrowhead", price: 40, fair_cat: 8, real_cat: 0 },
	103: { name: "Ancient Doll", price: 60, fair_cat: 8, real_cat: 0 },
	104: { name: "Elvish Jewelry", price: 200, fair_cat: 8, real_cat: 0 },
	105: { name: "Chewing Stick", price: 50, fair_cat: 8, real_cat: 0 },
	106: { name: "Ornamental Fan", price: 300, fair_cat: 8, real_cat: 0 },
	107: { name: "Dinosaur Egg", price: 350, fair_cat: 8, real_cat: 0 },
	108: { name: "Rare Disc", price: 300, fair_cat: 8, real_cat: 0 },
	109: { name: "Ancient Sword", price: 100, fair_cat: 8, real_cat: 0 },
	110: { name: "Rusty Spoon", price: 25, fair_cat: 8, real_cat: 0 },
	111: { name: "Rusty Spur", price: 25, fair_cat: 8, real_cat: 0 },
	112: { name: "Rusty Cog", price: 25, fair_cat: 8, real_cat: 0 },
	113: { name: "Chicken Statue", price: 50, fair_cat: 8, real_cat: 0 },
	114: { name: "Ancient Seed", price: 5, fair_cat: 8, real_cat: 0 },
	115: { name: "Prehistoric Tool", price: 50, fair_cat: 8, real_cat: 0 },
	116: { name: "Dried Starfish", price: 40, fair_cat: 8, real_cat: 0 },
	117: { name: "Anchor", price: 100, fair_cat: 8, real_cat: 0 },
	118: { name: "Glass Shards", price: 20, fair_cat: 8, real_cat: 0 },
	119: { name: "Bone Flute", price: 100, fair_cat: 8, real_cat: 0 },
	120: { name: "Prehistoric Handaxe", price: 50, fair_cat: 8, real_cat: 0 },
	121: { name: "Dwarvish Helm", price: 100, fair_cat: 8, real_cat: 0 },
	122: { name: "Dwarf Gadget", price: 200, fair_cat: 8, real_cat: 0 },
	123: { name: "Ancient Drum", price: 100, fair_cat: 8, real_cat: 0 },
	124: { name: "Golden Mask", price: 500, fair_cat: 8, real_cat: 0 },
	125: { name: "Golden Relic", price: 250, fair_cat: 8, real_cat: 0 },
	126: { name: "Strange Doll (Green)", price: 1000, fair_cat: 8, real_cat: 0 },
	127: { name: "Strange Doll (Yellow)", price: 1000, fair_cat: 8, real_cat: 0 },
	128: { name: "Pufferfish", price: 200, fair_cat: 3, real_cat: -4 },
	129: { name: "Anchovy", price: 30, fair_cat: 3, real_cat: -4 },
	130: { name: "Tuna", price: 100, fair_cat: 3, real_cat: -4 },
	131: { name: "Sardine", price: 40, fair_cat: 3, real_cat: -4 },
	132: { name: "Bream", price: 45, fair_cat: 3, real_cat: -4 },
	136: { name: "Largemouth Bass", price: 100, fair_cat: 3, real_cat: -4 },
	137: { name: "Smallmouth Bass", price: 50, fair_cat: 3, real_cat: -4 },
	138: { name: "Rainbow Trout", price: 65, fair_cat: 3, real_cat: -4 },
	139: { name: "Salmon", price: 75, fair_cat: 3, real_cat: -4 },
	140: { name: "Walleye", price: 105, fair_cat: 3, real_cat: -4 },
	141: { name: "Perch", price: 55, fair_cat: 3, real_cat: -4 },
	142: { name: "Carp", price: 30, fair_cat: 3, real_cat: -4 },
	143: { name: "Catfish", price: 200, fair_cat: 3, real_cat: -4 },
	144: { name: "Pike", price: 100, fair_cat: 3, real_cat: -4 },
	145: { name: "Sunfish", price: 30, fair_cat: 3, real_cat: -4 },
	146: { name: "Red Mullet", price: 75, fair_cat: 3, real_cat: -4 },
	147: { name: "Herring", price: 30, fair_cat: 3, real_cat: -4 },
	148: { name: "Eel", price: 85, fair_cat: 3, real_cat: -4 },
	149: { name: "Octopus", price: 150, fair_cat: 3, real_cat: -4 },
	150: { name: "Red Snapper", price: 50, fair_cat: 3, real_cat: -4 },
	151: { name: "Squid", price: 80, fair_cat: 3, real_cat: -4 },
	152: { name: "Seaweed", price: 20, fair_cat: 8, real_cat: 0 },
	153: { name: "Green Algae", price: 15, fair_cat: 8, real_cat: 0 },
	154: { name: "Sea Cucumber", price: 75, fair_cat: 3, real_cat: -4 },
	155: { name: "Super Cucumber", price: 250, fair_cat: 3, real_cat: -4 },
	156: { name: "Ghostfish", price: 45, fair_cat: 3, real_cat: -4 },
	157: { name: "White Algae", price: 25, fair_cat: 8, real_cat: 0 },
	158: { name: "Stonefish", price: 300, fair_cat: 3, real_cat: -4 },
	159: { name: "Crimsonfish", price: 1500, fair_cat: 3, real_cat: -4 },
	160: { name: "Angler", price: 900, fair_cat: 3, real_cat: -4 },
	161: { name: "Ice Pip", price: 500, fair_cat: 3, real_cat: -4 },
	162: { name: "Lava Eel", price: 700, fair_cat: 3, real_cat: -4 },
	163: { name: "Legend", price: 5000, fair_cat: 3, real_cat: -4 },
	164: { name: "Sandfish", price: 75, fair_cat: 3, real_cat: -4 },
	165: { name: "Scorpion Carp", price: 150, fair_cat: 3, real_cat: -4 },
	166: { name: "Treasure Chest", price: 5000, fair_cat: 8, real_cat: 0 },
	167: { name: "Joja Cola", price: 25, fair_cat: 8, real_cat: -20 },
	168: { name: "Trash", price: 0, fair_cat: 8, real_cat: -20 },
	169: { name: "Driftwood", price: 0, fair_cat: 8, real_cat: -20 },
	170: { name: "Broken Glasses", price: 0, fair_cat: 8, real_cat: -20 },
	171: { name: "Broken CD", price: 0, fair_cat: 8, real_cat: -20 },
	172: { name: "Soggy Newspaper", price: 0, fair_cat: 8, real_cat: -20 },
	176: { name: "Egg (White)", price: 50, fair_cat: 0, real_cat: -5 },
	174: { name: "Large Egg (White)", price: 95, fair_cat: 0, real_cat: -5 },
	178: { name: "Hay", price: 0, fair_cat: 8, real_cat: 0 },
	180: { name: "Egg (Brown)", price: 50, fair_cat: 0, real_cat: -5 },
	182: { name: "Large Egg (Brown)", price: 95, fair_cat: 0, real_cat: -5 },
	184: { name: "Milk", price: 125, fair_cat: 0, real_cat: -6 },
	186: { name: "Large Milk", price: 190, fair_cat: 0, real_cat: -6 },
	188: { name: "Green Bean", price: 40, fair_cat: 7, real_cat: -75 },
	190: { name: "Cauliflower", price: 175, fair_cat: 7, real_cat: -75 },
	191: { name: "Ornate Necklace", price: 0, fair_cat: 8, real_cat: 0 },
	192: { name: "Potato", price: 80, fair_cat: 7, real_cat: -75 },
	194: { name: "Fried Egg", price: 35, fair_cat: 2, real_cat: -7 },
	195: { name: "Omelet", price: 125, fair_cat: 2, real_cat: -7 },
	196: { name: "Salad", price: 110, fair_cat: 2, real_cat: -7 },
	197: { name: "Cheese Cauliflower", price: 300, fair_cat: 2, real_cat: -7 },
	198: { name: "Baked Fish", price: 100, fair_cat: 2, real_cat: -7 },
	199: { name: "Parsnip Soup", price: 120, fair_cat: 2, real_cat: -7 },
	200: { name: "Vegetable Medley", price: 120, fair_cat: 2, real_cat: -7 },
	201: { name: "Complete Breakfast", price: 350, fair_cat: 2, real_cat: -7 },
	202: { name: "Fried Calamari", price: 150, fair_cat: 2, real_cat: -7 },
	203: { name: "Strange Bun", price: 225, fair_cat: 2, real_cat: -7 },
	204: { name: "Lucky Lunch", price: 250, fair_cat: 2, real_cat: -7 },
	205: { name: "Fried Mushroom", price: 200, fair_cat: 2, real_cat: -7 },
	206: { name: "Pizza", price: 300, fair_cat: 2, real_cat: -7 },
	207: { name: "Bean Hotpot", price: 100, fair_cat: 2, real_cat: -7 },
	208: { name: "Glazed Yams", price: 200, fair_cat: 2, real_cat: -7 },
	209: { name: "Carp Surprise", price: 150, fair_cat: 2, real_cat: -7 },
	210: { name: "Hashbrowns", price: 120, fair_cat: 2, real_cat: -7 },
	211: { name: "Pancakes", price: 80, fair_cat: 2, real_cat: -7 },
	212: { name: "Salmon Dinner", price: 300, fair_cat: 2, real_cat: -7 },
	213: { name: "Fish Taco", price: 500, fair_cat: 2, real_cat: -7 },
	214: { name: "Crispy Bass", price: 150, fair_cat: 2, real_cat: -7 },
	215: { name: "Pepper Poppers", price: 200, fair_cat: 2, real_cat: -7 },
	216: { name: "Bread", price: 60, fair_cat: 2, real_cat: -7 },
	218: { name: "Tom Kha Soup", price: 250, fair_cat: 2, real_cat: -7 },
	219: { name: "Trout Soup", price: 100, fair_cat: 2, real_cat: -7 },
	220: { name: "Chocolate Cake", price: 200, fair_cat: 2, real_cat: -7 },
	221: { name: "Pink Cake", price: 480, fair_cat: 2, real_cat: -7 },
	222: { name: "Rhubarb Pie", price: 400, fair_cat: 2, real_cat: -7 },
	223: { name: "Cookie", price: 140, fair_cat: 2, real_cat: -7 },
	224: { name: "Spaghetti", price: 120, fair_cat: 2, real_cat: -7 },
	225: { name: "Fried Eel", price: 120, fair_cat: 2, real_cat: -7 },
	226: { name: "Spicy Eel", price: 175, fair_cat: 2, real_cat: -7 },
	227: { name: "Sashimi", price: 75, fair_cat: 2, real_cat: -7 },
	228: { name: "Maki Roll", price: 220, fair_cat: 2, real_cat: -7 },
	229: { name: "Tortilla", price: 50, fair_cat: 2, real_cat: -7 },
	230: { name: "Red Plate", price: 400, fair_cat: 2, real_cat: -7 },
	231: { name: "Eggplant Parmesan", price: 200, fair_cat: 2, real_cat: -7 },
	232: { name: "Rice Pudding", price: 260, fair_cat: 2, real_cat: -7 },
	233: { name: "Ice Cream", price: 120, fair_cat: 2, real_cat: -7 },
	234: { name: "Blueberry Tart", price: 150, fair_cat: 2, real_cat: -7 },
	235: { name: "Autumn\'s Bounty", price: 350, fair_cat: 2, real_cat: -7 },
	236: { name: "Pumpkin Soup", price: 300, fair_cat: 2, real_cat: -7 },
	237: { name: "Super Meal", price: 220, fair_cat: 2, real_cat: -7 },
	238: { name: "Cranberry Sauce", price: 120, fair_cat: 2, real_cat: -7 },
	239: { name: "Stuffing", price: 165, fair_cat: 2, real_cat: -7 },
	240: { name: "Farmer\'s Lunch", price: 150, fair_cat: 2, real_cat: -7 },
	241: { name: "Survival Burger", price: 180, fair_cat: 2, real_cat: -7 },
	242: { name: "Dish O\' The Sea", price: 220, fair_cat: 2, real_cat: -7 },
	243: { name: "Miner\'s Treat", price: 200, fair_cat: 2, real_cat: -7 },
	244: { name: "Roots Platter", price: 100, fair_cat: 2, real_cat: -7 },
	245: { name: "Sugar", price: 50, fair_cat: 8, real_cat: 0 },
	246: { name: "Wheat Flour", price: 50, fair_cat: 8, real_cat: 0 },
	247: { name: "Oil", price: 100, fair_cat: 8, real_cat: 0 },
	248: { name: "Garlic", price: 60, fair_cat: 7, real_cat: -75 },
	250: { name: "Kale", price: 110, fair_cat: 7, real_cat: -75 },
	251: { name: "Tea Sapling", price: 500, fair_cat: 8, real_cat: -74 },
	252: { name: "Rhubarb", price: 220, fair_cat: 5, real_cat: -79 },
	253: { name: "Triple Shot Espresso", price: 450, fair_cat: 2, real_cat: -7 },
	254: { name: "Melon", price: 250, fair_cat: 5, real_cat: -79 },
	256: { name: "Tomato", price: 60, fair_cat: 7, real_cat: -75 },
	257: { name: "Morel", price: 150, fair_cat: 4, real_cat: -81 },
	258: { name: "Blueberry", price: 50, fair_cat: 5, real_cat: -79 },
	259: { name: "Fiddlehead Fern", price: 90, fair_cat: 7, real_cat: -75 },
	260: { name: "Hot Pepper", price: 40, fair_cat: 5, real_cat: -79 },
	261: { name: "Warp Totem: Desert", price: 20, fair_cat: 8, real_cat: 0 },
	262: { name: "Wheat", price: 25, fair_cat: 7, real_cat: -75 },
	264: { name: "Radish", price: 90, fair_cat: 7, real_cat: -75 },
	266: { name: "Red Cabbage", price: 260, fair_cat: 7, real_cat: -75 },
	268: { name: "Starfruit", price: 750, fair_cat: 5, real_cat: -79 },
	270: { name: "Corn", price: 50, fair_cat: 7, real_cat: -75 },
	271: { name: "Unmilled Rice", price: 30, fair_cat: 7, real_cat: -75 },
	272: { name: "Eggplant", price: 60, fair_cat: 7, real_cat: -75 },
	273: { name: "Rice Shoot", price: 20, fair_cat: 8, real_cat: -74 },
	274: { name: "Artichoke", price: 160, fair_cat: 7, real_cat: -75 },
	275: { name: "Artifact Trove", price: 0, fair_cat: 8, real_cat: 0 },
	276: { name: "Pumpkin", price: 320, fair_cat: 7, real_cat: -75 },
	277: { name: "Wilted Bouquet", price: 100, fair_cat: 8, real_cat: 0 },
	278: { name: "Bok Choy", price: 80, fair_cat: 7, real_cat: -75 },
	279: { name: "Magic Rock Candy", price: 5000, fair_cat: 2, real_cat: -7 },
	280: { name: "Yam", price: 160, fair_cat: 7, real_cat: -75 },
	281: { name: "Chanterelle", price: 160, fair_cat: 4, real_cat: -81 },
	282: { name: "Cranberries", price: 75, fair_cat: 5, real_cat: -79 },
	283: { name: "Holly", price: 80, fair_cat: 4, real_cat: -81 },
	284: { name: "Beet", price: 100, fair_cat: 7, real_cat: -75 },
	286: { name: "Cherry Bomb", price: 50, fair_cat: 8, real_cat: -8 },
	287: { name: "Bomb", price: 50, fair_cat: 8, real_cat: -8 },
	288: { name: "Mega Bomb", price: 50, fair_cat: 8, real_cat: -8 },
	293: { name: "Brick Floor", price: 1, fair_cat: 8, real_cat: -24 },
	296: { name: "Salmonberry", price: 5, fair_cat: 5, real_cat: -79 },
	297: { name: "Grass Starter", price: 50, fair_cat: 8, real_cat: 0 },
	298: { name: "Hardwood Fence", price: 10, fair_cat: 8, real_cat: -8 },
	299: { name: "Amaranth Seeds", price: 35, fair_cat: 8, real_cat: -74 },
	300: { name: "Amaranth", price: 150, fair_cat: 7, real_cat: -75 },
	301: { name: "Grape Starter", price: 30, fair_cat: 8, real_cat: -74 },
	302: { name: "Hops Starter", price: 30, fair_cat: 8, real_cat: -74 },
	303: { name: "Pale Ale", price: 300, fair_cat: 1, real_cat: -26 },
	304: { name: "Hops", price: 25, fair_cat: 7, real_cat: -75 },
	305: { name: "Void Egg", price: 65, fair_cat: 0, real_cat: -5 },
	306: { name: "Mayonnaise", price: 190, fair_cat: 1, real_cat: -26 },
	307: { name: "Duck Mayonnaise", price: 375, fair_cat: 1, real_cat: -26 },
	308: { name: "Void Mayonnaise", price: 275, fair_cat: 1, real_cat: -26 },
	309: { name: "Acorn", price: 20, fair_cat: 8, real_cat: -74 },
	310: { name: "Maple Seed", price: 5, fair_cat: 8, real_cat: -74 },
	311: { name: "Pine Cone", price: 5, fair_cat: 8, real_cat: -74 },
	322: { name: "Wood Fence", price: 1, fair_cat: 8, real_cat: -8 },
	323: { name: "Stone Fence", price: 2, fair_cat: 8, real_cat: -8 },
	324: { name: "Iron Fence", price: 6, fair_cat: 8, real_cat: -8 },
	325: { name: "Gate", price: 4, fair_cat: 8, real_cat: -8 },
	328: { name: "Wood Floor", price: 1, fair_cat: 8, real_cat: -24 },
	329: { name: "Stone Floor", price: 1, fair_cat: 8, real_cat: -24 },
	330: { name: "Clay", price: 20, fair_cat: 8, real_cat: -16 },
	331: { name: "Weathered Floor", price: 1, fair_cat: 8, real_cat: -24 },
	333: { name: "Crystal Floor", price: 1, fair_cat: 8, real_cat: -24 },
	334: { name: "Copper Bar", price: 60, fair_cat: 8, real_cat: -15 },
	335: { name: "Iron Bar", price: 120, fair_cat: 8, real_cat: -15 },
	336: { name: "Gold Bar", price: 250, fair_cat: 8, real_cat: -15 },
	337: { name: "Iridium Bar", price: 1000, fair_cat: 8, real_cat: -15 },
	338: { name: "Refined Quartz", price: 50, fair_cat: 8, real_cat: -15 },
	340: { name: "Wild Honey", price: 100, fair_cat: 1, real_cat: -26 },
	341: { name: "Tea Set", price: 200, fair_cat: 8, real_cat: -24 },
	342: { name: "Pickles (Generic)", price: 100, fair_cat: 1, real_cat: -26 },
	344: { name: "Jelly (Generic)", price: 160, fair_cat: 1, real_cat: -26 },
	346: { name: "Beer", price: 200, fair_cat: 1, real_cat: -26 },
	347: { name: "Rare Seed", price: 200, fair_cat: 8, real_cat: -74 },
	348: { name: "Wine (Generic)", price: 400, fair_cat: 1, real_cat: -26 },
	349: { name: "Energy Tonic", price: 500, fair_cat: 8, real_cat: 0 },
	350: { name: "Juice (Generic)", price: 150, fair_cat: 1, real_cat: -26 },
	351: { name: "Muscle Remedy", price: 500, fair_cat: 8, real_cat: 0 },
	368: { name: "Basic Fertilizer", price: 2, fair_cat: 8, real_cat: -19 },
	369: { name: "Quality Fertilizer", price: 10, fair_cat: 8, real_cat: -19 },
	370: { name: "Basic Retaining Soil", price: 4, fair_cat: 8, real_cat: -19 },
	371: { name: "Quality Retaining Soil", price: 5, fair_cat: 8, real_cat: -19 },
	372: { name: "Clam", price: 50, fair_cat: 8, real_cat: -23 },
	373: { name: "Golden Pumpkin", price: 2500, fair_cat: 8, real_cat: 0 },
	378: { name: "Copper Ore", price: 5, fair_cat: 8, real_cat: -15 },
	380: { name: "Iron Ore", price: 10, fair_cat: 8, real_cat: -15 },
	382: { name: "Coal", price: 15, fair_cat: 8, real_cat: -15 },
	384: { name: "Gold Ore", price: 25, fair_cat: 8, real_cat: -15 },
	386: { name: "Iridium Ore", price: 100, fair_cat: 8, real_cat: -15 },
	388: { name: "Wood", price: 2, fair_cat: 8, real_cat: -16 },
	390: { name: "Stone", price: 2, fair_cat: 8, real_cat: -16 },
	392: { name: "Nautilus Shell", price: 120, fair_cat: 8, real_cat: -23 },
	393: { name: "Coral", price: 80, fair_cat: 8, real_cat: -23 },
	394: { name: "Rainbow Shell", price: 300, fair_cat: 8, real_cat: -23 },
	395: { name: "Coffee", price: 150, fair_cat: 8, real_cat: 0 },
	396: { name: "Spice Berry", price: 80, fair_cat: 5, real_cat: -79 },
	397: { name: "Sea Urchin", price: 160, fair_cat: 8, real_cat: -23 },
	398: { name: "Grape", price: 80, fair_cat: 5, real_cat: -79 },
	399: { name: "Spring Onion", price: 8, fair_cat: 4, real_cat: -81 },
	400: { name: "Strawberry", price: 120, fair_cat: 5, real_cat: -79 },
	401: { name: "Straw Floor", price: 1, fair_cat: 8, real_cat: -24 },
	402: { name: "Sweet Pea", price: 50, fair_cat: 4, real_cat: -80 },
	403: { name: "Field Snack", price: 20, fair_cat: 8, real_cat: 0 },
	404: { name: "Common Mushroom", price: 40, fair_cat: 4, real_cat: -81 },
	405: { name: "Wood Path", price: 1, fair_cat: 8, real_cat: -24 },
	406: { name: "Wild Plum", price: 80, fair_cat: 5, real_cat: -79 },
	407: { name: "Gravel Path", price: 1, fair_cat: 8, real_cat: -24 },
	408: { name: "Hazelnut", price: 90, fair_cat: 4, real_cat: -81 },
	409: { name: "Crystal Path", price: 1, fair_cat: 8, real_cat: -24 },
	410: { name: "Blackberry", price: 20, fair_cat: 5, real_cat: -79 },
	411: { name: "Cobblestone Path", price: 1, fair_cat: 8, real_cat: -24 },
	412: { name: "Winter Root", price: 70, fair_cat: 4, real_cat: -81 },
	413: { name: "Blue Slime Egg", price: 1750, fair_cat: 8, real_cat: 0 },
	414: { name: "Crystal Fruit", price: 150, fair_cat: 5, real_cat: -79 },
	415: { name: "Stepping Stone Path", price: 1, fair_cat: 8, real_cat: -24 },
	416: { name: "Snow Yam", price: 100, fair_cat: 4, real_cat: -81 },
	417: { name: "Sweet Gem Berry", price: 3000, fair_cat: 8, real_cat: -17 },
	418: { name: "Crocus", price: 60, fair_cat: 4, real_cat: -80 },
	419: { name: "Vinegar", price: 100, fair_cat: 8, real_cat: 0 },
	420: { name: "Red Mushroom", price: 75, fair_cat: 4, real_cat: -81 },
	421: { name: "Sunflower", price: 80, fair_cat: 4, real_cat: -80 },
	422: { name: "Purple Mushroom", price: 250, fair_cat: 4, real_cat: -81 },
	423: { name: "Rice", price: 100, fair_cat: 8, real_cat: 0 },
	424: { name: "Cheese", price: 230, fair_cat: 1, real_cat: -26 },
	426: { name: "Goat Cheese", price: 400, fair_cat: 1, real_cat: -26 },
	428: { name: "Cloth", price: 470, fair_cat: 1, real_cat: -26 },
	430: { name: "Truffle", price: 625, fair_cat: 8, real_cat: -17 },
	432: { name: "Truffle Oil", price: 1065, fair_cat: 1, real_cat: -26 },
	433: { name: "Coffee Bean", price: 15, fair_cat: 8, real_cat: -74 },
	434: { name: "Stardrop", price: 7777, fair_cat: 8, real_cat: 0 },
	436: { name: "Goat Milk", price: 225, fair_cat: 0, real_cat: -6 },
	437: { name: "Red Slime Egg", price: 2500, fair_cat: 8, real_cat: 0 },
	438: { name: "L. Goat Milk", price: 345, fair_cat: 0, real_cat: -6 },
	439: { name: "Purple Slime Egg", price: 5000, fair_cat: 8, real_cat: 0 },
	440: { name: "Wool", price: 340, fair_cat: 0, real_cat: -18 },
	441: { name: "Explosive Ammo", price: 20, fair_cat: 8, real_cat: 0 },
	442: { name: "Duck Egg", price: 95, fair_cat: 0, real_cat: -5 },
	444: { name: "Duck Feather", price: 250, fair_cat: 0, real_cat: -18 },
	446: { name: "Rabbit\'s Foot", price: 565, fair_cat: 0, real_cat: -18 },
	447: { name: "Aged Roe (Generic)", price: 100, fair_cat: 1, real_cat: -26 },
	454: { name: "Ancient Fruit", price: 550, fair_cat: 5, real_cat: -79 },
	456: { name: "Algae Soup", price: 100, fair_cat: 2, real_cat: -7 },
	457: { name: "Pale Broth", price: 150, fair_cat: 2, real_cat: -7 },
	458: { name: "Bouquet", price: 100, fair_cat: 8, real_cat: 0 },
	459: { name: "Mead", price: 200, fair_cat: 1, real_cat: -26 },
	460: { name: "Mermaid\'s Pendant", price: 2500, fair_cat: 8, real_cat: 0 },
	463: { name: "Drum Block", price: 100, fair_cat: 8, real_cat: 0 },
	464: { name: "Flute Block", price: 100, fair_cat: 8, real_cat: 0 },
	465: { name: "Speed-Gro", price: 20, fair_cat: 8, real_cat: -19 },
	466: { name: "Deluxe Speed-Gro", price: 40, fair_cat: 8, real_cat: -19 },
	472: { name: "Parsnip Seeds", price: 10, fair_cat: 8, real_cat: -74 },
	473: { name: "Bean Starter", price: 30, fair_cat: 8, real_cat: -74 },
	474: { name: "Cauliflower Seeds", price: 40, fair_cat: 8, real_cat: -74 },
	475: { name: "Potato Seeds", price: 25, fair_cat: 8, real_cat: -74 },
	476: { name: "Garlic Seeds", price: 20, fair_cat: 8, real_cat: -74 },
	477: { name: "Kale Seeds", price: 35, fair_cat: 8, real_cat: -74 },
	478: { name: "Rhubarb Seeds", price: 50, fair_cat: 8, real_cat: -74 },
	479: { name: "Melon Seeds", price: 40, fair_cat: 8, real_cat: -74 },
	480: { name: "Tomato Seeds", price: 25, fair_cat: 8, real_cat: -74 },
	481: { name: "Blueberry Seeds", price: 40, fair_cat: 8, real_cat: -74 },
	482: { name: "Pepper Seeds", price: 20, fair_cat: 8, real_cat: -74 },
	483: { name: "Wheat Seeds", price: 5, fair_cat: 8, real_cat: -74 },
	484: { name: "Radish Seeds", price: 20, fair_cat: 8, real_cat: -74 },
	485: { name: "Red Cabbage Seeds", price: 50, fair_cat: 8, real_cat: -74 },
	486: { name: "Starfruit Seeds", price: 200, fair_cat: 8, real_cat: -74 },
	487: { name: "Corn Seeds", price: 75, fair_cat: 8, real_cat: -74 },
	488: { name: "Eggplant Seeds", price: 10, fair_cat: 8, real_cat: -74 },
	489: { name: "Artichoke Seeds", price: 15, fair_cat: 8, real_cat: -74 },
	490: { name: "Pumpkin Seeds", price: 50, fair_cat: 8, real_cat: -74 },
	491: { name: "Bok Choy Seeds", price: 25, fair_cat: 8, real_cat: -74 },
	492: { name: "Yam Seeds", price: 30, fair_cat: 8, real_cat: -74 },
	493: { name: "Cranberry Seeds", price: 120, fair_cat: 8, real_cat: -74 },
	494: { name: "Beet Seeds", price: 10, fair_cat: 8, real_cat: -74 },
	495: { name: "Spring Seeds", price: 35, fair_cat: 8, real_cat: -74 },
	496: { name: "Summer Seeds", price: 55, fair_cat: 8, real_cat: -74 },
	497: { name: "Fall Seeds", price: 45, fair_cat: 8, real_cat: -74 },
	498: { name: "Winter Seeds", price: 30, fair_cat: 8, real_cat: -74 },
	499: { name: "Ancient Seeds", price: 30, fair_cat: 8, real_cat: -74 },
	427: { name: "Tulip Bulb", price: 10, fair_cat: 8, real_cat: -74 },
	429: { name: "Jazz Seeds", price: 15, fair_cat: 8, real_cat: -74 },
	453: { name: "Poppy Seeds", price: 50, fair_cat: 8, real_cat: -74 },
	455: { name: "Spangle Seeds", price: 25, fair_cat: 8, real_cat: -74 },
	431: { name: "Sunflower Seeds", price: 20, fair_cat: 8, real_cat: -74 },
	425: { name: "Fairy Seeds", price: 100, fair_cat: 8, real_cat: -74 },
	535: { name: "Geode", price: 50, fair_cat: 8, real_cat: 0 },
	536: { name: "Frozen Geode", price: 100, fair_cat: 8, real_cat: 0 },
	537: { name: "Magma Geode", price: 150, fair_cat: 8, real_cat: 0 },
	538: { name: "Alamite", price: 150, fair_cat: 6, real_cat: -12 },
	539: { name: "Bixite", price: 300, fair_cat: 6, real_cat: -12 },
	540: { name: "Baryte", price: 50, fair_cat: 6, real_cat: -12 },
	541: { name: "Aerinite", price: 125, fair_cat: 6, real_cat: -12 },
	542: { name: "Calcite", price: 75, fair_cat: 6, real_cat: -12 },
	543: { name: "Dolomite", price: 300, fair_cat: 6, real_cat: -12 },
	544: { name: "Esperite", price: 100, fair_cat: 6, real_cat: -12 },
	545: { name: "Fluorapatite", price: 200, fair_cat: 6, real_cat: -12 },
	546: { name: "Geminite", price: 150, fair_cat: 6, real_cat: -12 },
	547: { name: "Helvite", price: 450, fair_cat: 6, real_cat: -12 },
	548: { name: "Jamborite", price: 150, fair_cat: 6, real_cat: -12 },
	549: { name: "Jagoite", price: 115, fair_cat: 6, real_cat: -12 },
	550: { name: "Kyanite", price: 250, fair_cat: 6, real_cat: -12 },
	551: { name: "Lunarite", price: 200, fair_cat: 6, real_cat: -12 },
	552: { name: "Malachite", price: 100, fair_cat: 6, real_cat: -12 },
	553: { name: "Neptunite", price: 400, fair_cat: 6, real_cat: -12 },
	554: { name: "Lemon Stone", price: 200, fair_cat: 6, real_cat: -12 },
	555: { name: "Nekoite", price: 80, fair_cat: 6, real_cat: -12 },
	556: { name: "Orpiment", price: 80, fair_cat: 6, real_cat: -12 },
	557: { name: "Petrified Slime", price: 120, fair_cat: 6, real_cat: -12 },
	558: { name: "Thunder Egg", price: 100, fair_cat: 6, real_cat: -12 },
	559: { name: "Pyrite", price: 120, fair_cat: 6, real_cat: -12 },
	560: { name: "Ocean Stone", price: 220, fair_cat: 6, real_cat: -12 },
	561: { name: "Ghost Crystal", price: 200, fair_cat: 6, real_cat: -12 },
	562: { name: "Tigerseye", price: 275, fair_cat: 6, real_cat: -12 },
	563: { name: "Jasper", price: 150, fair_cat: 6, real_cat: -12 },
	564: { name: "Opal", price: 150, fair_cat: 6, real_cat: -12 },
	565: { name: "Fire Opal", price: 350, fair_cat: 6, real_cat: -12 },
	566: { name: "Celestine", price: 125, fair_cat: 6, real_cat: -12 },
	567: { name: "Marble", price: 110, fair_cat: 6, real_cat: -12 },
	568: { name: "Sandstone", price: 60, fair_cat: 6, real_cat: -12 },
	569: { name: "Granite", price: 75, fair_cat: 6, real_cat: -12 },
	570: { name: "Basalt", price: 175, fair_cat: 6, real_cat: -12 },
	571: { name: "Limestone", price: 15, fair_cat: 6, real_cat: -12 },
	572: { name: "Soapstone", price: 120, fair_cat: 6, real_cat: -12 },
	573: { name: "Hematite", price: 150, fair_cat: 6, real_cat: -12 },
	574: { name: "Mudstone", price: 25, fair_cat: 6, real_cat: -12 },
	575: { name: "Obsidian", price: 200, fair_cat: 6, real_cat: -12 },
	576: { name: "Slate", price: 85, fair_cat: 6, real_cat: -12 },
	577: { name: "Fairy Stone", price: 250, fair_cat: 6, real_cat: -12 },
	578: { name: "Star Shards", price: 500, fair_cat: 6, real_cat: -12 },
	579: { name: "Prehistoric Scapula", price: 100, fair_cat: 8, real_cat: 0 },
	580: { name: "Prehistoric Tibia", price: 100, fair_cat: 8, real_cat: 0 },
	581: { name: "Prehistoric Skull", price: 100, fair_cat: 8, real_cat: 0 },
	582: { name: "Skeletal Hand", price: 100, fair_cat: 8, real_cat: 0 },
	583: { name: "Prehistoric Rib", price: 100, fair_cat: 8, real_cat: 0 },
	584: { name: "Prehistoric Vertebra", price: 100, fair_cat: 8, real_cat: 0 },
	585: { name: "Skeletal Tail", price: 100, fair_cat: 8, real_cat: 0 },
	586: { name: "Nautilus Fossil", price: 80, fair_cat: 8, real_cat: 0 },
	587: { name: "Amphibian Fossil", price: 150, fair_cat: 8, real_cat: 0 },
	588: { name: "Palm Fossil", price: 100, fair_cat: 8, real_cat: 0 },
	589: { name: "Trilobite", price: 50, fair_cat: 8, real_cat: 0 },
	591: { name: "Tulip", price: 30, fair_cat: 4, real_cat: -80 },
	593: { name: "Summer Spangle", price: 90, fair_cat: 4, real_cat: -80 },
	595: { name: "Fairy Rose", price: 290, fair_cat: 4, real_cat: -80 },
	597: { name: "Blue Jazz", price: 50, fair_cat: 4, real_cat: -80 },
	599: { name: "Sprinkler", price: 100, fair_cat: 8, real_cat: -8 },
	376: { name: "Poppy", price: 140, fair_cat: 4, real_cat: -80 },
	604: { name: "Plum Pudding", price: 260, fair_cat: 2, real_cat: -7 },
	605: { name: "Artichoke Dip", price: 210, fair_cat: 2, real_cat: -7 },
	606: { name: "Stir Fry", price: 335, fair_cat: 2, real_cat: -7 },
	607: { name: "Roasted Hazelnuts", price: 270, fair_cat: 2, real_cat: -7 },
	608: { name: "Pumpkin Pie", price: 385, fair_cat: 2, real_cat: -7 },
	609: { name: "Radish Salad", price: 300, fair_cat: 2, real_cat: -7 },
	610: { name: "Fruit Salad", price: 450, fair_cat: 2, real_cat: -7 },
	611: { name: "Blackberry Cobbler", price: 260, fair_cat: 2, real_cat: -7 },
	612: { name: "Cranberry Candy", price: 175, fair_cat: 2, real_cat: -7 },
	613: { name: "Apple", price: 100, fair_cat: 5, real_cat: -79 },
	614: { name: "Green Tea", price: 100, fair_cat: 1, real_cat: -26 },
	618: { name: "Bruschetta", price: 210, fair_cat: 2, real_cat: -7 },
	621: { name: "Quality Sprinkler", price: 450, fair_cat: 8, real_cat: -8 },
	645: { name: "Iridium Sprinkler", price: 1000, fair_cat: 8, real_cat: -8 },
	648: { name: "Coleslaw", price: 345, fair_cat: 2, real_cat: -7 },
	649: { name: "Fiddlehead Risotto", price: 350, fair_cat: 2, real_cat: -7 },
	651: { name: "Poppyseed Muffin", price: 250, fair_cat: 2, real_cat: -7 },
	628: { name: "Cherry Sapling", price: 850, fair_cat: 8, real_cat: -74 },
	629: { name: "Apricot Sapling", price: 500, fair_cat: 8, real_cat: -74 },
	630: { name: "Orange Sapling", price: 1000, fair_cat: 8, real_cat: -74 },
	631: { name: "Peach Sapling", price: 1500, fair_cat: 8, real_cat: -74 },
	632: { name: "Pomegranate Sapling", price: 1500, fair_cat: 8, real_cat: -74 },
	633: { name: "Apple Sapling", price: 1000, fair_cat: 8, real_cat: -74 },
	634: { name: "Apricot", price: 50, fair_cat: 5, real_cat: -79 },
	635: { name: "Orange", price: 100, fair_cat: 5, real_cat: -79 },
	636: { name: "Peach", price: 140, fair_cat: 5, real_cat: -79 },
	637: { name: "Pomegranate", price: 140, fair_cat: 5, real_cat: -79 },
	638: { name: "Cherry", price: 80, fair_cat: 5, real_cat: -79 },
	680: { name: "Green Slime Egg", price: 1000, fair_cat: 8, real_cat: 0 },
	681: { name: "Rain Totem", price: 20, fair_cat: 8, real_cat: 0 },
	682: { name: "Mutant Carp", price: 1000, fair_cat: 3, real_cat: -4 },
	684: { name: "Bug Meat", price: 8, fair_cat: 8, real_cat: -28 },
	685: { name: "Bait", price: 1, fair_cat: 8, real_cat: -21 },
	686: { name: "Spinner", price: 250, fair_cat: 8, real_cat: -22 },
	687: { name: "Dressed Spinner", price: 500, fair_cat: 8, real_cat: -22 },
	688: { name: "Warp Totem: Farm", price: 20, fair_cat: 8, real_cat: 0 },
	689: { name: "Warp Totem: Mountains", price: 20, fair_cat: 8, real_cat: 0 },
	690: { name: "Warp Totem: Beach", price: 20, fair_cat: 8, real_cat: 0 },
	691: { name: "Barbed Hook", price: 500, fair_cat: 8, real_cat: -22 },
	692: { name: "Lead Bobber", price: 150, fair_cat: 8, real_cat: -22 },
	693: { name: "Treasure Hunter", price: 250, fair_cat: 8, real_cat: -22 },
	694: { name: "Trap Bobber", price: 200, fair_cat: 8, real_cat: -22 },
	695: { name: "Cork Bobber", price: 250, fair_cat: 8, real_cat: -22 },
	698: { name: "Sturgeon", price: 200, fair_cat: 3, real_cat: -4 },
	699: { name: "Tiger Trout", price: 150, fair_cat: 3, real_cat: -4 },
	700: { name: "Bullhead", price: 75, fair_cat: 3, real_cat: -4 },
	701: { name: "Tilapia", price: 75, fair_cat: 3, real_cat: -4 },
	702: { name: "Chub", price: 50, fair_cat: 3, real_cat: -4 },
	703: { name: "Magnet", price: 15, fair_cat: 8, real_cat: -21 },
	704: { name: "Dorado", price: 100, fair_cat: 3, real_cat: -4 },
	705: { name: "Albacore", price: 75, fair_cat: 3, real_cat: -4 },
	706: { name: "Shad", price: 60, fair_cat: 3, real_cat: -4 },
	707: { name: "Lingcod", price: 120, fair_cat: 3, real_cat: -4 },
	708: { name: "Halibut", price: 80, fair_cat: 3, real_cat: -4 },
	709: { name: "Hardwood", price: 15, fair_cat: 8, real_cat: -16 },
	710: { name: "Crab Pot", price: 50, fair_cat: 8, real_cat: 0 },
	715: { name: "Lobster", price: 120, fair_cat: 3, real_cat: -4 },
	716: { name: "Crayfish", price: 75, fair_cat: 3, real_cat: -4 },
	717: { name: "Crab", price: 100, fair_cat: 3, real_cat: -4 },
	718: { name: "Cockle", price: 50, fair_cat: 3, real_cat: -4 },
	719: { name: "Mussel", price: 30, fair_cat: 3, real_cat: -4 },
	720: { name: "Shrimp", price: 60, fair_cat: 3, real_cat: -4 },
	721: { name: "Snail", price: 65, fair_cat: 3, real_cat: -4 },
	722: { name: "Periwinkle", price: 20, fair_cat: 3, real_cat: -4 },
	723: { name: "Oyster", price: 40, fair_cat: 3, real_cat: -4 },
	724: { name: "Maple Syrup", price: 200, fair_cat: 4, real_cat: -27 },
	725: { name: "Oak Resin", price: 150, fair_cat: 4, real_cat: -27 },
	726: { name: "Pine Tar", price: 100, fair_cat: 4, real_cat: -27 },
	727: { name: "Chowder", price: 135, fair_cat: 2, real_cat: -7 },
	730: { name: "Lobster Bisque", price: 205, fair_cat: 2, real_cat: -7 },
	728: { name: "Fish Stew", price: 175, fair_cat: 2, real_cat: -7 },
	729: { name: "Escargot", price: 125, fair_cat: 2, real_cat: -7 },
	731: { name: "Maple Bar", price: 300, fair_cat: 2, real_cat: -7 },
	732: { name: "Crab Cakes", price: 275, fair_cat: 2, real_cat: -7 },
	733: { name: "Shrimp Cocktail", price: 160, fair_cat: 2, real_cat: -7 },
	734: { name: "Woodskip", price: 75, fair_cat: 3, real_cat: -4 },
	745: { name: "Strawberry Seeds", price: 0, fair_cat: 8, real_cat: -74 },
	746: { name: "Jack-O-Lantern", price: 0, fair_cat: 8, real_cat: -8 },
	749: { name: "Omni Geode", price: 0, fair_cat: 8, real_cat: 0 },
	767: { name: "Bat Wing", price: 15, fair_cat: 8, real_cat: -28 },
	768: { name: "Solar Essence", price: 40, fair_cat: 8, real_cat: -28 },
	769: { name: "Void Essence", price: 50, fair_cat: 8, real_cat: -28 },
	770: { name: "Mixed Seeds", price: 0, fair_cat: 8, real_cat: -74 },
	771: { name: "Fiber", price: 1, fair_cat: 8, real_cat: -16 },
	772: { name: "Oil of Garlic", price: 1000, fair_cat: 2, real_cat: -7 },
	773: { name: "Life Elixir", price: 500, fair_cat: 2, real_cat: -7 },
	774: { name: "Wild Bait", price: 15, fair_cat: 8, real_cat: -21 },
	775: { name: "Glacierfish", price: 1000, fair_cat: 3, real_cat: -4 },
	787: { name: "Battery Pack", price: 500, fair_cat: 8, real_cat: -16 },
	788: { name: "Lost Axe", price: 0, fair_cat: 8, real_cat: 0 },
	790: { name: "Berry Basket", price: 0, fair_cat: 8, real_cat: 0 },
	795: { name: "Void Salmon", price: 150, fair_cat: 3, real_cat: -4 },
	796: { name: "Slimejack", price: 100, fair_cat: 3, real_cat: -4 },
	797: { name: "Pearl", price: 2500, fair_cat: 8, real_cat: 0 },
	798: { name: "Midnight Squid", price: 100, fair_cat: 3, real_cat: -4 },
	799: { name: "Spook Fish", price: 220, fair_cat: 3, real_cat: -4 },
	800: { name: "Blobfish", price: 500, fair_cat: 3, real_cat: -4 },
	802: { name: "Cactus Seeds", price: 0, fair_cat: 8, real_cat: -74 },
	805: { name: "Tree Fertilizer", price: 10, fair_cat: 8, real_cat: -19 },
	807: { name: "Dinosaur Mayonnaise", price: 800, fair_cat: 1, real_cat: -26 },
	808: { name: "Void Ghost Pendant", price: 4500, fair_cat: 8, real_cat: 0 },
	809: { name: "Movie Ticket", price: 500, fair_cat: 8, real_cat: 0 },
	812: { name: "Roe (Generic)", price: 30, fair_cat: 8, real_cat: -23 },
	445: { name: "Caviar", price: 500, fair_cat: 1, real_cat: -26 },
	814: { name: "Squid Ink", price: 110, fair_cat: 8, real_cat: -23 },
	815: { name: "Tea Leaves", price: 50, fair_cat: 7, real_cat: -75 },
	267: { name: "Flounder", price: 100, fair_cat: 3, real_cat: -4 },
	265: { name: "Seafoam Pudding", price: 300, fair_cat: 2, real_cat: -7 },
	269: { name: "Midnight Carp", price: 150, fair_cat: 3, real_cat: -4 },
	292: { name: "Mahogany Seed", price: 100, fair_cat: 8, real_cat: -74 },
	289: { name: "Ostrich Egg", price: 600, fair_cat: 0, real_cat: -5 },
	69: { name: "Banana Sapling", price: 850, fair_cat: 8, real_cat: -74 },
	91: { name: "Banana", price: 150, fair_cat: 5, real_cat: -79 },
	791: { name: "Golden Coconut", price: 0, fair_cat: 8, real_cat: 0 },
	820: { name: "Fossilized Skull", price: 100, fair_cat: 8, real_cat: 0 },
	821: { name: "Fossilized Spine", price: 100, fair_cat: 8, real_cat: 0 },
	822: { name: "Fossilized Tail", price: 100, fair_cat: 8, real_cat: 0 },
	823: { name: "Fossilized Leg", price: 100, fair_cat: 8, real_cat: 0 },
	824: { name: "Fossilized Ribs", price: 100, fair_cat: 8, real_cat: 0 },
	825: { name: "Snake Skull", price: 100, fair_cat: 8, real_cat: 0 },
	826: { name: "Snake Vertebrae", price: 100, fair_cat: 8, real_cat: 0 },
	827: { name: "Mummified Bat", price: 100, fair_cat: 8, real_cat: 0 },
	828: { name: "Mummified Frog", price: 100, fair_cat: 8, real_cat: 0 },
	829: { name: "Ginger", price: 60, fair_cat: 4, real_cat: -81 },
	830: { name: "Taro Root", price: 100, fair_cat: 7, real_cat: -75 },
	831: { name: "Taro Tuber", price: 20, fair_cat: 8, real_cat: -74 },
	832: { name: "Pineapple", price: 300, fair_cat: 5, real_cat: -79 },
	833: { name: "Pineapple Seeds", price: 240, fair_cat: 8, real_cat: -74 },
	834: { name: "Mango", price: 130, fair_cat: 5, real_cat: -79 },
	835: { name: "Mango Sapling", price: 850, fair_cat: 8, real_cat: -74 },
	836: { name: "Stingray", price: 180, fair_cat: 3, real_cat: -4 },
	837: { name: "Lionfish", price: 100, fair_cat: 3, real_cat: -4 },
	838: { name: "Blue Discus", price: 120, fair_cat: 3, real_cat: -4 },
	840: { name: "Rustic Plank Floor", price: 1, fair_cat: 8, real_cat: -24 },
	841: { name: "Stone Walkway Floor", price: 1, fair_cat: 8, real_cat: -24 },
	848: { name: "Cinder Shard", price: 50, fair_cat: 8, real_cat: -15 },
	851: { name: "Magma Cap", price: 400, fair_cat: 4, real_cat: -81 },
	852: { name: "Dragon Tooth", price: 500, fair_cat: 8, real_cat: 0 },
	856: { name: "Curiosity Lure", price: 500, fair_cat: 8, real_cat: -22 },
	857: { name: "Tiger Slime Egg", price: 8000, fair_cat: 8, real_cat: 0 },
	864: { name: "War Memento", price: 0, fair_cat: 8, real_cat: 0 },
	865: { name: "Gourmet Tomato Salt", price: 0, fair_cat: 8, real_cat: 0 },
	866: { name: "Stardew Valley Rose", price: 0, fair_cat: 8, real_cat: 0 },
	867: { name: "Advanced TV Remote", price: 0, fair_cat: 8, real_cat: 0 },
	868: { name: "Arctic Shard", price: 0, fair_cat: 8, real_cat: 0 },
	869: { name: "Wriggling Worm", price: 0, fair_cat: 8, real_cat: 0 },
	870: { name: "Pirate\'s Locket", price: 0, fair_cat: 8, real_cat: 0 },
	872: { name: "Fairy Dust", price: 500, fair_cat: 8, real_cat: 0 },
	873: { name: "Piña Colada", price: 300, fair_cat: 2, real_cat: -7 },
	874: { name: "Bug Steak", price: 50, fair_cat: 8, real_cat: 0 },
	875: { name: "Ectoplasm", price: 0, fair_cat: 8, real_cat: 0 },
	876: { name: "Prismatic Jelly", price: 0, fair_cat: 8, real_cat: 0 },
	877: { name: "Quality Bobber", price: 300, fair_cat: 8, real_cat: -22 },
	879: { name: "Monster Musk", price: 50, fair_cat: 8, real_cat: 0 },
	881: { name: "Bone Fragment", price: 12, fair_cat: 8, real_cat: -15 },
	885: { name: "Fiber Seeds", price: 5, fair_cat: 8, real_cat: -74 },
	886: { name: "Warp Totem: Island", price: 20, fair_cat: 8, real_cat: 0 },
	889: { name: "Qi Fruit", price: 1, fair_cat: 5, real_cat: -79 },
	890: { name: "Qi Bean", price: 1, fair_cat: 8, real_cat: -74 },
	891: { name: "Mushroom Tree Seed", price: 100, fair_cat: 8, real_cat: -74 },
	896: { name: "Galaxy Soul", price: 5000, fair_cat: 8, real_cat: 0 },
	897: { name: "Pierre\'s Missing Stocklist", price: 0, fair_cat: 8, real_cat: 0 },
	898: { name: "Son of Crimsonfish", price: 1500, fair_cat: 3, real_cat: -4 },
	899: { name: "Ms. Angler", price: 900, fair_cat: 3, real_cat: -4 },
	900: { name: "Legend II", price: 5000, fair_cat: 3, real_cat: -4 },
	901: { name: "Radioactive Carp", price: 1000, fair_cat: 3, real_cat: -4 },
	902: { name: "Glacierfish Jr.", price: 1000, fair_cat: 3, real_cat: -4 },
	903: { name: "Ginger Ale", price: 200, fair_cat: 2, real_cat: -7 },
	904: { name: "Banana Pudding", price: 260, fair_cat: 2, real_cat: -7 },
	905: { name: "Mango Sticky Rice", price: 250, fair_cat: 2, real_cat: -7 },
	906: { name: "Poi", price: 400, fair_cat: 2, real_cat: -7 },
	907: { name: "Tropical Curry", price: 500, fair_cat: 2, real_cat: -7 },
	908: { name: "Magic Bait", price: 1, fair_cat: 8, real_cat: -21 },
	909: { name: "Radioactive Ore", price: 300, fair_cat: 8, real_cat: -15 },
	910: { name: "Radioactive Bar", price: 3000, fair_cat: 8, real_cat: -15 },
	911: { name: "Horse Flute", price: 3000, fair_cat: 8, real_cat: 0 },
	913: { name: "Enricher", price: 200, fair_cat: 8, real_cat: 0 },
	915: { name: "Pressure Nozzle", price: 200, fair_cat: 8, real_cat: 0 },
	917: { name: "Qi Seasoning", price: 200, fair_cat: 8, real_cat: 0 },
	918: { name: "Hyper Speed-Gro", price: 70, fair_cat: 8, real_cat: -19 },
	919: { name: "Deluxe Fertilizer", price: 70, fair_cat: 8, real_cat: -19 },
	920: { name: "Deluxe Retaining Soil", price: 30, fair_cat: 8, real_cat: -19 },
	921: { name: "Squid Ink Ravioli", price: 150, fair_cat: 2, real_cat: -7 },
	926: { name: "Cookout Kit", price: 3000, fair_cat: 8, real_cat: 0 },
	928: { name: "Golden Egg", price: 500, fair_cat: 0, real_cat: -5 },
	"812_721": { name: "Snail Roe", price: 62, fair_cat: 8, real_cat: -23 },
	"447_721": { name: "Aged Snail Roe", price: 124, fair_cat: 1, real_cat: -26 },
	"342_830": { name: "Pickled Taro Root", price: 300, fair_cat: 1, real_cat: -26 },
	"350_830": { name: "Taro Root Juice", price: 250, fair_cat: 1, real_cat: -26 },
	"812_723": { name: "Oyster Roe", price: 50, fair_cat: 8, real_cat: -23 },
	"447_723": { name: "Aged Oyster Roe", price: 100, fair_cat: 1, real_cat: -26 },
	"812_898": { name: "Son of Crimsonfish Roe", price: 780, fair_cat: 8, real_cat: -23 },
	"447_898": { name: "Aged Son of Crimsonfish Roe", price: 1560, fair_cat: 1, real_cat: -26 },
	"348_637": { name: "Pomegranate Wine", price: 420, fair_cat: 1, real_cat: -26 },
	"344_637": { name: "Pomegranate Jelly", price: 330, fair_cat: 1, real_cat: -26 },
	"812_704": { name: "Dorado Roe", price: 80, fair_cat: 8, real_cat: -23 },
	"447_704": { name: "Aged Dorado Roe", price: 160, fair_cat: 1, real_cat: -26 },
	"342_815": { name: "Pickled Tea Leaves", price: 150, fair_cat: 1, real_cat: -26 },
	"350_815": { name: "Tea Leaves Juice", price: 150, fair_cat: 1, real_cat: -26 },
	"812_148": { name: "Eel Roe", price: 72, fair_cat: 8, real_cat: -23 },
	"447_148": { name: "Aged Eel Roe", price: 144, fair_cat: 1, real_cat: -26 },
	"348_91": { name: "Banana Wine", price: 450, fair_cat: 1, real_cat: -26 },
	"344_91": { name: "Banana Jelly", price: 350, fair_cat: 1, real_cat: -26 },
	"812_706": { name: "Shad Roe", price: 60, fair_cat: 8, real_cat: -23 },
	"447_706": { name: "Aged Shad Roe", price: 120, fair_cat: 1, real_cat: -26 },
	"812_138": { name: "Rainbow Trout Roe", price: 62, fair_cat: 8, real_cat: -23 },
	"447_138": { name: "Aged Rainbow Trout Roe", price: 124, fair_cat: 1, real_cat: -26 },
	"348_410": { name: "Blackberry Wine", price: 60, fair_cat: 1, real_cat: -26 },
	"344_410": { name: "Blackberry Jelly", price: 90, fair_cat: 1, real_cat: -26 },
	"342_190": { name: "Pickled Cauliflower", price: 525, fair_cat: 1, real_cat: -26 },
	"350_190": { name: "Cauliflower Juice", price: 400, fair_cat: 1, real_cat: -26 },
	"348_258": { name: "Blueberry Wine", price: 150, fair_cat: 1, real_cat: -26 },
	"344_258": { name: "Blueberry Jelly", price: 150, fair_cat: 1, real_cat: -26 },
	"812_705": { name: "Albacore Roe", price: 67, fair_cat: 8, real_cat: -23 },
	"447_705": { name: "Aged Albacore Roe", price: 134, fair_cat: 1, real_cat: -26 },
	"342_278": { name: "Pickled Bok Choy", price: 240, fair_cat: 1, real_cat: -26 },
	"350_278": { name: "Bok Choy Juice", price: 210, fair_cat: 1, real_cat: -26 },
	"812_150": { name: "Red Snapper Roe", price: 55, fair_cat: 8, real_cat: -23 },
	"447_150": { name: "Aged Red Snapper Roe", price: 110, fair_cat: 1, real_cat: -26 },
	"812_698": { name: "Sturgeon Roe", price: 130, fair_cat: 8, real_cat: -23 },
	"812_837": { name: "Lionfish Roe", price: 80, fair_cat: 8, real_cat: -23 },
	"447_837": { name: "Aged Lionfish Roe", price: 160, fair_cat: 1, real_cat: -26 },
	"812_147": { name: "Herring Roe", price: 45, fair_cat: 8, real_cat: -23 },
	"447_147": { name: "Aged Herring Roe", price: 90, fair_cat: 1, real_cat: -26 },
	"812_130": { name: "Tuna Roe", price: 80, fair_cat: 8, real_cat: -23 },
	"447_130": { name: "Aged Tuna Roe", price: 160, fair_cat: 1, real_cat: -26 },
	"340_418": { name: "Crocus Honey", price: 220, fair_cat: 1, real_cat: -26 },
	"812_799": { name: "Spook Fish Roe", price: 140, fair_cat: 8, real_cat: -23 },
	"447_799": { name: "Aged Spook Fish Roe", price: 280, fair_cat: 1, real_cat: -26 },
	"342_250": { name: "Pickled Kale", price: 330, fair_cat: 1, real_cat: -26 },
	"350_250": { name: "Kale Juice", price: 270, fair_cat: 1, real_cat: -26 },
	"348_613": { name: "Apple Wine", price: 300, fair_cat: 1, real_cat: -26 },
	"344_613": { name: "Apple Jelly", price: 250, fair_cat: 1, real_cat: -26 },
	"812_701": { name: "Tilapia Roe", price: 67, fair_cat: 8, real_cat: -23 },
	"447_701": { name: "Aged Tilapia Roe", price: 134, fair_cat: 1, real_cat: -26 },
	"340_402": { name: "Sweet Pea Honey", price: 200, fair_cat: 1, real_cat: -26 },
	"342_284": { name: "Pickled Beet", price: 300, fair_cat: 1, real_cat: -26 },
	"350_284": { name: "Beet Juice", price: 250, fair_cat: 1, real_cat: -26 },
	"342_270": { name: "Pickled Corn", price: 150, fair_cat: 1, real_cat: -26 },
	"350_270": { name: "Corn Juice", price: 150, fair_cat: 1, real_cat: -26 },
	"348_638": { name: "Cherry Wine", price: 240, fair_cat: 1, real_cat: -26 },
	"344_638": { name: "Cherry Jelly", price: 210, fair_cat: 1, real_cat: -26 },
	"812_158": { name: "Stonefish Roe", price: 180, fair_cat: 8, real_cat: -23 },
	"447_158": { name: "Aged Stonefish Roe", price: 360, fair_cat: 1, real_cat: -26 },
	"348_396": { name: "Spice Berry Wine", price: 240, fair_cat: 1, real_cat: -26 },
	"344_396": { name: "Spice Berry Jelly", price: 210, fair_cat: 1, real_cat: -26 },
	"812_900": { name: "Legend II Roe", price: 2530, fair_cat: 8, real_cat: -23 },
	"447_900": { name: "Aged Legend II Roe", price: 5060, fair_cat: 1, real_cat: -26 },
	"342_248": { name: "Pickled Garlic", price: 180, fair_cat: 1, real_cat: -26 },
	"350_248": { name: "Garlic Juice", price: 170, fair_cat: 1, real_cat: -26 },
	"340_376": { name: "Poppy Honey", price: 380, fair_cat: 1, real_cat: -26 },
	"812_838": { name: "Blue Discus Roe", price: 90, fair_cat: 8, real_cat: -23 },
	"447_838": { name: "Aged Blue Discus Roe", price: 180, fair_cat: 1, real_cat: -26 },
	"340_597": { name: "Blue Jazz Honey", price: 200, fair_cat: 1, real_cat: -26 },
	"812_137": { name: "Smallmouth Bass Roe", price: 55, fair_cat: 8, real_cat: -23 },
	"447_137": { name: "Aged Smallmouth Bass Roe", price: 110, fair_cat: 1, real_cat: -26 },
	"812_140": { name: "Walleye Roe", price: 82, fair_cat: 8, real_cat: -23 },
	"447_140": { name: "Aged Walleye Roe", price: 164, fair_cat: 1, real_cat: -26 },
	"348_454": { name: "Ancient Fruit Wine", price: 1650, fair_cat: 1, real_cat: -26 },
	"344_454": { name: "Ancient Fruit Jelly", price: 1150, fair_cat: 1, real_cat: -26 },
	"812_798": { name: "Midnight Squid Roe", price: 80, fair_cat: 8, real_cat: -23 },
	"447_798": { name: "Aged Midnight Squid Roe", price: 160, fair_cat: 1, real_cat: -26 },
	"812_165": { name: "Scorpion Carp Roe", price: 105, fair_cat: 8, real_cat: -23 },
	"447_165": { name: "Aged Scorpion Carp Roe", price: 210, fair_cat: 1, real_cat: -26 },
	"342_272": { name: "Pickled Eggplant", price: 180, fair_cat: 1, real_cat: -26 },
	"350_272": { name: "Eggplant Juice", price: 170, fair_cat: 1, real_cat: -26 },
	"348_252": { name: "Rhubarb Wine", price: 660, fair_cat: 1, real_cat: -26 },
	"344_252": { name: "Rhubarb Jelly", price: 490, fair_cat: 1, real_cat: -26 },
	"348_400": { name: "Strawberry Wine", price: 360, fair_cat: 1, real_cat: -26 },
	"344_400": { name: "Strawberry Jelly", price: 290, fair_cat: 1, real_cat: -26 },
	"812_132": { name: "Bream Roe", price: 52, fair_cat: 8, real_cat: -23 },
	"447_132": { name: "Aged Bream Roe", price: 104, fair_cat: 1, real_cat: -26 },
	"812_715": { name: "Lobster Roe", price: 90, fair_cat: 8, real_cat: -23 },
	"447_715": { name: "Aged Lobster Roe", price: 180, fair_cat: 1, real_cat: -26 },
	"342_300": { name: "Pickled Amaranth", price: 450, fair_cat: 1, real_cat: -26 },
	"350_300": { name: "Amaranth Juice", price: 350, fair_cat: 1, real_cat: -26 },
	"812_716": { name: "Crayfish Roe", price: 67, fair_cat: 8, real_cat: -23 },
	"447_716": { name: "Aged Crayfish Roe", price: 134, fair_cat: 1, real_cat: -26 },
	"812_142": { name: "Carp Roe", price: 45, fair_cat: 8, real_cat: -23 },
	"447_142": { name: "Aged Carp Roe", price: 90, fair_cat: 1, real_cat: -26 },
	"348_90": { name: "Cactus Fruit Wine", price: 225, fair_cat: 1, real_cat: -26 },
	"344_90": { name: "Cactus Fruit Jelly", price: 200, fair_cat: 1, real_cat: -26 },
	"812_902": { name: "Glacierfish Jr. Roe", price: 530, fair_cat: 8, real_cat: -23 },
	"447_902": { name: "Aged Glacierfish Jr. Roe", price: 1060, fair_cat: 1, real_cat: -26 },
	"812_164": { name: "Sandfish Roe", price: 67, fair_cat: 8, real_cat: -23 },
	"447_164": { name: "Aged Sandfish Roe", price: 134, fair_cat: 1, real_cat: -26 },
	"342_266": { name: "Pickled Red Cabbage", price: 780, fair_cat: 1, real_cat: -26 },
	"350_266": { name: "Red Cabbage Juice", price: 570, fair_cat: 1, real_cat: -26 },
	"812_899": { name: "Ms. Angler Roe", price: 480, fair_cat: 8, real_cat: -23 },
	"447_899": { name: "Aged Ms. Angler Roe", price: 960, fair_cat: 1, real_cat: -26 },
	"342_24": { name: "Pickled Parsnip", price: 105, fair_cat: 1, real_cat: -26 },
	"350_24": { name: "Parsnip Juice", price: 120, fair_cat: 1, real_cat: -26 },
	"342_264": { name: "Pickled Radish", price: 270, fair_cat: 1, real_cat: -26 },
	"350_264": { name: "Radish Juice", price: 230, fair_cat: 1, real_cat: -26 },
	"812_149": { name: "Octopus Roe", price: 105, fair_cat: 8, real_cat: -23 },
	"447_149": { name: "Aged Octopus Roe", price: 210, fair_cat: 1, real_cat: -26 },
	"348_832": { name: "Pineapple Wine", price: 900, fair_cat: 1, real_cat: -26 },
	"344_832": { name: "Pineapple Jelly", price: 650, fair_cat: 1, real_cat: -26 },
	"812_161": { name: "Ice Pip Roe", price: 280, fair_cat: 8, real_cat: -23 },
	"447_161": { name: "Aged Ice Pip Roe", price: 560, fair_cat: 1, real_cat: -26 },
	"812_139": { name: "Salmon Roe", price: 67, fair_cat: 8, real_cat: -23 },
	"447_139": { name: "Aged Salmon Roe", price: 134, fair_cat: 1, real_cat: -26 },
	"342_259": { name: "Pickled Fiddlehead Fern", price: 270, fair_cat: 1, real_cat: -26 },
	"350_259": { name: "Fiddlehead Fern Juice", price: 230, fair_cat: 1, real_cat: -26 },
	"342_192": { name: "Pickled Potato", price: 240, fair_cat: 1, real_cat: -26 },
	"350_192": { name: "Potato Juice", price: 210, fair_cat: 1, real_cat: -26 },
	"812_699": { name: "Tiger Trout Roe", price: 105, fair_cat: 8, real_cat: -23 },
	"447_699": { name: "Aged Tiger Trout Roe", price: 210, fair_cat: 1, real_cat: -26 },
	"812_796": { name: "Slimejack Roe", price: 80, fair_cat: 8, real_cat: -23 },
	"447_796": { name: "Aged Slimejack Roe", price: 160, fair_cat: 1, real_cat: -26 },
	"812_128": { name: "Pufferfish Roe", price: 130, fair_cat: 8, real_cat: -23 },
	"447_128": { name: "Aged Pufferfish Roe", price: 260, fair_cat: 1, real_cat: -26 },
	"812_267": { name: "Flounder Roe", price: 80, fair_cat: 8, real_cat: -23 },
	"447_267": { name: "Aged Flounder Roe", price: 160, fair_cat: 1, real_cat: -26 },
	"348_260": { name: "Hot Pepper Wine", price: 120, fair_cat: 1, real_cat: -26 },
	"344_260": { name: "Hot Pepper Jelly", price: 130, fair_cat: 1, real_cat: -26 },
	"348_889": { name: "Qi Fruit Wine", price: 3, fair_cat: 1, real_cat: -26 },
	"344_889": { name: "Qi Fruit Jelly", price: 52, fair_cat: 1, real_cat: -26 },
	"812_702": { name: "Chub Roe", price: 55, fair_cat: 8, real_cat: -23 },
	"447_702": { name: "Aged Chub Roe", price: 110, fair_cat: 1, real_cat: -26 },
	"812_718": { name: "Cockle Roe", price: 55, fair_cat: 8, real_cat: -23 },
	"447_718": { name: "Aged Cockle Roe", price: 110, fair_cat: 1, real_cat: -26 },
	"812_795": { name: "Void Salmon Roe", price: 105, fair_cat: 8, real_cat: -23 },
	"447_795": { name: "Aged Void Salmon Roe", price: 210, fair_cat: 1, real_cat: -26 },
	"348_268": { name: "Starfruit Wine", price: 2250, fair_cat: 1, real_cat: -26 },
	"344_268": { name: "Starfruit Jelly", price: 1550, fair_cat: 1, real_cat: -26 },
	"348_88": { name: "Coconut Wine", price: 300, fair_cat: 1, real_cat: -26 },
	"344_88": { name: "Coconut Jelly", price: 250, fair_cat: 1, real_cat: -26 },
	"348_282": { name: "Cranberries Wine", price: 225, fair_cat: 1, real_cat: -26 },
	"344_282": { name: "Cranberries Jelly", price: 200, fair_cat: 1, real_cat: -26 },
	"812_722": { name: "Periwinkle Roe", price: 40, fair_cat: 8, real_cat: -23 },
	"447_722": { name: "Aged Periwinkle Roe", price: 80, fair_cat: 1, real_cat: -26 },
	"340_421": { name: "Sunflower Honey", price: 260, fair_cat: 1, real_cat: -26 },
	"812_734": { name: "Woodskip Roe", price: 67, fair_cat: 8, real_cat: -23 },
	"447_734": { name: "Aged Woodskip Roe", price: 134, fair_cat: 1, real_cat: -26 },
	"812_800": { name: "Blobfish Roe", price: 280, fair_cat: 8, real_cat: -23 },
	"447_800": { name: "Aged Blobfish Roe", price: 560, fair_cat: 1, real_cat: -26 },
	"342_304": { name: "Pickled Hops", price: 75, fair_cat: 1, real_cat: -26 },
	"348_406": { name: "Wild Plum Wine", price: 240, fair_cat: 1, real_cat: -26 },
	"344_406": { name: "Wild Plum Jelly", price: 210, fair_cat: 1, real_cat: -26 },
	"812_717": { name: "Crab Roe", price: 80, fair_cat: 8, real_cat: -23 },
	"447_717": { name: "Aged Crab Roe", price: 160, fair_cat: 1, real_cat: -26 },
	"812_269": { name: "Midnight Carp Roe", price: 105, fair_cat: 8, real_cat: -23 },
	"447_269": { name: "Aged Midnight Carp Roe", price: 210, fair_cat: 1, real_cat: -26 },
	"812_151": { name: "Squid Roe", price: 70, fair_cat: 8, real_cat: -23 },
	"447_151": { name: "Aged Squid Roe", price: 140, fair_cat: 1, real_cat: -26 },
	"812_162": { name: "Lava Eel Roe", price: 380, fair_cat: 8, real_cat: -23 },
	"447_162": { name: "Aged Lava Eel Roe", price: 760, fair_cat: 1, real_cat: -26 },
	"340_595": { name: "Fairy Rose Honey", price: 680, fair_cat: 1, real_cat: -26 },
	"812_146": { name: "Red Mullet Roe", price: 67, fair_cat: 8, real_cat: -23 },
	"447_146": { name: "Aged Red Mullet Roe", price: 134, fair_cat: 1, real_cat: -26 },
	"812_144": { name: "Pike Roe", price: 80, fair_cat: 8, real_cat: -23 },
	"447_144": { name: "Aged Pike Roe", price: 160, fair_cat: 1, real_cat: -26 },
	"812_708": { name: "Halibut Roe", price: 70, fair_cat: 8, real_cat: -23 },
	"447_708": { name: "Aged Halibut Roe", price: 140, fair_cat: 1, real_cat: -26 },
	"812_136": { name: "Largemouth Bass Roe", price: 80, fair_cat: 8, real_cat: -23 },
	"447_136": { name: "Aged Largemouth Bass Roe", price: 160, fair_cat: 1, real_cat: -26 },
	"812_145": { name: "Sunfish Roe", price: 45, fair_cat: 8, real_cat: -23 },
	"447_145": { name: "Aged Sunfish Roe", price: 90, fair_cat: 1, real_cat: -26 },
	"348_254": { name: "Melon Wine", price: 750, fair_cat: 1, real_cat: -26 },
	"344_254": { name: "Melon Jelly", price: 550, fair_cat: 1, real_cat: -26 },
	"342_256": { name: "Pickled Tomato", price: 180, fair_cat: 1, real_cat: -26 },
	"350_256": { name: "Tomato Juice", price: 170, fair_cat: 1, real_cat: -26 },
	"342_188": { name: "Pickled Green Bean", price: 120, fair_cat: 1, real_cat: -26 },
	"350_188": { name: "Green Bean Juice", price: 130, fair_cat: 1, real_cat: -26 },
	"812_720": { name: "Shrimp Roe", price: 60, fair_cat: 8, real_cat: -23 },
	"447_720": { name: "Aged Shrimp Roe", price: 120, fair_cat: 1, real_cat: -26 },
	"348_296": { name: "Salmonberry Wine", price: 15, fair_cat: 1, real_cat: -26 },
	"344_296": { name: "Salmonberry Jelly", price: 60, fair_cat: 1, real_cat: -26 },
	"342_276": { name: "Pickled Pumpkin", price: 960, fair_cat: 1, real_cat: -26 },
	"350_276": { name: "Pumpkin Juice", price: 690, fair_cat: 1, real_cat: -26 },
	"342_274": { name: "Pickled Artichoke", price: 480, fair_cat: 1, real_cat: -26 },
	"350_274": { name: "Artichoke Juice", price: 370, fair_cat: 1, real_cat: -26 },
	"342_280": { name: "Pickled Yam", price: 480, fair_cat: 1, real_cat: -26 },
	"350_280": { name: "Yam Juice", price: 370, fair_cat: 1, real_cat: -26 },
	"812_141": { name: "Perch Roe", price: 57, fair_cat: 8, real_cat: -23 },
	"447_141": { name: "Aged Perch Roe", price: 114, fair_cat: 1, real_cat: -26 },
	"812_707": { name: "Lingcod Roe", price: 90, fair_cat: 8, real_cat: -23 },
	"447_707": { name: "Aged Lingcod Roe", price: 180, fair_cat: 1, real_cat: -26 },
	"812_143": { name: "Catfish Roe", price: 130, fair_cat: 8, real_cat: -23 },
	"447_143": { name: "Aged Catfish Roe", price: 260, fair_cat: 1, real_cat: -26 },
	"348_414": { name: "Crystal Fruit Wine", price: 450, fair_cat: 1, real_cat: -26 },
	"344_414": { name: "Crystal Fruit Jelly", price: 350, fair_cat: 1, real_cat: -26 },
	"812_901": { name: "Radioactive Carp Roe", price: 530, fair_cat: 8, real_cat: -23 },
	"447_901": { name: "Aged Radioactive Carp Roe", price: 1060, fair_cat: 1, real_cat: -26 },
	"348_634": { name: "Apricot Wine", price: 150, fair_cat: 1, real_cat: -26 },
	"344_634": { name: "Apricot Jelly", price: 150, fair_cat: 1, real_cat: -26 },
	"812_154": { name: "Sea Cucumber Roe", price: 67, fair_cat: 8, real_cat: -23 },
	"447_154": { name: "Aged Sea Cucumber Roe", price: 134, fair_cat: 1, real_cat: -26 },
	"812_129": { name: "Anchovy Roe", price: 45, fair_cat: 8, real_cat: -23 },
	"447_129": { name: "Aged Anchovy Roe", price: 90, fair_cat: 1, real_cat: -26 },
	"812_156": { name: "Ghostfish Roe", price: 52, fair_cat: 8, real_cat: -23 },
	"447_156": { name: "Aged Ghostfish Roe", price: 104, fair_cat: 1, real_cat: -26 },
	"348_636": { name: "Peach Wine", price: 420, fair_cat: 1, real_cat: -26 },
	"344_636": { name: "Peach Jelly", price: 330, fair_cat: 1, real_cat: -26 },
	"348_398": { name: "Grape Wine", price: 240, fair_cat: 1, real_cat: -26 },
	"344_398": { name: "Grape Jelly", price: 210, fair_cat: 1, real_cat: -26 },
	"348_834": { name: "Mango Wine", price: 390, fair_cat: 1, real_cat: -26 },
	"344_834": { name: "Mango Jelly", price: 310, fair_cat: 1, real_cat: -26 },
	"340_593": { name: "Summer Spangle Honey", price: 280, fair_cat: 1, real_cat: -26 },
	"342_271": { name: "Pickled Unmilled Rice", price: 90, fair_cat: 1, real_cat: -26 },
	"350_271": { name: "Unmilled Rice Juice", price: 110, fair_cat: 1, real_cat: -26 },
	"340_591": { name: "Tulip Honey", price: 160, fair_cat: 1, real_cat: -26 },
	"348_635": { name: "Orange Wine", price: 300, fair_cat: 1, real_cat: -26 },
	"344_635": { name: "Orange Jelly", price: 250, fair_cat: 1, real_cat: -26 },
	"812_155": { name: "Super Cucumber Roe", price: 155, fair_cat: 8, real_cat: -23 },
	"447_155": { name: "Aged Super Cucumber Roe", price: 310, fair_cat: 1, real_cat: -26 },
	"812_836": { name: "Stingray Roe", price: 120, fair_cat: 8, real_cat: -23 },
	"447_836": { name: "Aged Stingray Roe", price: 240, fair_cat: 1, real_cat: -26 },
	"812_719": { name: "Mussel Roe", price: 45, fair_cat: 8, real_cat: -23 },
	"447_719": { name: "Aged Mussel Roe", price: 90, fair_cat: 1, real_cat: -26 },
	"812_131": { name: "Sardine Roe", price: 50, fair_cat: 8, real_cat: -23 },
	"447_131": { name: "Aged Sardine Roe", price: 100, fair_cat: 1, real_cat: -26 },
	"342_262": { name: "Pickled Wheat", price: 75, fair_cat: 1, real_cat: -26 },
	"812_700": { name: "Bullhead Roe", price: 67, fair_cat: 8, real_cat: -23 },
	"447_700": { name: "Aged Bullhead Roe", price: 134, fair_cat: 1, real_cat: -26 },
	};