/**
 * public/js/home.js — page d'accueil : adapte le bouton de navigation si l'agent est déjà connecté.
 */
'use strict';

(async function () {
  const { $, api, busy } = window.Spy;
  let loggedIn = false;
  const r = await api('GET', '/api/auth/me');
  if (r.data && r.data.user) {
    loggedIn = true;
    const link = $('#nav-app');
    link.textContent = 'Ouvrir l’app';
    link.classList.replace('btn--ghost', 'btn--primary');
  }
  const tryBtn = $('#try-solo');
  if (tryBtn) {
    tryBtn.addEventListener('click', () => {
      if (loggedIn) { location.href = '/solo'; return; }
      busy(tryBtn, async () => {
        const g = await api('POST', '/api/auth/guest', { displayName: 'Recrue' });
        location.href = g.ok ? '/solo' : '/connexion?suite=/solo';
      });
    });
  }
})();
