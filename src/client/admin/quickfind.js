// Quick find: a native dialog opened from the top bar, with "/" or Ctrl/Cmd+K when no text field
// has focus. Results come from a JSON endpoint and are built with textContent, never HTML.
(function () {
  'use strict';

  var dialog = document.querySelector('[data-quickfind]');
  var openers = document.querySelectorAll('[data-quickfind-open]');
  if (!dialog || typeof dialog.showModal !== 'function' || !openers.length) return;

  var url = dialog.getAttribute('data-url') || '';
  var input = dialog.querySelector('[data-qf-input]');
  var clear = dialog.querySelector('[data-qf-clear]');
  var results = dialog.querySelector('[data-qf-results]');
  var hint = dialog.querySelector('[data-qf-hint]');
  var status = dialog.querySelector('[data-qf-status]');
  var icons = dialog.querySelector('template[data-qf-icons]');
  var button = openers[0];
  var DEBOUNCE = 200;
  var timer = 0;
  var controller = null;
  var sequence = 0;
  var active = -1;

  function isTyping(el) {
    if (!el) return false;
    var tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
  }

  function items() {
    return results.querySelectorAll('[role="option"]');
  }

  function setActive(index) {
    var list = items();
    Array.prototype.forEach.call(list, function (el) {
      el.classList.remove('qf__item--active');
      el.setAttribute('aria-selected', 'false');
    });
    active = index;
    if (index >= 0 && list[index]) {
      list[index].classList.add('qf__item--active');
      list[index].setAttribute('aria-selected', 'true');
      input.setAttribute('aria-activedescendant', list[index].id);
      list[index].scrollIntoView({ block: 'nearest' });
    } else {
      input.removeAttribute('aria-activedescendant');
    }
  }

  function message(text) {
    results.textContent = '';
    hint.textContent = text;
    hint.hidden = false;
    input.setAttribute('aria-expanded', 'false');
    setActive(-1);
  }

  function initials(name) {
    var parts = name.trim().split(/\s+/);
    var first = parts[0] ? parts[0].charAt(0) : '';
    var last = parts.length > 1 ? parts[parts.length - 1].charAt(0) : '';
    return (first + last).toUpperCase();
  }

  function tone(name) {
    var sum = 0;
    for (var i = 0; i < name.length; i += 1) sum += name.charCodeAt(i);
    return (sum % 6) + 1;
  }

  function lead(item) {
    var span = document.createElement('span');
    span.className = 'qf__lead';
    if (item.kind === 'person') {
      span.classList.add('avatar', 'avatar--sm', 'avatar--' + tone(item.title));
      span.textContent = initials(item.title);
      return span;
    }
    var source = icons && icons.content.querySelector('[data-kind="' + item.kind + '"]');
    if (source) span.innerHTML = source.innerHTML;
    return span;
  }

  function render(groups) {
    results.textContent = '';
    var count = 0;
    groups.forEach(function (group) {
      var section = document.createElement('div');
      section.className = 'qf__group';
      section.setAttribute('role', 'group');
      section.setAttribute('aria-label', group.label);
      var label = document.createElement('p');
      label.className = 'qf__label';
      label.textContent = group.label;
      section.appendChild(label);
      group.items.forEach(function (item) {
        var link = document.createElement('a');
        link.className = 'qf__item';
        link.setAttribute('role', 'option');
        link.setAttribute('aria-selected', 'false');
        link.id = 'qf-opt-' + count;
        link.href = item.href;
        link.appendChild(lead(item));
        var text = document.createElement('span');
        text.className = 'qf__text';
        var title = document.createElement('span');
        title.className = 'qf__title';
        title.textContent = item.title;
        var sub = document.createElement('span');
        sub.className = 'qf__sub';
        sub.textContent = item.secondary;
        text.appendChild(title);
        text.appendChild(sub);
        link.appendChild(text);
        section.appendChild(link);
        count += 1;
      });
      results.appendChild(section);
    });
    hint.hidden = true;
    input.setAttribute('aria-expanded', 'true');
    status.textContent = count + (count === 1 ? ' result' : ' results');
    setActive(-1);
  }

  function search() {
    var q = input.value.trim();
    clear.hidden = input.value === '';
    if (controller) controller.abort();
    if (q === '') {
      status.textContent = '';
      message('Type to search pages, content and people.');
      return;
    }
    controller = typeof AbortController === 'function' ? new AbortController() : null;
    sequence += 1;
    var mine = sequence;
    fetch(url + '?q=' + encodeURIComponent(q), {
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
      signal: controller ? controller.signal : undefined,
    })
      .then(function (response) {
        if (mine !== sequence) return null;
        if (response.status === 429) {
          message('Too many searches. Wait a moment and try again.');
          return null;
        }
        if (!response.ok) {
          message('Search is not available right now. Try again in a moment.');
          return null;
        }
        return response.json();
      })
      .then(function (data) {
        if (!data || mine !== sequence) return;
        if (!data.groups || !data.groups.length) {
          message('No matches. Check the spelling or try fewer words.');
          status.textContent = 'No matches';
          return;
        }
        render(data.groups);
      })
      .catch(function (error) {
        if (error && error.name === 'AbortError') return;
        if (mine === sequence) message('Search is not available right now. Try again in a moment.');
      });
  }

  function open() {
    if (dialog.open) return;
    dialog.showModal();
    input.value = '';
    clear.hidden = true;
    message('Type to search pages, content and people.');
    status.textContent = '';
    input.focus();
  }

  function close() {
    if (dialog.open) dialog.close();
  }

  Array.prototype.forEach.call(openers, function (el) {
    el.addEventListener('click', open);
  });
  Array.prototype.forEach.call(dialog.querySelectorAll('[data-qf-close]'), function (el) {
    el.addEventListener('click', close);
  });
  dialog.addEventListener('close', function () {
    window.clearTimeout(timer);
    if (controller) controller.abort();
    sequence += 1;
    button.focus();
  });
  // A click on the backdrop (the dialog element itself) closes it.
  dialog.addEventListener('click', function (event) {
    if (event.target === dialog) close();
  });

  input.addEventListener('input', function () {
    window.clearTimeout(timer);
    clear.hidden = input.value === '';
    timer = window.setTimeout(search, DEBOUNCE);
  });
  clear.addEventListener('click', function () {
    input.value = '';
    search();
    input.focus();
  });
  input.addEventListener('keydown', function (event) {
    var list = items();
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (list.length) setActive((active + 1) % list.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (list.length) setActive(active <= 0 ? list.length - 1 : active - 1);
    } else if (event.key === 'Enter') {
      var target = list[active >= 0 ? active : 0];
      if (target) {
        event.preventDefault();
        window.location.href = target.getAttribute('href');
      }
    }
  });

  document.addEventListener('keydown', function (event) {
    if (dialog.open || event.defaultPrevented) return;
    if (isTyping(document.activeElement)) return;
    var shortcut =
      (event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'k';
    var slash = event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey;
    if (shortcut || slash) {
      event.preventDefault();
      open();
    }
  });
})();
