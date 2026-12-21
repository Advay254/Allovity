// Icon picker: a searchable dialog over the icon library, with arrow-key navigation.
(function () {
  'use strict';
  document.querySelectorAll('[data-icon-picker]').forEach(function (root) {
    var dialog = root.querySelector('[data-icon-dialog]');
    var openBtn = root.querySelector('[data-icon-open]');
    var value = root.querySelector('[data-icon-value]');
    var search = root.querySelector('[data-icon-search]');
    var grid = root.querySelector('[data-icon-grid]');
    var empty = root.querySelector('[data-icon-empty]');
    var count = root.querySelector('[data-icon-count]');
    var items = Array.prototype.slice.call(grid.querySelectorAll('.icon-grid__item'));
    if (!dialog || typeof dialog.showModal !== 'function') return;

    function visible() {
      return items.filter(function (i) {
        return !i.hidden;
      });
    }
    function focusItem(item) {
      items.forEach(function (i) {
        i.tabIndex = -1;
      });
      item.tabIndex = 0;
      item.focus();
    }
    function filter() {
      var terms = search.value.toLowerCase().split(/\s+/).filter(Boolean);
      var shown = 0;
      items.forEach(function (i) {
        var hay = i.getAttribute('data-find');
        var ok = terms.every(function (t) {
          return hay.indexOf(t) !== -1;
        });
        i.hidden = !ok;
        if (ok) shown += 1;
      });
      empty.hidden = shown !== 0;
      count.textContent = shown + (shown === 1 ? ' icon' : ' icons');
    }
    function pick(item) {
      value.value = item.getAttribute('data-name');
      root.querySelector('[data-icon-preview] use').setAttribute('href', '#ph-' + value.value);
      root.querySelector('[data-icon-current]').textContent = item.getAttribute('data-label');
      items.forEach(function (i) {
        i.setAttribute('aria-selected', i === item ? 'true' : 'false');
      });
      value.dispatchEvent(new Event('input', { bubbles: true }));
      value.dispatchEvent(new Event('change', { bubbles: true }));
      dialog.close();
      openBtn.focus();
    }
    function columns() {
      var list = visible();
      if (list.length < 2) return 1;
      var top = list[0].offsetTop;
      var n = 0;
      while (n < list.length && list[n].offsetTop === top) n += 1;
      return Math.max(1, n);
    }

    openBtn.addEventListener('click', function () {
      search.value = '';
      filter();
      dialog.showModal();
      var selected = items.filter(function (i) {
        return i.getAttribute('aria-selected') === 'true';
      })[0];
      if (selected) {
        selected.tabIndex = 0;
        selected.scrollIntoView({ block: 'center' });
      }
      search.focus();
    });
    root.querySelector('[data-icon-close]').addEventListener('click', function () {
      dialog.close();
      openBtn.focus();
    });
    dialog.addEventListener('click', function (e) {
      if (e.target === dialog) dialog.close();
    });
    search.addEventListener('input', filter);
    search.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') {
        var v = visible();
        if (v.length) {
          e.preventDefault();
          focusItem(v[0]);
        }
      }
    });
    grid.addEventListener('click', function (e) {
      var item = e.target.closest('.icon-grid__item');
      if (item) pick(item);
    });
    grid.addEventListener('keydown', function (e) {
      var item = e.target.closest('.icon-grid__item');
      if (!item) return;
      var list = visible();
      var at = list.indexOf(item);
      var cols = columns();
      var next = -1;
      if (e.key === 'ArrowRight') next = at + 1;
      else if (e.key === 'ArrowLeft') next = at - 1;
      else if (e.key === 'ArrowDown') next = at + cols;
      else if (e.key === 'ArrowUp') next = at - cols;
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = list.length - 1;
      else return;
      e.preventDefault();
      if (next < 0 && e.key === 'ArrowUp') search.focus();
      else if (next >= 0 && next < list.length) focusItem(list[next]);
    });
  });
})();
