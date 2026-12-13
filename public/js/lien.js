/**
 * public/js/lien.js — page /lien/:token : envoi du nouveau mot de passe (réinitialisation).
 * Les autres liens se valident par un simple formulaire POST, sans JavaScript.
 */
'use strict';

(function () {
  const { $, api, showAlert, busy } = window.Spy;
  const form = $('#reset');
  if (document.body.dataset.mode !== 'reset' || !form) return;

  form.addEventListener('submit', e => {
    e.preventDefault();
    busy(e.submitter, async () => {
      const r = await api('POST', '/api/auth/reset', { token: form.dataset.token, password: $('#pw').value });
      if (r.ok) return (location.href = '/connexion?reinitialise=1');
      showAlert($('#msg'), r.data.error || 'Enregistrement impossible.');
    });
  });
})();
