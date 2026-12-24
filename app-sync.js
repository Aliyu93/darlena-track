/*
 * app-sync v1.1.0: sends what a shopper does on darlena.com (bag, sizes, hearts, search and filters) to our own log, so
 * our app can show it to her. For the new storefront (TanStack Start, darlenastart), loaded from jsDelivr after dl-track.js.
 * The old theme keeps its own copy in Salla's custom JS (darlenaapp logic/website-custom-js-app-sync.md, v1.0.0); both set
 * window.__darlenaWebAppSyncV1, so they never run together. Same messages, so the collector and the app need no change.
 *
 * It listens and reads only: it never changes the page, the address, a link or the bag, and an error here never reaches her.
 * Collector: darlenaapp functions/lib/webTouch.js. What the app does with it: functions/lib/webStateSync.js.
 */
(function () {
  'use strict';
  try {
    var w = window, d = document;
    if (w.__darlenaWebAppSyncV1) return;
    var cfg = w.DL_TRACK_CONFIG || {};
    var HOSTS = cfg.hosts || ['darlena.com', 'www.darlena.com'];
    if (HOSTS.indexOf(String(w.location.hostname || '').toLowerCase()) === -1) return;
    w.__darlenaWebAppSyncV1 = 1;

    var VERSION = '1.1.0';
    var ENDPOINT = cfg.endpoint || 'https://darlena.shop/collectTouch';
    var ENDPOINT_V4 = cfg.endpointV4 === null ? null : (cfg.endpointV4 || 'https://darlena.co/collectTouch');
    var DRY_RUN = cfg.dryRun === true;
    var api = w.__darlenaAppSync = {version: VERSION, dryRun: DRY_RUN, sent: []};

    // What was last sent, so the same thing is not sent again. Shared with the old theme's copy.
    var CART_SYNC_KEY = 'darlena:web-cart-sync:v1';
    var SIZE_SYNC_KEY = 'darlena:web-size-sync:v1';
    var FAV_LIST_KEY = 'darlena:web-fav-list-sync:v1';
    var FILTER_SYNC_KEY = 'darlena:web-filter-sync:v1';
    // Written by the storefront.
    var SIZE_MEMORY_KEY = 'darlena:size-memory:v2';
    var GUEST_HEARTS_KEY = 'darlena:guest-wishlist:v1';

    var RESEND_MS = 30 * 60 * 1000;
    var FILTER_RESEND_MS = 5 * 60 * 1000;
    var FAV_LIST_TTL_MS = 24 * 60 * 60 * 1000;
    var TRACKER_WAIT_MS = 20 * 1000;
    var RESET_WAIT_MS = 1500;
    var GUEST_HEARTS_MAX = 60;                      // the storefront keeps this many
    var GUEST_HEART_TTL_MS = 7 * 24 * 60 * 60 * 1000; // and this long

    var UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    var PID_RE = /^\d{1,20}$/;
    // Option names: size / measure, length / age, colour, and "default" colour, in Arabic and English.
    var SIZE_OPT_RE = /\u0645\u0642\u0627\u0633|\u0642\u064A\u0627\u0633|size/i;
    var SECONDARY_SIZE_RE = /^(?:\u0627\u0644\u0637\u0648\u0644|\u0637\u0648\u0644|\u0627\u0644\u0639\u0645\u0631|\u0639\u0645\u0631|length|age)$/i;
    var COLOR_OPT_RE = /\u0644\u0648\u0646|color/i;
    var PLACEHOLDER_COLOR_RE = /^(?:\u0627\u0644\u0627\u0641\u062A\u0631\u0627\u0636\u064A|\u0627\u0641\u062A\u0631\u0627\u0636\u064A|default|n\/a|none)$/i;
    var SOLD_OUT_RE = /\s*-\s*(?:\u0646\u0641\u062F\u062A \u0627\u0644\u0643\u0645\u064A\u0629|out of stock)$/i;
    var LETTERS = ['XS', 'S', 'M', 'L', 'XL', 'XXL', 'XXXL'];
    var LETTER_ALIASES = {'2XL': 'XXL', '2X': 'XXL', '3XL': 'XXXL', '3X': 'XXXL'};
    var SIZE_FAMILIES = ['abaya', 'head_abaya', 'girls_abaya', 'jalabiya', 'dress'];
    var FILTER_KEYS = ['type', 'size', 'sizes', 'cut', 'fabric', 'detail', 'color', 'colors', 'price', 'tags', 'closure', 'sale', 'video'];

    // ---------------------------------------------------------------- small helpers
    function safe(fn) { try { return fn(); } catch (e) { return null; } }
    // For everything the browser or Salla calls back: an error stays here.
    function guard(fn) { return function (a, b) { try { fn(a, b); } catch (e) { /* Never affects the page. */ } }; }
    function later(fn, ms) { return setTimeout(guard(fn), ms); }
    function now() { return Date.now(); }
    function trunc(v, n) { var s = v == null ? '' : String(v); return s.length > n ? s.slice(0, n) : s; }
    function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
    function get(area, k) { return safe(function () { return w[area].getItem(k); }); }
    function set(area, k, v) { safe(function () { w[area].setItem(k, v); }); }
    function drop(area, k) { safe(function () { w[area].removeItem(k); }); }
    function readJson(area, k) { return safe(function () { return JSON.parse(get(area, k) || 'null'); }); }
    function writeJson(area, k, v) { set(area, k, JSON.stringify(v)); }
    function toPid(v) { var s = String(v == null ? '' : v).trim(); return PID_RE.test(s) ? s : null; }
    function uuid() {
      if (w.crypto && typeof w.crypto.randomUUID === 'function') return w.crypto.randomUUID().toLowerCase();
      var b = safe(function () { return w.crypto.getRandomValues(new Uint8Array(16)); }), s = '';
      for (var i = 0; i < 16; i++) {
        var r = b ? b[i] : Math.floor(Math.random() * 256);
        if (i === 6) r = (r & 0x0f) | 0x40;
        if (i === 8) r = (r & 0x3f) | 0x80;
        s += (r < 16 ? '0' : '') + r.toString(16) + (i === 3 || i === 5 || i === 7 || i === 9 ? '-' : '');
      }
      return s;
    }

    // ---------------------------------------------------------------- Salla
    function stored(key) { return safe(function () { return w.salla.storage.get(key); }); }
    // Salla's own current bag only. Old themes left other copies of the bag number behind; those are never used.
    function currentCartId() {
      var id = stored('cart.id');
      if (id == null || id === '') id = (stored('cart') || {}).id;
      id = id == null ? '' : String(id).trim();
      return /^[\w-]{1,40}$/.test(id) && !/^(0|null|undefined|false)$/.test(id) ? id : null;
    }
    function storedCartCount() {
      var n = stored('cart.summary.count');
      if (n == null) n = (stored('cart') || {}).count;
      return Number(n) || 0;
    }
    function isGuest() {
      return safe(function () {
        var c = w.salla.config;
        return typeof c.isGuest === 'function' ? !!c.isGuest() : c.get('user.type') !== 'user';
      }) !== false;
    }
    function customerId() {
      if (isGuest()) return null;
      var id = String(safe(function () { return w.salla.config.get('user.id'); }) || '').trim();
      return /^\d{1,15}$/.test(id) ? id : null;
    }
    // Reads without Salla's own error messages on the page.
    function quietly(run) {
      var a = w.salla.api;
      return a && typeof a.withoutNotifier === 'function'
        ? a.withoutNotifier(function () { return Promise.resolve(run()); }) : Promise.resolve(run());
    }

    // ---------------------------------------------------------------- where she is. Pages change without a reload, so the
    // address comes first: Salla's page name can still be the previous page's.
    function pagePath() { return String(w.location.pathname || '/').replace(/^\/(?:ar|en)(?=\/|$)/i, '') || '/'; }
    function pageName() {
      var p = pagePath();
      if (/^\/cart\/?$/i.test(p)) return 'cart';
      if (/\/p\d{5,}\/?$/.test(p)) return 'product.single';
      if (/^\/search(?:\/|$)/i.test(p)) return 'product.index.search';
      if (/\/c\d+\/?$/i.test(p)) return 'product.index';
      if (/\/tag-\d+\/?$|^\/tags\/\d+\/?$/i.test(p)) return 'product.index.tag';
      if (p === '/') return 'index';
      return trunc(safe(function () { return w.salla.config.get('page.slug'); }) || 'other', 64);
    }
    function categoryId() {
      var m = /\/(?:c|tag-|tags\/)(\d+)\/?$/i.exec(pagePath());
      return m ? m[1] : null;
    }

    // ---------------------------------------------------------------- sending
    function parseUa(ua) {
      var o = {os: null, osv: null, app: null, dev: null}, m;
      if ((m = /\b(iPhone|iPad|iPod)\b.*? OS (\d+[_.]\d+(?:[_.]\d+)?)/.exec(ua))) {
        o.os = 'iOS'; o.osv = m[2].replace(/_/g, '.'); o.dev = m[1];
      } else if ((m = /Android (\d+(?:\.\d+)*)/.exec(ua))) {
        o.os = 'Android'; o.osv = m[1];
        m = /Android [^;)]*;\s*([^;)]+?)(?:\sBuild|\))/.exec(ua);
        if (m) o.dev = trunc(m[1], 40);
      } else if (/Mac OS X/.test(ua)) o.os = 'macOS';
      else if (/Windows NT/.test(ua)) o.os = 'Windows';
      var apps = [['Snapchat', /Snapchat\//], ['TikTok', /musical_ly|TikTok|BytedanceWebview/i], ['Instagram', /Instagram /],
        ['Facebook', /FB(?:AN|AV)\//], ['WhatsApp', /WhatsApp\/|WAiOS\/|WA4A\//]];
      for (var i = 0; i < apps.length; i++) if (apps[i][1].test(ua)) { o.app = apps[i][0]; break; }
      return o;
    }
    var ua = trunc((w.navigator && w.navigator.userAgent) || '', 500);
    var uaInfo = parseUa(ua);
    function screenSize() {
      var out = {}, sw = w.screen && Number(w.screen.width), sh = w.screen && Number(w.screen.height);
      if (sw > 0) out.sw = Math.round(sw);
      if (sh > 0) out.sh = Math.round(sh);
      return out;
    }
    function cookieVid() {
      var m = /(?:^|; )dl_vid=([^;]+)/.exec(safe(function () { return d.cookie; }) || '');
      return m ? m[1] : null;
    }
    // dl-track.js makes these two; ours is only for a page where it never loaded.
    function visitId(key) {
      var v = get('localStorage', key) || (key === 'dl_vid' ? cookieVid() : null);
      if (!v || !UUID_RE.test(v)) { v = uuid(); set('localStorage', key, v); }
      return v.toLowerCase();
    }
    function nextSeq() {
      var n = (parseInt(get('localStorage', 'dl_seq') || '0', 10) || 0) + 1;
      set('localStorage', 'dl_seq', String(n));
      return n;
    }
    function post(url, body, leaving) {
      if (DRY_RUN) { api.sent.push({to: url, body: body}); if (api.sent.length > 100) api.sent.shift(); return; }
      var text = JSON.stringify(body);
      var beacon = function () { return safe(function () { return w.navigator.sendBeacon(url, text); }); };
      if ((leaving || d.visibilityState === 'hidden') && beacon()) return;
      if (typeof w.fetch !== 'function') { beacon(); return; }
      safe(function () {
        w.fetch(url, {method: 'POST', body: text, keepalive: true, mode: 'no-cors', credentials: 'omit',
          headers: {'Content-Type': 'text/plain;charset=UTF-8'}})['catch'](function () {});
      });
    }
    function make(type, extra) {
      var evt = {t: type, id: uuid(), ts: now(), path: trunc(w.location.pathname || '/', 300),
        page: {name: pageName(), app: 0}, ua: ua, uai: uaInfo, dev: screenSize()};
      var cid = customerId(), cart = currentCartId();
      if (cid) evt.cid = cid;
      if (cart) evt.cart_id = cart;
      for (var k in extra) if (has(extra, k) && extra[k] != null) evt[k] = extra[k];
      return evt;
    }
    function deliver(evt, leaving) {
      var vid = visitId('dl_vid'), sid = visitId('dl_sid');
      evt.seq = nextSeq();
      post(ENDPOINT, {v: VERSION, vid: vid, sid: sid, at: now(), ev: [evt]}, leaving);
      if (ENDPOINT_V4) post(ENDPOINT_V4, {v: VERSION, vid: vid, sid: sid, at: now(), ip4: [evt.id]}, leaving);
    }
    // A new browser's first message must be dl-track's page view, so ours wait for it (20 s at most).
    var bootAt = now(), waiting = [], waitTimer = null;
    function trackerReady() { return !!(w.__dlTrack && w.__dlTrack.version) || now() - bootAt > TRACKER_WAIT_MS; }
    function flushWaiting(leaving) {
      var list = waiting;
      waiting = [];
      for (var i = 0; i < list.length; i++) deliver(list[i], leaving);
    }
    function waitForTracker() {
      waitTimer = null;
      if (!waiting.length) return;
      if (trackerReady()) flushWaiting(false); else waitTimer = later(waitForTracker, 500);
    }
    function send(type, extra) {
      waiting.push(make(type, extra));
      if (trackerReady()) flushWaiting(false);
      else if (!waitTimer) waitTimer = later(waitForTracker, 500);
    }

    // ---------------------------------------------------------------- sizes
    function isSizeToken(v) {
      if (/^\d{2}$/.test(v || '')) { var n = parseInt(v, 10); return (n >= 50 && n <= 68) || (n >= 30 && n <= 48); }
      return LETTERS.indexOf(v) !== -1;
    }
    function cleanSize(label) {
      var text = String(label == null ? '' : label)
        .replace(/[\u0660-\u0669\u06F0-\u06F9]/g, function (c) { return String(c.charCodeAt(0) % 16); })
        .replace(/\s+/g, ' ').trim().replace(SOLD_OUT_RE, '').replace(/\s*\(\d+\)$/, '');
      if (/^[0-9]?[a-z]+$/i.test(text)) {
        var upper = text.toUpperCase();
        text = LETTER_ALIASES[upper] || (/^[A-Z]+$/.test(upper) ? upper : text);
      }
      var m = /^(\S+)\s+-\s+\S/.exec(text); // "M - 54"
      if (m) {
        var head = m[1].toUpperCase();
        head = LETTER_ALIASES[head] || head;
        if (isSizeToken(head)) text = head;
      }
      return text.slice(0, 24);
    }
    function readSizeMemory() {
      var raw = readJson('localStorage', SIZE_MEMORY_KEY);
      if (!raw || typeof raw !== 'object') return null;
      var out = {}, sig = [];
      for (var i = 0; i < SIZE_FAMILIES.length; i++) {
        var fam = SIZE_FAMILIES[i], entry = raw[fam];
        if (!entry || typeof entry !== 'object') continue;
        var label = cleanSize(entry.label), at = Number(entry.at);
        if (!isSizeToken(label) || !(at > 0) || !isFinite(at)) continue;
        out[fam] = {label: label, pid: toPid(entry.productId || entry.pid) || '', at: Math.round(at)};
        sig.push(fam + ':' + label + ':' + out[fam].at);
      }
      return sig.length ? {memory: out, sig: sig.join('|')} : null;
    }
    function syncSizeMemory(trigger) {
      var mem = readSizeMemory();
      if (!mem) return;
      var prev = readJson('localStorage', SIZE_SYNC_KEY), t = now();
      if (prev && prev.sig === mem.sig && t - prev.at < RESEND_MS) return;
      writeJson('localStorage', SIZE_SYNC_KEY, {sig: mem.sig, at: t});
      send('size_sync', {size_memory: mem.memory, data: {trigger: trigger}});
    }
    // Which of the picked options is the size: the storefront's own size field says so.
    function sizeOptionValue(selected) {
      if (!selected || typeof selected !== 'object') return null;
      var field = safe(function () { return d.querySelector('[data-pdp-opt="size"] input[name^="options["]'); });
      var m = field && /^options\[(\d+)\]$/.exec(field.name || field.getAttribute('name') || '');
      if (m) return toPid(selected[m[1]]);
      var keys = Object.keys(selected);
      return keys.length === 1 ? toPid(selected[keys[0]]) : null;
    }
    var pickTimer = null, lastPick = '';
    function onSizePick(ev) {
      var x = ev && ev.detail;
      var pid = x && toPid(x.productId), size = x && cleanSize(x.size || x.sizeLabel);
      if (!pid) return;
      if (pickTimer) clearTimeout(pickTimer);
      pickTimer = null;
      if (!size) { lastPick = ''; return; }
      pickTimer = later(function () {
        pickTimer = null;
        var optValId = sizeOptionValue(x.selectedOptions), sig = pid + '|' + size + '|' + (optValId || '');
        if (sig === lastPick) return;
        lastPick = sig;
        var mem = readSizeMemory(), data = {trigger: 'pdp_select', pdp_pid: pid, selected_size: size};
        if (optValId) data.selected_opt_val_id = optValId;
        send('size_sync', {pid: pid, data: data, size_memory: mem && mem.memory});
      }, 400);
    }

    // ---------------------------------------------------------------- bag
    function pickedValue(opt) {
      var list = Array.isArray(opt.details) ? opt.details : [], v = opt.value, i, x;
      for (i = 0; i < list.length; i++) {
        x = list[i];
        if (x && (x.is_selected === true || x.selected === true)) return {text: x.name || x.value, id: x.id || x.value_id};
      }
      for (i = 0; v != null && i < list.length; i++) {
        x = list[i];
        if (x && (String(x.id) === String(v) || String(x.name) === String(v))) return {text: x.name || x.value, id: x.id};
      }
      if (list.length) return null;
      if (v && typeof v === 'object') return {text: v.name || v.value, id: v.id};
      if (opt.value_name == null && v == null) return null;
      return {text: opt.value_name != null ? opt.value_name : v, id: opt.value_id || opt.detail_id || opt.option_value_id};
    }
    function readOptions(options) {
      var color = '', main = null, second = null, guess = null;
      for (var i = 0; Array.isArray(options) && i < options.length; i++) {
        var opt = options[i];
        if (!opt || typeof opt !== 'object') continue;
        var name = String(opt.name || opt.label || '').trim(), picked = pickedValue(opt);
        var text = picked && picked.text != null ? String(picked.text).trim() : '';
        if (!text) continue;
        var size = {size: cleanSize(text), id: toPid(picked.id)};
        if (SIZE_OPT_RE.test(name)) main = main || size;
        else if (COLOR_OPT_RE.test(name)) { if (!color && !PLACEHOLDER_COLOR_RE.test(text)) color = trunc(text, 40); }
        else if (SECONDARY_SIZE_RE.test(name)) second = second || size;
        else if (isSizeToken(size.size)) guess = guess || size;
      }
      return {size: main || second || guess, color: color};
    }
    function readLines(items) {
      var out = [];
      for (var i = 0; Array.isArray(items) && i < items.length && out.length < 30; i++) {
        var it = items[i], pid = it && toPid(it.product_id || (it.product && it.product.id));
        if (!pid) continue;
        var row = {pid: pid, qty: Math.max(1, Math.min(20, parseInt(it.quantity, 10) || 1))};
        var o = readOptions(it.options), vid = toPid(it.variant_id || it.product_variant_id || (it.variant && it.variant.id));
        if (it.id != null && /^[\w-]{1,32}$/.test(String(it.id))) row.item_id = String(it.id);
        if (vid) row.vid = vid;
        if (o.size && o.size.size) { row.size = o.size.size; if (o.size.id) row.opt_val_id = o.size.id; }
        if (o.color) row.color = o.color;
        out.push(row);
      }
      return out;
    }
    function sendCart(cartId, lines, trigger, leaving) {
      var parts = [], pieces = 0;
      for (var i = 0; i < lines.length; i++) {
        var l = lines[i];
        pieces += l.qty;
        parts.push([l.pid, l.vid || '', l.opt_val_id || '', l.size || '', l.color || '', l.qty].join(':'));
      }
      var sig = (cartId || 'none') + '|' + parts.sort().join(','), prev = readJson('localStorage', CART_SYNC_KEY), t = now();
      if (prev && prev.sig === sig && t - prev.at < RESEND_MS) return;
      writeJson('localStorage', CART_SYNC_KEY, {sig: sig, at: t, count: lines.length, pieces: pieces, cart: cartId});
      var extra = {cart_id: cartId, items: pieces, cart_items: lines,
        data: {trigger: trigger, empty: lines.length ? 0 : 1, lines: lines.length}};
      if (leaving) deliver(make('cart_sync', extra), true); else send('cart_sync', extra);
    }
    // The bag we last told the app about, while it still had pieces.
    function lastFilledCart() {
      var prev = readJson('localStorage', CART_SYNC_KEY);
      if (!prev || !(prev.count > 0)) return null;
      var id = prev.cart || String(prev.sig || '').split('|')[0];
      return id && id !== 'none' ? id : null;
    }
    // A plain read of her bag by its number. Not salla.cart.details(): the storefront's engine answers that call's
    // "not found" event by giving the shopper another bag.
    function fetchCart(id) {
      return quietly(function () { return w.salla.cart.api.request(['details', id], {params: {'with': ['options']}}); })
        .then(function (res) { return (res && res.data && res.data.cart) || (res && res.cart) || (res && res.data) || null; });
    }
    var cartTimer = null, cartTrigger = null, cartBusy = false, cartNext = null, resetTimer = null;
    // 'updated' comes in the middle of an add, when Salla does not have the piece's size yet: the add's own event is next.
    function scheduleCart(trigger) {
      if (cartTimer) {
        if (trigger === 'updated' && cartTrigger !== 'updated') return; // that read is still to come, and shows this too
        clearTimeout(cartTimer);
      }
      cartTrigger = trigger;
      cartTimer = later(function () { cartTimer = null; syncCart(trigger); }, trigger === 'updated' ? 1500 : 350);
    }
    function syncCart(trigger) {
      var id = currentCartId();
      if (!id) return;
      if (cartBusy) { cartNext = trigger; return; }
      cartBusy = true;
      var done = false;
      var finish = function (cart) {
        if (done) return;
        done = true;
        cartBusy = false;
        clearTimeout(giveUp);
        var next = cartNext;
        cartNext = null;
        if (next) scheduleCart(next); // she changed the bag meanwhile: this answer is old
        else if (cart && Array.isArray(cart.items) && currentCartId() === id) sendCart(id, readLines(cart.items), trigger);
      };
      var giveUp = later(function () { finish(null); }, 8000);
      // Refused or no answer: say nothing, the next change or page tries again. Unless she just removed her last piece:
      // Salla can delete an empty bag.
      var refused = function () {
        finish(trigger === 'item_deleted' && !storedCartCount() && lastFilledCart() === id ? {items: []} : null);
      };
      try { fetchCart(id).then(finish, refused)['catch'](function () {}); } catch (e) { finish(null); }
    }
    // Salla also drops the bag for a moment while it swaps a dead one or retries checkout, and the storefront puts it back.
    function onCartReset() {
      if (cartTimer) { clearTimeout(cartTimer); cartTimer = null; }
      cartNext = null;
      if (resetTimer) clearTimeout(resetTimer);
      resetTimer = later(function () { settleReset(false); }, RESET_WAIT_MS);
    }
    function settleReset(leaving) {
      resetTimer = null;
      if (currentCartId()) { if (!leaving) scheduleCart('reset'); return; }
      var gone = lastFilledCart();
      if (gone) sendCart(gone, [], 'reset', leaving);
    }
    function onCartChange(trigger) {
      return guard(function () {
        scheduleCart(trigger);
        if (trigger === 'item_added') later(function () { syncSizeMemory('cart_add'); }, 600);
      });
    }
    // A bag from before this page, or one the app has not heard about for a while.
    function checkStoredCart() {
      var count = storedCartCount(), prev = readJson('localStorage', CART_SYNC_KEY);
      if (!currentCartId() || !(count > 0)) return;
      var known = prev && (!prev.cart || prev.cart === currentCartId()) && (prev.pieces === count || prev.count === count) &&
        now() - prev.at < RESEND_MS;
      if (!known) scheduleCart('session_lazy');
    }

    // ---------------------------------------------------------------- hearts
    var recentHearts = {};
    function sendHeart(act, pid, guest) {
      var key = act + ':' + pid, t = now();
      if (t - (recentHearts[key] || 0) < 2000) return;
      recentHearts[key] = t;
      var data = {act: act, at: t, page: pageName(), pid: pid};
      if (guest) data.guest = 1;
      send('fav', {pid: pid, data: data});
    }
    function eventPid(a, b) {
      var list = [b, a];
      for (var i = 0; i < 2; i++) {
        var v = list[i];
        var pid = toPid(v && typeof v === 'object' ? v.product_id || v.productId || v.id || (v.data && (v.data.product_id || v.data.id)) : v);
        if (pid) return pid;
      }
      return null;
    }
    function onAccountHeart(act) {
      return guard(function (a, b) { var pid = eventPid(a, b); if (pid) sendHeart(act, pid); });
    }
    // Guest hearts never reach Salla: the storefront keeps them in this browser, so we compare that list after each tap.
    function readGuestHearts() {
      var list = readJson('localStorage', GUEST_HEARTS_KEY), out = {ids: {}, n: 0};
      for (var i = 0; Array.isArray(list) && i < list.length; i++) {
        var pid = list[i] && toPid(list[i].id);
        if (pid && !has(out.ids, pid)) { out.ids[pid] = Number(list[i].savedAt) || 0; out.n++; }
      }
      return out;
    }
    var guestHearts = readGuestHearts(), removedHearts = {};
    function checkGuestHearts() {
      var before = guestHearts, after = guestHearts = readGuestHearts(), t = now(), pid;
      if (!isGuest()) return; // signing in moves the list to her account; Salla reports those
      for (pid in after.ids) {
        if (!has(after.ids, pid) || has(before.ids, pid)) continue;
        // An older date is a list moved over from the old theme, unless she just took the removal back.
        if (t - after.ids[pid] < 60000 || removedHearts[pid]) sendHeart('saved', pid, true);
        delete removedHearts[pid];
      }
      for (pid in before.ids) {
        if (!has(before.ids, pid) || has(after.ids, pid)) continue;
        // Expired, or pushed out by a newer one: she did not remove it.
        if (t - before.ids[pid] > GUEST_HEART_TTL_MS || after.n >= GUEST_HEARTS_MAX) continue;
        removedHearts[pid] = 1;
        sendHeart('removed', pid, true);
      }
    }
    // The account's whole wishlist, once a day.
    var listBusy = false;
    function syncWishlist() {
      var cid = customerId(), prev = readJson('localStorage', FAV_LIST_KEY), t = now();
      var wl = safe(function () { return w.salla.wishlist.api; });
      if (listBusy || !cid || !wl || typeof wl.request !== 'function') return;
      if (prev && prev.cid === cid && t - prev.at < FAV_LIST_TTL_MS) return;
      listBusy = true;
      quietly(function () { return wl.request('products/favorites', undefined, 'get'); }).then(function (reply) {
        listBusy = false;
        if (customerId() !== cid) return;
        var body = reply && reply.data, list = body && body.data != null ? body.data : (body != null ? body : reply);
        if (!Array.isArray(list)) return;
        var ids = [], seen = {};
        for (var i = 0; i < list.length; i++) {
          var it = list[i], id = toPid(it && it.product && it.product.id != null ? it.product.id : it && (it.product_id || it.id));
          if (id && !seen[id]) { seen[id] = 1; ids.push(id); }
        }
        writeJson('localStorage', FAV_LIST_KEY, {cid: cid, at: now(), n: ids.length});
        if (!ids.length) return;
        var p = reply.pagination || (body && body.pagination) || reply.cursor;
        var more = !!(p && (p.next || (p.links && p.links.next) || (p.total && p.count && p.total > p.count)));
        var data = {act: 'list', at: t, page: pageName(), n: more ? -1 : ids.length}, k = 1; // -1: this is not all of it
        for (var j = 0; j < ids.length; j++) {
          var part = data['ids' + k];
          if (part && part.length + 1 + ids[j].length > 300) { if (++k > 5) break; part = ''; }
          data['ids' + k] = part ? part + ',' + ids[j] : ids[j];
        }
        send('fav', {data: data});
      })['catch'](function () { listBusy = false; });
    }

    // ---------------------------------------------------------------- search and filters
    function cleanQuery(raw) {
      var q = String(raw == null ? '' : raw).trim();
      var digits = q.replace(/[\u0660-\u0669\u06F0-\u06F9]/g, function (c) { return String(c.charCodeAt(0) % 16); }).replace(/[\s-]/g, '');
      // Never a phone number or an email typed into the search box.
      return q.length < 2 || /\d{9,}/.test(digits) || /\S@\S/.test(q) ? '' : trunc(q, 120);
    }
    function readIntent(detail) {
      var params = safe(function () { return new URLSearchParams(w.location.search || ''); });
      var param = function (k) { return (params && params.get(k)) || ''; };
      var picks = {}, list = detail && detail.filters && typeof detail.filters === 'object' ? detail.filters : null;
      // The search panel opens over any page: that page's own filters are not part of the search.
      var overlay = detail && detail.query && pageName() !== 'product.index.search';
      for (var i = 0; !overlay && i < FILTER_KEYS.length; i++) {
        var key = FILTER_KEYS[i], v = list ? list[key] : param(key);
        v = Array.isArray(v) ? v.join(',') : v == null ? '' : String(v).trim();
        if (v) picks[key] = trunc(v, 80);
      }
      var filters = Object.keys(picks).sort().map(function (k) { return k + '=' + picks[k]; }).join('&');
      var q = cleanQuery((detail && detail.query) || param('q') || param('keyword') || param('search'));
      if (!q && !filters) return null;
      // A search typed over a category page is not about that category.
      var cat = detail && detail.query ? null : toPid(detail && detail.collectionId) || categoryId();
      return {q: q, cat_id: cat || '', filters: trunc(filters, 300)};
    }
    var filterTimer = null;
    function scheduleIntent(detail) {
      if (filterTimer) clearTimeout(filterTimer);
      filterTimer = later(function () {
        filterTimer = null;
        var x = readIntent(detail);
        if (!x) return;
        var sig = [x.q, x.cat_id, x.filters].join('|'), prev = readJson('sessionStorage', FILTER_SYNC_KEY), t = now();
        if (prev && prev.sig === sig && t - prev.at < FILTER_RESEND_MS) return;
        writeJson('sessionStorage', FILTER_SYNC_KEY, {sig: sig, at: t});
        var data = {page: pageName(), at: t};
        if (x.q) data.q = x.q;
        if (x.cat_id) data.cat_id = x.cat_id;
        if (x.filters) data.filters = x.filters;
        send('filter_intent', {data: data});
      }, 800);
    }

    // ---------------------------------------------------------------- start
    var bound = null;
    function bindSalla() {
      var ev = w.salla && w.salla.event;
      if (!ev || typeof ev.on !== 'function' || ev === bound) return !!bound;
      bound = ev;
      ev.on('cart::item.added', onCartChange('item_added'));
      ev.on('cart::item.updated', onCartChange('item_updated'));
      ev.on('cart::item.deleted', onCartChange('item_deleted'));
      ev.on('cart::updated', onCartChange('updated'));
      ev.on('cart::success.reset', guard(onCartReset));
      ev.on('wishlist::added', onAccountHeart('saved'));
      ev.on('wishlist::removed', onAccountHeart('removed'));
      ev.on('auth::logged.in', guard(function () { later(syncWishlist, 2500); later(checkStoredCart, 2500); }));
      if (pageName() === 'cart') scheduleCart('cart_page'); else later(checkStoredCart, 1200);
      later(syncWishlist, 2500);
      return true;
    }
    var page = null;
    function onPage() {
      var key = pagePath();
      if (key === page) return;
      var first = page === null;
      page = key;
      lastPick = '';
      scheduleIntent(null);
      if (first) return;
      checkGuestHearts();
      if (key.replace(/\/$/, '') === '/cart') scheduleCart('cart_page'); else checkStoredCart();
    }

    d.addEventListener('darlena:size-pick', guard(onSizePick));
    d.addEventListener('darlena:options-updated', guard(onSizePick));
    d.addEventListener('darlena:filters-changed', guard(function (ev) { scheduleIntent((ev && ev.detail) || null); }));
    d.addEventListener('click', guard(function () { later(checkGuestHearts, 400); }), true);
    w.addEventListener('storage', guard(function (ev) {
      // Another tab saved or removed it, and reported it.
      if (!ev || ev.key === GUEST_HEARTS_KEY || ev.key === null) guestHearts = readGuestHearts();
    }));
    w.addEventListener('pagehide', guard(function () {
      if (resetTimer) { clearTimeout(resetTimer); settleReset(true); }
      if (!waiting.length) return;
      if (get('localStorage', 'dl_vid') || cookieVid()) { flushWaiting(true); return; }
      // A brand-new browser dl-track has not seen yet: send it all again on the next page instead.
      waiting = [];
      drop('localStorage', CART_SYNC_KEY);
      drop('localStorage', SIZE_SYNC_KEY);
      drop('localStorage', FAV_LIST_KEY);
      drop('sessionStorage', FILTER_SYNC_KEY);
    }));

    onPage();
    syncSizeMemory('boot');
    bindSalla();
    // The storefront changes page without a reload, and Salla can start after us: look once a second.
    setInterval(guard(function () { onPage(); bindSalla(); }), 1000);
  } catch (e) { /* Never affects the page. */ }
})();
