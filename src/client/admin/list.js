// Filters and search update the list in place. Without this script the toolbar is a plain
// GET form with an Apply button, so everything still works.
(function () {
  'use strict';

  var form = document.querySelector('form[data-live-list]');
  var region = document.querySelector('[data-list-region]');
  if (!form || !region || !window.fetch || !window.URL) return;

  var search = form.querySelector('[data-search]');
  var input = form.querySelector('input[type="search"]');
  var clear = form.querySelector('[data-search-clear]');
  var timer = null;
  var controller = null;

  function setFilled() {
    if (search && input) search.setAttribute('data-filled', input.value !== '' ? 'true' : 'false');
  }

  function urlFor(extra) {
    var url = new URL(
      form.getAttribute('action') || window.location.pathname,
      window.location.href,
    );
    var data = new FormData(form);
    data.forEach(function (value, key) {
      if (typeof value === 'string' && value !== '' && key !== '_csrf')
        url.searchParams.set(key, value);
    });
    if (extra)
      Object.keys(extra).forEach(function (k) {
        url.searchParams.set(k, extra[k]);
      });
    return url;
  }

  function load(url, keepFocus) {
    if (controller) controller.abort();
    controller = new AbortController();
    region.setAttribute('data-loading', 'true');
    if (search) search.setAttribute('data-busy', 'true');
    fetch(url.toString(), {
      headers: { 'X-Requested-With': 'fragment' },
      credentials: 'same-origin',
      signal: controller.signal,
    })
      .then(function (res) {
        if (!res.ok) throw new Error('bad');
        return res.text();
      })
      .then(function (html) {
        var doc = new DOMParser().parseFromString(html, 'text/html');
        var next = doc.querySelector('[data-list-region]');
        if (!next) throw new Error('bad');
        region.innerHTML = next.innerHTML;
        document.documentElement.classList.add('no-enter');
        history.replaceState(null, '', url.pathname + url.search);
        document.dispatchEvent(new CustomEvent('admin:content'));
      })
      .catch(function (error) {
        if (error && error.name === 'AbortError') return;
        region.innerHTML =
          '<div class="list-error" role="alert">The list could not be updated. Check your connection and try again.</div>';
      })
      .then(function () {
        region.removeAttribute('data-loading');
        if (search) search.removeAttribute('data-busy');
        if (keepFocus && input) input.focus();
      });
  }

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    window.clearTimeout(timer);
    load(urlFor(), true);
  });

  if (input) {
    input.addEventListener('input', function () {
      setFilled();
      window.clearTimeout(timer);
      timer = window.setTimeout(function () {
        load(urlFor(), true);
      }, 250);
    });
  }
  if (clear && input) {
    clear.addEventListener('click', function () {
      input.value = '';
      setFilled();
      load(urlFor(), true);
    });
  }

  // Chips are links that carry the current search along.
  form.addEventListener('click', function (event) {
    var chip = event.target.closest ? event.target.closest('[data-chip]') : null;
    if (!chip) return;
    event.preventDefault();
    var url = new URL(chip.getAttribute('href'), window.location.href);
    if (input && input.value) url.searchParams.set('q', input.value);
    var chips = form.querySelectorAll('[data-chip]');
    Array.prototype.forEach.call(chips, function (c) {
      c.setAttribute('aria-current', c === chip ? 'true' : 'false');
    });
    load(url, false);
  });

  // Pager links inside the region.
  region.addEventListener('click', function (event) {
    var link = event.target.closest ? event.target.closest('[data-page-link]') : null;
    if (!link) return;
    event.preventDefault();
    load(new URL(link.getAttribute('href'), window.location.href), false);
  });

  setFilled();
})();
