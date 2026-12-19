/**
 * public/js/app.js — QG de l'agent (/app) : briefing de Spy, rejoindre ou créer une opération,
 * opérations en cours, transmissions (notifications, Web Push), installation.
 */
'use strict';

(function () {
  const { $, $$, esc, api, toast, busy, showAlert, params, formatDate } = window.Spy;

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

  // ── Rejoindre ────────────────────────────────────────────────────
  $('#join').addEventListener('submit', e => {
    e.preventDefault();
    const code = $('#join-code').value.toUpperCase().replace(/[\s-]+/g, '');
    if (!/^[A-Z0-9]{6}$/.test(code)) {
      window.Spy.sound.play('denied');
      return toast('Le code fait six caractères (lettres et chiffres).', 'error');
    }
    location.href = '/partie/' + code;
  });
  // Un lien collé dans le champ : on garde le code.
  $('#join-code').addEventListener('input', e => {
    const m = /\/partie\/([A-Za-z0-9]{6})/.exec(e.target.value);
    if (m) e.target.value = m[1].toUpperCase();
  });

  // ── Mes opérations ouvertes ──────────────────────────────────────
  const STATUS = { lobby: 'Salon', running: 'En cours', paused: 'En pause' };
  async function loadMine() {
    const r = await api('GET', '/api/sessions');
    if (!r.ok) return;
    const list = r.data.sessions;
    $('#mine').hidden = !list.length;
    $('#mine-list').innerHTML = list.map(s => '<li><a class="op" href="/partie/' + esc(s.code) + '">'
      + '<span class="op__title">' + esc(s.title) + '</span>'
      + '<span class="op__meta">' + esc(s.game_name) + ' · ' + s.players + ' agent(s)' + (s.is_host ? ' · hôte' : '') + '</span>'
      + '<span class="badge' + (s.status === 'running' ? ' badge--new' : '') + '">' + esc(STATUS[s.status] || s.status) + '</span>'
      + '</a></li>').join('');
  }

  // ── Créer une opération ──────────────────────────────────────────
  let user = null;
  let games = {};
  let chosen = null;
  const dialog = $('#create');

  $$('.game-card').forEach(card => card.addEventListener('click', e => {
    e.preventDefault();
    const g = games[card.dataset.game];
    if (card.getAttribute('aria-disabled') === 'true' || !g || !g.enabled) {
      window.Spy.sound.play('denied');
      window.Spy.vibrate([30, 40, 30]);
      return toast(g && !g.enabled ? 'Opération fermée par l’Agence pour le moment.' : 'Opération en préparation. Spy prévient dès qu’elle ouvre.');
    }
    if (g.code === 'solo') { location.href = '/solo'; return; }      // le solo n'a pas de salon
    if (user && !user.emailVerified) {
      window.Spy.sound.play('denied');
      return toast('Confirme d’abord ton adresse e-mail pour créer une partie.', 'error');
    }
    chosen = g;
    $('#create-title').textContent = g.name;
    $('#create-desc').textContent = card.querySelector('p').textContent;
    $('#create-note').hidden = g.playable;
    $('#create-msg').hidden = true;
    $('#create-form').reset();
    dialog.showModal();
  }));
  $('#create-cancel').addEventListener('click', () => dialog.close());
  $('#create-form').addEventListener('submit', async e => {
    e.preventDefault();
    const btn = e.submitter || e.target.querySelector('[type=submit]');
    const r = await busy(btn, () => api('POST', '/api/sessions', { game: chosen.code, title: e.target.title.value }));
    if (!r.ok) return showAlert($('#create-msg'), r.data.error || 'Impossible de créer la partie.');
    window.Spy.sound.play('success');
    location.href = '/partie/' + r.data.code;
  });

  async function loadGames() {
    const r = await api('GET', '/api/games');
    if (!r.ok) return;
    for (const g of r.data.games) {
      games[g.code] = g;
      const card = document.querySelector('.game-card[data-game="' + g.code + '"]');
      if (!card) continue;
      const badge = card.querySelector('.badge');
      if (g.code === 'solo') {
        badge.hidden = g.enabled;
        badge.textContent = 'Fermé';
        card.setAttribute('aria-disabled', g.enabled ? 'false' : 'true');
        continue;
      }
      badge.hidden = g.enabled && g.playable;
      badge.textContent = g.enabled ? 'Salon seulement' : 'Fermé';
      card.setAttribute('aria-disabled', g.enabled ? 'false' : 'true');
    }
  }

  // ── Transmissions ────────────────────────────────────────────────
  function renderInbox(data) {
    if (!data) return;
    const items = data.notifications.slice(0, 15);
    $('#inbox-read').hidden = !data.unread;
    $('#inbox-list').innerHTML = items.length ? items.map(n => '<li class="inbox__item' + (n.read ? '' : ' is-unread') + '">'
      + (n.data && typeof n.data.url === 'string' && n.data.url.startsWith('/') ? '<a href="' + esc(n.data.url) + '">' : '<div>')
      + '<strong>' + esc(n.title) + '</strong>' + (n.body ? '<span>' + esc(n.body) + '</span>' : '')
      + '<time class="mono">' + esc(formatDate(n.createdAt)) + '</time>'
      + (n.data && typeof n.data.url === 'string' && n.data.url.startsWith('/') ? '</a>' : '</div>') + '</li>').join('')
      : '<li class="empty">Aucune transmission pour l’instant.</li>';
    // Les 6 dernières seulement ; le reste sur demande (la liste n'étire plus la page).
    const more = $('#inbox-more');
    more.hidden = items.length <= 6 || $('#inbox-list').classList.contains('is-open');
  }
  $('#inbox-more').addEventListener('click', e => { $('#inbox-list').classList.add('is-open'); e.currentTarget.hidden = true; });
  async function loadInbox() { renderInbox(await window.Spy.live.refreshCount()); }
  $('#inbox-read').addEventListener('click', async () => {
    await api('POST', '/api/notifications/read', {});
    loadInbox();
  });
  window.Spy.live.on('notification', () => { loadInbox(); loadMine(); });

  // ── Notifications push ───────────────────────────────────────────
  const PUSH_TEXT = {
    off: ['Reçois les indices et les alertes même téléphone en poche.', 'Activer les notifications'],
    on: ['Notifications actives sur cet appareil.', 'Couper sur cet appareil'],
    denied: ['Notifications bloquées : autorise-les dans les réglages du navigateur pour ce site.', null],
  };
  async function renderPush(stateOverride) {
    const st = stateOverride || (await window.Spy.live.push.status()).state;
    const t = PUSH_TEXT[st];
    $('#push-box').hidden = !t;
    if (!t) return;
    $('#push-text').textContent = t[0];
    $('#push-btn').hidden = !t[1];
    $('#push-btn').textContent = t[1] || '';
    $('#push-btn').dataset.state = st;
  }
  $('#push-btn').addEventListener('click', async e => {
    const on = e.currentTarget.dataset.state === 'on';
    const res = await busy(e.currentTarget, () => on ? window.Spy.live.push.disable() : window.Spy.live.push.enable());
    if (res !== 'on' && res !== 'off' && res !== 'denied') toast(res, 'error');
    if (res === 'on') toast('Notifications activées.', 'ok');
    renderPush(PUSH_TEXT[res] ? res : undefined);
  });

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
    user = r.data && r.data.user;
    if (!user) return (location.href = '/connexion?suite=/app');
    window.Spy.sound.configure({ sound: user.sound, vibration: user.vibration });

    $('#avatar').textContent = [...user.displayName][0].toUpperCase();
    $('#unverified').hidden = user.emailVerified;
    $('#tab-admin').hidden = !user.isAdmin;

    const welcome = params.has('bienvenue') ? 'Bienvenue à l’Agence. Ton dossier est ouvert. ' : '';
    loadGames();
    loadMine();
    loadInbox();
    loadLeague();
    renderPush();
    typewrite($('#spy-text'), greeting(user.displayName) + welcome + TIPS[Math.floor(Math.random() * TIPS.length)]);
  })();

  async function loadLeague() {
    const r = await api('GET', '/api/account/leaderboard');
    if (!r.ok) return;
    const top = r.data.top || [];
    $('#league-list').innerHTML = top.length
      ? top.map(x => '<li><span class="players__name">' + x.rank + '. ' + esc(x.name) + (x.isMe ? ' <small class="muted">(toi)</small>' : '') + '</span>'
        + '<span class="mono">' + x.points + ' pts</span></li>').join('')
      : '<li class="empty">Aucun point marqué cette semaine. Lance une enquête !</li>';
  }
})();
