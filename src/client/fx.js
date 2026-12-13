// Small touches for the public pages: scroll reveal, magnetic main buttons and a press ripple.
// Nothing here changes content or layout. Without this file, or with reduced motion on, the
// pages are complete and nothing moves.
(function () {
  'use strict';

  var mq = window.matchMedia;
  if (!mq || mq('(prefers-reduced-motion: reduce)').matches) return;
  var root = document.documentElement;
  root.classList.add('fx');

  /* Scroll reveal: only things still below the first screen are hidden, so the first paint
     is never delayed. Opacity and transform only, so nothing shifts. -------------------- */
  var SELECTOR = '.section-heading, .card-tile, .side-card, .contact-form, .band .narrow-col';
  var nodes = document.querySelectorAll(SELECTOR);
  if ('IntersectionObserver' in window && nodes.length) {
    var vh = window.innerHeight || 800;
    var hidden = [];
    Array.prototype.forEach.call(nodes, function (el) {
      var top = el.getBoundingClientRect().top;
      if (top < vh * 0.92) return;
      var index = 0;
      var prev = el.previousElementSibling;
      while (prev && index < 3) {
        index += 1;
        prev = prev.previousElementSibling;
      }
      el.style.setProperty('--fx-delay', index * 70 + 'ms');
      el.classList.add('fx-hide');
      hidden.push(el);
    });
    if (hidden.length) {
      var seen = new IntersectionObserver(
        function (entries) {
          entries.forEach(function (entry) {
            if (!entry.isIntersecting) return;
            entry.target.classList.add('fx-in');
            seen.unobserve(entry.target);
          });
        },
        { rootMargin: '0px', threshold: 0.01 },
      );
      hidden.forEach(function (el) {
        seen.observe(el);
      });
      // If anything is still waiting after a while, show it. Content must never stay hidden.
      window.setTimeout(function () {
        hidden.forEach(function (el) {
          el.classList.add('fx-in');
        });
      }, 6000);
    }
  }

  /* Magnetic main buttons: a small pull toward the pointer, eased back on leave. ------- */
  var fine = mq('(hover: hover) and (pointer: fine)').matches;
  if (fine) {
    var MAX = 8;
    var clamp = function (n) {
      return Math.max(-MAX, Math.min(MAX, n));
    };
    Array.prototype.forEach.call(document.querySelectorAll('.btn-primary'), function (btn) {
      btn.addEventListener('pointermove', function (e) {
        var r = btn.getBoundingClientRect();
        var x = clamp((e.clientX - (r.left + r.width / 2)) * 0.18);
        var y = clamp((e.clientY - (r.top + r.height / 2)) * 0.28);
        btn.style.setProperty('--fx-x', x.toFixed(1) + 'px');
        btn.style.setProperty('--fx-y', y.toFixed(1) + 'px');
        btn.classList.add('fx-pull');
      });
      btn.addEventListener('pointerleave', function () {
        btn.style.setProperty('--fx-x', '0px');
        btn.style.setProperty('--fx-y', '0px');
        btn.classList.remove('fx-pull');
      });
    });
  }

  /* Press feedback: a soft ripple from the point of contact. ---------------------------- */
  document.addEventListener(
    'pointerdown',
    function (e) {
      if (e.button > 0 || !e.target || !e.target.closest) return;
      var btn = e.target.closest('.btn');
      if (!btn || btn.disabled || btn.getAttribute('aria-disabled') === 'true') return;
      var r = btn.getBoundingClientRect();
      var size = Math.max(r.width, r.height) * 1.6;
      var dot = document.createElement('span');
      dot.className = 'fx-ripple';
      dot.setAttribute('aria-hidden', 'true');
      dot.style.width = dot.style.height = size + 'px';
      dot.style.left = e.clientX - r.left - size / 2 + 'px';
      dot.style.top = e.clientY - r.top - size / 2 + 'px';
      btn.appendChild(dot);
      dot.addEventListener('animationend', function () {
        if (dot.parentNode) dot.parentNode.removeChild(dot);
      });
    },
    { passive: true },
  );
})();
