// The site assistant. A chat that talks only to this site's own /assistant/chat.
// Everything shown is built with textContent and DOM nodes, never as markup. The conversation
// lives in this tab's session storage: it survives a refresh and is gone on New chat or when
// the tab closes. Limits and off-topic strikes are counted on the server, never here.
(function () {
  'use strict';

  const tag = document.currentScript || document.querySelector('script[data-name]');
  const attr = (n, d) => (tag && tag.getAttribute(n)) || d;
  const name = attr('data-name', 'Assistant');
  const intro = attr('data-intro', 'Ask us about our services, how we work or how to get started.');
  const MAX = Number(attr('data-max', '300')) || 300;
  let topics = [];
  try {
    topics = JSON.parse(attr('data-topics', '[]')).filter((t) => typeof t === 'string').slice(0, 4);
  } catch (e) {
    topics = [];
  }
  const KEY = 'site-assistant-v3';
  const WINDOW = 8;
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  let transcript = []; // { role, content, blocks? }
  let summary = '';
  let summarized = 0;
  let busy = false;
  let controller = null;
  let left = null; // messages left this hour, when the server has said
  let blockedUntil = 0;
  let stickToBottom = true;

  /* Storage ------------------------------------------------------------------------------ */
  function load() {
    try {
      const p = JSON.parse(window.sessionStorage.getItem(KEY) || 'null');
      if (p && Array.isArray(p.m)) {
        transcript = p.m
          .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
          .slice(-40);
        summary = typeof p.s === 'string' ? p.s.slice(0, 700) : '';
        summarized = Math.min(Number(p.n) || 0, transcript.length);
      }
    } catch (e) {
      transcript = [];
    }
  }
  function save() {
    try {
      window.sessionStorage.setItem(KEY, JSON.stringify({ m: transcript.slice(-40), s: summary, n: summarized }));
    } catch (e) {
      /* works without it */
    }
  }
  function clearStorage() {
    try {
      window.sessionStorage.removeItem(KEY);
    } catch (e) {
      /* ignore */
    }
  }

  /* Helpers ------------------------------------------------------------------------------ */
  const NS = 'http://www.w3.org/2000/svg';
  function el(t, cls, text) {
    const n = document.createElement(t);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }
  const ICONS = {
    chat: 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z',
    close: 'M18 6 6 18M6 6l12 12',
    plus: 'M12 5v14M5 12h14',
    arrow: 'M12 19V5M5 12l7-7 7 7',
    stop: 'M7 7h10v10H7z',
    copy: 'M9 9h10v10H9zM5 15V5h10',
    refresh: 'M3 12a9 9 0 0 1 15.5-6.2L21 8M21 3v5h-5M21 12a9 9 0 0 1-15.5 6.2L3 16M3 21v-5h5',
    down: 'M6 9l6 6 6-6',
    check: 'M5 12l5 5 9-10',
    link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
    mail: 'M4 6h16v12H4zM4 7l8 6 8-6',
  };
  function icon(key, cls) {
    const s = document.createElementNS(NS, 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    s.setAttribute('fill', key === 'stop' ? 'currentColor' : 'none');
    s.setAttribute('stroke', 'currentColor');
    s.setAttribute('stroke-width', '2');
    s.setAttribute('stroke-linecap', 'round');
    s.setAttribute('stroke-linejoin', 'round');
    s.setAttribute('aria-hidden', 'true');
    s.setAttribute('class', 'sa-i' + (cls ? ' ' + cls : ''));
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', ICONS[key]);
    s.appendChild(p);
    return s;
  }
  function iconButton(cls, key, label) {
    const b = el('button', cls);
    b.type = 'button';
    b.setAttribute('aria-label', label);
    b.appendChild(icon(key));
    return b;
  }
  function brandMark() {
    const m = el('span', 'sa-mark');
    m.setAttribute('aria-hidden', 'true');
    m.appendChild(icon('chat'));
    return m;
  }
  const safeUrl = (u) =>
    typeof u === 'string' && u.length < 300 && ((u[0] === '/' && u[1] !== '/') || /^https:\/\//i.test(u));

  /* Safe markdown: bold, lists and links only, as DOM nodes --------------------------------- */
  function inline(parent, text) {
    const re = /(\*\*([^*]+)\*\*|\[([^\]]+)\]\(([^)\s]+)\)|__([^_]+)__)/g;
    let last = 0;
    let m;
    while ((m = re.exec(text))) {
      if (m.index > last) parent.appendChild(document.createTextNode(text.slice(last, m.index)));
      if (m[2] || m[5]) parent.appendChild(el('strong', '', m[2] || m[5]));
      else if (safeUrl(m[4])) {
        const a = el('a', 'sa-link', m[3]);
        a.href = m[4];
        if (m[4][0] !== '/') {
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
        }
        parent.appendChild(a);
      } else parent.appendChild(document.createTextNode(m[3]));
      last = m.index + m[0].length;
    }
    if (last < text.length) parent.appendChild(document.createTextNode(text.slice(last)));
  }
  function render(target, text) {
    target.textContent = '';
    const clean = String(text)
      .replace(/```\w*\n?/g, '')
      .replace(/^#{1,6}\s+/gm, '')
      .replace(/(^|[^*])\*([^*\n]+)\*(?=[\s.,;:!?]|$)/g, '$1$2');
    let list = null;
    clean.split('\n').forEach((line) => {
      const li = /^\s*(?:[-*\u2022]|\d+[.)])\s+(.*)$/.exec(line);
      if (li) {
        if (!list) {
          list = el(/^\s*\d/.test(line) ? 'ol' : 'ul', 'sa-list');
          target.appendChild(list);
        }
        inline(list.appendChild(el('li')), li[1]);
        return;
      }
      list = null;
      if (line.trim()) inline(target.appendChild(el('p', 'sa-p')), line.trim());
    });
  }

  /* Elements ------------------------------------------------------------------------------- */
  const launcher = el('button', 'sa-launch');
  launcher.type = 'button';
  launcher.setAttribute('aria-haspopup', 'dialog');
  launcher.setAttribute('aria-expanded', 'false');
  launcher.setAttribute('aria-label', 'Open chat with ' + name);
  launcher.appendChild(icon('chat', 'sa-launch__icon'));
  launcher.appendChild(el('span', 'sa-launch__text', 'Ask us'));

  const nudge = el('div', 'sa-nudge');
  nudge.hidden = true;
  const nudgeText = el('button', 'sa-nudge__text', 'Questions? Ask us anything.');
  nudgeText.type = 'button';
  const nudgeClose = iconButton('sa-nudge__close', 'close', 'Dismiss');
  nudge.appendChild(nudgeText);
  nudge.appendChild(nudgeClose);

  const panel = el('div', 'sa-panel');
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', name);
  panel.setAttribute('aria-modal', 'true');
  panel.hidden = true;

  const head = el('div', 'sa-head');
  head.appendChild(brandMark());
  const titles = el('div', 'sa-head__titles');
  titles.appendChild(el('p', 'sa-title', name));
  titles.appendChild(el('p', 'sa-sub', 'Answers from this website'));
  head.appendChild(titles);
  const newChat = iconButton('sa-btn', 'plus', 'New chat');
  const close = iconButton('sa-btn', 'close', 'Close chat');
  head.appendChild(newChat);
  head.appendChild(close);

  const confirmBar = el('div', 'sa-confirm');
  confirmBar.hidden = true;
  confirmBar.appendChild(el('span', '', 'Start a new chat? This clears the conversation.'));
  const confirmNo = el('button', 'sa-confirm__btn', 'Keep');
  confirmNo.type = 'button';
  const confirmYes = el('button', 'sa-confirm__btn sa-confirm__btn--go', 'New chat');
  confirmYes.type = 'button';
  confirmBar.appendChild(confirmNo);
  confirmBar.appendChild(confirmYes);

  const logWrap = el('div', 'sa-logwrap');
  const log = el('div', 'sa-log');
  log.setAttribute('role', 'log');
  log.setAttribute('aria-live', 'polite');
  log.setAttribute('aria-relevant', 'additions text');
  log.tabIndex = 0;
  const toLatest = iconButton('sa-latest', 'down', 'Scroll to the latest message');
  toLatest.hidden = true;
  logWrap.appendChild(log);
  logWrap.appendChild(toLatest);

  const quota = el('p', 'sa-quota');
  quota.hidden = true;
  const form = el('form', 'sa-form');
  const input = el('textarea', 'sa-input');
  input.rows = 1;
  input.maxLength = MAX;
  input.setAttribute('aria-label', 'Your message');
  input.setAttribute('enterkeyhint', 'send');
  input.placeholder = 'Ask a question';
  const counter = el('span', 'sa-count');
  counter.hidden = true;
  const send = iconButton('sa-send', 'arrow', 'Send message');
  send.type = 'submit';
  const stop = iconButton('sa-send sa-send--stop', 'stop', 'Stop');
  stop.hidden = true;
  form.appendChild(input);
  form.appendChild(counter);
  form.appendChild(send);
  form.appendChild(stop);
  const note = el('p', 'sa-note', 'Check anything important with us directly.');

  panel.appendChild(head);
  panel.appendChild(confirmBar);
  panel.appendChild(logWrap);
  panel.appendChild(quota);
  panel.appendChild(form);
  panel.appendChild(note);
  document.body.appendChild(launcher);
  document.body.appendChild(nudge);
  document.body.appendChild(panel);

  /* Scrolling -------------------------------------------------------------------------------- */
  function atBottom() {
    return log.scrollHeight - log.scrollTop - log.clientHeight < 40;
  }
  function scrollDown(force) {
    if (force || stickToBottom) log.scrollTop = log.scrollHeight;
  }
  log.addEventListener('scroll', () => {
    stickToBottom = atBottom();
    toLatest.hidden = stickToBottom || transcript.length === 0;
  });
  toLatest.addEventListener('click', () => {
    stickToBottom = true;
    log.scrollTo({ top: log.scrollHeight, behavior: reduceMotion ? 'auto' : 'smooth' });
  });

  /* Messages --------------------------------------------------------------------------------- */
  function actionsFor(row, text, isLast) {
    const bar = el('div', 'sa-actions');
    const copy = iconButton('sa-act', 'copy', 'Copy reply');
    copy.addEventListener('click', () => {
      const done = () => {
        copy.textContent = '';
        copy.appendChild(icon('check'));
        window.setTimeout(() => {
          copy.textContent = '';
          copy.appendChild(icon('copy'));
        }, 1400);
      };
      if (navigator.clipboard && navigator.clipboard.writeText)
        navigator.clipboard.writeText(text).then(done, () => undefined);
    });
    bar.appendChild(copy);
    if (isLast) {
      const again = iconButton('sa-act sa-act--regen', 'refresh', 'Regenerate reply');
      again.addEventListener('click', regenerate);
      bar.appendChild(again);
    }
    row.appendChild(bar);
  }
  function addUser(text) {
    const row = el('div', 'sa-row sa-row--user');
    row.appendChild(el('div', 'sa-bubble', text));
    log.appendChild(row);
    return row;
  }
  function addAssistant(text, withActions, isLast) {
    const row = el('div', 'sa-row sa-row--bot');
    row.appendChild(brandMark());
    const body = el('div', 'sa-body');
    const textEl = el('div', 'sa-text');
    render(textEl, text);
    body.appendChild(textEl);
    row.appendChild(body);
    if (withActions) actionsFor(body, text, isLast);
    log.appendChild(row);
    return { row, body, textEl };
  }
  function drawBlocks(container, blocks) {
    (blocks || []).forEach((b) => {
      if (!b || typeof b !== 'object') return;
      if (b.type === 'option_chips') {
        const wrap = el('div', 'sa-chips');
        (b.items || []).forEach((t) => {
          const c = el('button', 'sa-chip', String(t));
          c.type = 'button';
          c.addEventListener('click', () => ask(String(t)));
          wrap.appendChild(c);
        });
        container.appendChild(wrap);
      } else if (b.type === 'link_card' && safeUrl(b.url)) {
        container.appendChild(card(b.title, b.summary, b.url));
      } else if (b.type === 'content_cards') {
        (b.cards || []).forEach((c) => {
          if (safeUrl(c.url)) container.appendChild(card(c.title, c.summary, c.url));
        });
      } else if (b.type === 'steps') {
        const box = el('div', 'sa-block');
        if (b.title) box.appendChild(el('p', 'sa-block__title', b.title));
        const ol = el('ol', 'sa-steps');
        (b.items || []).forEach((t) => ol.appendChild(el('li', '', String(t))));
        box.appendChild(ol);
        container.appendChild(box);
      } else if (b.type === 'facts_list') {
        const box = el('div', 'sa-block');
        if (b.title) box.appendChild(el('p', 'sa-block__title', b.title));
        const dl = el('dl', 'sa-facts');
        (b.items || []).forEach((f) => {
          dl.appendChild(el('dt', '', String(f.label)));
          dl.appendChild(el('dd', '', String(f.value)));
        });
        box.appendChild(dl);
        container.appendChild(box);
      } else if (b.type === 'contact_cta' && safeUrl(b.url)) {
        const a = el('a', 'sa-cta');
        a.href = b.url;
        a.appendChild(icon('mail'));
        a.appendChild(el('span', '', b.label || 'Contact us'));
        container.appendChild(a);
      }
    });
  }
  function card(title, summaryText, url) {
    const a = el('a', 'sa-card');
    a.href = url;
    const t = el('span', 'sa-card__text');
    t.appendChild(el('strong', '', String(title || '')));
    if (summaryText) t.appendChild(el('span', '', String(summaryText)));
    a.appendChild(t);
    a.appendChild(icon('link'));
    return a;
  }

  function welcome() {
    const box = el('div', 'sa-welcome');
    const mark = brandMark();
    mark.classList.add('sa-mark--lg');
    box.appendChild(mark);
    box.appendChild(el('h2', 'sa-welcome__name', name));
    box.appendChild(el('p', 'sa-welcome__text', intro));
    if (topics.length) {
      const grid = el('div', 'sa-prompts');
      topics.forEach((t) => {
        const b = el('button', 'sa-prompt', t);
        b.type = 'button';
        b.addEventListener('click', () => ask(t));
        grid.appendChild(b);
      });
      box.appendChild(grid);
    }
    log.appendChild(box);
  }

  function redraw() {
    log.textContent = '';
    if (transcript.length === 0) {
      welcome();
      toLatest.hidden = true;
      return;
    }
    transcript.forEach((m, i) => {
      if (m.role === 'user') addUser(m.content);
      else {
        const last = i === transcript.length - 1;
        const r = addAssistant(m.content, true, last);
        if (last && m.blocks) drawBlocks(r.body, m.blocks);
      }
    });
    scrollDown(true);
  }

  /* Quota ------------------------------------------------------------------------------------ */
  function showQuota() {
    const now = Date.now();
    if (blockedUntil > now) {
      const mins = Math.max(1, Math.ceil((blockedUntil - now) / 60000));
      quota.textContent = 'You are out of messages for now. You can write again in about ' + mins + ' minute' + (mins === 1 ? '' : 's') + '.';
      quota.hidden = false;
      input.disabled = true;
      send.disabled = true;
      window.setTimeout(showQuota, 30000);
      return;
    }
    input.disabled = false;
    send.disabled = false;
    if (left !== null && left <= 5 && left > 0) {
      quota.textContent = left + ' message' + (left === 1 ? '' : 's') + ' left this hour.';
      quota.hidden = false;
    } else quota.hidden = true;
  }

  /* Sending ---------------------------------------------------------------------------------- */
  function setBusy(on) {
    busy = on;
    send.hidden = on;
    stop.hidden = !on;
    panel.classList.toggle('is-busy', on);
  }
  function ask(text) {
    if (busy) return;
    const t = String(text).trim().slice(0, MAX);
    if (!t) return;
    transcript.push({ role: 'user', content: t });
    stream();
  }
  function regenerate() {
    if (busy) return;
    while (transcript.length && transcript[transcript.length - 1].role === 'assistant') transcript.pop();
    if (!transcript.length) return;
    stream();
  }
  function body() {
    const keep = transcript.slice(-WINDOW);
    const older = transcript.slice(summarized, Math.max(summarized, transcript.length - WINDOW));
    return {
      messages: keep.map((m) => ({ role: m.role, content: m.content })),
      pending: older.map((m) => ({ role: m.role, content: m.content })),
      summary: summary,
    };
  }

  function stream() {
    save();
    redraw();
    stickToBottom = true;
    scrollDown(true);
    setBusy(true);
    const typing = el('div', 'sa-row sa-row--bot sa-row--typing');
    typing.appendChild(brandMark());
    const dots = el('div', 'sa-typing');
    dots.appendChild(el('i'));
    dots.appendChild(el('i'));
    dots.appendChild(el('i'));
    typing.appendChild(dots);
    log.appendChild(typing);
    scrollDown(true);

    let row = null;
    let textEl = null;
    let bodyEl = null;
    let text = '';
    let blocks = null;
    let statusEl = null;
    let pendingFrame = 0;
    let failed = false;
    controller = new AbortController();

    function ensureRow() {
      if (row) return;
      typing.remove();
      const r = addAssistant('', false, false);
      row = r.row;
      textEl = r.textEl;
      bodyEl = r.body;
      row.classList.add('is-streaming');
      row.setAttribute('aria-busy', 'true');
    }
    function paint() {
      pendingFrame = 0;
      if (!textEl) return;
      render(textEl, text);
      const caret = el('span', 'sa-caret');
      (textEl.lastElementChild || textEl).appendChild(caret);
      scrollDown(false);
    }
    function schedule() {
      if (!pendingFrame) pendingFrame = window.requestAnimationFrame(paint);
    }
    function clearStatus() {
      if (statusEl) {
        statusEl.remove();
        statusEl = null;
      }
    }
    function fail(message) {
      failed = true;
      typing.remove();
      if (row) row.remove();
      const r = el('div', 'sa-row sa-row--bot sa-row--error');
      r.appendChild(brandMark());
      const b = el('div', 'sa-body');
      b.appendChild(el('p', 'sa-p sa-error', message));
      const retry = el('button', 'sa-chip', 'Try again');
      retry.type = 'button';
      retry.addEventListener('click', () => {
        r.remove();
        stream();
      });
      b.appendChild(retry);
      r.appendChild(b);
      log.appendChild(r);
      scrollDown(true);
    }

    function handle(e) {
      if (e.t === 'delta') {
        clearStatus();
        ensureRow();
        text += e.v;
        schedule();
      } else if (e.t === 'reset') {
        text = '';
        schedule();
      } else if (e.t === 'replace') {
        clearStatus();
        ensureRow();
        text = e.v;
        schedule();
      } else if (e.t === 'status' && !row) {
        if (!statusEl) {
          typing.remove();
          statusEl = el('div', 'sa-row sa-row--bot');
          statusEl.appendChild(brandMark());
          statusEl.appendChild(el('p', 'sa-status', e.v));
          log.appendChild(statusEl);
          scrollDown(false);
        }
      } else if (e.t === 'blocks') {
        blocks = e.v;
      } else if (e.t === 'summary') {
        if (typeof e.v === 'string') summary = e.v.slice(0, 700);
        summarized = Math.max(0, transcript.length - WINDOW);
      } else if (e.t === 'quota') {
        left = Number(e.left);
        showQuota();
      } else if (e.t === 'error') {
        fail(e.v || 'That did not work. Please try again.');
      }
    }

    fetch('/assistant/chat', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify(body()),
      signal: controller.signal,
    })
      .then((res) => {
        if (!res.ok) {
          return res
            .json()
            .catch(() => ({}))
            .then((d) => {
              if (res.status === 429 && d.resetSeconds) {
                blockedUntil = Date.now() + Number(d.resetSeconds) * 1000;
                left = 0;
                showQuota();
              }
              fail(d.error || 'That did not work. Please try again.');
            });
        }
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let buf = '';
        const pump = () =>
          reader.read().then((r) => {
            if (r.done) return;
            buf += dec.decode(r.value, { stream: true });
            let i = buf.indexOf('\n\n');
            while (i !== -1) {
              const chunk = buf.slice(0, i);
              buf = buf.slice(i + 2);
              i = buf.indexOf('\n\n');
              const line = chunk.split('\n').find((l) => l.indexOf('data:') === 0);
              if (line) {
                try {
                  handle(JSON.parse(line.slice(5)));
                } catch (err) {
                  /* a broken line is skipped */
                }
              }
            }
            return pump();
          });
        return pump();
      })
      .catch((err) => {
        if (err && err.name === 'AbortError') return;
        fail('The connection dropped. Please try again.');
      })
      .then(() => {
        if (pendingFrame) window.cancelAnimationFrame(pendingFrame);
        clearStatus();
        typing.remove();
        controller = null;
        setBusy(false);
        if (failed) return;
        if (!row || !text.trim()) {
          if (row) row.remove();
          if (!text.trim()) {
            // Stopped before any text: nothing is kept, so there is never an empty bubble.
            transcript.pop();
            save();
            redraw();
          }
          return;
        }
        row.classList.remove('is-streaming');
        row.removeAttribute('aria-busy');
        render(textEl, text);
        actionsFor(bodyEl, text, true);
        if (blocks) drawBlocks(bodyEl, blocks);
        transcript.push({ role: 'assistant', content: text, blocks: blocks || undefined });
        save();
        scrollDown(false);
      });
  }

  stop.addEventListener('click', () => {
    if (controller) controller.abort();
  });

  /* Open, close, new chat ----------------------------------------------------------------------- */
  let isOpen = false;
  function viewport() {
    const vv = window.visualViewport;
    if (!vv || window.innerWidth > 640) {
      panel.style.removeProperty('--sa-top');
      panel.style.removeProperty('--sa-h');
      return;
    }
    panel.style.setProperty('--sa-top', vv.offsetTop + 'px');
    panel.style.setProperty('--sa-h', vv.height + 'px');
    scrollDown(false);
  }
  function open() {
    if (isOpen) return;
    isOpen = true;
    nudge.hidden = true;
    panel.hidden = false;
    launcher.setAttribute('aria-expanded', 'true');
    document.documentElement.classList.add('sa-lock');
    viewport();
    window.requestAnimationFrame(() => panel.classList.add('is-open'));
    redraw();
    window.setTimeout(() => input.focus({ preventScroll: true }), 120);
    showQuota();
  }
  function shut() {
    if (!isOpen) return;
    isOpen = false;
    panel.classList.remove('is-open');
    launcher.setAttribute('aria-expanded', 'false');
    document.documentElement.classList.remove('sa-lock');
    if (controller) controller.abort(); // closing the chat stops the upstream call too
    window.setTimeout(() => {
      if (!isOpen) panel.hidden = true;
    }, reduceMotion ? 0 : 240);
    launcher.focus({ preventScroll: true });
  }
  launcher.addEventListener('click', () => (isOpen ? shut() : open()));
  close.addEventListener('click', shut);
  nudgeText.addEventListener('click', open);
  nudgeClose.addEventListener('click', () => (nudge.hidden = true));

  function reset() {
    if (controller) controller.abort();
    transcript = [];
    summary = '';
    summarized = 0;
    clearStorage();
    confirmBar.hidden = true;
    redraw();
    input.value = '';
    sizeInput();
    input.focus({ preventScroll: true });
  }
  newChat.addEventListener('click', () => {
    if (transcript.length > 2) confirmBar.hidden = !confirmBar.hidden;
    else reset();
  });
  confirmNo.addEventListener('click', () => (confirmBar.hidden = true));
  confirmYes.addEventListener('click', reset);

  panel.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      shut();
      return;
    }
    if (e.key !== 'Tab') return;
    const items = Array.prototype.filter.call(
      panel.querySelectorAll('button, a[href], textarea, [tabindex="0"]'),
      (n) => !n.disabled && !n.hidden && n.offsetParent !== null,
    );
    if (!items.length) return;
    const first = items[0];
    const lastItem = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      lastItem.focus();
    } else if (!e.shiftKey && document.activeElement === lastItem) {
      e.preventDefault();
      first.focus();
    }
  });

  /* Composer ------------------------------------------------------------------------------------ */
  function sizeInput() {
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 140) + 'px';
    const n = input.value.length;
    counter.hidden = n < MAX * 0.8;
    counter.textContent = MAX - n + ' left';
  }
  input.addEventListener('input', sizeInput);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
      e.preventDefault();
      form.requestSubmit();
    }
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const t = input.value.trim();
    if (!t || busy) return;
    input.value = '';
    sizeInput();
    ask(t);
  });

  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', viewport);
    window.visualViewport.addEventListener('scroll', viewport);
  }
  window.addEventListener('resize', viewport);

  /* Launcher: sits above a sticky mobile bar, and one gentle nudge ---------------------------------- */
  function lift() {
    const bar = document.querySelector('[data-sticky-bar]');
    const h = bar && bar.offsetHeight ? bar.offsetHeight : 0;
    document.documentElement.style.setProperty('--sa-lift', h + 'px');
  }
  lift();
  window.addEventListener('resize', lift);
  window.setInterval(lift, 4000);

  let nudged = false;
  try {
    nudged = window.sessionStorage.getItem('site-assistant-nudged') === '1';
  } catch (e) {
    nudged = false;
  }
  if (!nudged && !reduceMotion) {
    let active = 0;
    const touch = () => {
      if (!active) active = Date.now();
    };
    ['pointerdown', 'scroll', 'keydown'].forEach((ev) =>
      window.addEventListener(ev, touch, { passive: true, once: true }),
    );
    const timer = window.setInterval(() => {
      if (active && Date.now() - active >= 20000 && !isOpen && transcript.length === 0) {
        window.clearInterval(timer);
        nudge.hidden = false;
        try {
          window.sessionStorage.setItem('site-assistant-nudged', '1');
        } catch (e) {
          /* ignore */
        }
      }
    }, 2000);
  }

  load();
  redraw();
})();
