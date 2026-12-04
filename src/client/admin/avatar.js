// Uploads a profile picture without a full page load. Without this script the same form posts
// normally and the page reloads with the result.
(function () {
  'use strict';
  var form = document.querySelector('[data-avatar-form]');
  if (!form || !window.fetch || !window.FormData) return;
  var input = form.querySelector('input[type="file"]');
  var preview = document.querySelector('[data-avatar-preview]');
  var errorBox = document.querySelector('[data-avatar-error]');
  var maxMb = Number(form.getAttribute('data-max-mb')) || 5;

  function showError(message) {
    if (!errorBox) return;
    errorBox.querySelector('span').textContent = message;
    errorBox.hidden = false;
  }

  form.addEventListener('submit', function (event) {
    var file = input && input.files && input.files[0];
    if (!file) return;
    event.preventDefault();
    if (errorBox) errorBox.hidden = true;
    if (file.size > maxMb * 1024 * 1024) {
      showError('That file is larger than the allowed ' + maxMb + ' MB.');
      return;
    }
    var button = form.querySelector('button[type="submit"]');
    if (button) button.setAttribute('aria-busy', 'true');
    var data = new FormData();
    data.append('file', file);
    fetch(form.getAttribute('data-upload-url'), {
      method: 'POST',
      body: data,
      credentials: 'same-origin',
      headers: { 'X-CSRF-Token': form.getAttribute('data-csrf') || '' },
    })
      .then(function (res) {
        return res.json().catch(function () {
          return { ok: false };
        });
      })
      .then(function (body) {
        if (!body || !body.ok) {
          showError((body && body.error) || 'The picture was not accepted. Try another image.');
          if (button) button.removeAttribute('aria-busy');
          return;
        }
        // The shell shows the new picture and the remove button after a reload.
        window.location.href = window.location.pathname + '?done=picture-changed';
      })
      .catch(function () {
        showError('The picture could not be uploaded. Check your connection and try again.');
        if (button) button.removeAttribute('aria-busy');
      });
  });
  void preview;
})();
