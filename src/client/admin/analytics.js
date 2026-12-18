// The Analytics page. The server sends the shell at once. This script asks for the figures,
// shows placeholders while they load and draws them. Everything it writes is plain text or
// SVG built with the DOM, never markup from the data.
(function () {
  'use strict';

  var root = document.querySelector('[data-analytics]');
  if (!root) return;
  var url = root.getAttribute('data-url');
  var settingsHref = root.getAttribute('data-settings') || '';
  var body = root.querySelector('[data-body]');
  var stateBox = root.querySelector('[data-state]');
  var note = root.querySelector('[data-note]');
  var live = root.querySelector('[data-live]');
  var liveText = root.querySelector('[data-live-text]');
  var custom = root.querySelector('[data-custom]');
  var buttons = root.querySelectorAll('[data-range]');
  var SVG = 'http://www.w3.org/2000/svg';
  var current = { range: '7d', from: '', to: '' };
  var token = 0;
  var skeleton = body.innerHTML;

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  }
  function svg(tag, attrs) {
    var n = document.createElementNS(SVG, tag);
    Object.keys(attrs || {}).forEach(function (k) {
      n.setAttribute(k, attrs[k]);
    });
    return n;
  }
  function fmt(n) {
    try {
      return new Intl.NumberFormat().format(n);
    } catch (e) {
      return String(n);
    }
  }
  function card(title, sub) {
    var c = el('section', 'card an-card');
    var h = el('h2', 'section-title', title);
    c.appendChild(h);
    if (sub) c.appendChild(el('p', 'an-card__sub', sub));
    return c;
  }
  function empty(text) {
    return el('p', 'an-empty', text || 'Nothing yet for this period.');
  }

  /* Totals ----------------------------------------------------------------------------------- */
  function tile(label, c) {
    var t = el('div', 'an-tile');
    t.appendChild(el('p', 'an-tile__label', label));
    t.appendChild(el('p', 'an-tile__value', fmt(c.value)));
    var chip;
    if (c.change === null || c.change === undefined) {
      chip = el('p', 'an-delta an-delta--flat', c.prev > 0 ? 'No change' : 'No earlier data');
    } else {
      var up = c.change > 0;
      var flat = c.change === 0;
      chip = el(
        'p',
        'an-delta ' + (flat ? 'an-delta--flat' : up ? 'an-delta--up' : 'an-delta--down'),
      );
      chip.textContent = (up ? '+' : '') + c.change + '%';
      chip.appendChild(el('span', 'sr-only', ' compared with the period before'));
    }
    t.appendChild(chip);
    return t;
  }

  /* Chart ------------------------------------------------------------------------------------ */
  function chart(data) {
    var c = card('Over time', data.range.label);
    var pts = data.series;
    var total = pts.reduce(function (s, p) {
      return s + p.views + p.visitors;
    }, 0);
    if (!pts.length || total === 0) {
      c.appendChild(empty());
      return c;
    }
    var W = Math.max(300, Math.min(900, Math.round((body.clientWidth || 340) - 34)));
    var H = 150;
    var padL = 4;
    var padB = 22;
    var padT = 12;
    var max = 1;
    pts.forEach(function (p) {
      max = Math.max(max, p.views, p.visitors);
    });
    var step = pts.length > 1 ? (W - padL - 8) / (pts.length - 1) : 0;
    function xy(i, v) {
      return [padL + i * step, padT + (H - padT - padB) * (1 - v / max)];
    }
    function path(key) {
      return pts
        .map(function (p, i) {
          var q = xy(i, p[key]);
          return (i ? 'L' : 'M') + q[0].toFixed(1) + ' ' + q[1].toFixed(1);
        })
        .join(' ');
    }
    var s = svg('svg', {
      viewBox: '0 0 ' + W + ' ' + H,
      class: 'an-chart',
      role: 'img',
      'aria-label':
        'Chart of page views and visitors over the period. The figures are also in the table after the chart.',
    });
    s.appendChild(
      svg('line', { x1: 0, x2: W, y1: H - padB + 0.5, y2: H - padB + 0.5, class: 'chart__base' }),
    );
    var area =
      path('views') +
      ' L' +
      (padL + (pts.length - 1) * step).toFixed(1) +
      ' ' +
      (H - padB) +
      ' L' +
      padL +
      ' ' +
      (H - padB) +
      ' Z';
    s.appendChild(svg('path', { d: area, class: 'an-area' }));
    s.appendChild(svg('path', { d: path('views'), class: 'an-line an-line--views', fill: 'none' }));
    s.appendChild(
      svg('path', { d: path('visitors'), class: 'an-line an-line--visitors', fill: 'none' }),
    );
    var tick = function (i, anchor) {
      var p = pts[i];
      var d = new Date(p.t);
      var label =
        data.range.unit === 'hour'
          ? ('0' + d.getUTCHours()).slice(-2) + ':00'
          : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' });
      var t = svg('text', {
        x: padL + i * step,
        y: H - 6,
        'text-anchor': anchor,
        class: 'chart__tick',
      });
      t.textContent = label;
      s.appendChild(t);
    };
    tick(0, 'start');
    if (pts.length > 4) tick(Math.floor((pts.length - 1) / 2), 'middle');
    if (pts.length > 1) tick(pts.length - 1, 'end');
    var top = svg('text', { x: W - 2, y: 9, 'text-anchor': 'end', class: 'chart__tick' });
    top.textContent = 'Peak ' + fmt(max);
    s.appendChild(top);
    c.appendChild(s);
    var key = el('ul', 'an-key');
    var a = el('li');
    a.appendChild(el('span', 'an-key__dot an-key__dot--views'));
    a.appendChild(document.createTextNode('Page views'));
    var b = el('li');
    b.appendChild(el('span', 'an-key__dot an-key__dot--visitors'));
    b.appendChild(document.createTextNode('Visitors'));
    key.appendChild(a);
    key.appendChild(b);
    c.appendChild(key);
    var table = el('table');
    table.appendChild(el('caption', '', 'Page views and visitors over time'));
    var head = el('tr');
    ['When', 'Page views', 'Visitors'].forEach(function (h) {
      var th = el('th', '', h);
      th.setAttribute('scope', 'col');
      head.appendChild(th);
    });
    var thead = el('thead');
    thead.appendChild(head);
    table.appendChild(thead);
    var tb = el('tbody');
    pts.forEach(function (p) {
      var tr = el('tr');
      var th = el('th', '', p.t.slice(0, 16).replace('T', ' ') + ' UTC');
      th.setAttribute('scope', 'row');
      tr.appendChild(th);
      tr.appendChild(el('td', '', String(p.views)));
      tr.appendChild(el('td', '', String(p.visitors)));
      tb.appendChild(tr);
    });
    table.appendChild(tb);
    var hidden = el('div', 'sr-only');
    hidden.appendChild(table);
    c.appendChild(hidden);
    return c;
  }

  /* Lists with a share bar -------------------------------------------------------------------- */
  function rows(title, list, nameKey, valueKey, sub, emptyText) {
    var c = card(title, sub);
    if (!list || !list.length) {
      c.appendChild(empty(emptyText));
      return c;
    }
    var max = list.reduce(function (m, r) {
      return Math.max(m, r[valueKey]);
    }, 1);
    var ul = el('ul', 'an-rows');
    list.forEach(function (r) {
      var li = el('li', 'an-row');
      var top = el('div', 'an-row__top');
      top.appendChild(el('span', 'an-row__name', r[nameKey]));
      top.appendChild(el('span', 'an-row__val', fmt(r[valueKey])));
      li.appendChild(top);
      var bar = el('span', 'an-row__bar');
      var fill = el('span', 'an-row__fill');
      fill.style.width = Math.max(3, Math.round((r[valueKey] / max) * 100)) + '%';
      bar.appendChild(fill);
      li.appendChild(bar);
      ul.appendChild(li);
    });
    c.appendChild(ul);
    return c;
  }

  var EVENT_TEXT = {
    contact_form_seen: 'Contact form seen',
    contact_form_started: 'Contact form started',
    contact_form_abandoned: 'Contact form left unsent',
    contact_form_submitted: 'Contact form sent',
    scroll_depth: 'Scroll depth reached',
    cta_click: 'Call to action clicks',
    outbound_click: 'Links to other sites',
    not_found: 'Missing pages',
    maintenance_hit: 'Visits during maintenance',
    js_error: 'Page errors',
    assistant_opened: 'Assistant opened',
    assistant_message: 'Assistant messages sent',
  };

  function funnel(f) {
    var c = card('Contact form', 'From seeing the form to sending it.');
    var steps = [
      ['Seen', f.seen],
      ['Started', f.started],
      ['Sent', f.sent],
      ['Left unsent', f.abandoned],
    ];
    if (!f.seen && !f.started && !f.sent && !f.abandoned) {
      c.appendChild(empty());
      return c;
    }
    var base = Math.max(f.seen, f.started, f.sent, 1);
    var ul = el('ul', 'an-funnel');
    steps.forEach(function (s, i) {
      var li = el('li', 'an-funnel__step' + (i === 3 ? ' an-funnel__step--out' : ''));
      var top = el('div', 'an-row__top');
      top.appendChild(el('span', 'an-row__name', s[0]));
      var pct = i > 0 && i < 3 && f.seen > 0 ? ' (' + Math.round((s[1] / f.seen) * 100) + '%)' : '';
      top.appendChild(el('span', 'an-row__val', fmt(s[1]) + pct));
      li.appendChild(top);
      var bar = el('span', 'an-row__bar');
      var fill = el('span', 'an-row__fill' + (i === 3 ? ' an-row__fill--warn' : ''));
      fill.style.width = Math.max(s[1] ? 3 : 0, Math.round((s[1] / base) * 100)) + '%';
      bar.appendChild(fill);
      li.appendChild(bar);
      ul.appendChild(li);
    });
    c.appendChild(ul);
    return c;
  }

  function crawlers(cr) {
    var c = card('Search and AI crawlers', 'Visits by crawlers. They are not counted as people.');
    if (!cr || !cr.rows || !cr.rows.length) {
      c.appendChild(empty('No crawler visits in this period.'));
      return c;
    }
    c.appendChild(el('p', 'an-big', fmt(cr.total)));
    var list = rows('', cr.rows, 'name', 'hits');
    var inner = list.querySelector('.an-rows');
    if (inner) c.appendChild(inner);
    if (cr.groups && cr.groups.length) {
      c.appendChild(el('p', 'an-sublabel', 'Sections they asked for'));
      var g = rows('', cr.groups, 'name', 'hits').querySelector('.an-rows');
      if (g) c.appendChild(g);
    }
    return c;
  }

  function assistantCard(a) {
    var c = card('Assistant', "Chats with the site assistant, from this site's own counts.");
    if (!a || (!a.conversations && !a.messages && !a.failures)) {
      c.appendChild(empty('No assistant conversations in this period.'));
      return c;
    }
    var dl = el('dl', 'an-speed');
    [
      ['Conversations', a.conversations],
      ['Messages', a.messages],
      ['Pages it opened', a.pages_opened],
      ['Site lookups', a.tool_calls],
      ['Backup provider used', a.fallbacks],
      ['Failed replies', a.failures],
      [
        'Average size of a chat',
        a.conversations && a.tokens
          ? '~' + fmt(Math.round(a.tokens / a.conversations)) + ' tokens'
          : 'Not reported',
      ],
    ].forEach(function (r) {
      var d = el('div');
      d.appendChild(el('dt', '', r[0]));
      d.appendChild(el('dd', '', typeof r[1] === 'string' ? r[1] : fmt(r[1] || 0)));
      dl.appendChild(d);
    });
    c.appendChild(dl);
    return c;
  }

  function speed(list) {
    var c = card('Page speed', 'Averages from real visits.');
    if (!list || !list.length) {
      c.appendChild(empty('No page speed data from this Umami yet.'));
      return c;
    }
    var dl = el('dl', 'an-speed');
    list.forEach(function (s) {
      var d = el('div');
      d.appendChild(el('dt', '', s.label));
      d.appendChild(el('dd', '', s.value));
      dl.appendChild(d);
    });
    c.appendChild(dl);
    return c;
  }

  /* Page ---------------------------------------------------------------------------------------- */
  var last = null;
  function render(data) {
    last = data;
    stateBox.hidden = true;
    note.hidden = true;
    body.setAttribute('aria-busy', 'false');
    body.textContent = '';
    if (data.crawlers && data.state !== 'ok') {
      // Our own crawler counts do not depend on Umami, so they show even when it is down.
    }
    if (data.state !== 'ok') {
      var box = el('div', 'card an-state');
      box.appendChild(
        el(
          'p',
          'an-state__title',
          data.state === 'not_configured'
            ? 'Not connected yet'
            : data.state === 'login_failed'
              ? 'The saved login was refused'
              : 'Umami could not be reached',
        ),
      );
      box.appendChild(el('p', 'text-a-body text-muted', data.message || ''));
      if (settingsHref) {
        var a = el('a', 'btn btn-primary btn-sm mt-3', 'Open analytics settings');
        a.href = settingsHref;
        box.appendChild(a);
      }
      body.appendChild(box);
      live.hidden = true;
      if (data.crawlers) {
        var grid = el('div', 'an-stack');
        grid.appendChild(crawlers(data.crawlers));
        body.appendChild(grid);
      }
      return;
    }
    if (data.live === null || data.live === undefined) live.hidden = true;
    else {
      liveText.textContent = fmt(data.live) + (data.live === 1 ? ' visitor now' : ' visitors now');
      live.hidden = false;
    }
    if (data.partial && data.partial.length) {
      note.textContent =
        'Some figures could not be loaded just now: ' + data.partial.join(', ') + '.';
      note.hidden = false;
    }
    var wrap = el('div', 'an-stack');
    var tiles = el('div', 'an-grid3');
    tiles.appendChild(tile('Visitors', data.visitors));
    tiles.appendChild(tile('Visits', data.visits));
    tiles.appendChild(tile('Page views', data.pageviews));
    wrap.appendChild(tiles);
    wrap.appendChild(chart(data));
    var g1 = el('div', 'an-grid2');
    g1.appendChild(rows('Top pages', data.pages, 'label', 'value'));
    g1.appendChild(
      rows(
        'Referrers and sources',
        data.referrers,
        'label',
        'value',
        null,
        'Mostly direct visits so far.',
      ),
    );
    wrap.appendChild(g1);
    var g2 = el('div', 'an-grid2');
    g2.appendChild(rows('Countries', data.countries, 'label', 'value'));
    g2.appendChild(rows('Devices', data.devices, 'label', 'value'));
    g2.appendChild(rows('Browsers', data.browsers, 'label', 'value'));
    g2.appendChild(rows('Operating systems', data.systems, 'label', 'value'));
    wrap.appendChild(g2);
    var evs = data.events.map(function (e) {
      return { label: EVENT_TEXT[e.name] || e.name, value: e.value };
    });
    var g3 = el('div', 'an-grid2');
    g3.appendChild(
      rows(
        'Events',
        evs.filter(function (e) {
          return e.value > 0;
        }),
        'label',
        'value',
        'What visitors did.',
        'No events yet for this period.',
      ),
    );
    g3.appendChild(funnel(data.funnel));
    wrap.appendChild(g3);
    var g4 = el('div', 'an-grid2');
    g4.appendChild(
      rows(
        'Missing pages',
        data.notFound,
        'path',
        'value',
        'Addresses visitors asked for that do not exist.',
        'No missing pages. Good.',
      ),
    );
    g4.appendChild(crawlers(data.crawlers));
    wrap.appendChild(g4);
    wrap.appendChild(assistantCard(data.assistant));
    wrap.appendChild(speed(data.speed));
    var foot = el('p', 'an-foot');
    foot.textContent =
      'Updated ' +
      new Date(data.fetchedAt).toLocaleTimeString(undefined, {
        hour: '2-digit',
        minute: '2-digit',
      }) +
      '. Figures are cached for a minute.';
    wrap.appendChild(foot);
    body.appendChild(wrap);
  }

  function load() {
    var mine = ++token;
    body.setAttribute('aria-busy', 'true');
    body.innerHTML = skeleton;
    var q = '?range=' + encodeURIComponent(current.range);
    if (current.range === 'custom')
      q += '&from=' + encodeURIComponent(current.from) + '&to=' + encodeURIComponent(current.to);
    fetch(url + q, { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then(function (r) {
        if (!r.ok) throw new Error('bad');
        return r.json();
      })
      .then(function (data) {
        if (mine === token) render(data);
      })
      .catch(function () {
        if (mine === token)
          render({
            state: 'unreachable',
            message: 'The figures could not be loaded. Try again in a moment.',
          });
      });
  }

  Array.prototype.forEach.call(buttons, function (b) {
    b.addEventListener('click', function () {
      var r = b.getAttribute('data-range');
      Array.prototype.forEach.call(buttons, function (o) {
        o.setAttribute('aria-pressed', o === b ? 'true' : 'false');
      });
      custom.hidden = r !== 'custom';
      if (r === 'custom') {
        var first = custom.querySelector('input');
        if (first) first.focus();
        return;
      }
      current = { range: r, from: '', to: '' };
      load();
    });
  });
  custom.addEventListener('submit', function (e) {
    e.preventDefault();
    var from = custom.elements.from.value;
    var to = custom.elements.to.value;
    if (!from || !to || to < from) {
      note.textContent = 'Choose a start date that is not after the end date.';
      note.hidden = false;
      return;
    }
    current = { range: 'custom', from: from, to: to };
    load();
  });

  var lastWidth = body.clientWidth;
  var timer = 0;
  window.addEventListener('resize', function () {
    window.clearTimeout(timer);
    timer = window.setTimeout(function () {
      if (last && last.state === 'ok' && Math.abs(body.clientWidth - lastWidth) > 40) {
        lastWidth = body.clientWidth;
        render(last);
      }
    }, 200);
  });

  load();
})();
