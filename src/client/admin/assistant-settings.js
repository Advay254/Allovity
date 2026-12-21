// Assistant settings: test providers, load and pick models, and drag providers into order.
(function () {
  'use strict';

  function post(url, data) {
    var body = new URLSearchParams();
    Object.keys(data).forEach(function (k) {
      if (data[k]) body.set(k, data[k]);
    });
    return fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: body.toString(),
    })
      .then(function (r) {
        return r.json();
      })
      .catch(function () {
        return { ok: false, message: 'That did not work. Check your connection and try again.' };
      });
  }

  function busy(button, on) {
    var label = button.querySelector('span');
    if (on) {
      button.dataset.before = label.textContent;
      label.textContent = 'Working';
      button.disabled = true;
    } else {
      label.textContent = button.dataset.before || label.textContent;
      button.disabled = false;
    }
  }

  /* Run checks ---------------------------------------------------------------------- */
  var runChecks = document.querySelector('[data-run-checks]');
  if (runChecks) {
    var out = document.querySelector('[data-checks-list]');
    runChecks.addEventListener('click', function () {
      busy(runChecks, true);
      out.textContent = '';
      post(runChecks.getAttribute('data-url'), { _csrf: runChecks.getAttribute('data-csrf') }).then(function (data) {
        busy(runChecks, false);
        if (!data.ok) {
          var li = document.createElement('li');
          li.className = 'checks__row checks__row--fail';
          li.textContent = data.message || 'The checks could not run.';
          out.appendChild(li);
          return;
        }
        data.results.forEach(function (r) {
          var li = document.createElement('li');
          li.className = 'checks__row ' + (r.pass ? 'checks__row--pass' : 'checks__row--fail');
          var mark = document.createElement('strong');
          mark.textContent = r.pass ? 'Pass' : 'Fail';
          var text = document.createElement('span');
          text.textContent = ' ' + r.label + '. ' + r.note;
          li.appendChild(mark);
          li.appendChild(text);
          out.appendChild(li);
        });
      });
    });
  }

  /* The providers list ------------------------------------------------------------------ */
  var list = document.querySelector('[data-prov-list]');
  if (list) {
    list.addEventListener('click', function (event) {
      var button = event.target.closest('[data-test-provider]');
      if (!button) return;
      var card = button.closest('[data-prov]');
      var note = card.querySelector('[data-note]');
      busy(button, true);
      post(list.getAttribute('data-test-url'), {
        _csrf: list.getAttribute('data-csrf'),
        id: button.getAttribute('data-test-provider'),
      }).then(function (data) {
        busy(button, false);
        note.hidden = false;
        note.textContent = data.message || '';
        note.className = 'prov__note' + (data.ok ? ' prov__note--ok' : '');
      });
    });

    // Drag by the handle. Pointer events work for touch and mouse alike.
    var dragging = null;
    list.addEventListener('pointerdown', function (event) {
      var grip = event.target.closest('[data-grip]');
      if (!grip) return;
      dragging = grip.closest('[data-prov]');
      dragging.classList.add('prov--drag');
      grip.setPointerCapture(event.pointerId);
      event.preventDefault();
    });
    list.addEventListener('pointermove', function (event) {
      if (!dragging) return;
      var over = document.elementFromPoint(event.clientX, event.clientY);
      var card = over && over.closest ? over.closest('[data-prov]') : null;
      if (!card || card === dragging || card.parentNode !== list) return;
      var rect = card.getBoundingClientRect();
      var after = event.clientY > rect.top + rect.height / 2;
      list.insertBefore(dragging, after ? card.nextSibling : card);
    });
    function drop() {
      if (!dragging) return;
      dragging.classList.remove('prov--drag');
      dragging = null;
      var ids = Array.prototype.map
        .call(list.querySelectorAll('[data-prov]'), function (c) {
          return c.getAttribute('data-id');
        })
        .join(',');
      post(list.getAttribute('data-reorder-url'), {
        _csrf: list.getAttribute('data-csrf'),
        ids: ids,
      });
    }
    list.addEventListener('pointerup', drop);
    list.addEventListener('pointercancel', drop);
  }

  /* One provider: models and test ------------------------------------------------------- */
  var form = document.querySelector('[data-provider-form]');
  if (!form) return;
  var status = form.querySelector('[data-status]');
  var combo = form.querySelector('[data-combo]');
  var input = form.elements.model;
  var listbox = combo.querySelector('.combo__list');
  var models = [];
  var active = -1;

  function show(message, ok) {
    status.hidden = false;
    status.textContent = message;
    status.className = 'an-note mt-2' + (ok ? ' an-note--ok' : '');
  }

  function fields() {
    return {
      _csrf: form.elements._csrf.value,
      id: form.elements.id ? form.elements.id.value : '',
      baseUrl: form.elements.baseUrl.value,
      apiKey: form.elements.apiKey.value,
      model: form.elements.model.value,
    };
  }

  function close() {
    listbox.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    active = -1;
  }

  function render() {
    var q = input.value.trim().toLowerCase();
    var shown = models
      .filter(function (m) {
        return !q || m.toLowerCase().indexOf(q) !== -1;
      })
      .slice(0, 60);
    listbox.textContent = '';
    if (!shown.length) return close();
    shown.forEach(function (m, i) {
      var li = document.createElement('li');
      li.setAttribute('role', 'option');
      li.className = 'combo__option';
      li.id = 'model-opt-' + i;
      li.textContent = m;
      li.addEventListener('mousedown', function (e) {
        e.preventDefault();
        input.value = m;
        close();
      });
      listbox.appendChild(li);
    });
    listbox.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  }

  function move(step) {
    var options = listbox.querySelectorAll('[role=option]');
    if (!options.length) return;
    active = (active + step + options.length) % options.length;
    options.forEach(function (o, i) {
      o.classList.toggle('combo__option--on', i === active);
      o.setAttribute('aria-selected', i === active ? 'true' : 'false');
    });
    options[active].scrollIntoView({ block: 'nearest' });
    input.setAttribute('aria-activedescendant', options[active].id);
  }

  input.addEventListener('input', function () {
    if (models.length) render();
  });
  input.addEventListener('focus', function () {
    if (models.length) render();
  });
  input.addEventListener('blur', function () {
    setTimeout(close, 120);
  });
  input.addEventListener('keydown', function (e) {
    if (e.key === 'ArrowDown') {
      if (listbox.hidden) render();
      move(1);
      e.preventDefault();
    } else if (e.key === 'ArrowUp') {
      move(-1);
      e.preventDefault();
    } else if (e.key === 'Enter' && active >= 0 && !listbox.hidden) {
      input.value = listbox.querySelectorAll('[role=option]')[active].textContent;
      close();
      e.preventDefault();
    } else if (e.key === 'Escape') {
      close();
    }
  });

  var loadButton = form.querySelector('[data-load-models]');
  loadButton.addEventListener('click', function () {
    busy(loadButton, true);
    post(form.getAttribute('data-models-url'), fields()).then(function (data) {
      busy(loadButton, false);
      if (data.ok && Array.isArray(data.models)) {
        models = data.models;
        input.focus();
        render();
      }
      show(data.message || '', data.ok === true);
    });
  });

  var testButton = form.querySelector('[data-test-connection]');
  testButton.addEventListener('click', function () {
    busy(testButton, true);
    post(form.getAttribute('data-test-url'), fields()).then(function (data) {
      busy(testButton, false);
      show(data.message || '', data.ok === true);
    });
  });
})();
