/*
 * checkout-link v1.0.0: keeps the shopper's own checkout link with our visit log (dl-track.js), so the "finish your order"
 * and cart reminders can bring her back to the same checkout on any phone (darlenaapp functions/lib/checkoutReminder.js).
 * The same two blocks as in Salla's custom JS on the old theme; each has its own flag, so they never run twice.
 */

/* Checkout link (darlena.com, Salla custom JS): when Salla opens her checkout it hands the page her link. We save it with
 * our visit log (darlena-track), so the "finish your order" message can bring her back to the same checkout on any phone
 * (functions/lib/checkoutReminder.js). It only listens: it never delays, changes or blocks checkout.
 * Add it at the end of the JS box in Salla after `collectTouch` is deployed with the `checkout_link` type. */
(function () {
  'use strict';
  try {
    if (window.__darlenaCheckoutLink) return;
    window.__darlenaCheckoutLink = 1;
    var hook = function () {
      try {
        var s = window.salla;
        var cart = s && s.event && s.event.cart;
        if (!cart || typeof cart.onSubmitted !== 'function') return false;
        cart.onSubmitted(function (res) {
          try {
            var step = res && res.data && res.data.next_step;
            var log = window.__dlTrack;
            if (!log || !step || step.to !== 'checkout' || !/^https:\/\/darlena\.com\/([a-z]{2}\/)?checkout/.test(step.url || '')) return;
            var saved = s.storage.get('cart.id') || (s.storage.get('cart') || {}).id;
            if (!/^[\w-]{1,40}$/.test(String(saved || ''))) return;
            log.track('checkout_link', { cart_id: String(saved), link: step.url.split('?')[0] });
            log.flush(); // the page is about to leave for checkout
          } catch (e) { /* Never affects checkout. */ }
        });
        return true;
      } catch (e) { return true; }
    };
    if (hook()) return;
    var tries = 0;
    var timer = setInterval(function () { if (hook() || ++tries > 60) clearInterval(timer); }, 500);
  } catch (e) { /* Never affects the page. */ }
})();

/* Cart link (darlena.com, Salla custom JS): when a signed-in shopper adds a piece, we ask Salla once for her checkout link
 * and save it with our visit log, so the cart reminder can bring her back to checkout with her pieces ready
 * (functions/lib/checkoutReminder.js, kind 'cart'). Salla gives this link only to her own browser; for shoppers who are not
 * signed in our server asks by itself. A plain read: it does not use Salla's own cart call, which empties the cart when it
 * is refused, and it never delays, changes or blocks anything on the page.
 * Goes at the end of the JS box in Salla, after the checkout link block. */
(function () {
  'use strict';
  try {
    if (window.__darlenaCartLink) return;
    window.__darlenaCartLink = 1;
    var asked = {};
    var ask = function () {
      try {
        var s = window.salla;
        if (!window.__dlTrack || !s.config.isUser()) return;
        var id = String(s.storage.get('cart.id') || (s.storage.get('cart') || {}).id || '');
        if (!/^[\w-]{1,40}$/.test(id) || asked[id]) return;
        asked[id] = 1;
        var from = s.api.axios.defaults;
        var headers = {};
        Object.keys(from.headers.common || {}).forEach(function (k) {
          var v = from.headers.common[k];
          if (typeof v === 'string' || typeof v === 'number') headers[k] = String(v);
        });
        fetch(String(from.baseURL).replace(/\/?$/, '/') + 'cart/' + id + '/status', { headers: headers, credentials: 'omit' })
          .then(function (r) { return r.ok ? r.json() : null; })
          .then(function (res) {
            var step = res && res.data && res.data.next_step;
            if (!step || step.to !== 'checkout' || !/^https:\/\/darlena\.com\/([a-z]{2}\/)?checkout/.test(step.url || '')) return;
            window.__dlTrack.track('checkout_link', { cart_id: id, link: step.url.split('?')[0] });
            window.__dlTrack.flush();
          })
          .catch(function () { /* No link: nothing changes for her. */ });
      } catch (e) { /* Never affects the page. */ }
    };
    var hook = function () {
      try {
        var cart = window.salla && window.salla.cart && window.salla.cart.event;
        if (!cart || typeof cart.onItemAdded !== 'function') return false;
        cart.onItemAdded(function () { setTimeout(ask, 1000); }); // after Salla has finished adding the piece
        return true;
      } catch (e) { return true; }
    };
    if (hook()) return;
    var tries = 0;
    var timer = setInterval(function () { if (hook() || ++tries > 60) clearInterval(timer); }, 500);
  } catch (e) { /* Never affects the page. */ }
})();