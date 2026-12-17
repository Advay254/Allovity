// Prevents double submission: after a form is sent, its submit buttons are disabled and
// marked busy. The page is replaced by the response, so nothing needs to be re-enabled,
// except when the browser restores the page from its back/forward cache.
(function () {
  'use strict';

  function lock(form) {
    Array.prototype.forEach.call(form.querySelectorAll('button[type="submit"]'), function (button) {
      button.setAttribute('aria-busy', 'true');
      button.setAttribute('aria-disabled', 'true');
    });
    form.setAttribute('data-submitting', 'true');
  }

  function unlock(form) {
    Array.prototype.forEach.call(form.querySelectorAll('button[type="submit"]'), function (button) {
      button.removeAttribute('aria-busy');
      button.removeAttribute('aria-disabled');
    });
    form.removeAttribute('data-submitting');
  }

  Array.prototype.forEach.call(
    document.querySelectorAll('form[data-submit-once]'),
    function (form) {
      form.addEventListener('submit', function (event) {
        if (form.getAttribute('data-submitting') === 'true') {
          event.preventDefault();
          return;
        }
        lock(form);
      });
    },
  );

  window.addEventListener('pageshow', function (event) {
    if (!event.persisted) return;
    Array.prototype.forEach.call(document.querySelectorAll('form[data-submit-once]'), unlock);
  });

  /* App-style forms ---------------------------------------------------------------------------
     Auto-growing text areas, a dirty state in the action bar, "Next" between single-line
     fields, and the first invalid field scrolled into view. Forms work without any of it. */
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function grow(area) {
    area.style.height = 'auto';
    area.style.height = area.scrollHeight + 2 + 'px';
  }

  function serialise(form) {
    var parts = [];
    Array.prototype.forEach.call(form.elements, function (el) {
      if (!el.name || el.name === '_csrf' || el.type === 'button' || el.type === 'submit') return;
      if (el.type === 'checkbox' || el.type === 'radio')
        parts.push(el.name + '=' + (el.checked ? '1' : '0'));
      else parts.push(el.name + '=' + el.value);
    });
    return parts.join('&');
  }

  Array.prototype.forEach.call(document.querySelectorAll('form[data-app-form]'), function (form) {
    // Text areas follow their content, so they never show a small inner scroll bar.
    Array.prototype.forEach.call(
      form.querySelectorAll('textarea.field__input--area'),
      function (area) {
        grow(area);
        area.addEventListener('input', function () {
          grow(area);
        });
        // A closed group measures as zero, so grow again when it opens.
        var group = area.closest('details');
        if (group)
          group.addEventListener('toggle', function () {
            grow(area);
          });
      },
    );
    window.addEventListener('resize', function () {
      Array.prototype.forEach.call(form.querySelectorAll('textarea.field__input--area'), grow);
    });

    // Keyboard: "Next" moves on, "Done" on the last single-line field submits.
    var singles = Array.prototype.filter.call(
      form.querySelectorAll('input.field__input'),
      function (el) {
        return !el.disabled && /^(text|email|url|number|tel|search|password|date)$/.test(el.type);
      },
    );
    singles.forEach(function (el, index) {
      if (!el.getAttribute('enterkeyhint'))
        el.setAttribute('enterkeyhint', index === singles.length - 1 ? 'done' : 'next');
      el.addEventListener('keydown', function (event) {
        if (event.key !== 'Enter' || event.isComposing || index === singles.length - 1) return;
        event.preventDefault();
        singles[index + 1].focus();
      });
    });

    // Unsaved changes: a small label in the action bar and a warning before leaving.
    var initial = serialise(form);
    var bar = form.querySelector('.actionbar');
    var state = null;
    if (bar) {
      state = document.createElement('p');
      state.className = 'actionbar__state';
      state.hidden = true;
      state.setAttribute('role', 'status');
      state.appendChild(document.createElement('span')).className = 'actionbar__dot';
      state.appendChild(document.createTextNode('Unsaved changes'));
      bar.insertBefore(state, bar.firstChild);
    }
    var sending = false;
    var dirty = false;
    var refresh = function () {
      dirty = serialise(form) !== initial;
      if (state) state.hidden = !dirty;
      if (bar) bar.classList.toggle('is-dirty', dirty);
    };
    form.addEventListener('input', refresh);
    form.addEventListener('change', refresh);
    form.addEventListener('submit', function () {
      sending = true;
    });
    window.addEventListener('beforeunload', function (event) {
      if (sending || !dirty) return;
      event.preventDefault();
      event.returnValue = '';
    });
    window.addEventListener('pageshow', function () {
      sending = false;
    });

    // The first invalid field is brought into view, opened if it is in a closed group, and shaken.
    var bad = form.querySelector('[aria-invalid="true"]');
    if (bad) {
      var group = bad.closest('details');
      if (group) group.open = true;
      window.setTimeout(function () {
        bad.scrollIntoView({ block: 'center', behavior: reduce ? 'auto' : 'smooth' });
        bad.focus({ preventScroll: true });
        if (!reduce) {
          bad.classList.add('is-shake');
          bad.addEventListener(
            'animationend',
            function () {
              bad.classList.remove('is-shake');
            },
            { once: true },
          );
        }
      }, 60);
    }
  });
})();
