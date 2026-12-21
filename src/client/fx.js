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
  var SELECTOR =
    '.section-heading, .card-tile, .side-card, .contact-form, .band .narrow-col, .pillar, .rule, .linkrow, .band__title, .tile, .step, .prose > h2, .prose > p, [data-reveal]';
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
        { rootMargin: '0px 0px 12% 0px', threshold: 0 },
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

  /* Header: tucks away while reading down, returns on any scroll up. Never while the menu is open. */
  var header = document.querySelector('.site-header');
  if (header) {
    var lastY = window.pageYOffset;
    var queued = false;
    window.addEventListener(
      'scroll',
      function () {
        if (queued) return;
        queued = true;
        window.requestAnimationFrame(function () {
          queued = false;
          var y = window.pageYOffset;
          var delta = y - lastY;
          if (root.classList.contains('is-locked') || y < 80) header.classList.remove('is-tucked');
          else if (delta > 8) header.classList.add('is-tucked');
          else if (delta < -6) header.classList.remove('is-tucked');
          lastY = y;
        });
      },
      { passive: true },
    );
    // Focus inside the header always brings it back.
    header.addEventListener('focusin', function () {
      header.classList.remove('is-tucked');
    });
  }

  /* Quicker navigation: fetch a page's HTML as soon as a link is hovered or touched. */
  var prefetched = {};
  var prefetchCount = 0;
  var conn = navigator.connection;
  var saving = conn && (conn.saveData || /(^|-)2g$/.test(conn.effectiveType || ''));
  function prefetch(event) {
    if (saving || prefetchCount >= 6 || !event.target || !event.target.closest) return;
    var link = event.target.closest('a[href]');
    if (!link || link.origin !== location.origin || link.target === '_blank') return;
    var path = link.pathname + link.search;
    if (link.hash || prefetched[path] || path === location.pathname + location.search) return;
    if (/^\/(static|media|animations|lib|assistant)\b/.test(link.pathname)) return;
    prefetched[path] = true;
    prefetchCount += 1;
    var tag = document.createElement('link');
    tag.rel = 'prefetch';
    tag.href = path;
    tag.as = 'document';
    document.head.appendChild(tag);
  }
  document.addEventListener('mouseover', prefetch, { passive: true });
  document.addEventListener('touchstart', prefetch, { passive: true });

  /* Headline: the first heading arrives word by word. Same words, same layout. ----------------- */
  var h1 = document.querySelector('.hero h1, .page-hero h1');
  if (h1 && !h1.querySelector('*') && h1.textContent.trim().length < 120) {
    var words = h1.textContent.trim().split(/\s+/);
    h1.textContent = '';
    words.forEach(function (w, i) {
      var span = document.createElement('span');
      span.className = 'mx-word';
      span.style.setProperty('--i', String(i));
      span.textContent = w;
      h1.appendChild(span);
      if (i < words.length - 1) h1.appendChild(document.createTextNode(' '));
    });
  }

  /* Reading progress: a thin bar across the top, moved with transform only. -------------------- */
  var bar = document.createElement('div');
  bar.className = 'mx-progress';
  bar.setAttribute('aria-hidden', 'true');
  document.body.appendChild(bar);
  var barQueued = false;
  function updateBar() {
    barQueued = false;
    var max = document.documentElement.scrollHeight - window.innerHeight;
    var p = max > 0 ? Math.min(1, Math.max(0, window.pageYOffset / max)) : 0;
    bar.style.transform = 'scaleX(' + p.toFixed(4) + ')';
  }
  window.addEventListener(
    'scroll',
    function () {
      if (!barQueued) {
        barQueued = true;
        window.requestAnimationFrame(updateBar);
      }
    },
    { passive: true },
  );
  updateBar();

  /* Parallax: the hero picture drifts up a little slower than the page. --------------------------- */
  var heroArt = document.querySelector('.hero__art');
  if (heroArt) {
    var pq = false;
    window.addEventListener(
      'scroll',
      function () {
        if (pq) return;
        pq = true;
        window.requestAnimationFrame(function () {
          pq = false;
          var y = window.pageYOffset;
          if (y > window.innerHeight) return;
          heroArt.style.setProperty('--mx-par', Math.min(28, y * 0.06).toFixed(1) + 'px');
        });
      },
      { passive: true },
    );
  }

  /* Cards: a soft lift with a small tilt toward the pointer (desktop only). ------------------------ */
  if (fine) {
    Array.prototype.forEach.call(document.querySelectorAll('.pillar, .linkrow, .card-tile, .tile'), function (card) {
      card.addEventListener('pointermove', function (e) {
        var r = card.getBoundingClientRect();
        var x = (e.clientX - r.left) / r.width - 0.5;
        var y = (e.clientY - r.top) / r.height - 0.5;
        card.style.setProperty('--mx-ry', (x * 5).toFixed(2) + 'deg');
        card.style.setProperty('--mx-rx', (-y * 4).toFixed(2) + 'deg');
        card.classList.add('mx-tilt');
      });
      card.addEventListener('pointerleave', function () {
        card.classList.remove('mx-tilt');
        card.style.setProperty('--mx-ry', '0deg');
        card.style.setProperty('--mx-rx', '0deg');
      });
    });
  }

  /* Counters: a number with data-count counts up once when it comes into view. --------------------- */
  var counters = document.querySelectorAll('[data-count]');
  if (counters.length && 'IntersectionObserver' in window) {
    var countSeen = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        countSeen.unobserve(entry.target);
        var el = entry.target;
        var end = Number(el.getAttribute('data-count'));
        if (!isFinite(end)) return;
        var start = performance.now();
        (function tick(now) {
          var t = Math.min(1, (now - start) / 1200);
          el.textContent = String(Math.round(end * (1 - Math.pow(1 - t, 3))));
          if (t < 1) window.requestAnimationFrame(tick);
        })(start);
      });
    }, { threshold: 0.4 });
    Array.prototype.forEach.call(counters, function (el) {
      countSeen.observe(el);
    });
  }

  /* Marquee: a content-driven strip. The track is repeated once so it loops without a jump. ------- */
  Array.prototype.forEach.call(document.querySelectorAll('[data-marquee]'), function (strip) {
    var track = strip.querySelector('.marquee__track');
    if (!track) return;
    var clone = track.cloneNode(true);
    clone.setAttribute('aria-hidden', 'true');
    strip.appendChild(clone);
    strip.classList.add('is-running');
  });

  /* Sticky call to action on phones (after the first screen), and a back-to-top control. ---------- */
  var sticky = document.querySelector('[data-sticky-bar]');
  var toTop = document.querySelector('[data-to-top]');
  var stQueued = false;
  function updateBars() {
    stQueued = false;
    var y = window.pageYOffset;
    var past = y > window.innerHeight * 0.9;
    var narrow = window.innerWidth < 768;
    if (sticky) {
      var show = past && narrow;
      sticky.hidden = !show;
      sticky.classList.toggle('is-on', show);
    }
    if (toTop) toTop.hidden = y < window.innerHeight * 2;
  }
  window.addEventListener(
    'scroll',
    function () {
      if (!stQueued) {
        stQueued = true;
        window.requestAnimationFrame(updateBars);
      }
    },
    { passive: true },
  );
  window.addEventListener('resize', updateBars);
  if (toTop)
    toTop.addEventListener('click', function () {
      window.scrollTo({ top: 0, behavior: 'smooth' });
      var main = document.getElementById('main');
      if (main) main.focus({ preventScroll: true });
    });
  updateBars();
})();
