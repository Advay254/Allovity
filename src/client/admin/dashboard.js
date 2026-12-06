// Dashboard enhancements. The page is complete without this script: the server writes the final
// numbers and the chart. This adds a time-of-day greeting, the local date, the count-up of
// figures and the checklist "newly done" animation. Movement is skipped under reduced motion.
(function () {
  'use strict';

  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* Greeting and date in the viewer's own time ------------------------------------------- */
  var greeting = document.querySelector('[data-greeting]');
  if (greeting) {
    var name = greeting.getAttribute('data-name') || '';
    var hour = new Date().getHours();
    var lead = 'Welcome back';
    if (hour >= 5 && hour < 12) lead = 'Good morning';
    else if (hour >= 12 && hour < 18) lead = 'Good afternoon';
    else if (hour >= 18 && hour < 23) lead = 'Good evening';
    greeting.textContent = lead + ', ' + name;
  }
  var today = document.querySelector('time[data-today]');
  if (today) {
    try {
      today.textContent = new Date().toLocaleDateString(undefined, {
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      });
    } catch (e) {
      /* keep the server text */
    }
  }

  /* Count-up of figures: about 600 ms, ease-out, once ------------------------------------- */
  var counters = document.querySelectorAll('[data-count]');
  if (!reduce && counters.length && window.requestAnimationFrame) {
    var DURATION = 600;
    var start = null;
    var targets = Array.prototype.map.call(counters, function (node) {
      var final = parseInt(node.getAttribute('data-count') || '0', 10);
      return { node: node, final: isNaN(final) ? 0 : final };
    });
    targets.forEach(function (t) {
      if (t.final > 0) t.node.textContent = '0';
    });
    var step = function (stamp) {
      if (start === null) start = stamp;
      var progress = Math.min(1, (stamp - start) / DURATION);
      var eased = 1 - Math.pow(1 - progress, 3);
      targets.forEach(function (t) {
        t.node.textContent = String(Math.round(t.final * eased));
      });
      if (progress < 1) window.requestAnimationFrame(step);
      else
        targets.forEach(function (t) {
          t.node.textContent = String(t.final);
        });
    };
    window.requestAnimationFrame(step);
  }

  /* Bars: a tap focuses the bar so its value label shows ----------------------------------- */
  Array.prototype.forEach.call(document.querySelectorAll('.chart .bar'), function (bar) {
    bar.addEventListener('click', function () {
      if (typeof bar.focus === 'function') bar.focus();
    });
  });

  /* Checklist: an item that became done since the last visit draws its check ----------------- */
  var box = document.querySelector('[data-checklist]');
  if (box) {
    var KEY = 'allovity.checklist.done';
    var doneNow = Array.prototype.map.call(
      box.querySelectorAll('[data-check-id][data-done="true"]'),
      function (li) {
        return li.getAttribute('data-check-id');
      },
    );
    var before = null;
    try {
      var saved = window.sessionStorage.getItem(KEY);
      before = saved === null ? null : saved.split(',');
    } catch (e) {
      before = null;
    }
    if (before !== null && !reduce) {
      doneNow.forEach(function (id) {
        if (before.indexOf(id) === -1) {
          var li = box.querySelector('[data-check-id="' + id + '"]');
          if (li) li.classList.add('check__item--new');
        }
      });
    }
    try {
      window.sessionStorage.setItem(KEY, doneNow.join(','));
    } catch (e) {
      /* storage can be blocked; the animation is optional */
    }
  }
})();
