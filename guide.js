/* ============================================================
   THE WEB GUIDE: one file, all nine pages.

   Every page under /before-the-first-date/guide/ loads this and
   nothing else. Behaviour lives here so a later fix is made once
   rather than nine times; the words live in each page's own HTML
   so they can be edited where they are read.

   What a page has to declare, on <body>:
     data-guide-step="4"         which of the nine it is
     data-guide-slug="4-beauty"  its folder name

   A tap question is markup, not configuration:
     <div class="g-ask" data-q="q4">
       <p class="g-ask-q">Do you walk in with a checklist?</p>
       <button type="button" data-a="0">Yes, a long one</button>
       ...
     </div>
   The label shown here is the reader's copy. The text that lands
   in the sheet comes from the Worker's own table, keyed by data-q
   and the answer index, so a tampered page cannot write whatever
   it likes into the sheet.

   TEST VISITS
   A visit carrying ?test=1 sets nc_test in sessionStorage and
   reports nothing at all to Meta or Clarity. It still writes the
   sheet row, marked as a test, which is how /go/ behaves and how
   Casey asked for it: the row is useful, the ad numbers are not.
   The URL is read as well as the flag because utm-touch.js is
   deferred and has not necessarily run yet.

   ATTRIBUTION
   nc_touches in localStorage, written by utm-touch.js. Shape:
     { n: <touches ever>, list: [ { c:utm_content, s:utm_source,
       g:utm_campaign, p:pathname, t:ms } ] }
   Read, never written, from here.
   ============================================================ */

(function () {
  var body = document.body;
  var STEP = parseInt(body.getAttribute('data-guide-step'), 10) || 0;
  var SLUG = body.getAttribute('data-guide-slug') || '';
  var TOTAL = 9;
  var sent = {};

  function isTest() {
    try {
      if (new URLSearchParams(location.search).get('test') === '1') return true;
    } catch (e) {}
    try { return sessionStorage.getItem('nc_test') === '1'; }
    catch (e) { return false; }
  }

  function uuid(prefix) {
    try {
      if (window.crypto && crypto.randomUUID) return prefix + crypto.randomUUID();
    } catch (e) {}
    return prefix + Date.now().toString(36) + '-' +
           Math.random().toString(36).slice(2, 10);
  }

  // One id for this reader's trip through the guide, so their answers can be
  // read together in the sheet. Per tab, gone when the tab closes. Not an
  // identifier of a person and nothing is stored against it but their taps.
  function sid() {
    try {
      var v = sessionStorage.getItem('nc_guide_sid');
      if (v) return v;
      v = uuid('gd-');
      sessionStorage.setItem('nc_guide_sid', v);
      return v;
    } catch (e) { return uuid('gd-'); }
  }

  // The request id, for a reader who came through the form. It arrives once
  // on the URL, from the redirect after the form or from a link in the
  // reminder email, and is kept for the rest of the tab so the other eight
  // pages do not need it in their address bar.
  //
  // Same shape the Worker accepts, checked here too: a junk value in the URL
  // should never be stored and sent back on every page.
  var RID_OK = /^[A-Za-z0-9_-]{1,64}$/;

  function rid() {
    var fromUrl = '';
    try { fromUrl = new URLSearchParams(location.search).get('r') || ''; }
    catch (e) {}
    if (fromUrl && RID_OK.test(fromUrl)) {
      try { sessionStorage.setItem('nc_guide_rid', fromUrl); } catch (e) {}
      return fromUrl;
    }
    try {
      var kept = sessionStorage.getItem('nc_guide_rid') || '';
      return RID_OK.test(kept) ? kept : '';
    } catch (e) { return ''; }
  }

  function touch() {
    try {
      var o = JSON.parse(localStorage.getItem('nc_touches') || 'null');
      if (!o || !o.list || !o.list.length) return {};
      var last = o.list[o.list.length - 1] || {};
      return {
        utm_source: last.s || '', utm_medium: last.m || '',
        utm_campaign: last.g || '', utm_term: last.e || '',
        utm_content: last.c || '',
        last_ad: last.c || '',
        ad_visits: typeof o.n === 'number' ? o.n : o.list.length
      };
    } catch (e) { return {}; }
  }

  // Meta name, Clarity name, extra parameters. Once per name per page load.
  function report(metaName, clarityName, extra) {
    if (sent[clarityName]) return;
    sent[clarityName] = true;
    if (isTest()) return;

    var params = touch();
    params.content_name = 'five_shifts_guide';
    params.guide_page = SLUG;
    params.guide_step = STEP;
    if (extra) {
      for (var k in extra) {
        if (Object.prototype.hasOwnProperty.call(extra, k)) params[k] = extra[k];
      }
    }
    try { if (window.fbq) fbq('trackCustom', metaName, params); } catch (e) {}
    try { if (window.clarity) clarity('event', clarityName); } catch (e) {}
  }

  // The reader is never shown a failure here. A tap that did not reach the
  // sheet is our problem, not theirs, and an error under a question they
  // already answered helps nobody. It does go to the console, with what the
  // Worker said, because a tap that silently goes nowhere is exactly the
  // kind of thing that stays hidden for a week otherwise.
  function post(payload) {
    try {
      fetch('/api/guide', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        keepalive: true
      })
        .then(function (res) {
          if (res.ok) return;
          return res.text().catch(function () { return ''; }).then(function (body) {
            console.error('[guide] ' + payload.kind + ' refused: ' +
                          res.status + ' ' + String(body).slice(0, 200));
          });
        })
        .catch(function (err) {
          console.error('[guide] ' + payload.kind + ' could not be sent: ' +
                        (err && err.message ? err.message : err));
        });
    } catch (e) {
      console.error('[guide] ' + payload.kind + ' threw before sending: ' +
                    (e && e.message ? e.message : e));
    }
  }

  // ---- arrival ----------------------------------------------------------
  report('GuideStep', 'guide_step_' + STEP);
  if (STEP === TOTAL) report('GuideComplete', 'guide_complete');

  // Tells the Worker where they got to. The last page is also what sends
  // the guide, so this one post is the whole delivery trigger: it goes on
  // every page, test visit included, because a test has to be able to walk
  // the same path. The Worker decides what a test may set off, not this.
  //
  // A reader with no request id is someone who opened a guide page without
  // ever filling in the form. The Worker answers tracked:false and records
  // nothing, which is the right outcome rather than an error.
  post({ kind: 'step', rid: rid(), page: SLUG, _test: isTest() ? '1' : '' });

  // ---- tap questions -----------------------------------------------------
  // The answer goes to the sheet whether or not Meta hears about it, because
  // a test visit still tells us the question works.
  function postAnswer(qid, index) {
    var payload = {
      kind: 'answer',
      rid: rid(),
      sid: sid(),
      q: qid,
      a: String(index),
      page: SLUG,
      _test: isTest() ? '1' : ''
    };
    var t = touch();
    payload.utm_content = t.utm_content || '';
    post(payload);
  }

  var asks = document.querySelectorAll('.g-ask');
  for (var i = 0; i < asks.length; i++) {
    (function (ask) {
      var qid = ask.getAttribute('data-q') || '';
      var btns = ask.querySelectorAll('button[data-a]');
      var answered = false;

      function pick(btn) {
        if (answered) return;
        answered = true;
        ask.setAttribute('data-answered', '1');
        for (var j = 0; j < btns.length; j++) {
          btns[j].disabled = true;
          btns[j].setAttribute('aria-pressed', btns[j] === btn ? 'true' : 'false');
        }
        btn.className += ' is-picked';

        var note = ask.querySelector('.g-ask-thanks');
        if (note) note.hidden = false;

        report('GuideAnswer', 'guide_answer_' + qid, { question_id: qid });
        postAnswer(qid, btn.getAttribute('data-a'));
      }

      for (var k = 0; k < btns.length; k++) {
        (function (btn) {
          btn.addEventListener('click', function () { pick(btn); });
        })(btns[k]);
      }
    })(asks[i]);
  }

  // ---- the things they can click out to -----------------------------------
  // Reported on the way out, once each. The booking link is the one that
  // matters; the PDF is worth knowing about because it ends the session.
  var outs = document.querySelectorAll('[data-guide-click]');
  for (var m = 0; m < outs.length; m++) {
    (function (el) {
      el.addEventListener('click', function () {
        var what = el.getAttribute('data-guide-click');
        if (what === 'cta') report('CTAClick', 'guide_cta_click', { cta: 'book_call' });
        else if (what === 'pdf') report('GuidePdf', 'guide_pdf_click');
      });
    })(outs[m]);
  }
})();
