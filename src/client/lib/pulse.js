/* Visit counting loader.
 *
 * Added to public pages only when counting is switched on in the admin. Every value it uses
 * comes from data attributes the server writes from saved settings. Nothing is built in.
 *
 * Nothing is sent until the first real interaction (a trusted scroll, tap, mouse move, click
 * or key press). Until then the automatic page view, page speed data and every event wait.
 * Only utm_ query parameters and no # part leave the page, and only the named events below,
 * with only their named fields, are allowed. Do Not Track is not acted on: nothing personal
 * is collected. It never throws and never shows anything to the visitor.
 */
(function () {
  'use strict';

  var FIELDS = {
    contact_form_seen: [],
    contact_form_started: [],
    contact_form_abandoned: ['field'],
    scroll_depth: ['depth'],
    cta_click: ['label'],
    outbound_click: ['host'],
    js_error: ['message'],
    assistant_opened: [],
    assistant_message: [],
  };
  var NAMES = ['name', 'email', 'need', 'budget', 'message'];
  var CHECKS = {
    field: function (v) {
      return typeof v === 'string' && NAMES.indexOf(v) !== -1 ? v : null;
    },
    depth: function (v) {
      var n = Number(v);
      return n === 25 || n === 50 || n === 75 || n === 100 ? n : null;
    },
    label: function (v) {
      if (typeof v !== 'string') return null;
      var t = v.trim().replace(/\s+/g, ' ');
      return /^[A-Za-z0-9][A-Za-z0-9 _.,:&'\/+-]{0,59}$/.test(t) ? t : null;
    },
    host: function (v) {
      if (typeof v !== 'string') return null;
      var h = v.trim().toLowerCase();
      return /^(?!-)[a-z0-9.-]{3,100}$/.test(h) && h.indexOf('.') !== -1 ? h : null;
    },
    message: function (v) {
      if (typeof v !== 'string') return null;
      var t = v
        .replace(/[\u0000-\u001F\u007F]/g, ' ')
        .replace(/(https?:\/\/[^\s?#)"']+)[?#][^\s)"']*/gi, '$1')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 120);
      return t || null;
    },
  };

  function safe(fn) {
    try {
      return fn();
    } catch (e) {
      return undefined;
    }
  }

  // Keeps only utm_ query parameters and drops the hash.
  function cleanUrl(value) {
    if (typeof value !== 'string' || !value || value.length > 2000) return undefined;
    return safe(function () {
      var absolute = /^https?:\/\//i.test(value);
      var u = new URL(value, location.href);
      var keep = new URLSearchParams();
      u.searchParams.forEach(function (v, k) {
        if (/^utm_/i.test(k)) keep.append(k.toLowerCase(), v.slice(0, 200));
      });
      var qs = keep.toString();
      return (absolute ? u.origin : '') + u.pathname + (qs ? '?' + qs : '');
    });
  }

  // The cleaned data (an object, or null for "no data"), or false to drop the event.
  function cleanData(name, data) {
    var fields = FIELDS[name];
    if (!fields) return false;
    var src = data && typeof data === 'object' ? data : {};
    var out = {};
    for (var i = 0; i < fields.length; i++) {
      var v = CHECKS[fields[i]](src[fields[i]]);
      if (v === null) return false;
      out[fields[i]] = v;
    }
    return fields.length ? out : null;
  }

  var tag = document.currentScript || document.querySelector('script[data-al]');
  if (!tag) return;
  var cfg = {
    src: tag.getAttribute('data-src') || '',
    id: tag.getAttribute('data-website-id') || '',
    domains: tag.getAttribute('data-domains') || '',
    host: tag.getAttribute('data-host') || '',
  };
  if (!cfg.src || !cfg.id) return;
  if (cfg.domains && cfg.domains.split(',').indexOf(location.hostname.toLowerCase()) === -1) return;
  if (window.umami) return;

  var interacted = false;
  var ready = false;
  var gaveUp = false;
  var lastView = '';
  var pageViewSent = false;
  var pending = [];

  function umamiReady() {
    return !!(window.umami && typeof window.umami.track === 'function');
  }

  // Umami calls this for every payload before it leaves the page.
  window.alBeforeSend = function (type, payload) {
    try {
      if (!payload || typeof payload !== 'object') return;
      if (type !== 'event' && type !== 'performance') return;
      if (!interacted) return;
      var url = cleanUrl(payload.url);
      if (payload.url !== undefined && url === undefined) return;
      var out = {};
      var keys = [
        'website',
        'hostname',
        'screen',
        'language',
        'title',
        'cache',
        'lcp',
        'inp',
        'cls',
        'fcp',
        'ttfb',
      ];
      for (var i = 0; i < keys.length; i++) {
        if (payload[keys[i]] !== undefined) out[keys[i]] = payload[keys[i]];
      }
      if (url !== undefined) out.url = url;
      var ref = cleanUrl(payload.referrer);
      if (ref !== undefined) out.referrer = ref;
      if (type === 'event' && payload.name !== undefined) {
        var data = cleanData(payload.name, payload.data);
        if (data === false) return;
        out.name = payload.name;
        if (data) out.data = data;
        return out;
      }
      if (type === 'event') {
        var key = (out.hostname || '') + (out.url || '');
        if (key === lastView) return;
        lastView = key;
        pageViewSent = true;
      }
      return out;
    } catch (e) {
      return;
    }
  };

  function flush() {
    if (!ready || !interacted || !umamiReady()) return;
    if (!pageViewSent) {
      pageViewSent = true;
      safe(function () {
        window.umami.track();
      });
    }
    var queued = pending;
    pending = [];
    for (var i = 0; i < queued.length; i++) {
      (function (q) {
        safe(function () {
          window.umami.track(q.name, q.data);
        });
      })(queued[i]);
    }
  }

  function track(name, data) {
    try {
      if (gaveUp) return;
      var clean = cleanData(name, data);
      if (clean === false) return;
      pending.push({ name: name, data: clean || undefined });
      flush();
    } catch (e) {
      /* never */
    }
  }

  // The assistant widget reports through this. It is the same checked path as every event.
  window.alTrack = track;

  /* First real interaction ---------------------------------------------------------------- */
  var TRIGGERS = ['scroll', 'touchstart', 'mousemove', 'click', 'keydown'];
  function onInteract(e) {
    if (!e || e.isTrusted !== true) return;
    interacted = true;
    for (var i = 0; i < TRIGGERS.length; i++) {
      window.removeEventListener(TRIGGERS[i], onInteract, true);
    }
    flush();
    checkDepth();
  }
  for (var t = 0; t < TRIGGERS.length; t++) {
    window.addEventListener(TRIGGERS[t], onInteract, { capture: true, passive: true });
  }

  /* The tracker ---------------------------------------------------------------------------- */
  safe(function () {
    var s = document.createElement('script');
    s.src = cfg.src;
    s.defer = true;
    s.async = false;
    s.setAttribute('data-website-id', cfg.id);
    if (cfg.domains) s.setAttribute('data-domains', cfg.domains);
    s.setAttribute('data-do-not-track', 'false');
    s.setAttribute('data-performance', 'true');
    s.setAttribute('data-auto-track', 'false');
    s.setAttribute('data-auto-pageview', 'false');
    if (cfg.host) s.setAttribute('data-host-url', location.origin + cfg.host);
    s.setAttribute('data-before-send', 'alBeforeSend');
    s.onload = function () {
      ready = true;
      flush();
    };
    s.onerror = function () {
      gaveUp = true;
      pending = [];
    };
    document.head.appendChild(s);
  });
  setTimeout(function () {
    if (!ready) {
      gaveUp = true;
      pending = [];
    }
  }, 8000);

  /* Behaviour ------------------------------------------------------------------------------- */
  var depths = [25, 50, 75, 100];
  var reached = {};
  var ticking = false;
  function checkDepth() {
    ticking = false;
    var doc = document.documentElement;
    var total = Math.max(doc.scrollHeight, document.body ? document.body.scrollHeight : 0);
    if (!total) return;
    var seen = ((window.pageYOffset || doc.scrollTop || 0) + window.innerHeight) / total;
    for (var i = 0; i < depths.length; i++) {
      var d = depths[i];
      if (!reached[d] && seen * 100 >= (d === 100 ? 99 : d)) {
        reached[d] = true;
        track('scroll_depth', { depth: d });
      }
    }
  }
  window.addEventListener(
    'scroll',
    function () {
      if (ticking) return;
      ticking = true;
      window.requestAnimationFrame(checkDepth);
    },
    { passive: true },
  );

  document.addEventListener(
    'click',
    function (e) {
      if (!e || e.isTrusted !== true || !e.target || !e.target.closest) return;
      var cta = e.target.closest('[data-track]');
      if (cta) track('cta_click', { label: cta.getAttribute('data-track') });
      var link = e.target.closest('a[href]');
      if (link && /^https?:$/.test(link.protocol) && link.host && link.host !== location.host) {
        track('outbound_click', { host: link.hostname });
      }
    },
    true,
  );

  var errors = 0;
  function reportError(message) {
    if (errors >= 3) return;
    errors += 1;
    track('js_error', { message: message });
  }
  window.addEventListener('error', function (e) {
    reportError(e && e.message ? String(e.message) : 'Script error');
  });
  window.addEventListener('unhandledrejection', function (e) {
    var r = e && e.reason;
    reportError(r && r.message ? String(r.message) : 'Unhandled rejection');
  });

  function onReady(fn) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn);
    else fn();
  }
  onReady(function () {
    var form = document.querySelector('form[data-contact-form]');
    if (!form) return;
    var started = false;
    var submitted = false;
    var lastField = '';
    if ('IntersectionObserver' in window) {
      var seen = new IntersectionObserver(
        function (entries) {
          for (var i = 0; i < entries.length; i++) {
            if (entries[i].isIntersecting) {
              seen.disconnect();
              track('contact_form_seen');
              return;
            }
          }
        },
        { threshold: 0.3 },
      );
      seen.observe(form);
    }
    function begin(e) {
      if (!e || e.isTrusted !== true) return;
      var name = e.target && e.target.name;
      if (NAMES.indexOf(name) !== -1) lastField = name;
      if (started) return;
      started = true;
      track('contact_form_started');
    }
    form.addEventListener('focusin', begin, true);
    form.addEventListener('input', begin, true);
    form.addEventListener('submit', function () {
      submitted = true;
    });
    function leave() {
      if (!started || submitted) return;
      started = false;
      track('contact_form_abandoned', lastField ? { field: lastField } : {});
    }
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') leave();
    });
    window.addEventListener('pagehide', leave);
  });
})();
