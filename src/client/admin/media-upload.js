// Media library upload: choose or drop images, send them one at a time with progress, and
// show a plain status for each file. Uploading needs JavaScript; the rest of the screen
// does not.
(function () {
  'use strict';

  var zone = document.querySelector('[data-dropzone]');
  if (!zone) return;

  var url = zone.getAttribute('data-upload-url');
  var token = zone.getAttribute('data-csrf');
  var maxMb = Number(zone.getAttribute('data-max-mb')) || 10;
  var input = document.getElementById('library-upload');
  var list = zone.querySelector('[data-upload-list]');
  var done = zone.querySelector('[data-upload-done]');
  var busy = false;
  var queue = [];
  var succeeded = 0;

  function addItem(name) {
    var item = document.createElement('li');
    item.className = 'upload-item';
    item.setAttribute('data-state', 'waiting');
    var label = document.createElement('span');
    label.textContent = name;
    var status = document.createElement('span');
    status.className = 'text-caption text-muted';
    status.textContent = 'Waiting';
    var bar = document.createElement('progress');
    bar.max = 100;
    bar.value = 0;
    bar.setAttribute('aria-label', 'Upload progress for ' + name);
    item.appendChild(label);
    item.appendChild(bar);
    item.appendChild(status);
    list.appendChild(item);
    return { item: item, status: status, bar: bar };
  }

  function finish(entry, state, text) {
    entry.item.setAttribute('data-state', state);
    entry.status.textContent = text;
    entry.bar.hidden = true;
  }

  function send(file, entry) {
    return new Promise(function (resolve) {
      var form = new FormData();
      form.append('_csrf', token);
      form.append('file', file, file.name);
      var xhr = new XMLHttpRequest();
      xhr.open('POST', url);
      xhr.withCredentials = true;
      xhr.responseType = 'json';
      xhr.upload.addEventListener('progress', function (event) {
        if (event.lengthComputable) {
          entry.bar.value = Math.round((event.loaded / event.total) * 100);
          entry.status.textContent = 'Uploading ' + entry.bar.value + '%';
        }
      });
      xhr.addEventListener('load', function () {
        var body = xhr.response || {};
        if (xhr.status >= 200 && xhr.status < 300 && body.ok) {
          succeeded += 1;
          finish(entry, 'done', body.duplicate ? 'Already in the library' : 'Uploaded');
        } else {
          finish(entry, 'failed', 'Failed: ' + (body.error || 'The upload was refused.'));
        }
        resolve();
      });
      xhr.addEventListener('error', function () {
        finish(entry, 'failed', 'Failed: the connection was interrupted.');
        resolve();
      });
      entry.item.setAttribute('data-state', 'uploading');
      entry.status.textContent = 'Uploading 0%';
      xhr.send(form);
    });
  }

  function run() {
    if (busy) return;
    busy = true;
    var next = function () {
      var job = queue.shift();
      if (!job) {
        busy = false;
        if (succeeded > 0 && done) done.hidden = false;
        return;
      }
      send(job.file, job.entry).then(next);
    };
    next();
  }

  function take(files) {
    Array.prototype.forEach.call(files, function (file) {
      var entry = addItem(file.name);
      if (file.size > maxMb * 1024 * 1024) {
        finish(entry, 'failed', 'Failed: larger than ' + maxMb + ' MB.');
        return;
      }
      queue.push({ file: file, entry: entry });
    });
    run();
  }

  if (input) {
    input.addEventListener('change', function () {
      take(input.files);
      input.value = '';
    });
  }

  ['dragenter', 'dragover'].forEach(function (name) {
    zone.addEventListener(name, function (event) {
      event.preventDefault();
      zone.setAttribute('data-over', 'true');
    });
  });
  ['dragleave', 'drop'].forEach(function (name) {
    zone.addEventListener(name, function (event) {
      event.preventDefault();
      zone.removeAttribute('data-over');
    });
  });
  zone.addEventListener('drop', function (event) {
    if (event.dataTransfer && event.dataTransfer.files) take(event.dataTransfer.files);
  });
})();
