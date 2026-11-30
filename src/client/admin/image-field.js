// Image field picker: opens a dialog listing the library, lets the person search, upload or
// choose an image, and writes the chosen image id into the form. Without this script the
// form still works: the saved image stays as it is.
(function () {
  'use strict';

  var fields = document.querySelectorAll('[data-image-field]');
  var dialog = document.getElementById('image-picker');
  if (!fields.length || !dialog || typeof dialog.showModal !== 'function') return;

  var pickerUrl = dialog.getAttribute('data-picker-url');
  var uploadUrl = dialog.getAttribute('data-upload-url');
  var token = dialog.getAttribute('data-csrf');
  var maxMb = Number(dialog.getAttribute('data-max-mb')) || 10;
  var grid = dialog.querySelector('[data-picker-grid]');
  var status = dialog.querySelector('[data-picker-status]');
  var more = dialog.querySelector('[data-picker-more]');
  var search = document.getElementById('picker-search');
  var upload = document.getElementById('picker-upload');

  var current = null;
  var opener = null;
  var page = 1;
  var query = '';
  var loading = false;
  var timer = 0;

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function showPreview(field, item) {
    var preview = field.querySelector('[data-image-preview]');
    preview.textContent = '';
    if (!item) {
      preview.appendChild(el('p', 'text-small text-muted', 'No image selected.'));
      return;
    }
    var img = el('img', 'image-field__thumb');
    img.src = item.thumb;
    img.alt = '';
    img.width = 80;
    img.height = 80;
    var caption = el('p', 'text-small', item.title);
    caption.appendChild(document.createElement('br'));
    caption.appendChild(
      el(
        'span',
        'text-caption text-muted',
        item.decorative ? 'Marked as decorative' : 'Alt text: ' + item.alt,
      ),
    );
    preview.appendChild(img);
    preview.appendChild(caption);
  }

  function choose(item) {
    if (!current) return;
    current.querySelector('[data-image-input]').value = item.id;
    showPreview(current, item);
    dialog.close();
  }

  function card(item) {
    var thumb = el('img', 'image-card__thumb');
    thumb.src = item.thumb;
    thumb.alt = '';
    thumb.width = item.width;
    thumb.height = item.height;
    thumb.loading = 'lazy';
    var title = el('span', 'image-card__title', item.title);
    var meta = el(
      'span',
      'image-card__meta',
      item.needsAlt ? 'Needs alt text first' : item.width + ' x ' + item.height,
    );
    var node;
    if (item.needsAlt) {
      // An image without alt text cannot be used. Send the person to add it.
      node = el('a', 'image-card');
      node.href = item.detail || dialog.getAttribute('data-library-url') + '/' + item.id;
      node.target = '_blank';
      node.rel = 'noopener';
    } else {
      node = el('button', 'image-card');
      node.type = 'button';
      node.addEventListener('click', function () {
        choose(item);
      });
    }
    node.appendChild(thumb);
    node.appendChild(title);
    node.appendChild(meta);
    return node;
  }

  function load(reset) {
    if (loading) return;
    loading = true;
    if (reset) {
      page = 1;
      grid.textContent = '';
    }
    status.textContent = 'Loading images';
    fetch(pickerUrl + '?q=' + encodeURIComponent(query) + '&page=' + page, {
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    })
      .then(function (response) {
        if (!response.ok) throw new Error('failed');
        return response.json();
      })
      .then(function (data) {
        data.items.forEach(function (item) {
          grid.appendChild(card(item));
        });
        status.textContent = grid.children.length ? '' : 'No images found. Upload one above.';
        more.hidden = !data.hasMore;
        page = data.page + 1;
      })
      .catch(function () {
        status.textContent = 'The images could not be loaded. Close this and try again.';
      })
      .then(function () {
        loading = false;
      });
  }

  function uploadOne(file) {
    return new Promise(function (resolve) {
      if (file.size > maxMb * 1024 * 1024) {
        status.textContent = file.name + ' is larger than ' + maxMb + ' MB.';
        resolve(null);
        return;
      }
      var form = new FormData();
      form.append('_csrf', token);
      form.append('file', file, file.name);
      var xhr = new XMLHttpRequest();
      xhr.open('POST', uploadUrl);
      xhr.withCredentials = true;
      xhr.responseType = 'json';
      status.textContent = 'Uploading ' + file.name;
      xhr.addEventListener('load', function () {
        var body = xhr.response || {};
        if (xhr.status >= 200 && xhr.status < 300 && body.ok) resolve(body.asset);
        else {
          status.textContent = file.name + ': ' + (body.error || 'The upload was refused.');
          resolve(null);
        }
      });
      xhr.addEventListener('error', function () {
        status.textContent = file.name + ': the connection was interrupted.';
        resolve(null);
      });
      xhr.send(form);
    });
  }

  Array.prototype.forEach.call(fields, function (field) {
    var chooseButton = field.querySelector('[data-image-choose]');
    var removeButton = field.querySelector('[data-image-remove]');
    chooseButton.hidden = false;
    removeButton.hidden = false;
    chooseButton.addEventListener('click', function () {
      current = field;
      opener = chooseButton;
      dialog.showModal();
      if (!grid.children.length) load(true);
    });
    removeButton.addEventListener('click', function () {
      field.querySelector('[data-image-input]').value = '';
      showPreview(field, null);
      chooseButton.focus();
    });
  });

  dialog.querySelector('[data-picker-close]').addEventListener('click', function () {
    dialog.close();
  });
  dialog.addEventListener('click', function (event) {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener('close', function () {
    if (opener) opener.focus();
  });
  more.addEventListener('click', function () {
    load(false);
  });
  search.addEventListener('input', function () {
    window.clearTimeout(timer);
    timer = window.setTimeout(function () {
      query = search.value.trim();
      load(true);
    }, 250);
  });
  upload.addEventListener('change', function () {
    var files = Array.prototype.slice.call(upload.files);
    upload.value = '';
    // Pick the last uploaded image that can be used, or refresh the list.
    var uploaded = [];
    var runAll = files.reduce(function (promise, file) {
      return promise.then(function () {
        return uploadOne(file).then(function (asset) {
          if (asset) uploaded.push(asset);
        });
      });
    }, Promise.resolve());
    runAll.then(function () {
      if (!uploaded.length) return;
      var usable = uploaded.filter(function (item) {
        return !item.needsAlt;
      });
      if (usable.length === 1 && uploaded.length === 1) {
        choose(usable[0]);
      } else {
        status.textContent =
          uploaded.length +
          ' uploaded.' +
          (usable.length < uploaded.length ? ' Some need alt text before they can be used.' : '');
        load(true);
      }
    });
  });
})();
