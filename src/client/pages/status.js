// The 404 and maintenance pages. Two small jobs, both optional:
//  1. show a return time in the visitor's own time zone;
//  2. play the owner's Lottie file when one was added (the page only carries a data-lottie
//     address when the file exists). On any problem the built-in animation stays.
(function () {
  'use strict';

  var local = document.querySelector('time[data-local]');
  if (local) {
    try {
      var when = new Date(local.getAttribute('datetime'));
      if (!isNaN(when.getTime())) {
        local.textContent = when.toLocaleString(undefined, {
          day: 'numeric',
          month: 'short',
          hour: '2-digit',
          minute: '2-digit',
        });
      }
    } catch (e) {
      /* keep the server text */
    }
  }

  var art = document.querySelector('.status-art[data-lottie]');
  var still = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!art || still) return;

  var file = art.getAttribute('data-lottie');
  var lib = art.getAttribute('data-lib');
  if (!file || !lib) return;

  var script = document.createElement('script');
  script.src = lib;
  script.onload = function () {
    if (!window.lottie) return;
    fetch(file, { credentials: 'same-origin' })
      .then(function (response) {
        if (!response.ok) throw new Error('missing');
        return response.json();
      })
      .then(function (data) {
        var holder = document.createElement('div');
        holder.className = 'status-lottie';
        holder.setAttribute('aria-hidden', 'true');
        art.appendChild(holder);
        var player = window.lottie.loadAnimation({
          container: holder,
          renderer: 'svg',
          loop: true,
          autoplay: true,
          animationData: data,
        });
        player.addEventListener('DOMLoaded', function () {
          art.classList.add('is-lottie');
        });
      })
      .catch(function () {
        /* the built-in animation stays */
      });
  };
  document.head.appendChild(script);
})();
