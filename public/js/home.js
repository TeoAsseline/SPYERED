/**
 * public/js/home.js — page d'accueil : adapte le bouton de navigation si l'agent est déjà connecté.
 */
'use strict';

(async function () {
  const { $, api } = window.Spy;
  const r = await api('GET', '/api/auth/me');
  if (r.data && r.data.user) {
    const link = $('#nav-app');
    link.textContent = 'Ouvrir l’app';
    link.classList.replace('btn--ghost', 'btn--primary');
  }
})();
