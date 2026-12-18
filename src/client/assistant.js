// The site assistant: a small chat panel. It talks only to this site's own /assistant/chat.
// Everything it shows is set as text, never as markup. The conversation is kept in this tab's
// session storage so it survives moving between pages, and is gone when the tab closes.
(function () {
  'use strict';

  var tag = document.currentScript || document.querySelector('script[data-name]');
  var name = (tag && tag.getAttribute('data-name')) || 'Assistant';
  var intro =
    (tag && tag.getAttribute('data-intro')) ||
    'Hello. Ask us about our services, products or how to get started.';
  var KEY = 'site-assistant-v2';
  var WINDOW = 8;
  var transcript = []; // everything shown, user and assistant
  var summary = '';
  var summarized = 0; // how many messages are already folded into the summary
  var busy = false;
  var opened = false;
  var controller = null;
  var lastQuestion = '';

  function load() {
    try {
      var raw = window.sessionStorage.getItem(KEY);
      var parsed = raw ? JSON.parse(raw) : null;
      if (parsed && Array.isArray(parsed.m)) {
        transcript = parsed.m
          .filter(function (m) {
            return (
              m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string'
            );
          })
          .slice(-40);
        summary = typeof parsed.s === 'string' ? parsed.s.slice(0, 700) : '';
        summarized = Math.min(Number(parsed.n) || 0, transcript.length);
      }
    } catch (e) {
      transcript = [];
    }
  }
  function save() {
    try {
      window.sessionStorage.setItem(
        KEY,
        JSON.stringify({ m: transcript.slice(-40), s: summary, n: summarized }),
      );
    } catch (e) {
      /* the chat still works without it */
    }
  }

  function el(tagName, cls, text) {
    var n = document.createElement(tagName);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }
  function safeUrl(url) {
    return (
      typeof url === 'string' && url.charAt(0) === '/' && url.charAt(1) !== '/' && url.length < 300
    );
  }

  /* Elements ------------------------------------------------------------------------------ */
  var launcher = el('button', 'sa-launch');
  launcher.type = 'button';
  launcher.setAttribute('aria-haspopup', 'dialog');
  launcher.setAttribute('aria-expanded', 'false');
  launcher.setAttribute('aria-label', 'Open chat with ' + name);
  var NS = 'http://www.w3.org/2000/svg';
  var icon = document.createElementNS(NS, 'svg');
  icon.setAttribute('viewBox', '0 0 24 24');
  icon.setAttribute('fill', 'none');
  icon.setAttribute('stroke', 'currentColor');
  icon.setAttribute('stroke-width', '2');
  icon.setAttribute('stroke-linecap', 'round');
  icon.setAttribute('stroke-linejoin', 'round');
  icon.setAttribute('aria-hidden', 'true');
  icon.setAttribute('class', 'sa-launch__icon');
  var iconPath = document.createElementNS(NS, 'path');
  iconPath.setAttribute('d', 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z');
  icon.appendChild(iconPath);
  launcher.appendChild(icon);
  launcher.appendChild(el('span', 'sa-launch__dot'));
  launcher.appendChild(el('span', 'sa-launch__text', 'Ask ' + name));

  var panel = el('div', 'sa-panel');
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', name);
  panel.setAttribute('aria-modal', 'false');
  panel.hidden = true;

  var head = el('div', 'sa-head');
  head.appendChild(el('p', 'sa-title', name));
  var close = el('button', 'sa-close', 'Close');
  close.type = 'button';
  close.setAttribute('aria-label', 'Close chat');
  head.appendChild(close);

  var log = el('div', 'sa-log');
  log.setAttribute('role', 'log');
  log.setAttribute('aria-live', 'polite');
  log.setAttribute('aria-relevant', 'additions');

  var form = el('form', 'sa-form');
  var input = el('textarea', 'sa-input');
  input.rows = 1;
  input.maxLength = 600;
  input.setAttribute('aria-label', 'Your message');
  input.setAttribute('enterkeyhint', 'send');
  input.placeholder = 'Ask a question';
  var send = el('button', 'sa-send', 'Send');
  send.type = 'submit';
  form.appendChild(input);
  form.appendChild(send);
  var note = el(
    'p',
    'sa-note',
    'Answers come from this website. Check anything important with us directly.',
  );

  panel.appendChild(head);
  panel.appendChild(log);
  panel.appendChild(form);
  panel.appendChild(note);
  document.body.appendChild(launcher);
  document.body.appendChild(panel);

  /* Text ---------------------------------------------------------------------------------- */
  // Replies are plain text. If a model still sends markdown, show it as calm plain text.
  function plain(text) {
    return String(text)
      .replace(/```[\s\S]*?```/g, function (m) {
        return m.replace(/```\w*\n?/g, '');
      })
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/__([^_]+)__/g, '$1')
      .replace(/(^|\s)\*([^*\n]+)\*(?=\s|[.,;:!?]|$)/g, '$1$2')
      .replace(/^#{1,6}\s+/gm, '')
      .replace(/^\s*[-*]\s+/gm, '\u2022 ')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }
  function setText(target, text) {
    target.textContent = '';
    plain(text)
      .split(/\n{2,}/)
      .forEach(function (para) {
        if (para) target.appendChild(el('p', 'sa-para', para));
      });
  }

  function scrollDown() {
    log.scrollTop = log.scrollHeight;
  }

  function bubble(role, text) {
    var b = el('div', role === 'user' ? 'sa-msg sa-msg--user' : 'sa-msg sa-msg--assistant');
    var body = el('div', 'sa-text');
    if (role === 'user') body.textContent = text;
    else if (text) setText(body, text);
    b.appendChild(body);
    log.appendChild(b);
    scrollDown();
    return { box: b, body: body };
  }

  function showStatus(target, message, thinking) {
    var s = target.box.querySelector('.sa-status');
    if (!s) {
      s = el('p', 'sa-status');
      target.box.insertBefore(s, target.body);
    }
    s.textContent = message;
    s.hidden = !message;
    s.classList.toggle('sa-status--thinking', Boolean(thinking));
  }

  /* Rich blocks: drawn from plain data, never from markup ---------------------------------- */
  function renderBlocks(blocks, parent) {
    blocks.slice(0, 3).forEach(function (b) {
      var node = null;
      if (b.type === 'option_chips' && Array.isArray(b.items)) {
        node = el('div', 'sa-chips');
        b.items.slice(0, 4).forEach(function (t) {
          if (typeof t !== 'string') return;
          var c = el('button', 'sa-chip', t);
          c.type = 'button';
          c.addEventListener('click', function () {
            if (!busy) ask(t);
          });
          node.appendChild(c);
        });
      } else if (b.type === 'link_card' && safeUrl(b.url)) {
        node = cardLink(b.title, b.summary, b.url);
      } else if (b.type === 'content_cards' && Array.isArray(b.cards)) {
        node = el('div', 'sa-cards');
        b.cards.slice(0, 3).forEach(function (c) {
          if (safeUrl(c.url)) node.appendChild(cardLink(c.title, c.summary, c.url));
        });
      } else if (b.type === 'steps' && Array.isArray(b.items)) {
        node = el('div', 'sa-block');
        if (b.title) node.appendChild(el('p', 'sa-block__title', b.title));
        var ol = el('ol', 'sa-steps');
        b.items.slice(0, 6).forEach(function (t) {
          ol.appendChild(el('li', '', String(t)));
        });
        node.appendChild(ol);
      } else if (b.type === 'facts_list' && Array.isArray(b.items)) {
        node = el('div', 'sa-block');
        if (b.title) node.appendChild(el('p', 'sa-block__title', b.title));
        var dl = el('dl', 'sa-facts');
        b.items.slice(0, 6).forEach(function (f) {
          dl.appendChild(el('dt', '', String(f.label)));
          dl.appendChild(el('dd', '', String(f.value)));
        });
        node.appendChild(dl);
      } else if (b.type === 'contact_cta' && safeUrl(b.url)) {
        node = el('div', 'sa-cta');
        var a = el('a', 'sa-cta__btn', b.label || 'Contact us');
        a.href = b.url;
        node.appendChild(a);
        if (typeof b.email === 'string' && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(b.email)) {
          var m = el('a', 'sa-cta__mail', b.email);
          m.href = 'mailto:' + b.email;
          node.appendChild(m);
        }
      }
      if (node) parent.appendChild(node);
    });
    scrollDown();
  }
  function cardLink(title, summaryText, url) {
    var a = el('a', 'sa-card');
    a.href = url;
    a.appendChild(el('span', 'sa-card__title', String(title || url)));
    if (summaryText) a.appendChild(el('span', 'sa-card__text', String(summaryText)));
    return a;
  }
  function navChip(url, title) {
    if (!safeUrl(url)) return null;
    var a = el('a', 'sa-link', title || url);
    a.href = url;
    var wrap = el('div', 'sa-links');
    wrap.appendChild(a);
    return wrap;
  }

  /* Open and close ------------------------------------------------------------------------ */
  function render() {
    log.textContent = '';
    bubble('assistant', intro);
    transcript.forEach(function (m) {
      bubble(m.role, m.content);
    });
  }
  function setBusy(on) {
    busy = on;
    send.disabled = on;
    panel.setAttribute('aria-busy', on ? 'true' : 'false');
  }
  function track(eventName) {
    try {
      if (typeof window.alTrack === 'function') window.alTrack(eventName);
    } catch (e) {
      /* never */
    }
  }
  var small = window.matchMedia ? window.matchMedia('(max-width: 639.98px)') : { matches: false };

  function fit() {
    if (!small.matches || panel.hidden) {
      panel.style.removeProperty('top');
      panel.style.removeProperty('height');
      return;
    }
    // A full-height sheet that follows the visible area, so the on-screen keyboard never leaves a gap.
    var vv = window.visualViewport;
    panel.style.top = (vv ? vv.offsetTop : 0) + 'px';
    panel.style.height = (vv ? vv.height : window.innerHeight) + 'px';
  }
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', fit);
    window.visualViewport.addEventListener('scroll', fit);
  }
  window.addEventListener('orientationchange', fit);

  function open() {
    panel.hidden = false;
    launcher.setAttribute('aria-expanded', 'true');
    launcher.hidden = true;
    document.documentElement.classList.toggle('sa-lock', small.matches);
    fit();
    if (!opened) {
      opened = true;
      render();
      track('assistant_opened');
    }
    scrollDown();
    if (!small.matches) {
      window.setTimeout(function () {
        input.focus();
      }, 30);
    }
  }
  function shut() {
    panel.hidden = true;
    launcher.hidden = false;
    launcher.setAttribute('aria-expanded', 'false');
    document.documentElement.classList.remove('sa-lock');
    fit();
    launcher.focus();
  }
  launcher.addEventListener('click', open);
  close.addEventListener('click', shut);
  panel.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      shut();
    }
  });
  input.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.shiftKey && !small.matches) {
      e.preventDefault();
      form.requestSubmit ? form.requestSubmit() : send.click();
    }
  });
  input.addEventListener('input', function () {
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 120) + 'px';
  });

  /* Talking to the server ----------------------------------------------------------------- */
  function parseEvents(buffer, onEvent) {
    var parts = buffer.split('\n\n');
    var rest = parts.pop();
    parts.forEach(function (chunk) {
      var line = chunk.split('\n').filter(function (l) {
        return l.indexOf('data:') === 0;
      })[0];
      if (!line) return;
      try {
        onEvent(JSON.parse(line.slice(5).trim()));
      } catch (e) {
        /* skip */
      }
    });
    return rest;
  }

  function ask(text, retry) {
    text = String(text || '').trim();
    if (!text || busy) return;
    lastQuestion = text;
    if (!retry) {
      transcript.push({ role: 'user', content: text });
      bubble('user', text);
    }
    track('assistant_message');
    setBusy(true);

    var full = transcript.slice();
    var windowed = full.slice(-WINDOW);
    var pending = full.slice(summarized, Math.max(full.length - WINDOW, summarized)).slice(-8);
    var cutAt = Math.max(full.length - WINDOW, 0);

    var target = bubble('assistant', '');
    target.box.classList.add('is-pending');
    showStatus(target, '', false);
    var typing = el('span', 'sa-typing');
    typing.setAttribute('aria-label', 'Typing');
    typing.appendChild(el('i'));
    typing.appendChild(el('i'));
    typing.appendChild(el('i'));
    target.box.appendChild(typing);

    var answer = '';
    var failed = false;
    var blocksHost = el('div', 'sa-blocks');
    controller = 'AbortController' in window ? new AbortController() : null;

    function clearWaiting() {
      target.box.classList.remove('is-pending');
      if (typing.parentNode) typing.parentNode.removeChild(typing);
      showStatus(target, '', false);
    }
    function finish() {
      clearWaiting();
      if (!failed && answer) {
        transcript.push({ role: 'assistant', content: answer });
        if (blocksHost.childNodes.length) target.box.appendChild(blocksHost);
      } else if (!failed) {
        setText(
          target.body,
          'I could not find an answer to that. Our contact page is the best place to ask.',
        );
      }
      save();
      setBusy(false);
      if (!small.matches) input.focus();
      scrollDown();
    }
    function fail(message, canRetry) {
      failed = true;
      clearWaiting();
      target.box.classList.add('is-error');
      target.body.textContent = message;
      if (canRetry) {
        var again = el('button', 'sa-retry', 'Try again');
        again.type = 'button';
        again.addEventListener('click', function () {
          if (busy) return;
          if (target.box.parentNode) target.box.parentNode.removeChild(target.box);
          ask(lastQuestion, true);
        });
        target.box.appendChild(again);
      }
      save();
      setBusy(false);
    }

    var onEvent = function (ev) {
      if (ev.t === 'delta' && typeof ev.v === 'string') {
        if (typing.parentNode) typing.parentNode.removeChild(typing);
        showStatus(target, '', false);
        answer += ev.v;
        setText(target.body, answer);
        scrollDown();
      } else if (ev.t === 'reset') {
        answer = '';
        target.body.textContent = '';
      } else if (ev.t === 'replace' && typeof ev.v === 'string') {
        answer = ev.v;
        setText(target.body, answer);
      } else if (ev.t === 'status' && typeof ev.v === 'string') {
        showStatus(target, ev.v, false);
      } else if (ev.t === 'thinking') {
        showStatus(target, 'Thinking...', true);
      } else if (ev.t === 'blocks' && Array.isArray(ev.v)) {
        renderBlocks(ev.v, blocksHost);
      } else if (ev.t === 'nav') {
        var chip = navChip(ev.url, ev.title);
        if (chip) blocksHost.appendChild(chip);
      } else if (ev.t === 'summary' && typeof ev.v === 'string') {
        summary = ev.v;
        summarized = cutAt;
      } else if (ev.t === 'error') {
        if (!answer)
          fail(typeof ev.v === 'string' ? ev.v : 'The assistant could not answer just now.', true);
      }
    };

    fetch('/assistant/chat', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify({ messages: windowed, pending: pending, summary: summary }),
      signal: controller ? controller.signal : undefined,
    })
      .then(function (response) {
        if (!response.ok) {
          return response
            .json()
            .catch(function () {
              return {};
            })
            .then(function (data) {
              fail(
                data.error ||
                  'The assistant could not answer just now. Please try again in a moment.',
                response.status !== 429,
              );
            });
        }
        if (!response.body || !response.body.getReader) {
          return response.text().then(function (all) {
            parseEvents(all + '\n\n', onEvent);
            if (!failed) finish();
          });
        }
        var reader = response.body.getReader();
        var decoder = new TextDecoder();
        var buffer = '';
        var pump = function () {
          return reader.read().then(function (r) {
            if (r.done) {
              if (!failed) finish();
              return;
            }
            buffer = parseEvents(buffer + decoder.decode(r.value, { stream: true }), onEvent);
            return pump();
          });
        };
        return pump();
      })
      .catch(function () {
        if (!failed)
          fail(
            'The assistant could not answer just now. Please check your connection and try again.',
            true,
          );
      });
  }

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var text = input.value.trim();
    if (!text || busy) return;
    input.value = '';
    input.style.height = 'auto';
    ask(text, false);
  });

  load();
})();
