// The signed-in shell: phone drawer, the profile menu, row action menus and bottom sheets.
(function () {
  'use strict';

  var root = document.documentElement;
  var FOCUSABLE = 'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])';
  var narrow = window.matchMedia('(max-width: 767px)');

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

    /* Bottom sheet: drag the handle, or the sheet itself when it is scrolled to the top. ---- */
    var panel = drawer.querySelector('.drawer__panel');
    if (panel) {
      var startY = 0;
      var startT = 0;
      var dragging = false;
      var dy = 0;
      var fromGrab = false;
      var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      panel.addEventListener(
        'touchstart',
        function (event) {
          if (desktop.matches || event.touches.length !== 1) return;
          fromGrab = !!(event.target.closest && event.target.closest('[data-sheet-grab]'));
          if (!fromGrab && panel.scrollTop > 0) return;
          startY = event.touches[0].clientY;
          startT = Date.now();
          dy = 0;
          dragging = true;
        },
        { passive: true },
      );
      panel.addEventListener(
        'touchmove',
        function (event) {
          if (!dragging) return;
          dy = event.touches[0].clientY - startY;
          if (dy <= 0) {
            dy = 0;
            panel.style.transform = '';
            return;
          }
          if (!fromGrab && panel.scrollTop > 0) return;
          panel.style.transition = 'none';
          panel.style.transform = 'translateY(' + dy + 'px)';
        },
        { passive: true },
      );
      var finish = function () {
        if (!dragging) return;
        dragging = false;
        var fast = dy / Math.max(1, Date.now() - startT) > 0.6;
        panel.style.transition = reduce ? 'none' : '';
        if (dy > 90 || (fast && dy > 30)) {
          panel.style.transform = '';
          closeDrawer(true);
        } else {
          panel.style.transform = '';
        }
        dy = 0;
      };
      panel.addEventListener('touchend', finish, { passive: true });
      panel.addEventListener('touchcancel', finish, { passive: true });
    }
  }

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
})();
