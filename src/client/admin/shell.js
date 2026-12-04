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
    var desktop = window.matchMedia('(min-width: 768px)');
    var onChange = function (event) {
      if (event.matches) closeDrawer(false);
    };
    if (desktop.addEventListener) desktop.addEventListener('change', onChange);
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
})();
