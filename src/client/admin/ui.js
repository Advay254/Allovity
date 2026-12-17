// Small enhancements shared by every admin screen. Each one works without JavaScript first:
// password fields stay hidden, times show as UTC text, accordions use the native element.
(function () {
  'use strict';

  /* Copy to clipboard: the field next to the button is selected, so it still works by hand. */
  Array.prototype.forEach.call(document.querySelectorAll('[data-copy-button]'), function (button) {
    var box = button.parentNode;
    var source = box && box.querySelector('[data-copy-source]');
    if (!source) return;
    var label = button.querySelector('span');
    var before = label ? label.textContent : '';
    button.addEventListener('click', function () {
      source.focus();
      source.select();
      var done = function () {
        if (label) label.textContent = 'Copied';
        window.setTimeout(function () {
          if (label) label.textContent = before;
        }, 1800);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(source.value).then(done, function () {});
      } else {
        try {
          if (document.execCommand('copy')) done();
        } catch (e) {
          /* the text stays selected */
        }
      }
    });
  });

  /* Password show and hide ------------------------------------------------------------- */
  function hideAll() {
    Array.prototype.forEach.call(document.querySelectorAll('[data-pw]'), function (wrap) {
      var input = wrap.querySelector('input');
      var button = wrap.querySelector('[data-pw-toggle]');
      if (!input || !button) return;
      input.type = 'password';
      button.setAttribute('aria-pressed', 'false');
      button.setAttribute('aria-label', 'Show password');
    });
  }

  Array.prototype.forEach.call(document.querySelectorAll('[data-pw]'), function (wrap) {
    var input = wrap.querySelector('input');
    var button = wrap.querySelector('[data-pw-toggle]');
    var caps = wrap.querySelector('[data-pw-caps]');
    if (!input || !button) return;
    button.addEventListener('click', function () {
      var show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      button.setAttribute('aria-pressed', show ? 'true' : 'false');
      button.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
      input.focus();
    });
    if (caps) {
      var check = function (event) {
        if (typeof event.getModifierState !== 'function') return;
        caps.hidden = !event.getModifierState('CapsLock');
      };
      input.addEventListener('keydown', check);
      input.addEventListener('keyup', check);
      input.addEventListener('blur', function () {
        caps.hidden = true;
      });
    }
  });

  Array.prototype.forEach.call(document.querySelectorAll('form'), function (form) {
    form.addEventListener('submit', hideAll);
  });
  window.addEventListener('pageshow', function (event) {
    if (event.persisted) hideAll();
  });

  /* Light password hints (never a replacement for server checks) ------------------------ */
  Array.prototype.forEach.call(document.querySelectorAll('[data-pw-hints]'), function (box) {
    var form = box.closest('form');
    if (!form) return;
    var first = form.querySelector('[data-pw-new]');
    var second = form.querySelector('[data-pw-confirm]');
    var len = box.querySelector('[data-hint="length"]');
    var same = box.querySelector('[data-hint="match"]');
    if (!first || !second || !len || !same) return;
    var min = Number(box.getAttribute('data-min')) || 12;
    var update = function () {
      len.setAttribute('data-state', first.value.length >= min ? 'ok' : 'todo');
      same.setAttribute(
        'data-state',
        second.value !== '' && second.value === first.value ? 'ok' : 'todo',
      );
    };
    first.addEventListener('input', update);
    second.addEventListener('input', update);
    update();
  });

  /* Toasts: close button and a 5 second timer ------------------------------------------- */
  Array.prototype.forEach.call(document.querySelectorAll('[data-toast]'), function (toast) {
    var close = function () {
      if (toast.parentNode) toast.parentNode.removeChild(toast);
    };
    var button = toast.querySelector('[data-toast-close]');
    if (button) button.addEventListener('click', close);
    window.setTimeout(close, 5000);
  });

  /* Failed sign-in: focus, shake once, red outline stays ---------------------------------- */
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  Array.prototype.forEach.call(document.querySelectorAll('[data-fail-focus]'), function (field) {
    field.focus();
  });
  if (!reduce) {
    Array.prototype.forEach.call(document.querySelectorAll('[data-shake]'), function (box) {
      box.classList.add('shake');
      box.addEventListener('animationend', function () {
        box.classList.remove('shake');
      });
    });
  }

  /* Live countdown on a throttled sign-in -------------------------------------------------- */
  var countdown = document.querySelector('[data-countdown]');
  if (countdown) {
    var left = Number(countdown.getAttribute('data-countdown')) || 0;
    var label = function () {
      var m = Math.floor(left / 60);
      var s = left % 60;
      countdown.textContent = m > 0 ? m + ' min ' + s + ' s' : s + ' s';
    };
    label();
    var timer = window.setInterval(function () {
      left -= 1;
      if (left <= 0) {
        window.clearInterval(timer);
        countdown.textContent = 'now. You can try again';
        return;
      }
      label();
    }, 1000);
  }

  /* Local time ---------------------------------------------------------------------------------- */
  var rtf =
    typeof Intl !== 'undefined' && Intl.RelativeTimeFormat
      ? new Intl.RelativeTimeFormat('en', { numeric: 'auto' })
      : null;
  function relative(date) {
    var seconds = Math.round((date.getTime() - Date.now()) / 1000);
    var abs = Math.abs(seconds);
    if (!rtf) return null;
    if (abs < 45) return 'just now';
    if (abs < 3600) return rtf.format(Math.round(seconds / 60), 'minute');
    if (abs < 86400) return rtf.format(Math.round(seconds / 3600), 'hour');
    if (abs < 86400 * 7) return rtf.format(Math.round(seconds / 86400), 'day');
    return null;
  }
  function upgradeTimes(root) {
    Array.prototype.forEach.call(root.querySelectorAll('time[data-local]'), function (node) {
      var date = new Date(node.getAttribute('datetime') || '');
      if (isNaN(date.getTime())) return;
      var full = date.toLocaleString(undefined, {
        dateStyle: 'medium',
        timeStyle: 'short',
      });
      node.setAttribute('title', full);
      var rel = relative(date);
      node.textContent = rel || date.toLocaleDateString(undefined, { dateStyle: 'medium' });
      if (!rel && node.hasAttribute('data-with-time')) node.textContent = full;
    });
  }
  upgradeTimes(document);
  document.addEventListener('admin:content', function () {
    upgradeTimes(document);
  });

  /* Exclusive accordion: the native name attribute does it in modern browsers ------------------ */
  Array.prototype.forEach.call(document.querySelectorAll('[data-accordion]'), function (acc) {
    var items = acc.querySelectorAll('details');
    Array.prototype.forEach.call(items, function (item) {
      item.addEventListener('toggle', function () {
        if (!item.open) return;
        Array.prototype.forEach.call(items, function (other) {
          if (other !== item) other.open = false;
        });
      });
    });
  });
})();
