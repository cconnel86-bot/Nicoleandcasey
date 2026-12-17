/* The intro reel in the hero. One implementation for both Before the First
   Date landing pages, so they cannot drift apart.

   Markup it looks for:
     <div class="iv-wrap" data-intro-video="start"></div>

   The value names the page, for the tracking that lands in step 2 of this
   build. This file only builds the player and handles sound.

   A phone autoplays a video only when it is muted and inline, so it starts
   that way and the button is the only route to sound. That is also the only
   thing a browser accepts as a deliberate choice.

   Tapping the pill turns sound ON and restarts from zero, rather than
   toggling: someone who taps has decided to watch it properly, and dropping
   them into the middle of a sentence with sound is worse than starting over.
   Tapping again once sound is on mutes it and leaves the position alone. */
(function () {
  var SRC = '/assets/bfd-website-intro-nicole.mp4';
  var POSTER = '/assets/bfd-website-intro-nicole-poster.jpg';

  var slots = document.querySelectorAll('[data-intro-video]');
  if (!slots.length) return;

  Array.prototype.forEach.call(slots, function (slot) {
    var v = document.createElement('video');
    v.src = SRC;
    v.poster = POSTER;
    v.loop = true;
    v.muted = true;
    v.autoplay = true;
    v.preload = 'metadata';
    v.tabIndex = -1;

    // Attributes as well as properties. Some in-app browsers, the Facebook
    // one included, read the markup rather than the DOM properties, and a
    // video that is only muted via the property will refuse to autoplay.
    v.setAttribute('muted', '');
    v.setAttribute('loop', '');
    v.setAttribute('autoplay', '');
    v.setAttribute('playsinline', '');
    v.setAttribute('webkit-playsinline', '');

    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'iv-sound';
    btn.setAttribute('aria-pressed', 'false');
    btn.textContent = 'Tap for sound';

    btn.addEventListener('click', function () {
      if (v.muted) {
        // Read the clock before the restart wipes it. video-stats.js records
        // this as the point in the clip where they reached for sound, which
        // is a different question from how far they ever got.
        var atSec = v.currentTime;
        v.muted = false;
        v.removeAttribute('muted');
        try { v.currentTime = 0; } catch (e) {}
        btn.textContent = 'Sound on';
        btn.setAttribute('aria-pressed', 'true');
        slot.dispatchEvent(new CustomEvent('iv:soundon', {
          bubbles: true,
          detail: { atSec: atSec }
        }));
      } else {
        v.muted = true;
        btn.textContent = 'Tap for sound';
        btn.setAttribute('aria-pressed', 'false');
      }
      if (v.paused) { try { v.play(); } catch (e) {} }
    });

    slot.appendChild(v);
    slot.appendChild(btn);
    slot.hidden = false;

    // Autoplay can still be refused: iOS Low Power Mode and some in-app
    // browsers say no whatever the attributes say. The poster is already
    // showing in that case, so there is a frame rather than a black box,
    // and the pill is still the way in.
    var started = v.play();
    if (started && typeof started.catch === 'function') {
      started.catch(function () {});
    }
  });
})();
