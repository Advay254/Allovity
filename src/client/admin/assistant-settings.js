// Assistant settings: load the model list and test the connection without leaving the page.
(function () {
  'use strict';

  var form = document.querySelector('[data-assistant-form]');
  if (!form) return;
  var status = form.querySelector('[data-assistant-status]');
  var list = form.querySelector('[data-model-list]');
  var loadButton = form.querySelector('[data-load-models]');
  var testButton = form.querySelector('[data-test-assistant]');

  function show(message, ok) {
    status.hidden = false;
    status.textContent = message;
    status.className = 'an-note mt-2' + (ok ? ' an-note--ok' : '');
  }

  function post(url, button) {
    var body = new URLSearchParams();
    ['_csrf', 'baseUrl', 'apiKey', 'model'].forEach(function (name) {
      var input = form.elements[name];
      if (input && input.value) body.set(name, input.value);
    });
    var label = button.querySelector('span');
    var before = label.textContent;
    button.disabled = true;
    label.textContent = 'Working';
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
      })
      .then(function (data) {
        button.disabled = false;
        label.textContent = before;
        return data;
      });
  }

  loadButton.addEventListener('click', function () {
    post(form.getAttribute('data-models-url'), loadButton).then(function (data) {
      if (data.ok && Array.isArray(data.models)) {
        list.textContent = '';
        data.models.forEach(function (id) {
          var option = document.createElement('option');
          option.value = id;
          list.appendChild(option);
        });
      }
      show(data.message || '', data.ok === true);
    });
  });

  testButton.addEventListener('click', function () {
    post(form.getAttribute('data-test-url'), testButton).then(function (data) {
      show(data.message || '', data.ok === true);
    });
  });
})();
