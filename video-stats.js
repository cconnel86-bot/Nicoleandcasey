/* How far people actually get into the intro reel.

   SECONDS, NOT PERCENTAGES. A percentage of a 31 second video tells you
   nothing you can act on. "Half of them are gone by second 4" tells you
   where to put the hook.

   WHAT COUNTS AS WATCHED. Only time when the reel is at least half on
   screen AND the tab is in front. A video that loops away in a background
   tab is not being watched, and counting it would quietly inflate every
   number here. currentTime alone cannot tell the difference, so it is
   sampled rather than read at the end.

   WHAT GOES TO META. Two custom events, VideoSound and VideoComplete.
   Nothing per second: a pixel event every second would be thousands of
   events a day, would cost money against the rate limits, and would tell
   Meta nothing it can optimise on. The seconds go to the sheet, which is
   where the question "where do they drop" actually gets answered.

   ONE ROW PER VISIT. The summary is sent once, with navigator.sendBeacon,
   at the first moment the page is hidden or unloaded. See the note above
   send() for what that costs.
*/
(function () {
  var slot = document.querySelector('[data-intro-video]');
  if (!slot) return;

  var PAGE = slot.getAttribute('data-intro-video') || 'unknown';
  var KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'];

  function isTest() {
    try {
      if (new URLSearchParams(location.search).get('test') === '1') return true;
    } catch (e) {}
    try { return sessionStorage.getItem('nc_test') === '1'; }
    catch (e) { return false; }
  }

  function newId() {
    try {
      if (window.crypto && crypto.randomUUID) return 'vv-' + crypto.randomUUID();
    } catch (e) {}
    return 'vv-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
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
  // Same rule as the guide request page, so a reader's rows agree with each
  // other rather than disagreeing by which page wrote them.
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

  var visitId = newId();
  var TEST = isTest();

  // Published so the question box can stamp the same id on its row. A
  // question and the watch that led to it are the same visit, and without a
  // shared id there is no way to put them back together afterwards.
  try { window.NC_VISIT_ID = visitId; } catch (e) {}

  var maxSec = 0;          // furthest whole second reached while watchable
  var soundOn = false;
  var soundSec = null;     // the second at which they turned it on
  var loops = 0;
  var completed = false;
  var completedWithSound = false;

  var halfOnScreen = false;
  var lastBucket = null;
  var sent = false;

  /* Did the reel ever actually play, and how long did it take to start.

     Without this, "they left inside the first second" and "the video never
     played at all" are the same row: max second 0, everything else blank.
     Two real ad visits landed exactly that way and there was no way to tell
     which had happened. A blocked autoplay and an instant bounce call for
     opposite fixes, so the row has to separate them.

     Milliseconds rather than a yes or no, for the same column count. Blank
     means it never started. A number means it did, and says how long the
     visitor waited, which matters when average active time is 8 seconds and
     an in-app browser can spend two of them opening a video file. */
  var startedMs = null;
  var t0 = Date.now();

  // Set when the player could not be built at all, so the row says so
  // instead of looking like an ordinary visit that watched nothing.
  var note = '';

  function watchable() {
    return halfOnScreen && document.visibilityState === 'visible';
  }

  // 0-5, 5-10, ... 30+. Set on Clarity as it moves, so recordings can be
  // filtered by how far someone got rather than watched one by one.
  function bucketOf(sec) {
    if (sec >= 30) return '30+';
    var lo = Math.floor(sec / 5) * 5;
    return lo + '-' + (lo + 5);
  }

  function noteBucket() {
    var b = bucketOf(maxSec);
    if (b === lastBucket) return;
    lastBucket = b;
    if (TEST) return;
    try { if (window.clarity) clarity('set', 'video_max_sec', b); } catch (e) {}
  }

  var video = null;

  function sample() {
    if (!video || !watchable()) return;
    var t = Math.floor(video.currentTime);
    if (t > maxSec) {
      maxSec = t;
      noteBucket();
    }
  }

  /* One beacon, at the first moment the page goes away.
     visibilitychange to hidden is the signal, not just pagehide: on a phone
     the page can be killed outright when the browser is backgrounded and
     pagehide never runs, which would lose the row entirely.

     The cost of sending at the FIRST hide: someone who switches apps at
     second 3 and comes back to watch the whole thing is recorded at 3. The
     alternative is a second row for the same visit, or an update-by-visit-id
     round trip. One row per visit was the instruction, so this is the shape,
     and the bias is known and in one direction: max second is a floor, never
     an overstatement. */
  function send() {
    if (sent) return;
    sent = true;
    sample();

    // No player at the moment the page went away. The elapsed time is part
    // of the note because it separates the two cases that look identical
    // otherwise: a visitor who left in 300ms, before intro-video.js had any
    // chance, and a player that genuinely never arrived.
    if (!video) note = 'player did not build (' + (Date.now() - t0) + 'ms)';

    var params = campaign();
    var body = {
      kind: 'video',
      _visitId: visitId,
      _test: TEST ? '1' : '',
      page: PAGE,
      max_sec: String(maxSec),
      sound_on: soundOn ? '1' : '',
      sound_sec: soundSec == null ? '' : String(soundSec),
      completed: completed ? '1' : '',
      completed_with_sound: completedWithSound ? '1' : '',
      loops: String(loops),
      started_ms: startedMs == null ? '' : String(startedMs),
      note: note,
      from_page: fromPage()
    };
    for (var i = 0; i < KEYS.length; i++) body[KEYS[i]] = params[KEYS[i]] || '';

    try {
      var blob = new Blob([JSON.stringify(body)], { type: 'application/json' });
      if (navigator.sendBeacon && navigator.sendBeacon('/api/video', blob)) return;
    } catch (e) {}
    // sendBeacon can be refused. keepalive is the fallback that survives a
    // page going away; a plain fetch would be cancelled.
    try {
      fetch('/api/video', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        keepalive: true
      }).catch(function () {});
    } catch (e) {}
  }

  function start(v) {
    video = v;

    new IntersectionObserver(function (entries) {
      var e = entries[entries.length - 1];
      halfOnScreen = e.isIntersecting && e.intersectionRatio >= 0.5;
    }, { threshold: [0, 0.5, 1] }).observe(slot);

    // 'playing' rather than 'play': play fires when playback is merely
    // requested and still fires when it is then refused or stalls. playing
    // fires when frames actually start moving, which is the question.
    v.addEventListener('playing', function () {
      if (startedMs == null) startedMs = Date.now() - t0;
    });

    // timeupdate fires about four times a second while playing, which is
    // finer than whole seconds and costs nothing. The interval is the
    // backstop for browsers that throttle timeupdate.
    v.addEventListener('timeupdate', sample);
    setInterval(sample, 500);

    /* A looping video never fires 'ended', so the wrap is caught by seeing
       the clock jump backwards.

       The jump has to have come FROM THE END, though. Tapping the pill for
       sound also sets currentTime to 0, and that is a backward jump from
       wherever they happened to be. Counting it would record a loop and a
       completion for someone who tapped at second 3 and left at second 5,
       which is exactly the number this file exists to get right. A test run
       produced that row before this check was added: max second 14, never
       reached the end, logged as completed. */
    var prev = 0;
    v.addEventListener('timeupdate', function () {
      var t = v.currentTime;

      /* Gated on watchable(), the same test sample() uses, and it was not
         before. sample() stopped counting the moment the reel went off
         screen or the tab went behind something, but this kept counting, so
         a visitor who scrolled past the reel and left the page open was
         recorded as having finished it. A test row came back reading max
         second 8, completed yes, loops 2, which cannot all be true.

         prev is still advanced below whether or not it counts, so the next
         wrap after the reel comes back on screen is measured from where the
         clock actually is rather than from where it was minutes ago. */
      if (!watchable()) { prev = t; return; }

      var cameFromTheEnd = v.duration && prev >= v.duration - 1.5;
      if (prev > 1 && t < prev - 0.5 && cameFromTheEnd) {
        loops++;
        completed = true;
        if (!v.muted) completedWithSound = true;
        if (!TEST) {
          try { if (window.clarity) clarity('event', 'video_complete'); } catch (e) {}
          if (!v.muted) {
            try {
              if (window.fbq) {
                fbq('trackCustom', 'VideoComplete', {
                  page: PAGE, max_sec: maxSec, content_name: 'bfd_intro_reel'
                });
              }
            } catch (e) {}
          }
        }
      }
      prev = t;
    });

    // Same gate, same reason: a reel that reaches its end out of sight was
    // not watched to the end.
    v.addEventListener('ended', function () {
      if (!watchable()) return;
      completed = true;
      if (!v.muted) completedWithSound = true;
    });

    // The player dispatches this when the pill turns sound on. Reading the
    // button here instead would duplicate its logic in two files.
    slot.addEventListener('iv:soundon', function (e) {
      if (soundOn) return;
      soundOn = true;
      /* Where they were in the clip when they reached for sound, not the
         furthest second they ever got to. On a first pass the two are the
         same; on a loop they are not, and the clip position is the one that
         says which moment made them want to hear it. The player hands it
         over because the pill restarts the clock before this fires. */
      var at = e && e.detail ? Number(e.detail.atSec) : NaN;
      if (isNaN(at) || at < 0) at = maxSec;
      soundSec = Math.floor(at);
      if (TEST) return;
      try { if (window.clarity) clarity('event', 'video_sound_on'); } catch (e) {}
      try {
        if (window.fbq) {
          fbq('trackCustom', 'VideoSound', {
            page: PAGE, at_sec: soundSec, content_name: 'bfd_intro_reel'
          });
        }
      } catch (e) {}
    });

  }

  /* Registered out here, not inside start().

     They used to be registered only once the <video> element existed, so a
     visit where intro-video.js never built the player sent no row at all.
     The worst failure the tracker can see was the one it could not report:
     it looked like no visit rather than a broken one, and no amount of
     reading the sheet would have shown it.

     Now every visit that gets this far sends a row. One with no player
     carries a blank Started ms, max second 0 and a note saying so. */
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') send();
  });
  window.addEventListener('pagehide', send);

  // intro-video.js builds the player on its own schedule, so wait for the
  // element rather than assuming it is there.
  var tries = 0;
  (function wait() {
    var v = slot.querySelector('video');
    if (v) return start(v);
    if (++tries > 60) return;
    setTimeout(wait, 100);
  })();
})();
