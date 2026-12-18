/**
 * public/js/partie.js — page d'une opération (/partie/<CODE>) : aperçu, salon, partie en cours, fin.
 *
 * L'état vient du serveur (GET puis poussé par le socket à chaque changement). Les actions passent
 * par l'API REST. Les modules de jeu (étapes 5 à 7) s'enregistrent dans Spy.games[code] et
 * dessinent la vue « en cours » dans #game : render(container, state, api).
 */
'use strict';

(function () {
  const { $, $$, esc, api, showAlert, toast, busy } = window.Spy;
  window.Spy.games = window.Spy.games || {};

  const code = decodeURIComponent(location.pathname.split('/').pop() || '').toUpperCase();
  const msg = $('#msg');
  const STATUS = { lobby: 'Salon ouvert', running: 'En cours', paused: 'En pause', finished: 'Terminée', cancelled: 'Annulée' };
  let state = null;
  let lastStatus = null;
  let allies = null;
  const invitedIds = new Set();

  const call = (path, body) => api('POST', '/api/sessions/' + encodeURIComponent(code) + path, body || {});

  /** Outils donnés aux modules de jeu : action serveur (erreur affichée), confirmation, alerte. */
  const gameApi = {
    async action(name, data, button) {
      const r = await busy(button || null, () => call('/action', { action: name, data: data || {} }));
      if (!r.ok) { showAlert(msg, r.data.error || 'Action impossible.'); if (window.Spy.sound) window.Spy.sound.play('denied'); return null; }
      msg.hidden = true;
      return r.data;
    },
    confirm: (title, text, ok) => confirmDialog(title, text, ok),
    error: text => { showAlert(msg, text); if (window.Spy.sound) window.Spy.sound.play('denied'); },
    code,
    name: id => { const p = state && state.players && state.players.find(x => x.id === id); return p ? p.name : 'Agent inconnu'; },
  };

  function confirmDialog(title, text, ok = 'Confirmer') {
    return new Promise(resolve => {
      const d = $('#confirm');
      $('#confirm-title').textContent = title;
      $('#confirm-text').textContent = text;
      $('#confirm-ok').textContent = ok;
      d.returnValue = '';
      d.addEventListener('close', () => resolve(d.returnValue === 'oui'), { once: true });
      d.showModal();
    });
  }

  function bind(name, value) { $$('[data-bind="' + name + '"]').forEach(el => { el.textContent = value; }); }

  function render(s) {
    state = s;
    $('#loading').hidden = true;
    document.title = (s.title || 'Opération') + ' — SPYERED';
    bind('gameName', s.gameName);
    bind('title', s.title);
    bind('code', s.code);
    bind('statusLabel', STATUS[s.status] || s.status);
    bind('playerCount', s.playerCount);
    bind('bounds', s.minPlayers + ' à ' + s.maxPlayers + ' joueurs');
    bind('countLabel', s.playerCount + ' / ' + s.maxPlayers);

    const live = ['lobby', 'running', 'paused'].includes(s.status);
    $('#preview').hidden = !(!s.member && live);
    $('#lobby').hidden = !(s.member && s.status === 'lobby');
    $('#running').hidden = !(s.member && (s.status === 'running' || s.status === 'paused'));
    $('#ended').hidden = live;
    $('#join-btn').hidden = s.status !== 'lobby';
    if (!s.member && s.status !== 'lobby' && live) showAlert(msg, 'Cette opération a déjà commencé : on ne peut plus la rejoindre.');

    if (s.member && s.status === 'lobby') renderLobby(s);
    if (s.member && (s.status === 'running' || s.status === 'paused')) renderRunning(s);
    if (!live) renderEnded(s);

    if (lastStatus && lastStatus !== s.status && s.status === 'running' && window.Spy.sound) window.Spy.sound.play('reveal');
    lastStatus = s.status;
  }

  function renderLobby(s) {
    const director = s.me && s.me.role === 'director';
    $('#director-note').hidden = !director;
    $('#players').innerHTML = s.players.map(p => '<li data-id="' + p.id + '"><span class="players__name">' + esc(p.name)
      + (p.isMe ? ' <small class="muted">(toi)</small>' : '') + '</span>'
      + (p.role === 'director' ? '<span class="badge badge--new">Directeur</span>' : p.isHost ? '<span class="badge">Hôte</span>' : '')
      + (s.isHost && !p.isMe ? '<button class="linkbtn linkbtn--danger" type="button" data-kick="' + p.id + '">Retirer</button>' : '')
      + '</li>').join('');
    const missing = s.minPlayers - s.playerCount;
    $('#lobby-hint').textContent = missing > 0
      ? 'Encore ' + missing + ' agent(s) pour pouvoir lancer.'
      : s.canStart ? 'Tout le monde est là ? L’hôte peut lancer l’opération.' : 'Ce jeu arrive bientôt : le salon fonctionne, le lancement viendra avec son module.';
    $('#host-actions').hidden = !s.isHost;
    $('#player-actions').hidden = s.isHost;
    $('#start-btn').disabled = missing > 0 || !s.canStart;
    renderSquadInvite(s);
    const mod = window.Spy.games[s.game];
    if (mod && mod.renderLobby) mod.renderLobby($('#lobby-extra'), s, gameApi);
  }

  async function renderSquadInvite(s) {
    const box = $('#squad-invite');
    if (!s.isHost) { box.hidden = true; return; }
    if (allies === null) {
      allies = [];
      const r = await api('GET', '/api/account/allies');
      if (r.ok) allies = r.data.allies || [];
    }
    box.hidden = !allies.length;
    if (!allies.length) return;
    $('#squad-chips').innerHTML = allies.map(a =>
      '<button class="chip" type="button" data-invite-id="' + a.id + '"'
      + (invitedIds.has(a.id) ? ' aria-pressed="true" disabled' : '') + '>'
      + esc(a.displayName) + (invitedIds.has(a.id) ? ' ✓' : '') + '</button>').join('');
  }

  function renderRunning(s) {
    $('#running-host-actions').hidden = !s.isHost;
    $('#running-info').textContent = s.plannedEndAt
      ? 'Fin prévue vers ' + new Date(s.plannedEndAt).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) + '.'
      : (s.view && s.view.aliveCount != null ? s.view.aliveCount : s.playerCount) + ' agents en mission.';
    const mod = window.Spy.games[s.game];
    if (mod) mod.render($('#game'), s, gameApi);
    else $('#game').innerHTML = '<p class="empty">Le dossier de ce jeu arrive bientôt.</p>';
  }

  function renderEnded(s) {
    const finished = s.status === 'finished';
    $('#ended-stamp').textContent = finished ? 'Mission terminée' : 'Annulée';
    $('#ended-stamp').className = 'stamp stamp--big ' + (finished ? 'stamp--green' : '');
    $('#ended-text').textContent = finished ? 'L’opération est terminée.' : 'Cette opération a été annulée.';
    const ranked = (s.players || []).filter(p => p.rank).sort((a, b) => a.rank - b.rank);
    const mod = window.Spy.games[s.game];
    if (mod && mod.renderEnded) mod.renderEnded($('#ended-extra'), s, gameApi);
    $('#ranking').innerHTML = ranked.map(p => '<li><span class="players__name">' + p.rank + '. ' + esc(p.name) + '</span>'
      + (p.score != null ? '<span class="mono">' + esc(mod && mod.scoreLabel ? mod.scoreLabel(p.score) : p.score + ' pts') + '</span>' : '') + '</li>').join('');
    const trophies = s.trophies || [];
    $('#trophies').innerHTML = trophies.map(t => '<li class="trophy"><span class="classified">' + esc(t.label) + '</span><strong>' + esc(t.who) + '</strong></li>').join('');
    $('#rematch-btn').hidden = !s.member;
  }

  // ── Actions ──────────────────────────────────────────────────────
  async function act(button, path, body, okText) {
    const r = await busy(button, () => call(path, body));
    if (!r.ok) { showAlert(msg, r.data.error || 'Action impossible.'); if (window.Spy.sound) window.Spy.sound.play('denied'); return null; }
    msg.hidden = true;
    if (okText) toast(okText, 'ok');
    return r.data;
  }

  $('#join-btn').addEventListener('click', async e => {
    const data = await act(e.currentTarget, '/join');
    if (data) { render(data.session); watch(); if (window.Spy.sound) window.Spy.sound.play('success'); }
  });
  $('#leave-btn').addEventListener('click', async e => {
    if (!await confirmDialog('Quitter le salon ?', 'Tu pourras revenir avec le code tant que l’opération n’a pas commencé.', 'Quitter')) return;
    if (await act(e.currentTarget, '/leave')) location.href = '/app';
  });
  $('#start-btn').addEventListener('click', async e => {
    const btn = e.currentTarget;
    if (!await confirmDialog('Lancer l’opération ?', 'Plus personne ne pourra rejoindre ensuite.', 'Lancer')) return;
    // Un module peut préparer le lancement (ex. Dossier Croisé complète son pack avec l'IA).
    const mod = state && window.Spy.games[state.game];
    if (mod && mod.beforeStart && !await busy(btn, () => mod.beforeStart(state, gameApi))) return;
    await act(btn, '/start');
  });
  for (const id of ['#cancel-btn', '#cancel-running-btn']) {
    $(id).addEventListener('click', async e => {
      if (!await confirmDialog('Annuler l’opération ?', 'Tous les agents seront prévenus. Action définitive.', 'Annuler l’opération')) return;
      await act(e.currentTarget, '/cancel', {}, 'Opération annulée.');
    });
  }
  $('#players').addEventListener('click', async e => {
    const b = e.target.closest('[data-kick]');
    if (!b) return;
    const name = b.closest('li').querySelector('.players__name').textContent;
    if (await confirmDialog('Retirer ' + name + ' ?', 'Il ne pourra plus rejoindre cette opération.', 'Retirer')) await act(b, '/kick', { playerId: Number(b.dataset.kick) });
  });

  $('#share-btn').addEventListener('click', async () => {
    const url = location.origin + '/partie/' + code;
    const text = 'Rejoins l’opération « ' + state.title + ' » sur SPYERED — code ' + code;
    if (navigator.share) { try { await navigator.share({ title: 'SPYERED', text, url }); return; } catch (_) { /* annulé */ } }
    try { await navigator.clipboard.writeText(url); toast('Lien copié : ' + url, 'ok'); } catch (_) { toast('Code : ' + code); }
  });

  $('#qr-btn').addEventListener('click', async e => {
    const box = $('#qr-box');
    const btn = e.currentTarget;
    if (!box.hidden) { box.hidden = true; btn.setAttribute('aria-expanded', 'false'); return; }
    const img = $('#lobby-qr');
    if (!img.src) {
      const r = await busy(btn, () => api('GET', '/api/sessions/' + encodeURIComponent(code) + '/qr'));
      if (!r.ok) return showAlert(msg, r.data.error || 'QR code indisponible.');
      img.src = r.data.qr;
    }
    box.hidden = false;
    btn.setAttribute('aria-expanded', 'true');
  });

  $('#rematch-btn').addEventListener('click', async e => {
    const data = await act(e.currentTarget, '/rematch');
    if (data && data.code) location.href = '/partie/' + data.code;
  });

  $('#share-end-btn').addEventListener('click', async () => {
    if (!state) return;
    const ranked = (state.players || []).filter(p => p.rank).sort((a, b) => a.rank - b.rank).slice(0, 3);
    const podium = ranked.map(p => p.rank + '. ' + p.name).join(' · ');
    const text = 'SPYERED · ' + state.gameName + ' — « ' + state.title + ' »'
      + (podium ? '\nPodium : ' + podium : '') + '\nRejoins l’Agence : ' + location.origin;
    if (navigator.share) { try { await navigator.share({ title: 'SPYERED', text, url: location.origin }); return; } catch (_) { /* annulé */ } }
    try { await navigator.clipboard.writeText(text); toast('Résultat copié pour le partage.', 'ok'); } catch (_) { toast('Partage indisponible.'); }
  });

  $('#squad-chips').addEventListener('click', async e => {
    const btn = e.target.closest('[data-invite-id]');
    if (!btn) return;
    const uid = Number(btn.dataset.inviteId);
    const data = await act(btn, '/invite', { userIds: [uid] }, 'Invitation envoyée.');
    if (data) { invitedIds.add(uid); renderSquadInvite(state); }
  });
  $('#invite-all-btn').addEventListener('click', async e => {
    const data = await act(e.currentTarget, '/invite', {});
    if (data) {
      for (const a of (allies || [])) invitedIds.add(a.id);
      toast(data.invited ? data.invited + ' agent(s) invité(s).' : 'Tous déjà présents ou invités.', 'ok');
      renderSquadInvite(state);
    }
  });

  // ── Temps réel ───────────────────────────────────────────────────
  const live = window.Spy.live;
  function watch() {
    live.socket.emit('watch', { code }, res => {
      if (res && res.ok) { render(res.state); $('#live-dot').classList.add('is-on'); }
    });
  }
  live.on('state', s => { if (s.code === code) render(s); });
  live.on('connect', () => { if (state && state.member) watch(); });
  live.socket.on('disconnect', () => $('#live-dot').classList.remove('is-on'));

  (async function init() {
    if (!/^[A-Z0-9]{6}$/.test(code)) { $('#loading').hidden = true; return showAlert(msg, 'Code d’opération invalide.'); }
    const r = await api('GET', '/api/sessions/' + code);
    $('#loading').hidden = true;
    if (!r.ok) return showAlert(msg, r.data.error || 'Opération introuvable.');
    const me = await api('GET', '/api/auth/me');
    if (me.ok && me.data.user && window.Spy.sound) window.Spy.sound.configure({ sound: me.data.user.sound, vibration: me.data.user.vibration });
    render(r.data.session);
    if (r.data.session.member) watch();
  })();
})();
