// The site assistant: a small chat panel. It talks only to this site's own /assistant/chat.
// Everything it shows is set as text, never as markup. The conversation is kept in this tab's
// session storage so it survives moving between pages, and is gone when the tab closes.
(function () {
  'use strict';

  var tag = document.currentScript || document.querySelector('script[data-name]');
  var name = (tag && tag.getAttribute('data-name')) || 'Assistant';
  var KEY = 'site-assistant-v1';
  var history = [];
  var busy = false;
  var opened = false;
  var controller = null;

  function load() {
    try {
      var raw = window.sessionStorage.getItem(KEY);
      var parsed = raw ? JSON.parse(raw) : [];
      if (Array.isArray(parsed)) {
        history = parsed
          .filter(function (m) {
            return (
              m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string'
            );
          })
          .slice(-10);
      }
    } catch (e) {
      history = [];
    }
  }
  function save() {
    try {
      window.sessionStorage.setItem(KEY, JSON.stringify(history.slice(-10)));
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

  var launcher = el('button', 'sa-launch');
  launcher.type = 'button';
  launcher.setAttribute('aria-haspopup', 'dialog');
  launcher.setAttribute('aria-expanded', 'false');
  launcher.setAttribute('aria-label', 'Open chat with ' + name);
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

  function bubble(role, text) {
    var b = el('div', role === 'user' ? 'sa-msg sa-msg--user' : 'sa-msg sa-msg--assistant');
    var p = el('p', 'sa-text', text);
    b.appendChild(p);
    log.appendChild(b);
    log.scrollTop = log.scrollHeight;
    return p;
  }
  function linkChip(url, title) {
    if (typeof url !== 'string' || url.charAt(0) !== '/' || url.charAt(1) === '/') return;
    var a = el('a', 'sa-link', title || url);
    a.href = url;
    var wrap = el('div', 'sa-links');
    wrap.appendChild(a);
    log.appendChild(wrap);
    log.scrollTop = log.scrollHeight;
  }

  function render() {
    log.textContent = '';
    if (!history.length) {
      bubble('assistant', 'Hello. Ask me about our services, products or how to get started.');
    }
    history.forEach(function (m) {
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

  function open() {
    panel.hidden = false;
    launcher.setAttribute('aria-expanded', 'true');
    launcher.hidden = true;
    if (!opened) {
      opened = true;
      render();
      track('assistant_opened');
    }
    window.setTimeout(function () {
      input.focus();
    }, 30);
  }
  function shut() {
    panel.hidden = true;
    launcher.hidden = false;
    launcher.setAttribute('aria-expanded', 'false');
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
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      form.requestSubmit ? form.requestSubmit() : send.click();
    }
  });
  input.addEventListener('input', function () {
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 120) + 'px';
  });

  // Keep the panel above the on-screen keyboard.
  if (window.visualViewport) {
    var fit = function () {
      panel.style.setProperty('--sa-vh', window.visualViewport.height + 'px');
    };
    window.visualViewport.addEventListener('resize', fit);
    fit();
  }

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

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var text = input.value.trim();
    if (!text || busy) return;
    input.value = '';
    input.style.height = 'auto';
    history.push({ role: 'user', content: text });
    bubble('user', text);
    track('assistant_message');
    setBusy(true);
    var target = bubble('assistant', '');
    target.parentNode.classList.add('is-pending');
    var answer = '';
    controller = 'AbortController' in window ? new AbortController() : null;

    function finish(failed) {
      target.parentNode.classList.remove('is-pending');
      if (answer) {
        history.push({ role: 'assistant', content: answer });
      } else if (!failed) {
        target.textContent =
          'I could not find an answer to that. The contact page is the best place to ask.';
      }
      save();
      setBusy(false);
      input.focus();
    }
    function fail(message) {
      target.parentNode.classList.add('is-error');
      target.textContent = message;
      history.pop();
      finish(true);
    }

    fetch('/assistant/chat', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify({ messages: history }),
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
                  'The assistant is unavailable right now. Please try again in a moment.',
              );
            });
        }
        var onEvent = function (ev) {
          if (ev.t === 'delta' && typeof ev.v === 'string') {
            answer += ev.v;
            target.textContent = answer;
            log.scrollTop = log.scrollHeight;
          } else if (ev.t === 'nav') {
            linkChip(ev.url, ev.title);
          } else if (ev.t === 'error') {
            if (!answer) {
              fail(typeof ev.v === 'string' ? ev.v : 'The assistant is unavailable right now.');
            }
          }
        };
        if (!response.body || !response.body.getReader) {
          return response.text().then(function (all) {
            parseEvents(all + '\n\n', onEvent);
            if (!target.parentNode.classList.contains('is-error')) finish(false);
          });
        }
        var reader = response.body.getReader();
        var decoder = new TextDecoder();
        var buffer = '';
        var pump = function () {
          return reader.read().then(function (r) {
            if (r.done) {
              if (!target.parentNode.classList.contains('is-error')) finish(false);
              return;
            }
            buffer = parseEvents(buffer + decoder.decode(r.value, { stream: true }), onEvent);
            return pump();
          });
        };
        return pump();
      })
      .catch(function () {
        if (!target.parentNode.classList.contains('is-error')) {
          fail('The assistant is unavailable right now. Please try again in a moment.');
        }
      });
  });

  load();
  if (history.length) {
    /* A conversation in progress reopens collapsed; the launcher stays the entry point. */
  }
})();
