/* ============================================================
   THE GUIDE LINK ON AN AD LANDING PAGE

   One file for all three landing pages, so the address it builds and
   the event it sends are decided in one place rather than three.

   The page supplies the markup and nothing else:

     <a class="g-entry" id="guideEntry"
        href="/before-the-first-date/guide/"
        data-guide-entry="start">...</a>

   data-guide-entry names the page in the event. The href is a plain
   working link, so a reader whose JavaScript never runs still reaches
   the guide; this only adds the campaign parameters to it.

   WHERE THE PARAMETERS COME FROM
   The URL first, because that is this visit. Whatever the URL does not
   carry is taken from nc_touches in localStorage, written by
   utm-touch.js, which is the ad that brought them here on an earlier
   visit. Without that fallback, a reader who arrives from an ad, leaves
   and comes back directly would reach the guide looking like organic
   traffic.

   TEST VISITS
   A visit carrying ?test=1 reports nothing, the same as everywhere
   else. The URL is read as well as the sessionStorage flag, because
   utm-touch.js is deferred and has not necessarily run yet.
   ============================================================ */

(function () {
  // Two entry points now: the button under the call button in the hero, and
  // the second button in the sticky bar. Both go to the same place and send
  // the same event; data-guide-placement is what separates them in reporting,
  // so "did the sticky bar earn its second button" is answerable.
  var links = document.querySelectorAll('[data-guide-entry]');
  if (!links.length) return;

  var PAGE = links[0].getAttribute('data-guide-entry') || 'unknown';
  var KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'];
  var sent = false;

  function isTest() {
    try {
      if (new URLSearchParams(location.search).get('test') === '1') return true;
    } catch (e) {}
    try { return sessionStorage.getItem('nc_test') === '1'; }
    catch (e) { return false; }
  }

  // The last ad that brought them here, whenever it was.
  function storedTouch() {
    try {
      var o = JSON.parse(localStorage.getItem('nc_touches') || 'null');
      if (!o || !o.list || !o.list.length) return {};
      var last = o.list[o.list.length - 1] || {};
      // m and e are newer than the rest of the shape, so a touch stored
      // before they existed simply reads as empty for those two.
      return {
        utm_source: last.s || '',
        utm_medium: last.m || '',
        utm_campaign: last.g || '',
        utm_term: last.e || '',
        utm_content: last.c || '',
        ad_visits: typeof o.n === 'number' ? o.n : o.list.length
      };
    } catch (e) { return {}; }
  }

  function campaign() {
    var out = {};
    var here = {};
    try { here = new URLSearchParams(location.search); } catch (e) { here = null; }

    for (var i = 0; i < KEYS.length; i++) {
      var k = KEYS[i];
      var v = here ? (here.get(k) || '') : '';
      if (v) out[k] = v;
    }
    var stored = storedTouch();
    for (var j = 0; j < KEYS.length; j++) {
      var key = KEYS[j];
      if (!out[key] && stored[key]) out[key] = stored[key];
    }
    return out;
  }

  // Built once, on load, so the address is already right when they click
  // and nothing has to happen in the moment of leaving.
  function dressLink(link) {
    var params = campaign();
    var query = [];
    for (var k in params) {
      if (!Object.prototype.hasOwnProperty.call(params, k)) continue;
      if (!params[k]) continue;
      query.push(encodeURIComponent(k) + '=' + encodeURIComponent(params[k]));
    }
    // Where they came from, so the guide's own rows can be read back to
    // the landing page rather than guessed at.
    query.push('from=' + encodeURIComponent(PAGE));
    if (isTest()) query.push('test=1');

    var base = link.getAttribute('href').split('?')[0];
    link.setAttribute('href', base + '?' + query.join('&'));
  }

  // One event per visit, not one per button. Someone who taps the hero
  // button and then the sticky one has not had two ideas, and counting it
  // twice would make the second button look like it created demand it only
  // carried. The placement recorded is the one they actually used.
  function report(placement) {
    if (sent) return;
    sent = true;
    if (isTest()) return;

    var params = campaign();
    params.page = PAGE;
    params.placement = placement;
    params.content_name = 'five_shifts_guide';
    try { if (window.fbq) fbq('trackCustom', 'GuideEntryClick', params); } catch (e) {}
    try { if (window.clarity) clarity('event', 'guide_entry_' + PAGE); } catch (e) {}
    try { if (window.clarity) clarity('event', 'guide_entry_from_' + placement); } catch (e) {}
  }

  Array.prototype.forEach.call(links, function (link) {
    var placement = link.getAttribute('data-guide-placement') || 'hero';
    dressLink(link);
    link.addEventListener('click', function () { report(placement); });
  });
})();
