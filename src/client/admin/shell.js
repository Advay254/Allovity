// The signed-in shell: phone drawer, the profile menu, row action menus and bottom sheets.
(function () {
  'use strict';

  var root = document.documentElement;
  var FOCUSABLE = 'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])';
  var narrow = window.matchMedia('(max-width: 767px)');

  /* Shared bottom sheet gesture ----------------------------------------------------------------
     A sheet closes by dragging down only when the drag starts on the handle or header, or on
     the list while the list is scrolled to the very top at the moment the finger lands.
     Scrolling a list up or down never closes it. ------------------------------------------- */
  function sheetDrag(options) {
    var panel = options.panel;
    var scroller = options.scroller || null;
    var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var state = null;
    var START = 10;

    panel.addEventListener(
      'touchstart',
      function (event) {
        if (!options.active() || event.touches.length !== 1) {
          state = null;
          return;
        }
        var inList = !!(scroller && scroller.contains(event.target));
        state = {
          y0: event.touches[0].clientY,
          t0: Date.now(),
          dy: 0,
          drag: false,
          dead: false,
          inList: inList,
          // Began at the top: the handle and header always count, a list only when unscrolled.
          top: !inList || scroller.scrollTop <= 0,
        };
      },
      { passive: true },
    );

    panel.addEventListener(
      'touchmove',
      function (event) {
        if (!state || state.dead) return;
        var dy = event.touches[0].clientY - state.y0;
        if (!state.drag) {
          if (Math.abs(dy) < START) return;
          // Up, or started part way down a list, or the list has moved: it is a scroll.
          if (dy < 0 || !state.top || (state.inList && scroller.scrollTop > 0)) {
            state.dead = true;
            return;
          }
          state.drag = true;
          panel.style.transition = 'none';
        }
        if (event.cancelable) event.preventDefault();
        state.dy = Math.max(0, dy - START);
        panel.style.transform = 'translateY(' + state.dy + 'px)';
      },
      { passive: false },
    );

    var finish = function () {
      var s = state;
      state = null;
      if (!s || !s.drag) return;
      var fast = s.dy / Math.max(1, Date.now() - s.t0) > 0.6;
      panel.style.transition = reduce ? 'none' : '';
      panel.style.transform = '';
      if (s.dy > 90 || (fast && s.dy > 40)) options.close();
    };
    panel.addEventListener('touchend', finish, { passive: true });
    panel.addEventListener('touchcancel', finish, { passive: true });
  }

  /* Drawer --------------------------------------------------------------------------------- */
  var drawer = document.getElementById('admin-drawer');
  var openers = document.querySelectorAll('[data-drawer-open]');
  if (drawer && openers.length) {
    var backgrounds = document.querySelectorAll('[data-drawer-background]');
    var lastOpener = null;
    var isOpen = function () {
      return drawer.getAttribute('data-open') === 'true';
    };
    var openDrawer = function (opener) {
      if (isOpen()) return;
      lastOpener = opener;
      drawer.removeAttribute('inert');
      drawer.setAttribute('data-open', 'true');
      Array.prototype.forEach.call(openers, function (o) {
        o.setAttribute('aria-expanded', 'true');
      });
      Array.prototype.forEach.call(backgrounds, function (el) {
        el.setAttribute('inert', '');
      });
      root.classList.add('is-locked');
      var first = drawer.querySelector(FOCUSABLE);
      if (first) first.focus();
    };
    var closeDrawer = function (restore) {
      if (!isOpen()) return;
      Array.prototype.forEach.call(backgrounds, function (el) {
        el.removeAttribute('inert');
      });
      drawer.setAttribute('data-open', 'false');
      drawer.setAttribute('inert', '');
      Array.prototype.forEach.call(openers, function (o) {
        o.setAttribute('aria-expanded', 'false');
      });
      root.classList.remove('is-locked');
      if (restore && lastOpener) lastOpener.focus();
    };
    Array.prototype.forEach.call(openers, function (o) {
      o.addEventListener('click', function () {
        openDrawer(o);
      });
    });
    Array.prototype.forEach.call(drawer.querySelectorAll('[data-drawer-close]'), function (el) {
      el.addEventListener('click', function () {
        closeDrawer(el.tagName === 'BUTTON');
      });
    });
    document.addEventListener('keydown', function (event) {
      if (!isOpen()) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        closeDrawer(true);
        return;
      }
      if (event.key !== 'Tab') return;
      var items = Array.prototype.filter.call(drawer.querySelectorAll(FOCUSABLE), function (el) {
        return el.offsetParent !== null;
      });
      if (!items.length) return;
      var first = items[0];
      var last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      } else if (!drawer.contains(document.activeElement)) {
        event.preventDefault();
        first.focus();
      }
    });
    var desktop = window.matchMedia('(min-width: 1024px)');
    var onChange = function (event) {
      if (event.matches) closeDrawer(false);
    };
    if (desktop.addEventListener) desktop.addEventListener('change', onChange);
  }

  /* Navigation parents open and close. The page you are on always starts open, and so do the
     groups you left open last time. */
  var NAV_KEY = 'admin-nav-open';
  var savedOpen = {};
  try {
    savedOpen = JSON.parse(window.localStorage.getItem(NAV_KEY) || '{}') || {};
  } catch (e) {
    savedOpen = {};
  }
  Array.prototype.forEach.call(document.querySelectorAll('[data-navparent]'), function (item) {
    var button = item.querySelector('.navparent__btn');
    var sub = item.querySelector('.navsub');
    if (!button || !sub) return;
    var id = sub.id.replace(/^sub-(side|drawer)-/, '');
    function set(open) {
      button.setAttribute('aria-expanded', open ? 'true' : 'false');
      sub.hidden = !open;
      if (open) item.setAttribute('data-open', 'true');
      else item.removeAttribute('data-open');
    }
    if (savedOpen[id] === true && sub.hidden) set(true);
    button.addEventListener('click', function () {
      var open = button.getAttribute('aria-expanded') !== 'true';
      set(open);
      savedOpen[id] = open;
      try {
        window.localStorage.setItem(NAV_KEY, JSON.stringify(savedOpen));
      } catch (e) {
        /* the menu still works */
      }
    });
  });

  /* Swipe the menu panel to the left to close it. */
  (function () {
    var panelEl = document.querySelector('#admin-drawer .drawer__panel');
    if (!panelEl) return;
    var x0 = 0;
    var y0 = 0;
    panelEl.addEventListener(
      'touchstart',
      function (e) {
        x0 = e.touches[0].clientX;
        y0 = e.touches[0].clientY;
      },
      { passive: true },
    );
    panelEl.addEventListener(
      'touchend',
      function (e) {
        var dx = e.changedTouches[0].clientX - x0;
        var dy = e.changedTouches[0].clientY - y0;
        if (dx < -70 && Math.abs(dy) < 45) {
          var closer = panelEl.querySelector('[data-drawer-close]');
          if (closer) closer.click();
        }
      },
      { passive: true },
    );
  })();

  /* Menus -------------------------------------------------------------------------------------- */
  var scrim = null;
  var current = null;

  function ensureScrim() {
    if (scrim) return scrim;
    scrim = document.createElement('div');
    scrim.className = 'scrim';
    scrim.hidden = true;
    scrim.addEventListener('click', function () {
      closeMenu(true);
    });
    document.body.appendChild(scrim);
    return scrim;
  }

  function items(panel) {
    return Array.prototype.filter.call(
      panel.querySelectorAll('a[href], button:not([disabled])'),
      function (el) {
        return el.offsetParent !== null || el === document.activeElement;
      },
    );
  }

  function closeMenu(restore) {
    if (!current) return;
    var button = current.button;
    var panel = current.panel;
    panel.removeAttribute('data-open');
    button.setAttribute('aria-expanded', 'false');
    if (scrim) {
      scrim.removeAttribute('data-open');
      scrim.hidden = true;
    }
    if (current.sheet) root.classList.remove('is-locked');
    current = null;
    if (restore) button.focus();
  }

  function openMenu(button, panel) {
    if (current) closeMenu(false);
    var sheet = narrow.matches && !button.hasAttribute('data-menu-popover');
    panel.setAttribute('data-open', '');
    button.setAttribute('aria-expanded', 'true');
    current = { button: button, panel: panel, sheet: sheet };
    if (sheet) {
      if (!panel.hasAttribute('data-sheet-bound')) {
        panel.setAttribute('data-sheet-bound', '');
        sheetDrag({
          panel: panel,
          scroller: panel,
          active: function () {
            return !!(current && current.panel === panel && current.sheet);
          },
          close: function () {
            closeMenu(true);
          },
        });
      }
      var layer = ensureScrim();
      layer.hidden = false;
      void layer.offsetWidth;
      layer.setAttribute('data-open', '');
      root.classList.add('is-locked');
    }
    var list = items(panel);
    if (list.length) list[0].focus();
  }

  Array.prototype.forEach.call(document.querySelectorAll('[data-menu]'), function (wrap) {
    var button = wrap.querySelector('[data-menu-button]');
    var panel = wrap.querySelector('[data-menu-panel]');
    if (!button || !panel) return;
    button.addEventListener('click', function (event) {
      event.stopPropagation();
      if (current && current.button === button) closeMenu(true);
      else openMenu(button, panel);
    });
    button.addEventListener('keydown', function (event) {
      if (event.key === 'ArrowDown' && !(current && current.button === button)) {
        event.preventDefault();
        openMenu(button, panel);
      }
    });
    panel.addEventListener('keydown', function (event) {
      var list = items(panel);
      var index = list.indexOf(document.activeElement);
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        if (list.length) list[(index + 1) % list.length].focus();
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        if (list.length) list[(index - 1 + list.length) % list.length].focus();
      } else if (event.key === 'Home') {
        event.preventDefault();
        if (list.length) list[0].focus();
      } else if (event.key === 'End') {
        event.preventDefault();
        if (list.length) list[list.length - 1].focus();
      } else if (event.key === 'Tab') {
        closeMenu(false);
      }
    });
  });

  document.addEventListener('keydown', function (event) {
    if (current && event.key === 'Escape') {
      event.preventDefault();
      closeMenu(true);
    }
  });
  document.addEventListener('click', function (event) {
    if (current && !current.panel.contains(event.target)) closeMenu(false);
  });
  /* App bar: a hairline once the page scrolls, and the large title moving into the bar. ---- */
  var bar = document.querySelector('.topbar');
  if (bar) {
    var wide = window.matchMedia('(min-width: 1024px)');
    var onScroll = function () {
      bar.toggleAttribute('data-scrolled', (window.pageYOffset || root.scrollTop) > 2);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
    var big = document.querySelector('main .page-title');
    var barTitle = bar.querySelector('[data-bar-title]');
    if (big && barTitle && 'IntersectionObserver' in window) {
      var sync = function () {
        barTitle.textContent = (big.textContent || '').trim();
      };
      sync();
      if ('MutationObserver' in window) {
        new MutationObserver(sync).observe(big, {
          childList: true,
          characterData: true,
          subtree: true,
        });
      }
      var watch = new IntersectionObserver(
        function (entries) {
          var entry = entries[entries.length - 1];
          var gone =
            !entry.isIntersecting && entry.boundingClientRect.bottom < bar.offsetHeight + 4;
          bar.toggleAttribute('data-collapsed', gone && !wide.matches);
        },
        { rootMargin: '-' + (bar.offsetHeight + 4) + 'px 0px 0px 0px', threshold: 0 },
      );
      watch.observe(big);
    }
  }

  /* Focused screens (editors, details): the large title lives in the page, and the slim bar
     shows a title only once the large one has scrolled away, so there is never both. -------- */
  var slim = document.querySelector('.focusbar');
  var heading = document.querySelector('main .page-title');
  if (slim && heading && 'IntersectionObserver' in window) {
    var barHeight = slim.offsetHeight || 56;
    new IntersectionObserver(
      function (entries) {
        var entry = entries[entries.length - 1];
        var gone = !entry.isIntersecting && entry.boundingClientRect.bottom < barHeight + 4;
        slim.toggleAttribute('data-collapsed', gone);
      },
      { rootMargin: '-' + (barHeight + 4) + 'px 0px 0px 0px', threshold: 0 },
    ).observe(heading);
    var slimScroll = function () {
      slim.toggleAttribute('data-scrolled', (window.pageYOffset || root.scrollTop) > 2);
    };
    window.addEventListener('scroll', slimScroll, { passive: true });
    slimScroll();
  }
})();
