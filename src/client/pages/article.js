// Update articles: a table of contents from the headings, and the share buttons.
(function () {
  'use strict';

  var article = document.querySelector('[data-article]');
  if (!article) return;

  function slug(text, used) {
    var base =
      text
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 48) || 'section';
    var id = base;
    var n = 2;
    while (used[id] || document.getElementById(id)) {
      id = base + '-' + n;
      n += 1;
    }
    used[id] = true;
    return id;
  }

  var heads = article.querySelectorAll('h2, h3');
  var holder = document.querySelector('[data-toc]');
  if (holder && heads.length >= 3) {
    var used = {};
    var nav = document.createElement('nav');
    nav.className = 'toc';
    nav.setAttribute('aria-label', 'On this page');
    var title = document.createElement('p');
    title.className = 'toc__title';
    title.textContent = 'On this page';
    var list = document.createElement('ol');
    Array.prototype.forEach.call(heads, function (h) {
      if (!h.id) h.id = slug(h.textContent || '', used);
      var li = document.createElement('li');
      if (h.tagName === 'H3') li.className = 'toc__sub';
      var a = document.createElement('a');
      a.href = '#' + h.id;
      a.textContent = h.textContent;
      li.appendChild(a);
      list.appendChild(li);
    });
    nav.appendChild(title);
    nav.appendChild(list);
    holder.appendChild(nav);
    holder.hidden = false;
  }

  var copy = document.querySelector('[data-copy-link]');
  if (copy) {
    var label = copy.querySelector('span');
    copy.addEventListener('click', function () {
      var url = location.origin + location.pathname;
      var done = function () {
        if (label) label.textContent = 'Link copied';
        window.setTimeout(function () {
          if (label) label.textContent = 'Copy link';
        }, 1800);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url).then(done, function () {});
      }
    });
  }
  var system = document.querySelector('[data-share-system]');
  if (system && navigator.share) {
    system.hidden = false;
    system.addEventListener('click', function () {
      navigator
        .share({ title: document.title, url: location.origin + location.pathname })
        .catch(function () {});
    });
  }
  var print = document.querySelector('[data-print]');
  if (print) {
    print.addEventListener('click', function () {
      window.print();
    });
  }
})();
