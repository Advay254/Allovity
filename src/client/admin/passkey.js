// Passkey ceremonies. A button marked data-passkey="create" registers a passkey and a
// button marked data-passkey="get" signs a challenge with one. Both fetch their options
// from the server, call the browser's WebAuthn API, put the JSON result into a hidden
// field and submit the surrounding form, so the server does all the verifying.
(function () {
  'use strict';

  function toBuffer(value) {
    var base64 = value.replace(/-/g, '+').replace(/_/g, '/');
    var padded = base64 + '==='.slice((base64.length + 3) % 4);
    var raw = atob(padded);
    var bytes = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return bytes.buffer;
  }

  function toText(buffer) {
    var bytes = new Uint8Array(buffer);
    var raw = '';
    for (var i = 0; i < bytes.length; i++) raw += String.fromCharCode(bytes[i]);
    return btoa(raw).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function withBuffers(options) {
    var out = Object.assign({}, options, { challenge: toBuffer(options.challenge) });
    if (options.user) out.user = Object.assign({}, options.user, { id: toBuffer(options.user.id) });
    ['excludeCredentials', 'allowCredentials'].forEach(function (key) {
      if (options[key]) {
        out[key] = options[key].map(function (item) {
          return Object.assign({}, item, { id: toBuffer(item.id) });
        });
      }
    });
    return out;
  }

  function encode(credential) {
    var response = credential.response;
    var out = {
      id: credential.id,
      rawId: toText(credential.rawId),
      type: credential.type,
      clientExtensionResults: credential.getClientExtensionResults
        ? credential.getClientExtensionResults()
        : {},
      response: { clientDataJSON: toText(response.clientDataJSON) },
    };
    if (credential.authenticatorAttachment)
      out.authenticatorAttachment = credential.authenticatorAttachment;
    if (response.attestationObject) {
      out.response.attestationObject = toText(response.attestationObject);
      if (response.getTransports) out.response.transports = response.getTransports();
    } else {
      out.response.authenticatorData = toText(response.authenticatorData);
      out.response.signature = toText(response.signature);
      if (response.userHandle) out.response.userHandle = toText(response.userHandle);
    }
    return out;
  }

  function say(button, message) {
    var form = button.closest('form');
    var status = form && form.querySelector('[data-passkey-status]');
    if (status) status.textContent = message;
  }

  var supported = !!(window.PublicKeyCredential && navigator.credentials);

  Array.prototype.forEach.call(document.querySelectorAll('[data-passkey]'), function (button) {
    if (!supported) {
      button.setAttribute('disabled', 'disabled');
      say(button, 'This browser does not support passkeys. Use another method.');
      return;
    }
    button.addEventListener('click', function () {
      var form = button.closest('form');
      var field = form && form.querySelector('[data-passkey-field]');
      if (!form || !field || button.getAttribute('aria-busy') === 'true') return;
      var creating = button.getAttribute('data-passkey') === 'create';
      button.setAttribute('aria-busy', 'true');
      say(
        button,
        creating
          ? 'Follow the prompt on your device.'
          : 'Follow the prompt on your device to confirm it is you.',
      );

      fetch(button.getAttribute('data-options-url'), {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ _csrf: button.getAttribute('data-csrf') }),
      })
        .then(function (res) {
          if (!res.ok) throw new Error('options');
          return res.json();
        })
        .then(function (options) {
          var publicKey = withBuffers(options);
          return creating
            ? navigator.credentials.create({ publicKey: publicKey })
            : navigator.credentials.get({ publicKey: publicKey });
        })
        .then(function (credential) {
          if (!credential) throw new Error('cancelled');
          field.value = JSON.stringify(encode(credential));
          if (form.requestSubmit) form.requestSubmit();
          else form.submit();
        })
        .catch(function (error) {
          button.removeAttribute('aria-busy');
          say(
            button,
            error && error.name === 'NotAllowedError'
              ? 'The request was cancelled or timed out. Try again.'
              : 'The passkey step did not work. Try again, or use another method.',
          );
        });
    });
  });
})();
