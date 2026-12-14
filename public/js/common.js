/**
 * public/js/common.js — utilitaires partagés par toutes les pages.
 * Chargé avant le script de chaque page ; expose window.Spy.
 */
'use strict';

(function () {
  /** Échappe un texte avant de l'injecter dans du HTML. À utiliser pour TOUTE donnée. */
  function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

  /**
   * Appel JSON à l'API. Renvoie { ok, status, data } sans jamais lever pour une erreur HTTP.
   * Les cookies de session partent automatiquement (même origine).
   */
  async function api(method, url, body) {
    const opts = { method, headers: { Accept: 'application/json' }, credentials: 'same-origin' };
    if (body !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    try {
      const res = await fetch(url, opts);
      let data = {};
      try { data = await res.json(); } catch (_) { data = {}; }
      return { ok: res.ok, status: res.status, data };
    } catch (_) {
      return { ok: false, status: 0, data: { error: 'Connexion au serveur impossible. Vérifie ton réseau.' } };
    }
  }

  /** Message dans une zone .alert (texte uniquement ; un lien de développement est ajouté proprement). */
  function showAlert(el, message, kind = 'error', devLink = '') {
    if (!el) return;
    el.className = 'alert alert--' + kind;
    el.textContent = message;
    if (devLink) {
      el.append(document.createElement('br'), 'Mode développement, lien : ');
      const a = document.createElement('a');
      a.href = devLink;
      a.textContent = devLink;
      el.append(a);
    }
    el.hidden = false;
  }

  function hideAlert(el) { if (el) el.hidden = true; }

  /** Petite notification éphémère en bas d'écran. */
  function toast(message, kind = '') {
    let zone = $('.toast-zone');
    if (!zone) {
      zone = document.createElement('div');
      zone.className = 'toast-zone';
      zone.setAttribute('role', 'status');
      document.body.append(zone);
    }
    const t = document.createElement('div');
    t.className = 'toast' + (kind ? ' toast--' + kind : '');
    t.textContent = message;
    zone.append(t);
    setTimeout(() => t.remove(), 4200);
  }

  /** Désactive un bouton pendant une action asynchrone. */
  async function busy(button, fn) {
    if (button) button.disabled = true;
    try { return await fn(); } finally { if (button) button.disabled = false; }
  }

  /** Valeurs d'un formulaire sous forme d'objet (champs nommés). */
  function formData(form) {
    return Object.fromEntries(new FormData(form).entries());
  }

  const params = new URLSearchParams(location.search);

  function formatDate(ms) {
    if (!ms) return '';
    return new Date(ms).toLocaleString('fr-FR', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  // Service worker : installation de l'app et page « liaison perdue » hors ligne.
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => { /* facultatif */ }));
  }

  // Compte connecté (une seule requête par page, partagée par les scripts qui en ont besoin).
  let mePromise = null;
  const me = () => (mePromise = mePromise || api('GET', '/api/auth/me').then(r => (r.ok && r.data.user) || null));

  // Navigation de l'app (barre du bas, barre latérale sur ordinateur) : lien actif, lien admin.
  const nav = document.querySelector('.app-nav');
  if (nav) {
    for (const a of nav.querySelectorAll('[data-match]')) {
      if (a.dataset.match.split(' ').some(p => location.pathname === p || location.pathname.startsWith(p + '/'))) a.setAttribute('aria-current', 'page');
    }
    me().then(u => { const admin = nav.querySelector('#tab-admin'); if (admin && u) admin.hidden = !u.isAdmin; });
  }

  window.Spy = Object.assign(window.Spy || {}, { esc, $, $$, api, showAlert, hideAlert, toast, busy, formData, params, formatDate, me });
})();
