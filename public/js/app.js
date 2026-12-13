/**
 * public/js/app.js — QG de l'agent (/app) : briefing de Spy, accès aux jeux, installation.
 */
'use strict';

(function () {
  const { $, $$, api, toast, params } = window.Spy;

  // ── Spy, agent de briefing ───────────────────────────────────────
  const TIPS = [
    'Un bon agent ne boit jamais dans un gobelet qu’il a quitté des yeux.',
    'Si quelqu’un insiste pour te faire dire un mot précis… méfie-toi.',
    'Un alibi se raconte à deux. Les détails qui ne collent pas trahissent toujours.',
    'Prends des notes. Ta mémoire est le premier agent double.',
    'Les indices du Directeur peuvent être faux. Les miens ne le sont jamais.',
    'Personne n’est vraiment celui qu’il prétend être. Moi, je suis un chat.',
  ];

  function greeting(name) {
    const h = new Date().getHours();
    const hello = h >= 18 || h < 5 ? 'Bonsoir' : 'Bonjour';
    return hello + ', agent ' + name + '. ';
  }

  /** Effet machine à écrire, avec un petit son de télex si l'agent a déjà touché la page. */
  function typewrite(el, text) {
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce) { el.textContent = text; return; }
    el.textContent = '';
    el.classList.add('typing');
    let i = 0;
    const timer = setInterval(() => {
      el.textContent = text.slice(0, ++i);
      if (i % 3 === 0) window.Spy.sound.play('type');
      if (i >= text.length) { clearInterval(timer); el.classList.remove('typing'); }
    }, 28);
  }

  // ── Jeux pas encore ouverts ──────────────────────────────────────
  $$('.game-card[aria-disabled="true"]').forEach(card => card.addEventListener('click', e => {
    e.preventDefault();
    window.Spy.sound.play('denied');
    window.Spy.vibrate([30, 40, 30]);
    toast('Opération en préparation. Spy prévient dès qu’elle ouvre.');
  }));

  // ── Installation (PWA) ───────────────────────────────────────────
  let deferred = null;
  window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault();
    deferred = e;
    $('#install').hidden = false;
  });
  $('#install-btn').addEventListener('click', async () => {
    if (!deferred) return;
    deferred.prompt();
    await deferred.userChoice;
    deferred = null;
    $('#install').hidden = true;
  });

  // ── Chargement ───────────────────────────────────────────────────
  (async function init() {
    const r = await api('GET', '/api/auth/me');
    const user = r.data && r.data.user;
    if (!user) return (location.href = '/connexion?suite=/app');
    window.Spy.sound.configure({ sound: user.sound, vibration: user.vibration });

    $('#avatar').textContent = [...user.displayName][0].toUpperCase();
    $('#unverified').hidden = user.emailVerified;
    $('#tab-admin').hidden = !user.isAdmin;

    const welcome = params.has('bienvenue') ? 'Bienvenue à l’Agence. Ton dossier est ouvert. ' : '';
    typewrite($('#spy-text'), greeting(user.displayName) + welcome + TIPS[Math.floor(Math.random() * TIPS.length)]);
  })();
})();
