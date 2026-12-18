/**
 * public/js/connexion.js — page /connexion : connexion, inscription, lien magique,
 * mot de passe oublié et deuxième étape 2FA.
 */
'use strict';

(function () {
  const { $, $$, api, showAlert, hideAlert, busy, formData, params } = window.Spy;

  const msg = $('#msg');
  const tabs = $('#tabs');
  const LABELS = {
    login: 'Accès agent', register: 'Recrutement', magic: 'Lien de connexion',
    forgot: 'Mot de passe oublié', '2fa': 'Double authentification', sent: 'Message envoyé',
  };
  let lastEmail = '';
  const next = safeNext(params.get('suite'));

  /** Retour après connexion : uniquement un chemin interne (pas de redirection ouverte). */
  function safeNext(value) {
    return value && /^\/(?!\/)[\w\-/?=&.%]*$/.test(value) ? value : '';
  }

  function show(view, { keepMessage = false } = {}) {
    if (!keepMessage) hideAlert(msg);
    $$('[data-view]').forEach(el => {
      if (el.classList.contains('tab')) el.setAttribute('aria-selected', String(el.dataset.view === view));
      else el.hidden = el.dataset.view !== view;
    });
    tabs.hidden = !['login', 'register'].includes(view);
    $('#view-label').textContent = LABELS[view] || LABELS.login;
    const first = $('#view-' + view + ' input');
    if (first && window.matchMedia('(pointer: fine)').matches) first.focus();
  }

  function goHome(target) {
    location.href = next || target || '/app';
  }

  $$('.tab').forEach(t => t.addEventListener('click', () => show(t.dataset.view)));
  $$('[data-goto]').forEach(b => b.addEventListener('click', () => show(b.dataset.goto)));

  // ── Connexion ────────────────────────────────────────────────────
  $('#view-login').addEventListener('submit', e => {
    e.preventDefault();
    const btn = e.submitter;
    busy(btn, async () => {
      const r = await api('POST', '/api/auth/login', formData(e.target));
      if (r.data.needs2fa) return show('2fa');
      if (!r.ok) return showAlert(msg, r.data.error || 'Connexion impossible.');
      if (r.data.setup2fa && !r.data.user.totp) return (location.href = '/compte?admin2fa=1#securite');
      goHome(r.data.next);
    });
  });

  // ── Deuxième étape 2FA ───────────────────────────────────────────
  $('#view-2fa').addEventListener('submit', e => {
    e.preventDefault();
    busy(e.submitter, async () => {
      const r = await api('POST', '/api/auth/2fa/login', formData(e.target));
      if (r.ok) return goHome(r.data.next);
      if (r.data.code === 'expired') show('login', { keepMessage: true });
      showAlert(msg, r.data.error || 'Code refusé.');
    });
  });

  // ── Inscription ──────────────────────────────────────────────────
  $('#view-register').addEventListener('submit', e => {
    e.preventDefault();
    busy(e.submitter, async () => {
      const body = formData(e.target);
      const tsInput = $('[name="cf-turnstile-response"]');
      if (tsInput) body.turnstile = tsInput.value;
      const r = await api('POST', '/api/auth/register', body);
      if (!r.ok) {
        if (window.turnstile) window.turnstile.reset();
        return showAlert(msg, r.data.error || 'Inscription impossible.');
      }
      lastEmail = r.data.email;
      $('#login-id').value = r.data.email;
      show('sent');
      if (r.data.error) showAlert(msg, r.data.error);
      else if (r.data.devLink) showAlert(msg, 'Aucun serveur d’e-mail configuré.', 'ok', r.data.devLink);
    });
  });

  $('#resend').addEventListener('click', e => {
    busy(e.currentTarget, async () => {
      const r = await api('POST', '/api/auth/resend', { email: lastEmail });
      showAlert(msg, r.data.message || r.data.error || 'Demande envoyée.', r.ok ? 'ok' : 'error', r.data.devLink);
    });
  });

  // ── Accès invité ─────────────────────────────────────────────────
  $('#guest-btn').addEventListener('click', e => {
    busy(e.currentTarget, async () => {
      const r = await api('POST', '/api/auth/guest', { displayName: $('#guest-name').value });
      if (!r.ok) return showAlert(msg, r.data.error || 'Connexion invitée impossible.');
      goHome();
    });
  });

  // ── Lien magique et mot de passe oublié ──────────────────────────
  for (const [id, url] of [['#view-magic', '/api/auth/magic'], ['#view-forgot', '/api/auth/forgot']]) {
    $(id).addEventListener('submit', e => {
      e.preventDefault();
      busy(e.submitter, async () => {
        const r = await api('POST', url, formData(e.target));
        showAlert(msg, r.data.message || r.data.error || 'Demande envoyée.', r.ok ? 'ok' : 'error', r.data.devLink);
      });
    });
  }

  // ── Turnstile (facultatif) ───────────────────────────────────────
  function loadTurnstile(siteKey) {
    const box = $('#turnstile');
    box.dataset.sitekey = siteKey;
    box.dataset.theme = 'dark';
    box.hidden = false;
    const s = document.createElement('script');
    s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js';
    s.async = true;
    document.head.append(s);
  }

  // ── État initial ─────────────────────────────────────────────────
  (async function init() {
    const r = await api('GET', '/api/auth/me');
    const me = r.data || {};
    if (me.user && !params.has('etape')) return goHome();
    if (me.allowRegistration === false) $('[data-view="register"].tab').hidden = true;
    if (me.turnstileSiteKey) loadTurnstile(me.turnstileSiteKey);

    const errors = {
      lien: 'Ce lien est invalide, expiré ou déjà utilisé. Demande-en un nouveau.',
      suspendu: 'Ce compte est suspendu. Contacte l’administrateur.',
      session: 'Session impossible à ouvrir. Réessaie.',
    };
    if (params.get('etape') === '2fa' && me.pending2fa) show('2fa');
    else if (params.has('inscription')) show('register');
    else show('login');

    if (errors[params.get('erreur')]) showAlert(msg, errors[params.get('erreur')]);
    else if (params.has('reinitialise')) showAlert(msg, 'Mot de passe changé. Connecte-toi avec le nouveau.', 'ok');
    else if (params.has('adresse')) showAlert(msg, 'Nouvelle adresse confirmée.', 'ok');
  })();
})();
