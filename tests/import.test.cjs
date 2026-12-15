const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
function setup() {
  const attributes = {};
  const ui = {
    text(value) { this.message = value; return this; },
    val() { return this; },
    attr(values) {
      for (const [key, value] of Object.entries(values)) {
        if (value === null) delete attributes[key];
        else attributes[key] = String(value);
      }
      return this;
    }
  };
  const document = { getElementById: () => ({ href: 'https://www.foodora.cz/account' }) };
  const context = vm.createContext({ console, document, $: () => ui });
  for (const script of ['dist/util.js', 'dist/agent-tools.js']) {
    vm.runInContext(fs.readFileSync(script, 'utf8'), context);
  }
  const run = code => vm.runInContext(code, context);
  run('renderAll = () => {}; renderProfileFiles = () => {};');
  return { context, run, attributes, ui };
}
const valid = name => ({ name, content: JSON.stringify({ profile: { first_name: name }, orders: [] }) });
test('mixed batches load valid files in selection order and report failures', async () => {
  const { context, run } = setup();
  const result = await context.importJsonFiles([valid('first'), { name: 'bad', content: '{' }, valid('last')]);
  assert.equal(result.status, 'partial'); assert.equal(result.fileCount, 2);
  assert.equal(result.errors[0].name, 'bad'); assert.equal(run('file.profile.first_name'), 'first');
  assert.equal(run('fileMetadata[0].minDate'), null);
});
test('invalid batches preserve previous data and reject unsafe nested shapes', async () => {
  const { context, run } = setup(); await context.importJsonFiles([valid('keep')]);
  for (const data of [null, {profile:{},orders:[null]}, {profile:{},orders:[{created_at:'2026-02-30'}]}, {profile:{},orders:[],addresses:[null]}]) {
    assert.equal((await context.importJsonFiles([{content:JSON.stringify(data)}])).status, 'error');
    assert.equal(run('file.profile.first_name'), 'keep');
  }
  const demo = run('JSON.parse(JSON.stringify(demoData))');
  demo.orders[0].cart.items[0].quantity = '1';
  assert.equal((await context.importJsonFiles([{content:JSON.stringify(demo)}])).status, 'error');
});
test('read failures do not block valid files; stale batches cannot replace newer data', async () => {
  const { context, run } = setup();
  assert.equal((await context.importJsonFiles([{name:'unreadable',text:async()=>{throw Error('read failed')}},valid('ok')])).status,'partial');
  let resolve;
  const old = context.importJsonFiles([{text:()=>new Promise(r=>{resolve=r})}]);
  await context.importJsonFiles([valid('new')]); resolve(valid('old').content);
  assert.equal((await old).status,'cancelled'); assert.equal(run('file.profile.first_name'),'new');
  const pending = context.importJsonFiles([{text:()=>new Promise(r=>{resolve=r})}]);
  context.clearAllFiles(); resolve(valid('old').content);
  assert.equal((await pending).status,'cancelled'); assert.equal(run('file'),null);
});
test('demo data validates, including wrapped Foodora dates', async () => {
  const { context, run } = setup(); const demo = run('JSON.parse(JSON.stringify(demoData))');
  demo.orders[0].created_at = 'date:"2026-02-10 13:24:56" timezone:"Europe/Prague"';
  const result = await context.importJsonFiles([{content:JSON.stringify(demo)}]);
  assert.equal(result.status,'success'); assert.equal(result.orderCount,4);
});

const order = (created_at = '2025-03-10 12:00:00', total = 100.15) => ({
  created_at, restaurant_name: 'Test café', cart: { total, items: [{ name: 'Soup', quantity: 1, price: total }] }
});
const source = (orders, email = 'test@example.org') => ({
  name: 'export.json', content: JSON.stringify({ profile: { email }, orders })
});

test('missing meals keep order totals and produce a warning, malformed items still fail', async () => {
  const { context, ui, attributes } = setup();
  const missing = order();
  delete missing.cart.items;
  const empty = order();
  empty.cart.items = null;
  const result = await context.importJsonFiles([source([missing, empty, order()])]);
  assert.equal(result.status, 'success');
  assert.equal(result.missingItemsCount, 2);
  assert.match(ui.message, /bez seznamu jídel: 2/);
  assert.equal(attributes['data-total-spent'], '300.45');
  assert.equal(attributes['data-missing-items-count'], '2');
  const malformed = order();
  malformed.cart.items = 'Soup';
  assert.equal((await context.importJsonFiles([source([malformed])])).status, 'error');
});

test('overlap matches timestamp formats across exports, keeps multiplicity and recovers missing items', async () => {
  const { context, run, attributes } = setup();
  const older = order('date:"2025-03-10 12:00:00"  timezone:"Europe/Prague"');
  delete older.cart.items;
  const newer = order('2025-03-10 12:00:00 (Europe/Prague)');
  const later = order('2025-03-11 12:00:00', 50.20);
  const result = await context.importJsonFiles([
    source([older, older]), source([newer, later]), source([newer, newer, later])
  ]);
  assert.equal(result.duplicateCount, 4);
  assert.equal(result.orderCount, 3);
  assert.equal(result.missingItemsCount, 0);
  assert.equal(result.overlappingDates, true);
  assert.equal(run('file.orders.length'), 3);
  assert.equal(run('fileMetadata[0].orderCount'), 2);
  assert.equal(attributes['data-duplicate-count'], '4');
  assert.equal(attributes['data-overlapping-dates'], 'true');
  assert.equal(attributes['data-order-count'], '3');
  assert.equal(attributes['data-total-spent'], '250.5');
});

test('overlapping dates alone do not merge orders from different times, accounts or IDs', async () => {
  const { context } = setup();
  const result = await context.importJsonFiles([
    source([order(), { ...order(), id: 'one' }]),
    source([order('2025-03-10 12:00:01'), { ...order(), id: 'two' }]),
    source([order()], 'other@example.org')
  ]);
  assert.equal(result.overlappingDates, true);
  assert.equal(result.duplicateCount, 0);
  assert.equal(result.orderCount, 5);
  const separate = await context.importJsonFiles([source([order()]), source([order('2025-03-11 12:00:00')])]);
  assert.equal(separate.overlappingDates, false);
});

test('legacy UTC exports match Prague timestamps across winter and summer time', async () => {
  const { context } = setup();
  const result = await context.importJsonFiles([
    source([order('2022-01-03 00:30:00 (Europe/Prague)'), order('2022-06-11 13:15:00 (Europe/Prague)')]),
    source([order('2022-01-02 23:30:00'), order('2022-06-11 11:15:00')])
  ]);
  assert.equal(result.duplicateCount, 2);
  assert.equal(result.orderCount, 2);
  assert.equal(result.minDate, '2022-01-03');
  assert.equal(result.maxDate, '2022-06-11');
});

test('loading, failed imports, demo and clear never present stale totals as a new success', async () => {
  const { context, attributes, run } = setup();
  await context.importJsonFiles([source([order()])]);
  assert.equal(attributes['data-state'], 'success');
  let resolve;
  const pending = context.importJsonFiles([{ text: () => new Promise(r => { resolve = r; }) }]);
  assert.equal(attributes['data-state'], 'loading');
  assert.equal(attributes['data-order-count'], undefined);
  assert.equal(context.getOrderSummary().totalSpent, undefined);
  resolve('{');
  await pending;
  assert.equal(attributes['data-state'], 'error');
  assert.equal(attributes['data-total-spent'], undefined);
  assert.equal(context.getOrderSummary().status, 'error');
  assert.equal(run('file.orders.length'), 1);

  const stale = context.importJsonFiles([{ text: () => new Promise(r => { resolve = r; }) }]);
  context.onLoadDemoData();
  resolve(valid('stale').content);
  assert.equal((await stale).status, 'cancelled');
  assert.equal(attributes['data-state'], 'demo');
  assert.equal(context.getOrderSummary().orderCount, 4);
  assert.equal(attributes['data-min-date'], run('demoData.orders.map(o => o.created_at.slice(0, 10)).sort()[0]'));
  context.clearAllFiles();
  assert.equal(context.getImportStatus().status, 'idle');
  assert.deepEqual(attributes, { 'data-state': 'idle' });
});

test('WebMCP readers provide instructions and aggregate results without personal fields or error filenames', async () => {
  const { context, attributes } = setup();
  const tools = new Map();
  context.document.modelContext = { registerTool: async tool => tools.set(tool.name, tool) };
  await context.registerAgentTools();
  assert.equal(tools.size, 4);
  for (const [name, tool] of tools) {
    assert.equal(tool.annotations.readOnlyHint, name !== 'import_foodora_json');
  }
  const call = (name, args = {}) => tools.get(name).execute(args);
  assert.equal((await call('get_import_instructions')).accountUrl, 'https://www.foodora.cz/account');
  assert.equal((await call('get_order_summary')).status, 'idle');
  const result = await call('import_foodora_json', { files: [
    source([order('2025-03-12 15:00:00', 201.25), order()]),
    { name: 'private-name.json', content: '{"private-body":' }
  ] });
  assert.equal(result.status, 'partial');
  assert.equal(result.errors[0].name, 'private-name.json');
  const status = await call('get_import_status');
  assert.equal(status.errors.length, 1);
  assert.equal(status.status, 'partial');
  assert.equal(attributes['data-error-count'], '1');
  const summary = await call('get_order_summary');
  assert.deepEqual(JSON.parse(JSON.stringify(summary)), {
    status: 'partial', orderCount: 2, totalSpent: 301.4, currency: 'CZK', averageOrder: 150,
    dateRange: { from: '2025-03-10', to: '2025-03-12' }
  });
  assert.doesNotMatch(JSON.stringify([summary, status]), /private-|example.org|Test café|Soup/);
  assert.equal((await call('import_foodora_json')).status, 'error');
  assert.equal((await call('get_import_status')).status, 'error');
});

test('file input resets for retries and empty exports have no average or dates', async () => {
  const { context, attributes } = setup();
  const target = { value: 'sample.json', files: [valid('empty')] };
  await context.onFileChange({ target });
  assert.equal(target.value, '');
  assert.equal(attributes['data-state'], 'success');
  assert.equal(attributes['data-order-count'], '0');
  assert.equal(attributes['data-total-spent'], '0');
  assert.equal(attributes['data-average-order'], undefined);
  assert.equal(context.getOrderSummary().dateRange.from, null);
  assert.equal(context.getOrderSummary().averageOrder, null);
});

test('missing WebMCP or a rejected registration leaves the other tools and file picker usable', async () => {
  const { context } = setup();
  await context.registerAgentTools();
  const registered = [];
  context.document.modelContext = { registerTool: async tool => {
    if (tool.name === 'import_foodora_json') throw Error('unavailable');
    registered.push(tool.name);
  } };
  await context.registerAgentTools();
  assert.equal(registered.length, 3);
  assert.equal((await context.importJsonFiles([valid('local')])).status, 'success');
});
