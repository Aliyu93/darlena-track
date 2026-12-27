'use strict';
// Runs app-sync.js and checkout-link.js inside a fake browser with a fake clock. No network: dryRun keeps what would be sent.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const SYNC = read('app-sync.js'), LINK = read('checkout-link.js');
const VID = '11111111-1111-4111-8111-111111111111';
const plain = x => JSON.parse(JSON.stringify(x));
const line = (id, pid, size, sizeId, more = {}) => ({id, product_id: pid, quantity: 1, options: [
  {id: 5, name: 'المقاس', details: [{id: 1, name: '50'}, {id: sizeId, name: size, is_selected: true}]}], ...more});

function storage(seed = {}) {
  const m = new Map(Object.entries(seed).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
  return {getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k)};
}
function emitter() {
  const on = {};
  return {on: (n, f) => { (on[n] ||= []).push(f); }, emit: (n, ...a) => (on[n] || []).forEach(f => f(...a)), listeners: on};
}
function page(opts = {}) {
  let clock = Date.parse('2026-12-25T12:00:00Z'), seq = 0;
  const timers = new Map(), doc = emitter(), win = emitter(), bus = emitter();
  const url = new URL(opts.url || 'https://darlena.com/ar');
  const user = {type: 'guest', id: null, ...opts.user};
  const cart = {current: null, items: [], reads: 0, answer: null, ...opts.cart};
  const local = opts.local || storage({dl_vid: VID, ...opts.stored});
  const session = opts.session || storage();
  const salla = {
    config: {isGuest: () => user.type !== 'user', isUser: () => user.type === 'user',
      get: k => ({'user.id': user.id, 'user.type': user.type, 'page.slug': 'index'})[k]},
    storage: {get: k => { const c = cart.current; return ({'cart.id': c, 'cart.summary.count': c ? cart.items.length : undefined,
      cart: c ? {id: c} : null})[k]; }},
    cart: {api: {
      details() { throw new Error('must not be used: a refusal makes the engine replace the bag'); },
      request: () => { throw new Error('background sync must never use cart.api.request'); },
    }, event: {}},
    wishlist: {api: {request: async () => opts.wishlist}},
    api: {quiet: 0, withoutNotifier(run) { this.quiet++; return run(); }},
    event: {on: bus.on},
  };
  const document = {visibilityState: 'visible', cookie: '', addEventListener: doc.on,
    querySelector: sel => (/data-pdp-opt="size"/.test(sel) && opts.sizeField ? {name: opts.sizeField, getAttribute: () => opts.sizeField} : null)};
  const window = {location: url, document, localStorage: local, sessionStorage: session, screen: {width: 393, height: 852},
    navigator: {userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) Snapchat/13.9'}, crypto: {randomUUID: () => crypto.randomUUID()},
    __darlenaCartItems: async () => {
      cart.reads++;
      return cart.answer ? cart.answer() : cart.items;
    },
    DL_TRACK_CONFIG: {dryRun: true}, addEventListener: win.on, salla: opts.lateSalla ? undefined : salla,
    __dlTrack: opts.lateTracker ? undefined : {version: '0.2.6'}, ...opts.window};
  const timer = (fn, ms, every) => { timers.set(++seq, {fn, at: clock + (ms || 0), every}); return seq; };
  const ctx = vm.createContext({window, document, URLSearchParams, Uint8Array, Promise, JSON, Math, console,
    Date: {now: () => clock}, setTimeout: (f, ms) => timer(f, ms), setInterval: (f, ms) => timer(f, ms, ms),
    clearTimeout: id => timers.delete(id), clearInterval: id => timers.delete(id)});
  const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r)); };
  const run = async ms => {
    const end = clock + ms;
    for (;;) {
      const next = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      const [id, t] = next;
      clock = Math.max(clock, t.at);
      if (t.every) t.at += t.every; else timers.delete(id);
      t.fn();
      await settle();
    }
    clock = end;
    await settle();
  };
  vm.runInContext(opts.source || SYNC, ctx);
  const sent = type => plain(window.__darlenaAppSync?.sent || []).flatMap(s => s.body.ev || []).filter(e => !type || e.t === type);
  return {window, document, local, session, salla, cart, user, run, sent, bus: bus.emit, listeners: bus.listeners, win: win.emit,
    signal: (n, detail) => doc.emit(n, {detail}), click: () => doc.emit('click', {}), now: () => clock,
    go: to => { url.href = new URL(to, url).href; }};
}

test('bag: exact piece, size and number; one message per real change', async () => {
  const p = page({stored: {'darlena:reco:v1:cart': {cart: 'OLD'}, 'darlena:cart-journey:v1': {cart: 'OLD'}}});
  await p.run(3000);
  assert.strictEqual(p.sent().length, 0, 'an empty bag says nothing');
  p.cart.current = '1234567890123456789';
  p.cart.items = [line(9, 617625555, '56', 77, {quantity: 2})];
  p.bus('cart::updated', {count: 1}); p.bus('cart::item.added', {}, 617625555);
  await p.run(3000);
  const [e, ...rest] = p.sent('cart_sync');
  assert.strictEqual(rest.length, 0);
  assert.strictEqual(e.cart_id, '1234567890123456789');
  assert.deepStrictEqual(e.cart_items, [{pid: '617625555', qty: 2, item_id: '9', size: '56', opt_val_id: '77'}]);
  assert.deepStrictEqual([e.items, e.data], [2, {trigger: 'item_added', empty: 0, lines: 1}]);
  assert.equal(p.cart.reads, 1);
  p.bus('cart::updated', {count: 1});
  p.go('/ar/cart');
  await p.run(3000);
  assert.strictEqual(p.sent('cart_sync').length, 1, 'nothing changed, nothing sent');
  assert.strictEqual(JSON.stringify(p.window.__darlenaAppSync.sent).includes('OLD'), false);
});

test('bag: Salla shows a new piece before its size; only the finished one is sent', async () => {
  const p = page();
  await p.run(3000);
  p.cart.current = 'c1'; p.cart.items = [{id: 1, product_id: 11, quantity: 1, options: []}];
  p.bus('cart::updated'); await p.run(1000);
  p.cart.items = [line(1, 11, '54', 7)];
  p.bus('cart::item.added'); p.bus('cart::updated'); await p.run(3000);
  assert.deepStrictEqual(p.sent('cart_sync').map(e => [e.data.trigger, e.cart_items[0].size]), [['item_added', '54']]);
  p.cart.items = [line(1, 11, '54', 7, {quantity: 3})];
  p.bus('cart::updated'); await p.run(2000);
  assert.strictEqual(p.sent('cart_sync').at(-1).items, 3, 'an update on its own still counts');
});

test('bag: waits for the storefront reader without touching SDK cart methods', async () => {
  const p = page({cart: {current: 'c1', items: [line(1, 11, '54', 7)]}, window: {__darlenaCartItems: undefined}});
  let writes = 0;
  p.salla.cart.api.request = () => { writes++; };
  await p.run(3000);
  assert.equal(writes, 0);
  assert.equal(p.sent('cart_sync').length, 0);
  p.window.__darlenaCartItems = async () => p.cart.items;
  p.signal('theme::ready');
  await p.run(2000);
  assert.equal(p.sent('cart_sync').length, 1);
});

test('bag: opening the cart, or arriving with a bag, sends it without a reload', async () => {
  const cart = {current: 'c1', items: [line(1, 11, '54', 7)]};
  const direct = page({url: 'https://darlena.com/ar/cart', cart: {...cart}});
  await direct.run(2000);
  assert.strictEqual(direct.sent('cart_sync')[0].data.trigger, 'cart_page');
  const p = page({cart: {...cart}});
  await p.run(3000);
  assert.strictEqual(p.sent('cart_sync')[0].data.trigger, 'session_lazy');
  p.cart.items = [line(1, 11, '56', 8)]; // changed in another tab, same count
  p.go('/ar/cart');
  await p.run(3000);
  assert.deepStrictEqual(p.sent('cart_sync').map(e => [e.data.trigger, e.cart_items[0].size, e.page.name]),
    [['session_lazy', '54', 'index'], ['cart_page', '56', 'cart']]);
});

test('bag: emptied names the bag that was emptied; a swapped, refused or unknown bag never looks empty', async () => {
  const start = async () => { const p = page({cart: {current: 'c1', items: [line(1, 11, '54', 7)]}}); await p.run(3000); return p; };
  const last = p => { const l = p.sent('cart_sync'); return [l.length, l.at(-1).cart_id, l.at(-1).cart_items.length]; };

  let p = await start(); // removed the last piece
  p.cart.items = []; p.bus('cart::item.deleted', {}); await p.run(3000);
  assert.deepStrictEqual(last(p), [2, 'c1', 0]);

  p = await start(); // the same, and Salla deleted the bag itself
  p.cart.items = []; p.cart.answer = () => Promise.reject(new Error('404')); p.bus('cart::item.deleted', {}); await p.run(3000);
  assert.deepStrictEqual(last(p), [2, 'c1', 0]);

  p = await start(); // Salla dropped the bag (order placed)
  p.cart.current = null; p.bus('cart::success.reset'); await p.run(3000);
  assert.deepStrictEqual(last(p), [2, 'c1', 0]);

  p = await start(); // leaving the page right after
  p.cart.current = null; p.bus('cart::success.reset'); p.win('pagehide');
  assert.deepStrictEqual(last(p), [2, 'c1', 0]);

  p = await start(); // dropped and put back by the storefront
  p.cart.current = null; p.bus('cart::success.reset'); await p.run(500); p.cart.current = 'c1'; await p.run(3000);
  assert.deepStrictEqual(last(p), [1, 'c1', 1]);

  p = await start(); // read refused
  p.cart.answer = () => Promise.reject(new Error('403')); p.bus('cart::updated', {count: 0}); await p.run(9000);
  assert.deepStrictEqual(last(p), [1, 'c1', 1]);

  p = page(); // a new guest: nothing known, nothing to clear
  p.bus('cart::updated', {count: 0}); p.bus('cart::success.reset'); await p.run(3000);
  assert.strictEqual(p.sent().length, 0);
});

test('bag: a change during a slow read sends the newer bag only, and a stuck read does not block the next', async () => {
  const p = page();
  await p.run(3000);
  p.cart.current = 'c1'; p.cart.items = [line(1, 11, '54', 7)];
  let release;
  p.cart.answer = () => new Promise(r => { release = () => r([line(1, 11, '54', 7)]); });
  p.bus('cart::item.added'); await p.run(400);
  p.cart.answer = null; p.cart.items = [line(1, 11, '54', 7), line(2, 22, '56', 8)];
  p.bus('cart::item.added'); await p.run(400);
  release(); await p.run(2000);
  assert.deepStrictEqual(p.sent('cart_sync').map(e => e.cart_items.length), [2]);
  p.cart.answer = () => new Promise(() => {});
  p.bus('cart::item.updated'); await p.run(9000);
  p.cart.answer = null; p.cart.items = [];
  p.bus('cart::item.deleted'); await p.run(1000);
  assert.strictEqual(p.sent('cart_sync').length, 2);
});

test('size: the pick comes from the storefront signal, with the size option among several', async () => {
  const p = page({url: 'https://darlena.com/ar/x/p617625555', sizeField: 'options[20]'});
  p.signal('darlena:size-pick', {productId: '617625555', size: '56'});
  p.signal('darlena:options-updated', {productId: '617625555', selectedOptions: {10: '101', 20: '202'}, sizeLabel: '56'});
  await p.run(1000);
  p.signal('darlena:options-updated', {productId: '617625555', selectedOptions: {10: '102', 20: '202'}, sizeLabel: '56'}); // colour
  await p.run(1000);
  const picks = p.sent('size_sync');
  assert.strictEqual(picks.length, 1);
  assert.deepStrictEqual([picks[0].pid, picks[0].data], ['617625555',
    {trigger: 'pdp_select', pdp_pid: '617625555', selected_size: '56', selected_opt_val_id: '202'}]);
  p.signal('darlena:options-updated', {productId: '617625555', selectedOptions: {}, sizeLabel: null}); // cleared
  await p.run(1000);
  assert.strictEqual(p.sent('size_sync').length, 1);
});

test('size memory: known families and real sizes, once per change', async () => {
  const at = Date.parse('2026-12-20T00:00:00Z');
  const stored = {'darlena:size-memory:v2': {abaya: {label: '٥٦', productId: '11', at, split: true}, dress: {label: '2xl', at}, shoes: {label: '38', at}, jalabiya: {label: 'any', at}}};
  const p = page({stored});
  await p.run(3000);
  assert.deepStrictEqual(p.sent('size_sync').map(e => e.size_memory), [{abaya: {label: '56', pid: '11', at}, dress: {label: 'XXL', pid: '', at}}]);
  const again = page({local: p.local});
  await again.run(3000);
  assert.strictEqual(again.sent('size_sync').length, 0);
});

test('hearts: guest taps, undo, expiry, the 60 limit, sign-in and another tab', async () => {
  const KEY = 'darlena:guest-wishlist:v1', day = 86400000;
  const p = page();
  const save = list => p.local.setItem(KEY, JSON.stringify(list));
  const entry = (id, savedAt = p.now()) => ({id: String(id), savedAt});
  const acts = () => p.sent('fav').map(e => `${e.data.act} ${e.data.pid}`);
  const tap = async list => { save(list); p.click(); await p.run(3000); };
  const old = entry(1, p.now() - 2 * day);
  await tap([old]);
  assert.deepStrictEqual(acts(), [], 'moved over from the old theme');
  const two = entry(2);
  await tap([two, old]);
  await tap([old]);
  await tap([two, old]); // undo keeps the first date
  assert.deepStrictEqual(acts(), ['saved 2', 'removed 2', 'saved 2']);
  assert.strictEqual(p.sent('fav')[0].data.guest, 1);
  save([entry(3), two, old]); p.win('storage', {key: KEY}); p.click(); await p.run(3000);
  assert.strictEqual(acts().length, 3, 'reported by the other tab');
  const full = Array.from({length: 60}, (_, i) => entry(100 + i, p.now() - 1000 - i));
  save(full); p.win('storage', {key: KEY});
  await tap([entry(200), ...full.slice(0, 59)]);
  assert.deepStrictEqual(acts().slice(3), ['saved 200'], 'the one pushed out was not removed by her');
  save([entry(300, p.now() - 7 * day + 100)]); p.win('storage', {key: KEY});
  await tap([]);
  assert.strictEqual(acts().length, 4, 'expired');
  await tap([entry(400)]);
  p.user.type = 'user'; p.user.id = '5';
  await tap([]);
  assert.strictEqual(acts().length, 5, 'moved to her account');
});

test('hearts: signed-in taps and the daily list, never called complete when it is not', async () => {
  const ids = Array.from({length: 70}, (_, i) => ({id: 1000000000 + i}));
  const p = page({user: {type: 'user', id: '5'}, wishlist: {data: ids, pagination: {total: 90, count: 70}}});
  await p.run(4000);
  const [list] = p.sent('fav');
  assert.deepStrictEqual([list.cid, list.data.act, list.data.n], ['5', 'list', -1]);
  assert.strictEqual([1, 2, 3, 4, 5].flatMap(k => (list.data['ids' + k] || '').split(',')).filter(Boolean).length, 70);
  assert.ok(Object.values(list.data).every(v => String(v).length <= 300));
  p.bus('wishlist::added', {data: {}}, 617625555); p.bus('wishlist::removed', {data: {}}, 617625555);
  p.go('/ar/x/c12'); await p.run(4000);
  assert.deepStrictEqual(p.sent('fav').slice(1).map(e => `${e.data.act} ${e.pid}`), ['saved 617625555', 'removed 617625555']);
});

test('search and filters: from the signal or the address, never a phone or an email', async () => {
  const p = page({url: 'https://darlena.com/ar/abaya/c123?size=56&color=black'});
  const last = () => { const {at, ...data} = p.sent('filter_intent').at(-1).data; return data; };
  await p.run(1500);
  assert.deepStrictEqual(last(), {page: 'product.index', cat_id: '123', filters: 'color=black&size=56'});
  p.signal('darlena:filters-changed', {collectionId: '123', filters: {size: ['56', '58'], sale: '1'}, sort: 'new'});
  await p.run(1500);
  assert.deepStrictEqual(last(), {page: 'product.index', cat_id: '123', filters: 'sale=1&size=56,58'});
  p.signal('darlena:filters-changed', {query: 'عباية سوداء'}); // typed in the panel, not in the address
  await p.run(1500);
  assert.deepStrictEqual(last(), {page: 'product.index', q: 'عباية سوداء'});
  const n = p.sent('filter_intent').length;
  for (const query of ['٠٥١٢٣٤٥٦٧٨', '+966 51 234 5678', 'a@b.com', 'x']) { p.go('/ar'); p.signal('darlena:filters-changed', {query}); await p.run(1500); }
  p.signal('darlena:filters-changed', {lens: 'abayas'}); await p.run(1500);
  assert.strictEqual(p.sent('filter_intent').length, n);
  p.go('/ar/search?q=5912'); await p.run(2500);
  assert.deepStrictEqual(last(), {page: 'product.index.search', q: '5912'});
});

test('waits for dl-track, then sends what happened with its own time and page', async () => {
  const p = page({lateTracker: true, local: storage()});
  p.signal('darlena:filters-changed', {query: 'abaya'});
  await p.run(2000);
  const at = p.now();
  p.go('/ar/cart'); await p.run(3000);
  assert.strictEqual(p.sent().length, 0);
  p.window.__dlTrack = {version: '0.2.6'}; p.local.setItem('dl_vid', VID);
  await p.run(1000);
  const [e] = p.sent('filter_intent');
  assert.ok(e.ts < at); assert.strictEqual(e.path, '/ar');
  assert.strictEqual(p.window.__darlenaAppSync.sent[0].body.vid, VID);

  const leaving = page({lateTracker: true, local: storage({'darlena:size-memory:v2': {abaya: {label: '56', at: 1}}})});
  leaving.win('pagehide');
  assert.strictEqual(leaving.sent().length, 0);
  assert.strictEqual(leaving.local.getItem('darlena:web-size-sync:v1'), null, 'sent again on the next page');
});

test('runs once, only on darlena.com, starts before Salla, and an error stays inside', async () => {
  const twice = page({source: SYNC + SYNC});
  assert.strictEqual(twice.listeners['cart::updated'].length, 1);
  const theirs = page({window: {__darlenaWebAppSyncV1: 1}});
  assert.strictEqual(theirs.window.__darlenaAppSync, undefined, 'the copy in Salla custom JS is already running');
  assert.strictEqual(page({url: 'https://darlena-checkout.pages.dev/'}).window.__darlenaAppSync, undefined);
  const late = page({lateSalla: true, cart: {current: 'c1', items: [line(1, 11, '54', 7)]}});
  await late.run(3000);
  late.window.salla = late.salla; await late.run(3000);
  assert.strictEqual(late.sent('cart_sync').length, 1);
  const broken = page({cart: {current: 'c1', items: 'x', answer: () => { throw new Error('boom'); }}});
  broken.window.location.pathname = '/ar'; broken.bus('cart::updated'); broken.bus('wishlist::added'); broken.signal('darlena:size-pick', null);
  await broken.run(5000);
  assert.strictEqual(broken.sent().length, 0);
});

test('checkout link: kept when Salla opens her checkout, and once per bag when a signed-in shopper adds', async () => {
  const logged = [], calls = [];
  const env = async user => {
    const p = page({source: ';', user, cart: {current: 'c1', items: []}});
    let submitted, added;
    p.salla.event.cart = {onSubmitted: f => { submitted = f; }};
    p.salla.cart.event.onItemAdded = f => { added = f; };
    p.salla.api.axios = {defaults: {baseURL: 'https://api.salla.dev/store/v1', headers: {common: {'S-X': 'y', bad: {}}}}};
    p.window.__dlTrack = {track: (t, d) => logged.push([t, plain(d)]), flush: () => logged.push('flush')};
    const ctx = vm.createContext({window: p.window, console, setTimeout: f => f(), setInterval, clearInterval, fetch: async (u, o) => { calls.push([u, plain(o.headers)]);
      return {ok: true, json: async () => ({data: {next_step: {to: 'checkout', url: 'https://darlena.com/ar/checkout/abc?x=1'}}})}; }});
    vm.runInContext(LINK + LINK, ctx);
    return {submit: r => submitted(r), add: async () => { added(); await new Promise(r => setTimeout(r, 5)); }};
  };
  const guest = await env({type: 'guest'});
  await guest.add();
  assert.strictEqual(calls.length, 0);
  guest.submit({data: {next_step: {to: 'login'}}});
  guest.submit({data: {next_step: {to: 'checkout', url: 'https://evil.com/checkout'}}});
  assert.strictEqual(logged.length, 0);
  guest.submit({data: {next_step: {to: 'checkout', url: 'https://darlena.com/checkout/abc?token=1'}}});
  assert.deepStrictEqual(logged.splice(0), [['checkout_link', {cart_id: 'c1', link: 'https://darlena.com/checkout/abc'}], 'flush']);
  const member = await env({type: 'user', id: '5'});
  await member.add(); await member.add();
  assert.deepStrictEqual(calls, [['https://api.salla.dev/store/v1/cart/c1/status', {'S-X': 'y'}]]);
  assert.deepStrictEqual(logged, [['checkout_link', {cart_id: 'c1', link: 'https://darlena.com/ar/checkout/abc'}], 'flush']);
});

test('plain ES5 and ASCII, like dl-track.js', () => {
  for (const s of [SYNC, LINK]) {
    assert.ok(/^[\x00-\x7F]*$/.test(s));
    assert.ok(!/=>|\b(?:let|const|class)\s|`|\?\.|\?\?/.test(s.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')));
  }
});
