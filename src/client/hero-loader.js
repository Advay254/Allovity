// The home hero scene is separate CSS 3D layers. The page paints with it flat and still; this adds
// the movement: a slow sway (CSS), and depth that follows the pointer on desktop or the tilt of
// the phone where the browser allows it. Nothing runs under reduced motion, off screen, or in a
// hidden tab, and nothing here changes the size of anything.
(function () {
  'use strict';
  var host = document.querySelector('[data-hero3d]');
  if (!host) return;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  var conn = navigator.connection || {};
  if (conn.saveData === true) return;

  var visible = true;
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(function (entries) {
      visible = entries[0].isIntersecting;
      host.classList.toggle('is-paused', !visible);
    }).observe(host);
  }
  document.addEventListener('visibilitychange', function () {
    host.classList.toggle('is-paused', document.visibilityState !== 'visible' || !visible);
  });

  var frame = 0;
  var next = { x: 0, y: 0 };
  function apply() {
    frame = 0;
    host.style.setProperty('--tilt-x', next.x.toFixed(2) + 'deg');
    host.style.setProperty('--tilt-y', next.y.toFixed(2) + 'deg');
  }
  function queue(x, y) {
    next.x = x;
    next.y = y;
    if (!frame && visible) frame = requestAnimationFrame(apply);
  }

  if (window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
    window.addEventListener(
      'pointermove',
      function (e) {
        var b = host.getBoundingClientRect();
        var x = (e.clientX - (b.left + b.width / 2)) / window.innerWidth;
        var y = (e.clientY - (b.top + b.height / 2)) / window.innerHeight;
        queue(Math.max(-8, Math.min(8, -y * 14)), Math.max(-14, Math.min(14, x * 24)));
      },
      { passive: true },
    );
  } else if (
    typeof DeviceOrientationEvent !== 'undefined' &&
    typeof DeviceOrientationEvent.requestPermission !== 'function'
  ) {
    window.addEventListener(
      'deviceorientation',
      function (e) {
        if (e.gamma == null || e.beta == null) return;
        queue(
          Math.max(-8, Math.min(8, (e.beta - 50) / 6)),
          Math.max(-14, Math.min(14, e.gamma / 3)),
        );
      },
      { passive: true },
    );
  }
})();
