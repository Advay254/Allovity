// Site search: Ctrl or Cmd K, or the search button. It asks /search.json, which reads the same
// published-content index the chat uses. No AI, no tokens. Results are plain links.
(function () {
  'use strict';
  const openers = document.querySelectorAll('[data-search-open]');
  let dialog = null;
  let input;
  let list;
  let status;
  let timer = 0;
  let controller = null;
  let returnTo = null;

  function el(t, c, text) {
    const n = document.createElement(t);
    if (c) n.className = c;
    if (text !== undefined) n.textContent = text;
    return n;
  }
  function build() {
    dialog = document.createElement('dialog');
    dialog.className = 'search-dialog';
    dialog.setAttribute('aria-label', 'Search the site');
    const box = el('div', 'search-dialog__box');
    input = el('input', 'search-dialog__input');
    input.type = 'search';
    input.placeholder = 'Search this site';
    input.setAttribute('aria-label', 'Search this site');
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-expanded', 'false');
    input.setAttribute('aria-controls', 'search-results');
    status = el('p', 'search-dialog__status', 'Type at least two letters.');
    status.setAttribute('aria-live', 'polite');
    list = el('ul', 'search-dialog__list');
    list.id = 'search-results';
    list.setAttribute('role', 'listbox');
    const close = el('button', 'search-dialog__close', 'Close');
    close.type = 'button';
    close.addEventListener('click', () => dialog.close());
    const head = el('div', 'search-dialog__head');
    head.appendChild(input);
    head.appendChild(close);
    box.appendChild(head);
    box.appendChild(status);
    box.appendChild(list);
    dialog.appendChild(box);
    document.body.appendChild(dialog);
    dialog.addEventListener('click', (e) => {
      if (e.target === dialog) dialog.close();
    });
    dialog.addEventListener('close', () => {
      if (controller) controller.abort();
      document.documentElement.classList.remove('search-open');
      if (returnTo && returnTo.focus) returnTo.focus();
    });
    input.addEventListener('input', () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(run, 160);
    });
    input.addEventListener('keydown', (e) => {
      const items = list.querySelectorAll('a');
      if (e.key === 'Escape') {
        e.preventDefault();
        dialog.close();
      } else if (e.key === 'ArrowDown' && items.length) {
        e.preventDefault();
        items[0].focus();
      } else if (e.key === 'Enter' && items.length) {
        e.preventDefault();
        window.location.href = items[0].href;
      }
    });
    list.addEventListener('keydown', (e) => {
      const items = Array.prototype.slice.call(list.querySelectorAll('a'));
      const at = items.indexOf(document.activeElement);
      if (e.key === 'ArrowDown' && at < items.length - 1) {
        e.preventDefault();
        items[at + 1].focus();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (at > 0) items[at - 1].focus();
        else input.focus();
      }
    });
  }
  function show(results, q) {
    list.textContent = '';
    input.setAttribute('aria-expanded', results.length ? 'true' : 'false');
    status.textContent = results.length
      ? results.length + (results.length === 1 ? ' result' : ' results')
      : 'Nothing found for "' + q + '". Try a simpler word, or ask the chat.';
    results.forEach((r) => {
      const li = el('li', 'search-dialog__item');
      li.setAttribute('role', 'option');
      const a = el('a', 'search-dialog__link');
      a.href = r.url;
      a.appendChild(el('strong', '', r.title));
      if (r.heading) a.appendChild(el('span', 'search-dialog__where', r.heading));
      a.appendChild(el('span', 'search-dialog__snippet', r.snippet));
      li.appendChild(a);
      list.appendChild(li);
    });
  }
  function run() {
    const q = input.value.replace(/\s+/g, ' ').trim();
    if (controller) controller.abort();
    if (q.length < 2) {
      list.textContent = '';
      status.textContent = 'Type at least two letters.';
      return;
    }
    controller = new AbortController();
    status.textContent = 'Searching';
    fetch('/search.json?q=' + encodeURIComponent(q), { signal: controller.signal, credentials: 'same-origin' })
      .then((r) => r.json())
      .then((d) => show(Array.isArray(d.results) ? d.results : [], q))
      .catch((e) => {
        if (e && e.name !== 'AbortError') status.textContent = 'Search is not available right now.';
      });
  }
  function open() {
    if (!dialog) build();
    if (dialog.open) return;
    returnTo = document.activeElement;
    document.documentElement.classList.add('search-open');
    dialog.showModal();
    input.value = '';
    list.textContent = '';
    status.textContent = 'Type at least two letters.';
    input.focus();
  }
  if (typeof HTMLDialogElement === 'undefined') {
    openers.forEach((o) => (o.hidden = true));
    return;
  }
  openers.forEach((o) => o.addEventListener('click', open));
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) {
      const t = e.target;
      if (t && t.closest && t.closest('input, textarea, [contenteditable]') && !(dialog && dialog.contains(t))) return;
      e.preventDefault();
      open();
    }
  });
})();
