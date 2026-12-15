let file = null;
let fileMetadata = [];
let importStatus = { status: 'idle' };

// A newer import, demo, or clear action invalidates pending file reads.
let importGeneration = 0;

function onLoadDemoData() {
	++importGeneration;
	$('#file').val('');
	displayFiles([{ data: demoData, metadata: describeFile('Demo Data', demoData.orders) }], [], 'demo');
}

function clearAllFiles() {
	++importGeneration;
	file = null;
	fileMetadata = [];
	$('#file').val('');
	renderAll({ profile: {}, addresses: [], orders: [] });
	renderProfileFiles();
	setImportStatus({ status: 'idle' });
}

function extractDateString(createdAt) {
	// Handle format: date:"2026-02-10 13:24:56"  timezone:"Europe/Prague"
	// Also handle normal format: 2026-02-10 13:24:56 or 2020-06-21 15:17:36
	if (typeof createdAt !== 'string') return null;
	
	const dateMatch = createdAt.match(/date:"([^"]+)"/);
	if (dateMatch) {
		return dateMatch[1].substring(0, 10); // Extract YYYY-MM-DD
	}
	// Return first 10 chars for normal format (YYYY-MM-DD)
	return createdAt.substring(0, 10);
}

function validateImport(data) {
	const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
	if (!object(data) || !object(data.profile) || !Array.isArray(data.orders)) {
		throw new Error('Očekáván objekt s profile a polem orders.');
	}
	if (data.addresses !== undefined && (!Array.isArray(data.addresses) || data.addresses.some(a => !object(a) || ['address', 'postcode', 'city'].some(k => a[k] !== undefined && typeof a[k] !== 'string')))) {
		throw new Error('Neplatné pole addresses.');
	}
	for (const key of ['first_name', 'last_name', 'email', 'phone']) {
		if (data.profile[key] !== undefined && typeof data.profile[key] !== 'string') throw new Error('Neplatné profile.' + key);
	}
	data.orders.forEach((order, index) => {
		const fail = field => { throw new Error('orders[' + index + '].' + field + ': neplatná hodnota.'); };
		if (!object(order)) fail('order');
		const date = extractDateString(order.created_at);
		if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) fail('created_at');
		if (typeof order.restaurant_name !== 'string') fail('restaurant_name');
		if (!object(order.cart) || !Number.isFinite(order.cart.total)) fail('cart');
		// Some 2025 exports have totals but no item details.
		if (order.cart.items == null) return;
		if (!Array.isArray(order.cart.items)) fail('cart.items');
		order.cart.items.forEach((item, itemIndex) => {
			if (!object(item) || typeof item.name !== 'string' || !Number.isFinite(item.quantity) || !Number.isFinite(item.price)) fail('cart.items[' + itemIndex + ']');
		});
	});
	return data;
}

function getDateRange(orders) {
	let minDate = null;
	let maxDate = null;
	for (const order of orders) {
		const date = extractDateString(order.created_at);
		if (!minDate || date < minDate) minDate = date;
		if (!maxDate || date > maxDate) maxDate = date;
	}
	return { minDate, maxDate };
}

function describeFile(name, orders) {
	return { name, ...getDateRange(orders), orderCount: orders.length };
}

async function readExport(source, index) {
	const name = typeof source?.name === 'string' ? source.name : 'JSON ' + (index + 1);
	let content;
	try {
		content = typeof source?.text === 'function' ? await source.text() : source?.content;
	} catch {
		return { error: { name, message: 'Soubor nelze přečíst.' } };
	}
	if (typeof content !== 'string') return { error: { name, message: 'Obsah musí být JSON text.' } };
	try {
		const data = validateImport(JSON.parse(content));
		return { data, metadata: describeFile(name, data.orders) };
	} catch (error) {
		const message = error instanceof SyntaxError ? 'Neplatný JSON.' : error.message;
		return { error: { name, message } };
	}
}

// Both the file picker and WebMCP pass named JSON strings through this path.
async function importJsonFiles(sources) {
	const generation = ++importGeneration;
	if (!Array.isArray(sources) || !sources.length) {
		return setImportStatus({ status: 'error', errors: [{ message: 'Vyberte alespoň jeden soubor.' }] });
	}
	setImportStatus({ status: 'loading' });
	const results = await Promise.all(sources.map(readExport));
	if (generation !== importGeneration) return { status: 'cancelled' };

	const accepted = results.filter(result => !result.error);
	const errors = results.filter(result => result.error).map(result => result.error);
	if (!accepted.length) {
		return setImportStatus({ status: 'error', fileCount: 0, orderCount: 0, minDate: null, maxDate: null, errors });
	}
	return displayFiles(accepted, errors, errors.length ? 'partial' : 'success');
}

async function onFileChange(event) {
	const files = Array.from(event.target.files);
	// Selecting the same file again should start a fresh import.
	event.target.value = '';
	if (files.length) await importJsonFiles(files);
}

function displayFiles(accepted, errors, status) {
	fileMetadata = accepted.map(result => result.metadata);
	file = combineData(accepted.map(result => result.data));
	renderAll(file);
	renderProfileFiles();

	const ranges = fileMetadata.filter(meta => meta.minDate).sort((a, b) => a.minDate.localeCompare(b.minDate));
	const overlappingDates = ranges.some((range, i) => i > 0 && range.minDate <= ranges[i - 1].maxDate);
	const rawCount = fileMetadata.reduce((sum, meta) => sum + meta.orderCount, 0);
	return setImportStatus({
		status, fileCount: accepted.length, orderCount: file.orders.length,
		...getDateRange(file.orders),
		duplicateCount: rawCount - file.orders.length,
		missingItemsCount: file.orders.filter(order => order.cart.items == null).length,
		overlappingDates, errors
	});
}

function importMessage(result) {
	const messages = [];
	switch (result.status) {
		case 'idle': return '';
		case 'loading': return 'Načítám soubory…';
		case 'demo': return 'Zobrazuji ukázková data.';
		case 'error': messages.push('Data nebyla změněna.'); break;
		default: messages.push(`Načteno souborů: ${result.fileCount}, objednávek: ${result.orderCount}.`);
	}
	if (result.duplicateCount) messages.push(`Vynechané duplicity: ${result.duplicateCount}.`);
	if (result.overlappingDates) messages.push('Období exportů se překrývají. Zkontrolujte možné duplicity.');
	if (result.missingItemsCount) messages.push(`Objednávky bez seznamu jídel: ${result.missingItemsCount}. Jejich cena je započítána.`);
	for (const error of result.errors) messages.push(error.name ? error.name + ': ' + error.message : error.message);
	return messages.join('\n');
}

function getOrderSummary() {
	const { status, orderCount, minDate, maxDate } = importStatus;
	if (!['success', 'partial', 'demo'].includes(status)) return { status };
	return {
		status, orderCount, ...getCosts(file.orders),
		dateRange: { from: minDate, to: maxDate }
	};
}

function setImportStatus(result) {
	importStatus = result;
	const summary = getOrderSummary();
	// Clear fields from the previous result, including when a failed import keeps the old view.
	$('#import-status').attr({
		'data-state': result.status,
		'data-file-count': result.fileCount ?? null,
		'data-order-count': summary.orderCount ?? null,
		'data-min-date': result.minDate ?? null,
		'data-max-date': result.maxDate ?? null,
		'data-duplicate-count': result.duplicateCount ?? null,
		'data-missing-items-count': result.missingItemsCount ?? null,
		'data-overlapping-dates': result.overlappingDates ?? null,
		'data-error-count': result.errors?.length ?? null,
		'data-total-spent': summary.totalSpent ?? null,
		'data-average-order': summary.averageOrder ?? null,
		'data-currency': summary.currency ?? null
	}).text(importMessage(result));
	return result;
}

function renderAll(file) {
	// display profile data
	renderProfile(file.profile);
	renderAddresses(file.addresses);
	renderCosts(file.orders);
	renderTables(file.orders);
	$("#heatmap").CalendarHeatmap("updateDates", getCalendarData(file.orders));
}

// Swedish formatting matches the YYYY-MM-DD HH:mm:ss used in the Czech export.
const pragueTime = new Intl.DateTimeFormat('sv-SE', {
	timeZone: 'Europe/Prague', dateStyle: 'short', timeStyle: 'medium'
});

function orderKey(account, order) {
	const id = order.order_id ?? order.id;
	if (typeof id === 'number' || (typeof id === 'string' && id)) return JSON.stringify([account, 'id', id]);

	// Match the two Foodora time formats and legacy Dáme jídlo UTC timestamps.
	// Only the matching key is converted. Displayed dates come from the export.
	let timestamp = order.created_at.replace(/^date:"([^"]+)"\s+timezone:"([^"]+)"$/, '$1 ($2)');
	if (!/\d{2}:\d{2}:\d{2}/.test(timestamp)) return JSON.stringify([account, 'exact', order]);
	if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(timestamp)) {
		const utc = Date.parse(timestamp.replace(' ', 'T') + 'Z');
		if (Number.isFinite(utc)) timestamp = pragueTime.format(utc) + ' (Europe/Prague)';
	}
	return JSON.stringify([account, timestamp, order.restaurant_name, order.cart.total]);
}

function combineData(files) {
	if (files.length === 1) return files[0];
	const orders = [];
	const positions = new Map();
	for (const { profile, orders: batch } of files) {
		const account = profile.email?.trim().toLowerCase() || profile.phone || [profile.first_name, profile.last_name];
		// Match occurrences across exports, preserving repeated orders within the same export.
		const occurrences = new Map();
		for (const order of batch) {
			const key = orderKey(account, order);
			const occurrence = occurrences.get(key) || 0;
			occurrences.set(key, occurrence + 1);
			if (!positions.has(key)) positions.set(key, []);
			const matches = positions.get(key);
			const position = matches[occurrence];
			if (position === undefined) {
				matches.push(orders.length);
				orders.push(order);
			} else if (orders[position].cart.items == null && order.cart.items != null) {
				orders[position] = order;
			}
		}
	}
	orders.sort((a, b) => extractDateString(a.created_at).localeCompare(extractDateString(b.created_at)));
	return { profile: files[0].profile, addresses: files[0].addresses || [], orders };
}

function renderProfileFiles() {
	const filesHtml = fileMetadata.map(meta => {
		return `<div class="mb-2">
			<strong>${_.escape(meta.name)}</strong>
			<br>
			<small class="text-muted">Objednávek: ${meta.orderCount}, Rozsah: ${meta.minDate || '—'} až ${meta.maxDate || '—'}</small>
		</div>`;
	}).join('');

	$('#files-list').html(filesHtml);
	$('#loaded-files-container').prop('hidden', !fileMetadata.length);
}

function renderProfile(profile = {}) {
	if (!profile) {
		$('#profile .data').text('');
		return;
	}

	const name = (profile.first_name || '') + ' ' + (profile.last_name || '');
	$('#profile-name').text(name);
	$('#profile-email').text(profile.email || '');
	$('#profile-phone').text(profile.phone || '');
}

function renderAddresses(addresses = []) {
	const text = addresses.map(a => {
		return _.escape([a.address, a.postcode, a.city].join(', '));
	})
	$('#profile-addresses').html(text.join('<br>'));
}

function getCosts(orders) {
	const cents = orders.reduce((sum, order) => sum + Math.round(order.cart.total * 100), 0);
	const totalSpent = cents / 100;
	const averageOrder = orders.length ? Math.trunc(totalSpent / orders.length) : null;
	return { totalSpent, averageOrder, currency: 'CZK' };
}

function renderCosts(orders = []) {
	const { totalSpent, averageOrder } = getCosts(orders);
	$('#costs-total').text(totalSpent.toLocaleString('cs-CZ') + ' Kč');
	$('#costs-avg').text(averageOrder === null ? '—' : averageOrder.toLocaleString('cs-CZ') + ' Kč');
	$('#orders-total').text(orders.length);
}

function escapeImportText(value) {
	return _.escape(value);
}

function renderTables(orders = []) {
	console.log("clearing tables ...")
	$('#table-restaurants').bootstrapTable('destroy');
	$('#table-price-range').bootstrapTable('destroy');
	$('#table-meals').bootstrapTable('destroy');
	console.log("rendering tables ...")

	const restaurantCount = _.countBy(orders, 'restaurant_name');
	const restaurantCountArray = _(orders)
		.countBy('restaurant_name')
		.keys()
		.map(key => {
			return { restaurant: key, count: restaurantCount[key] }
		})
		.sort((a, b) => a.count > b.count ? -1 : 1)
		.value();

	$('#table-restaurants').bootstrapTable({
		data: restaurantCountArray
	});

	const priceRange = _.countBy(orders, (order) => {
		const ceiled = Math.ceil(order.cart.total / 100) * 100;
		return `${ceiled - 100}-${ceiled}`;
	});
	const priceRangeArray = _.keys(priceRange)
		.map(key => {
			return { range: key, count: priceRange[key] }
		})
		.sort((a, b) => a.range < b.range ? -1 : 1);

	$('#table-price-range').bootstrapTable({
		data: priceRangeArray
	});

	$('#table-meals').bootstrapTable({
		data: getMealsByName(orders)
	});
}

const mealNamesToBeMerged = {
	'SINGLE BIG TASTY BACON VELKÉ MCMENU™': 'SINGLE BIG TASTY BACON VELKÉ MCMENU',
};

function getMealsByName(orders) {
	const meals = _.flatMap(orders, order => order.cart.items ?? []);
	const grouped = Object.create(null);

	meals.forEach(meal => {
		if (Object.hasOwn(mealNamesToBeMerged, meal.name)) {
			meal.name = mealNamesToBeMerged[meal.name];
		}
		const group = grouped[meal.name];
		if (group) {
			group.count += meal.quantity;
			group.total += meal.quantity * meal.price;
		} else {
			grouped[meal.name] = {
				count: meal.quantity,
				total: meal.quantity * meal.price
			}
		}
	});

	const groupedArray = _.keys(grouped).map(key => {
		const group = grouped[key];

		return {
			name: key,
			count: group.count,
			total: group.total
		}
	})
	
	const mealCountsArray = groupedArray
		.map(group => ({ meal: group.name, count: group.count, total: group.total }))
		.sort((a, b) => a.count > b.count ? -1 : 1)
		.slice(0, 20); // Only top 20 most ordered

	return mealCountsArray;
}

function getCalendarData(orders) {
	const calendarData = {};
	orders.forEach(order => {
		const date = extractDateString(order.created_at);
		if (!calendarData[date]) {
			calendarData[date] = {
				count: 1,
				date: date,
				total: order.cart.total
			}
		} else {
			calendarData[date].count++;
			calendarData[date].total += order.cart.total;
		}
	})

	return _.values(calendarData);
}

function onMonthLabelClick(evt) {
	const month = $(evt.target).data('month');
	const year = $(evt.target).data('year');
	let orders = (file && file.orders) || [];
	
	if ($(evt.target).parents('.ch-month').hasClass('border-active')) {
		$('.ch-month').removeClass('border-active').removeClass('opacity-50');
	} else {
		// TODO: use moment, not this ugly hack for safari: https://stackoverflow.com/questions/4310953/invalid-date-in-safari
		orders = file && file.orders.filter(order => {
			const dateStr = extractDateString(order.created_at);
			const date = new Date(dateStr.replace(/ /g, "T"));
			return date.getMonth() === month && date.getFullYear() === year;
		}) || [];
		$('.ch-month').removeClass('border-active').addClass('opacity-50');
		$(evt.target).parents('.ch-month').addClass('border-active').removeClass('opacity-50');;
	}

	renderCosts(orders);
	renderTables(orders);
}

const demoData = {
	"profile": {
		"first_name": "John",
		"last_name": "Doe",
		"email": "john.doe@hotmail.com",
		"phone": "+420774298076",
		"phone_valid": true,
		"created_at": "2016-11-23 23:59:59"
	},
	"addresses": [
		{
			"address": "Jump Street 22",
			"country_code": "cz",
			"city": "Hradec Králové",
			"postcode": "503 11",
			"delivery_instructions": "",
			"latitude": 50.2195693,
			"longitude": 15.8061115,
			"created_at": "2021-12-14T10:27:29Z",
			"updated_at": "2022-01-06T10:33:33Z"
		}
	],
	"orders": [
		{
			"address": "Jump Street 22 503 11 Hradec Králové",
			"delivery_instructions": "",
			"country": "cz",
			"restaurant_name": "Avion Čínská restaurace",
			"type": "delivery",
			"cart": {
				"items": [
					{
						"name": "23b Taštičky s krevetovou náplní  4k s（2，3，12）",
						"quantity": 1,
						"price": 79,
						"toppings_price": 0,
						"total_price": 79,
						"toppings": [],
						"special_requests": ""
					},
					{
						"name": "207 Sushi maki - 16ks（2，4，6，10，11，12，）",
						"quantity": 1,
						"price": 189,
						"toppings_price": 0,
						"total_price": 189,
						"toppings": [],
						"special_requests": ""
					},
					{
						"name": "M4c Toufu kung-bao (5,6,12)",
						"quantity": 1,
						"price": 115,
						"toppings_price": 45,
						"total_price": 160,
						"toppings": [
							{
								"name": "Bila ryze",
								"price": 45
							}
						],
						"special_requests": ""
					}
				],
				"vouchers": null,
				"delivery_fee": 29,
				"total": 512
			},
			"created_at": new Date(new Date() - (1000 * 60 * 60 * 24 * 2)).toISOString()
		},
		{
			"address": "Jump Street 22 503 11 Hradec Králové",
			"delivery_instructions": "",
			"country": "cz",
			"restaurant_name": "Choosy Fresh Choice",
			"type": "delivery",
			"cart": {
				"items": [
					{
						"name": "Kuřecí vývar s masem a nudlemi",
						"quantity": 1,
						"price": 39,
						"toppings_price": 0,
						"total_price": 39,
						"toppings": [],
						"special_requests": ""
					},
					{
						"name": "Burrito s hovězím trhaným masem a pečenými paprikami",
						"quantity": 2,
						"price": 109,
						"toppings_price": 0,
						"total_price": 218,
						"toppings": [],
						"special_requests": ""
					}
				],
				"vouchers": null,
				"delivery_fee": 0,
				"total": 287
			},
			"created_at": new Date(new Date() - (1000 * 60 * 60 * 24 * 2)).toISOString()
		},
		{
			"address": "Jiřího Purkyně 30 50002 Hradec Králové",
			"delivery_instructions": "",
			"country": "cz",
			"restaurant_name": "Choosy Fresh Choice",
			"type": "delivery",
			"cart": {
				"items": [
					{
						"name": "Salát s gorgonzolou a hruškou...",
						"quantity": 1,
						"price": 119,
						"toppings_price": 0,
						"total_price": 119,
						"toppings": [],
						"special_requests": ""
					},
					{
						"name": "Goat Cheese Burger MENU",
						"quantity": 1,
						"price": 229,
						"toppings_price": 0,
						"total_price": 229,
						"toppings": [
							{
								"name": "BBQ omáčka",
								"price": 0
							},
							{
								"name": "Pepsi 0,33l",
								"price": 0
							}
						],
						"special_requests": ""
					},
					{
						"name": "WRAP - CAESAR",
						"quantity": 1,
						"price": 69,
						"toppings_price": 0,
						"total_price": 69,
						"toppings": [],
						"special_requests": ""
					}
				],
				"vouchers": null,
				"delivery_fee": 0,
				"total": 453
			},
			"created_at": new Date(new Date() - (1000 * 60 * 60 * 24 * 7)).toISOString()
		},
		{
			"address": "Jump Street 22 503 11 Hradec Králové",
			"delivery_instructions": "",
			"country": "cz",
			"restaurant_name": "McDonald's - Hradec Králové, Aupark",
			"type": "delivery",
			"cart": {
				"items": [
					{
						"name": "TASTY CHEESE",
						"quantity": 1,
						"price": 49,
						"toppings_price": 0,
						"total_price": 49,
						"toppings": [
							{
								"name": "Bez cibule",
								"price": 0
							}
						],
						"special_requests": ""
					},
					{
						"name": "SINGLE BIG TASTY BACON VELKÉ MCMENU™",
						"quantity": 1,
						"price": 155,
						"toppings_price": 45,
						"total_price": 200,
						"toppings": [
							{
								"name": "VELKÝ POMERANČOVÝ DŽUS (0,4l)",
								"price": 0
							},
							{
								"name": "VELKÉ HRANOLKY",
								"price": 0
							},
							{
								"name": "HERMELÍNKY 3KS  (k McMenu) s Brusinkovou Omáčkou",
								"price": 45
							}
						],
						"special_requests": ""
					},
					{
						"name": "VEGGIE WRAP VELKÉ MCMENU",
						"quantity": 1,
						"price": 155,
						"toppings_price": 0,
						"total_price": 155,
						"toppings": [
							{
								"name": "VELKÉ HRANOLKY",
								"price": 0
							},
							{
								"name": "VELKÁ VINEA (0,5l)",
								"price": 0
							},
							{
								"name": "NIC NAVÍC",
								"price": 0
							}
						],
						"special_requests": ""
					}
				],
				"vouchers": null,
				"delivery_fee": 49,
				"total": 463
			},
			"created_at": new Date(new Date() - (1000 * 60 * 60 * 24 * 3)).toISOString()
		}
	]
}
