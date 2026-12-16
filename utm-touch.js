/* Test mode.

   A visit carrying ?test=1 is a test of ours, not a real lead. The flag
   rides to the form in sessionStorage, so it survives the walk from a
   landing page to the page with the form in the same tab, and dies with
   the tab.

   Deliberately not localStorage. A test flag that outlived the tab would
   sit in the browser and quietly keep every later real submission from
   that browser out of the data, which is a trap worth avoiding. */
(function () {
  var KEY = 'nc_test';
  var on = false;
  function fromUrl() {
    try { return new URLSearchParams(location.search).get('test') === '1'; }
    catch (e) { return false; }
  }
  try {
    if (fromUrl()) sessionStorage.setItem(KEY, '1');
    on = sessionStorage.getItem(KEY) === '1';
  } catch (e) {
    // Storage blocked. This page's own query string still works, so a
    // single-page test is not lost.
    on = fromUrl();
  }
  if (!on) return;
  var el = document.getElementById('nc_test');
  if (el) el.value = '1';
})();

/* Click id.

   Meta's own tag writes an _fbc cookie from the fbclid in the URL, and the
   server copy of a Lead reads that cookie. When the Pixel is blocked the
   cookie is never written, so the lead reaches Meta with no click id at
   all, and those are precisely the leads the server copy exists to rescue.

   This keeps the fbclid itself, with the moment it arrived, and the server
   builds the cookie's format from it only when the real cookie is missing.
   Ninety days matches how long Meta treats a click as attributable. */
(function () {
  var KEY = 'nc_fbclid';
  var MAX_AGE = 90 * 24 * 60 * 60 * 1000;
  var SAFE = /^[A-Za-z0-9_-]{1,255}$/;

  var store = null;
  try { store = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) {}

  try {
    // Case matters to Meta, so this is kept exactly as it arrived.
    var id = new URLSearchParams(location.search).get('fbclid') || '';
    if (SAFE.test(id)) {
      store = { id: id, t: Date.now() };
      try { localStorage.setItem(KEY, JSON.stringify(store)); } catch (e) {}
    }
  } catch (e) {}

  if (!store || !SAFE.test(store.id || '') || typeof store.t !== 'number') return;
  if (Date.now() - store.t > MAX_AGE) return;

  function set(id, value) {
    var el = document.getElementById(id);
    if (el) el.value = value;
  }
  set('fbclid_value', store.id);
  set('fbclid_time', String(store.t));
})();

/* Touch history for the lead form.

   The first-touch block on each page is separate and unchanged: it still
   credits the first ad this browser ever clicked, in the same fields. This
   file adds the rest of the trail, so a lead shows every ad the person came
   through and not only the first.

   A touch is recorded on any page load carrying utm_content. A reload is not
   a new touch: an identical touch inside half an hour is ignored. Ten touches
   are kept, and the running total is counted separately so a longer trail
   still reports its real length instead of silently reading as ten.

   SHAPE
     { n: <touches ever>, list: [ { c:utm_content, s:utm_source,
       g:utm_campaign, m:utm_medium, e:utm_term, p:pathname, t:ms } ] }

   m and e were added later, so a touch stored before that has neither.
   Every reader treats a missing key as empty rather than as a reason to
   throw the trail away, which is why nothing here clears old entries.

   What counts as the same touch is still content, source, campaign and
   path. Medium and term are carried, not compared: a reload that differs
   only in medium is still a reload, and counting it as a fresh click would
   inflate the visit count for nothing.

   These values come from the query string, so they are never written as HTML.
   They only ever land in input.value. Every storage read and write is
   wrapped: a browser with storage blocked loses the trail, never the form. */
(function () {
  var KEY = 'nc_touches';
  var MAX = 10;                      // touches kept
  var QUIET_MS = 30 * 60 * 1000;     // a repeat inside this window is a reload
  var CAP = 200;                     // per value, same as the first-touch block
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
                'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  function load() {
    var blank = { n: 0, list: [] };
    try {
      var raw = localStorage.getItem(KEY);
      if (!raw) return blank;
      var o = JSON.parse(raw);
      if (!o || Object.prototype.toString.call(o.list) !== '[object Array]') return blank;
      return {
        n: typeof o.n === 'number' && o.n >= o.list.length ? o.n : o.list.length,
        list: o.list
      };
    } catch (e) { return blank; }
  }

  function save(o) {
    try { localStorage.setItem(KEY, JSON.stringify(o)); } catch (e) {}
  }

  // Same ad, same campaign, same page. Only then is it a reload rather than
  // a fresh click.
  function same(a, b) {
    return !!a && !!b && a.c === b.c && a.s === b.s && a.g === b.g && a.p === b.p;
  }

  function stamp(ms) {
    var d = new Date(ms);
    return isNaN(d.getTime()) ? '' : MONTHS[d.getMonth()] + ' ' + d.getDate();
  }

  var store = load();
  var q = new URLSearchParams(location.search);
  var content = (q.get('utm_content') || '').slice(0, CAP);

  if (content) {
    var now = Date.now();
    var touch = {
      c: content,
      s: (q.get('utm_source') || '').slice(0, CAP),
      g: (q.get('utm_campaign') || '').slice(0, CAP),
      m: (q.get('utm_medium') || '').slice(0, CAP),
      e: (q.get('utm_term') || '').slice(0, CAP),
      p: location.pathname.slice(0, CAP),
      t: now
    };
    var last = store.list[store.list.length - 1];
    if (!(same(touch, last) && (now - last.t) < QUIET_MS)) {
      store.list.push(touch);
      if (store.list.length > MAX) store.list = store.list.slice(-MAX);
      store.n += 1;
      save(store);
    }
  }

  if (!store.list.length) return;

  function set(id, value) {
    var el = document.getElementById(id);
    if (el) el.value = value;
  }

  var lines = store.list.map(function (x) {
    var when = stamp(x.t);
    return x.c + ' (' + x.p + (when ? ', ' + when : '') + ')';
  });
  // A trail longer than the ten kept says so, rather than reading as complete.
  if (store.n > store.list.length) {
    lines.unshift('(' + (store.n - store.list.length) + ' earlier, not kept)');
  }

  set('last_ad', store.list[store.list.length - 1].c);
  set('ad_visits', String(store.n));
  set('ad_path', lines.join('\n'));
})();
