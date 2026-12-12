// Contact page: marks the button busy on send so the form is not submitted twice.
(function () {
  'use strict';
  var form = document.querySelector('[data-contact-form]');
  if (!form) return;
  form.addEventListener('submit', function (event) {
    var button = form.querySelector('button[type="submit"]');
    if (!button) return;
    if (button.getAttribute('aria-busy') === 'true') {
      event.preventDefault();
      return;
    }
    button.setAttribute('aria-busy', 'true');
  });
})();
