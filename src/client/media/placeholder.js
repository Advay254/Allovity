// Gives images made by the media image helper their placeholder background colour.
// The colour travels in a data attribute because the content security policy has no
// inline styles. Include this script on any page that uses the helper.
(function () {
  'use strict';
  function apply(root) {
    var images = root.querySelectorAll('img[data-placeholder]');
    for (var i = 0; i < images.length; i += 1) {
      var color = images[i].getAttribute('data-placeholder');
      if (/^#[0-9a-f]{6}$/i.test(color)) images[i].style.backgroundColor = color;
    }
  }
  apply(document);
})();
