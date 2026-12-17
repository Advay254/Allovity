// Editing helpers for content forms. The forms work without this script, except the
// markdown preview: slug suggestion, character counters, preview toggle and a warning
// before leaving a form with unsaved changes.
(function () {
  'use strict';

  var form = document.querySelector('form[data-content-form]');
  if (!form) return;

  function serialise() {
    var parts = [];
    Array.prototype.forEach.call(form.elements, function (el) {
      if (!el.name || el.name === '_csrf') return;
      if (el.type === 'checkbox') parts.push(el.name + '=' + (el.checked ? '1' : '0'));
      else parts.push(el.name + '=' + el.value);
    });
    return parts.join('&');
  }

  /* Unsaved changes warning ------------------------------------------------------ */
  var initial = serialise();
  var submitting = false;
  form.addEventListener('submit', function () {
    submitting = true;
  });
  window.addEventListener('beforeunload', function (event) {
    if (submitting || serialise() === initial) return;
    event.preventDefault();
    event.returnValue = '';
  });
  window.addEventListener('pageshow', function () {
    submitting = false;
  });

  /* Character counters ------------------------------------------------------------ */
  Array.prototype.forEach.call(form.querySelectorAll('[data-count-for]'), function (counter) {
    var input = document.getElementById(counter.getAttribute('data-count-for'));
    var max = counter.getAttribute('data-max');
    if (!input) return;
    function update() {
      var n = input.value.length;
      var limit = Number(max);
      counter.textContent = n + ' of ' + max;
      counter.classList.toggle('is-near', n >= limit * 0.9 && n <= limit);
      counter.classList.toggle('is-over', n > limit);
    }
    counter.hidden = false;
    input.addEventListener('input', update);
    update();
  });

  /* Slug suggestion: follows the title until the person edits the address ----------- */
  var title = form.querySelector('[data-title-source]');
  var slug = form.querySelector('[data-slug-field]');
  function slugify(text) {
    return text
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/&/g, ' and ')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80)
      .replace(/-+$/g, '');
  }
  if (title && slug && slug.value === '') {
    var touched = false;
    slug.addEventListener('input', function () {
      touched = true;
    });
    title.addEventListener('input', function () {
      if (!touched) slug.value = slugify(title.value);
    });
  }

  /* Markdown preview ------------------------------------------------------------------ */
  var token = form.querySelector('input[name="_csrf"]');
  var url = form.getAttribute('data-preview-url');
  Array.prototype.forEach.call(form.querySelectorAll('[data-preview-toggle]'), function (button) {
    var id = button.getAttribute('data-preview-toggle');
    var input = document.getElementById(id);
    var panel = form.querySelector('[data-preview-for="' + id + '"]');
    if (!input || !panel || !token || !url) return;
    button.hidden = false;
    var open = false;
    var busy = false;

    function show(html, isError) {
      panel.innerHTML = '';
      if (isError) {
        panel.textContent = html;
      } else {
        // The server returns markdown rendered by the same safe function the site uses.
        panel.innerHTML = html;
      }
      panel.hidden = false;
    }

    button.addEventListener('click', function () {
      if (open) {
        open = false;
        panel.hidden = true;
        button.textContent = 'Preview';
        button.setAttribute('aria-expanded', 'false');
        return;
      }
      if (busy) return;
      busy = true;
      var body = new URLSearchParams();
      body.set('_csrf', token.value);
      body.set('text', input.value);
      fetch(url, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: body.toString(),
      })
        .then(function (response) {
          return response.json().then(
            function (json) {
              return { ok: response.ok, json: json };
            },
            function () {
              return { ok: false, json: {} };
            },
          );
        })
        .then(function (result) {
          if (result.ok && typeof result.json.html === 'string') {
            show(result.json.html, false);
          } else {
            show(result.json.error || 'The preview could not be loaded. Try again.', true);
          }
          open = true;
          button.textContent = 'Hide preview';
          button.setAttribute('aria-expanded', 'true');
        })
        .catch(function () {
          show('The preview could not be loaded. Try again.', true);
        })
        .then(function () {
          busy = false;
        });
    });
  });
})();

// Search preview: shows roughly how the page will look in a search result.
(function () {
  'use strict';
  var block = document.querySelector('[data-seo-block]');
  if (!block) return;
  var titleEl = block.querySelector('[data-seo-title]');
  var descEl = block.querySelector('[data-seo-desc]');
  var seoTitle = document.getElementById('f-seoTitle');
  var seoDesc = document.getElementById('f-seoDescription');
  var pageTitle = document.getElementById('f-' + block.getAttribute('data-title-field'));
  function trim(text, max) {
    return text.length > max ? text.slice(0, max - 1).replace(/\s+\S*$/, '') + '...' : text;
  }
  function update() {
    var title =
      (seoTitle && seoTitle.value.trim()) || (pageTitle && pageTitle.value.trim()) || 'Page title';
    var desc =
      (seoDesc && seoDesc.value.trim()) ||
      'No search description yet. Search engines will pick text from the page.';
    titleEl.textContent = trim(title, 60);
    descEl.textContent = trim(desc, 160);
  }
  [seoTitle, seoDesc, pageTitle].forEach(function (el) {
    if (el) el.addEventListener('input', update);
  });
  update();
})();
