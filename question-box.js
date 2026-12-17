/* question-box.js
   ---------------------------------------------------------------------------
   The hesitation box on /before-the-first-date/start/ and
   /before-the-first-date/attunement/.

   WHAT IT IS FOR
   The ads bring people who do not book and do not take the guide, and nothing
   on the page asks them why. A chip tap costs one second and is a complete
   submission on its own; the text box, the name and the email are all
   optional and exist only for the people who want an answer back.

   WHAT IT SENDS
   One POST to /api/question. The Worker writes the row, decides whether an
   email is warranted, and sends the server half of the Meta pair. The browser
   fires QuestionAsked itself on the same event id so Meta merges the two
   instead of counting them twice.

   TEST VISITS
   A ?test=1 visit writes its row marked Test and sends nothing to Meta and no
   email at all. There is no way to tag a browser Pixel event as a test, so
   not firing is the only way to keep it out of the numbers.

   TURNSTILE
   These pages already carry a Turnstile widget for the booking form, so this
   is the second one on the page. Every read and reset here is scoped to this
   form's own container; reaching for the first match on the page would take
   the booking form's token and spend it.
   --------------------------------------------------------------------------- */
(function () {
  'use strict';

  var box = document.querySelector('[data-question-box]');
  if (!box) return;

  var PAGE = box.getAttribute('data-question-box') || 'unknown';
  var KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'];
  var SORRY = 'That did not go through. Please try again in a moment.';

  function isTest() {
    try {
      if (new URLSearchParams(location.search).get('test') === '1') return true;
    } catch (e) {}
    try { return sessionStorage.getItem('nc_test') === '1'; }
    catch (e) { return false; }
  }

  function newId(prefix) {
    try {
      if (window.crypto && crypto.randomUUID) return prefix + crypto.randomUUID();
    } catch (e) {}
    return prefix + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  function storedTouch() {
    try {
      var o = JSON.parse(localStorage.getItem('nc_touches') || 'null');
      if (!o || !o.list || !o.list.length) return {};
      var last = o.list[o.list.length - 1] || {};
      return {
        utm_source: last.s || '', utm_medium: last.m || '',
        utm_campaign: last.g || '', utm_term: last.e || '',
        utm_content: last.c || ''
      };
    } catch (e) { return {}; }
  }

  // This visit's URL first, the stored touch for anything it does not carry.
  // Same rule as the guide request page and the video tracker, so a visitor's
  // rows agree with each other rather than disagreeing by which file wrote them.
  function campaign() {
    var out = storedTouch();
    var here = null;
    try { here = new URLSearchParams(location.search); } catch (e) {}
    if (here) {
      for (var i = 0; i < KEYS.length; i++) {
        var v = (here.get(KEYS[i]) || '').slice(0, 200);
        if (v) out[KEYS[i]] = v;
      }
    }
    return out;
  }

  function fromPage() {
    try {
      var v = new URLSearchParams(location.search).get('from') || '';
      return /^[A-Za-z0-9_-]{1,40}$/.test(v) ? v : '';
    } catch (e) { return ''; }
  }

  // The video tracker's id for this visit, so a question and the watch that
  // led to it are the same row of the story. It publishes it on window; if
  // this file runs on a page without the tracker, or before it has started,
  // the question gets an id of its own rather than none.
  function visitId() {
    var v = window.NC_VISIT_ID;
    return (typeof v === 'string' && v) ? v : OWN_ID;
  }

  var OWN_ID = newId('q-');
  var TEST = isTest();

  var form    = box.querySelector('form');
  var chipRow = box.querySelector('.qb-chips');
  var chips   = Array.prototype.slice.call(box.querySelectorAll('.qb-chip'));
  var text    = box.querySelector('[name="qtext"]');
  var name    = box.querySelector('[name="qname"]');
  var email   = box.querySelector('[name="qemail"]');
  var honey   = box.querySelector('[name="_honey"]');
  var check   = box.querySelector('.qb-check');
  var send    = box.querySelector('.qb-send');
  var err     = box.querySelector('.qb-err');

  if (!form || !send) return;

  var chosen = '';
  var engaged = false;
  var sent = false;
  var gaveEmail = false;

  // -------------------------------------------------------------------------
  // Turnstile, scoped to this form
  // -------------------------------------------------------------------------

  function widget() {
    return box.querySelector('.cf-turnstile');
  }

  function token() {
    var w = widget();
    if (!w) return '';
    try {
      var input = w.querySelector('[name="cf-turnstile-response"]');
      return (input && input.value) || '';
    } catch (e) { return ''; }
  }

  // A token is good for five minutes and for one use. Someone who opens the
  // page, taps a chip, gets distracted and comes back is the ordinary case,
  // not an edge case, and a generic message would leave them pressing a
  // button that can never work: the spent token is still in the form, so
  // every retry fails the same way. Any refusal spends the token, not only an
  // expiry, so the reset happens for all of them and only the wording differs.
  function resetChallenge() {
    try {
      if (window.turnstile) window.turnstile.reset(widget());
    } catch (e) {}
  }

  function fail(msg) {
    if (err) {
      err.textContent = msg;
      err.hidden = false;
    }
    send.disabled = false;
    send.textContent = 'Send';
  }

  function refuse(out) {
    var error = (out && out.error) || '';
    if (error !== 'turnstile_failed') return fail(SORRY);

    resetChallenge();
    var why = (out && out.why) || '';
    if (why.indexOf('timeout-or-duplicate') !== -1) {
      return fail('That took a little long. Please check the box again and resend.');
    }
    return fail('Please check the box again, then resend.');
  }

  // -------------------------------------------------------------------------
  // Engagement
  // -------------------------------------------------------------------------

  // The checkbox is shown from the start, like the booking form's and the
  // guide request page's. It was briefly built to appear only once they had
  // tapped a chip, to keep a one-tap question from reading as a form, but a
  // Turnstile widget rendered inside display:none can fail to issue a token,
  // and that failure is silent and blocks every submission. Visible and
  // working beats clever and untrustworthy.
  function engage() {
    if (engaged) return;
    engaged = true;
    if (check) check.hidden = false;
  }

  chips.forEach(function (chip) {
    chip.addEventListener('click', function () {
      var value = chip.getAttribute('data-chip') || chip.textContent.trim();
      var already = chip.getAttribute('aria-pressed') === 'true';

      chips.forEach(function (c) { c.setAttribute('aria-pressed', 'false'); });

      if (already) {
        chosen = '';
      } else {
        chip.setAttribute('aria-pressed', 'true');
        chosen = value;
      }

      engage();
      if (err) err.hidden = true;

      if (!TEST && chosen) {
        try { if (window.clarity) clarity('event', 'question_chip'); } catch (e) {}
      }
    });
  });

  ['focus', 'input'].forEach(function (ev) {
    if (text) text.addEventListener(ev, engage);
    if (name) name.addEventListener(ev, engage);
    if (email) email.addEventListener(ev, engage);
  });

  // -------------------------------------------------------------------------
  // Submit
  // -------------------------------------------------------------------------

  function thankYou() {
    var done = document.createElement('p');
    done.className = 'qb-done';
    done.textContent = gaveEmail
      ? 'Thank you. We read every one of these, and we will come back to you.'
      : 'Thank you. That genuinely helps us make this better.';
    box.innerHTML = '';
    box.appendChild(done);
    try { done.setAttribute('tabindex', '-1'); done.focus(); } catch (e) {}
  }

  form.addEventListener('submit', function (ev) {
    ev.preventDefault();
    if (sent) return;
    if (err) err.hidden = true;

    var qtext  = ((text && text.value) || '').trim().slice(0, 2000);
    var qname  = ((name && name.value) || '').trim().slice(0, 80);
    var qemail = ((email && email.value) || '').trim().slice(0, 200);

    // A chip on its own is a complete answer. Something has to be there,
    // though, or the button is just a way to send an empty row.
    if (!chosen && !qtext) {
      return fail('Pick one above, or tell us in your own words.');
    }
    if (qemail && !/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(qemail)) {
      return fail('That email address does not look right.');
    }

    var t = token();
    if (!t) {
      return fail('Please check the box above, then send.');
    }

    gaveEmail = !!qemail;

    send.disabled = true;
    send.textContent = 'Sending';

    var eventId = newId('qa-');
    var params = campaign();

    var payload = {
      page: PAGE,
      chip: chosen,
      text: qtext,
      name: qname,
      email: qemail,
      _honey: (honey && honey.value) || '',
      _eventId: eventId,
      _visitId: visitId(),
      _test: TEST ? '1' : '',
      'cf-turnstile-response': t,
      from_page: fromPage()
    };
    KEYS.forEach(function (k) { payload[k] = params[k] || ''; });

    fetch('/api/question', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload)
    })
      .then(function (r) { return r.json().catch(function () { return {}; }); })
      .then(function (out) {
        if (!out || out.ok !== true) return refuse(out);

        sent = true;

        if (!TEST) {
          try { if (window.clarity) clarity('event', 'question_submit'); } catch (e) {}
          // The browser half of the pair. The Worker sends the server copy on
          // the same id, so Meta merges them instead of counting two.
          try {
            if (window.fbq) {
              var p = campaign();
              p.page = PAGE;
              p.content_name = 'bfd_question_box';
              if (chosen) p.chip = chosen;
              fbq('trackCustom', 'QuestionAsked', p, { eventID: eventId });
            }
          } catch (e) {}
        }

        thankYou();
      })
      .catch(function () { fail(SORRY); });
  });

  box.hidden = false;
})();
