/**
 * public/js/admin.js — Directeur de l'Agence : déverrouillage, agents, opérations, jeux (réglages,
 * pouvoirs, quêtes), mots pièges, IA, journal, statistiques et sécurité.
 *
 * Les formulaires de réglages, de pouvoirs et de quêtes sont générés à partir du catalogue envoyé
 * par le serveur (db/catalog.js) : ajouter un réglage côté serveur suffit à l'afficher ici.
 */
'use strict';

(function () {
  const { $, $$, esc, api, showAlert, toast, busy, formatDate } = window.Spy;

  const path = location.pathname.replace(/\/+$/, '');
  const VIEW = path === '/admin/stats' ? 'stats' : path === '/admin/securite' ? 'securite' : 'agence';
  const msg = $('#msg');
  let catalog = null;
  let currentTab = null;

  const PURPOSES = {
    alibi: 'Alibi complet (Alibi, phases 1 et 2)',
    alibi_blind: 'Duel à l’aveugle (Alibi, phase 3)',
    character_pack: 'Pack de personnages (Dossier Croisé)',
    extra_characters: 'Personnages supplémentaires',
    solo_case: 'Enquête solo',
    trap_words: 'Suggestions de mots pièges',
    hint: 'Formulation d’un indice',
  };
  const STATUS = { lobby: 'En préparation', running: 'En cours', paused: 'En pause', finished: 'Terminée', cancelled: 'Annulée' };
  const UNLOCK = [['start', 'Dès le début'], ['quest', 'Après une quête réussie'], ['cooldown', 'Après un temps de recharge']];

  // ── Appels à l'API admin ─────────────────────────────────────────
  async function call(method, url, body) {
    const r = await api(method, '/admin/api' + url, body);
    if (r.status === 403 && r.data.code === 'locked') { showLock(); }
    return r;
  }
  async function act(method, url, body, okMessage) {
    const r = await call(method, url, body);
    if (!r.ok) { toast(r.data.error || 'Action impossible.', 'error'); return null; }
    if (okMessage) toast(okMessage, 'ok');
    return r.data;
  }

  const when = ms => (ms ? formatDate(ms) : '—');
  const ago = ms => {
    if (!ms) return 'jamais';
    const min = Math.round((Date.now() - ms) / 60_000);
    if (min < 2) return 'à l’instant';
    if (min < 60) return 'il y a ' + min + ' min';
    if (min < 48 * 60) return 'il y a ' + Math.round(min / 60) + ' h';
    return 'il y a ' + Math.round(min / 1440) + ' j';
  };
  const badge = (text, kind = '') => '<span class="badge' + (kind ? ' badge--' + kind : '') + '">' + esc(text) + '</span>';
  const label = (pairs, value) => (pairs.find(([v]) => v === value) || [, value])[1];

  // ── Champs générés depuis le catalogue ───────────────────────────
  function fieldHtml(f, value, prefix) {
    const name = prefix + f.key;
    const id = 'f-' + name.replace(/\W/g, '-');
    const hint = f.help ? '<p class="form__hint">' + esc(f.help) + '</p>' : '';
    if (f.type === 'bool') {
      return '<label class="switch">' + esc(f.label) + ' <input type="checkbox" name="' + esc(name) + '" data-type="bool"'
        + (value ? ' checked' : '') + '></label>' + hint;
    }
    let input;
    if (f.type === 'int') {
      input = '<input class="input" type="number" id="' + id + '" name="' + esc(name) + '" data-type="int" min="' + f.min
        + '" max="' + f.max + '" step="1" value="' + esc(value) + '">';
    } else if (f.type === 'select') {
      input = '<select class="select" id="' + id + '" name="' + esc(name) + '" data-type="select">'
        + f.options.map(([v, l]) => '<option value="' + esc(v) + '"' + (v === value ? ' selected' : '') + '>' + esc(l) + '</option>').join('')
        + '</select>';
    } else {
      input = '<input class="input" id="' + id + '" name="' + esc(name) + '" data-type="text" maxlength="300" value="' + esc(value ?? '') + '">';
    }
    const unit = f.unit ? ' <span class="muted">(' + esc(f.unit) + ')</span>' : '';
    return '<div class="field"><label for="' + id + '">' + esc(f.label) + unit + '</label>' + input + hint + '</div>';
  }

  function readFields(root, fields, prefix) {
    const out = {};
    for (const f of fields) {
      const el = root.querySelector('[name="' + CSS.escape(prefix + f.key) + '"]');
      if (!el) continue;
      out[f.key] = f.type === 'bool' ? el.checked : f.type === 'int' ? Number(el.value) : el.value;
    }
    return out;
  }

  // ── Fenêtre modale ───────────────────────────────────────────────
  const modal = $('#modal');
  let modalSubmit = null;
  function openModal({ title, body, ok = 'Enregistrer', danger = false, onSubmit, onReady }) {
    $('#modal-title').textContent = title;
    $('#modal-body').innerHTML = body;
    $('#modal-error').hidden = true;
    $('#modal-ok').textContent = ok;
    $('#modal-ok').className = 'btn ' + (danger ? 'btn--danger' : 'btn--primary');
    $('#modal-ok').hidden = !onSubmit;
    modalSubmit = onSubmit;
    if (onReady) onReady($('#modal-body'));
    modal.showModal();
  }
  $('#modal-cancel').addEventListener('click', () => modal.close());
  $('#modal-form').addEventListener('submit', async e => {
    e.preventDefault();
    if (!modalSubmit) return modal.close();
    const error = await busy($('#modal-ok'), () => modalSubmit($('#modal-body')));
    if (error) showAlert($('#modal-error'), error);
    else modal.close();
  });

  // ── Verrou ───────────────────────────────────────────────────────
  function showLock() {
    $('#lock').hidden = false;
    $('#lock-btn').hidden = true;
    for (const v of ['agence', 'stats', 'securite']) $('#view-' + v).hidden = true;
    setTimeout(() => $('#unlock-code').focus(), 50);
  }

  $('#unlock-form').addEventListener('submit', async e => {
    e.preventDefault();
    const button = e.submitter;
    const r = await busy(button, () => api('POST', '/admin/api/unlock', { code: $('#unlock-code').value.trim() }));
    if (!r.ok) return showAlert(msg, r.data.error || 'Code refusé.');
    msg.hidden = true;
    $('#unlock-code').value = '';
    start();
  });

  $('#lock-btn').addEventListener('click', async () => {
    await api('POST', '/admin/api/lock');
    showLock();
  });

  // ═══ AGENCE ═════════════════════════════════════════════════════
  const loaders = {
    agents: loadUsers, operations: loadSessions, jeux: loadGames, mots: loadWords, ia: loadAi, journal: loadAudit,
  };
  function selectTab(tab) {
    currentTab = tab;
    $$('.admin-tab').forEach(b => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
    $$('.admin-panel').forEach(p => { p.hidden = p.dataset.panel !== tab; });
    history.replaceState(null, '', '#' + tab);
    loaders[tab]();
  }
  $$('.admin-tab').forEach(b => b.addEventListener('click', () => selectTab(b.dataset.tab)));
  window.addEventListener('hashchange', () => {
    const tab = location.hash.slice(1);
    if (VIEW === 'agence' && loaders[tab] && tab !== currentTab && !$('#view-agence').hidden) selectTab(tab);
  });

  // ── Agents ───────────────────────────────────────────────────────
  let userTimer = null;
  $('#user-q').addEventListener('input', () => { clearTimeout(userTimer); userTimer = setTimeout(loadUsers, 250); });

  async function loadUsers() {
    const r = await call('GET', '/users?q=' + encodeURIComponent($('#user-q').value.trim()));
    if (!r.ok) return;
    const me = r.data.me;
    $('#users').innerHTML = r.data.users.map(u => {
      const tags = [
        u.is_admin ? badge('Admin', 'new') : '',
        u.totp_enabled ? badge('2FA', 'ok') : '',
        u.email_verified ? '' : badge('Non confirmé'),
        u.disabled_at ? badge('Suspendu', 'danger') : '',
      ].join(' ');
      const actions = u.id === me ? '<span class="muted">toi</span>' : [
        '<button class="linkbtn" data-act="' + (u.disabled_at ? 'enable' : 'disable') + '">' + (u.disabled_at ? 'Réactiver' : 'Suspendre') + '</button>',
        '<button class="linkbtn" data-act="logout">Déconnecter</button>',
        '<button class="linkbtn" data-act="' + (u.is_admin ? 'unadmin' : 'admin') + '">' + (u.is_admin ? 'Retirer admin' : 'Rendre admin') + '</button>',
        '<button class="linkbtn linkbtn--danger" data-act="delete">Supprimer</button>',
      ].join('');
      return '<tr data-id="' + u.id + '" data-username="' + esc(u.username) + '">'
        + '<td><strong>' + esc(u.username) + '</strong> <span class="muted">· ' + esc(u.display_name) + '</span><br><small class="mono muted">'
        + esc(u.email) + '</small></td>'
        + '<td>' + (tags || badge('Agent')) + '</td>'
        + '<td class="mono">' + u.games + (u.hosted ? ' <span class="muted">(' + u.hosted + ' créées)</span>' : '') + '</td>'
        + '<td><small class="muted">' + esc(ago(u.last_seen_at)) + '</small></td>'
        + '<td class="table__actions">' + actions + '</td></tr>';
    }).join('') || '<tr><td colspan="5" class="empty">Aucun agent.</td></tr>';
  }

  $('#users').addEventListener('click', async e => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const row = btn.closest('tr');
    const id = row.dataset.id;
    const username = row.dataset.username;
    const a = btn.dataset.act;
    if (a === 'disable' || a === 'enable') {
      if (await act('POST', '/users/' + id + '/disable', { disabled: a === 'disable' }, a === 'disable' ? username + ' suspendu.' : username + ' réactivé.')) loadUsers();
    } else if (a === 'logout') {
      await act('POST', '/users/' + id + '/logout', {}, username + ' déconnecté de tous ses appareils.');
    } else if (a === 'admin' || a === 'unadmin') {
      if (await act('POST', '/users/' + id + '/admin', { isAdmin: a === 'admin' }, 'Droits mis à jour.')) loadUsers();
    } else if (a === 'delete') {
      openModal({
        title: 'Supprimer ' + username,
        ok: 'Supprimer définitivement', danger: true,
        body: '<p>Le compte est effacé ; son prénom reste dans l’historique des parties des autres joueurs. Action irréversible.</p>'
          + '<div class="field"><label for="del-confirm">Recopie le pseudo</label><input class="input" id="del-confirm" autocomplete="off"></div>',
        onSubmit: async body => {
          const r = await call('DELETE', '/users/' + id, { confirm: body.querySelector('#del-confirm').value.trim() });
          if (!r.ok) return r.data.error;
          toast(username + ' supprimé.', 'ok');
          loadUsers();
          return null;
        },
      });
    }
  });

  // ── Opérations ───────────────────────────────────────────────────
  $('#session-status').addEventListener('change', loadSessions);
  $('#session-refresh').addEventListener('click', loadSessions);

  async function loadSessions() {
    const r = await call('GET', '/sessions?status=' + encodeURIComponent($('#session-status').value));
    if (!r.ok) return;
    $('#sessions').innerHTML = r.data.sessions.map(s => {
      const live = ['lobby', 'running', 'paused'].includes(s.status);
      return '<tr data-id="' + s.id + '" data-code="' + esc(s.code) + '">'
        + '<td class="mono"><strong>' + esc(s.code) + '</strong></td><td>' + esc(s.game_name) + '</td>'
        + '<td>' + esc(s.host || '—') + '</td><td class="mono">' + s.players + '</td>'
        + '<td>' + badge(STATUS[s.status] || s.status, s.status === 'running' ? 'ok' : s.status === 'cancelled' ? 'danger' : '') + '</td>'
        + '<td><small class="muted">' + esc(when(s.created_at)) + '</small></td>'
        + '<td class="table__actions">' + (live ? '<button class="linkbtn linkbtn--danger" data-act="cancel">Annuler</button>' : '') + '</td></tr>';
    }).join('') || '<tr><td colspan="7" class="empty">Aucune partie.</td></tr>';
  }

  $('#sessions').addEventListener('click', e => {
    const btn = e.target.closest('[data-act="cancel"]');
    if (!btn) return;
    const row = btn.closest('tr');
    openModal({
      title: 'Annuler la partie ' + row.dataset.code,
      ok: 'Annuler la partie', danger: true,
      body: '<p>Les joueurs seront prévenus que l’opération est annulée.</p>',
      onSubmit: async () => {
        const r = await call('POST', '/sessions/' + row.dataset.id + '/cancel', {});
        if (!r.ok) return r.data.error;
        toast('Partie annulée.', 'ok');
        loadSessions();
        return null;
      },
    });
  });

  // ── Jeux : réglages, pouvoirs, quêtes ────────────────────────────
  let games = [];
  let gameCode = null;

  async function ensureCatalog() {
    if (catalog) return true;
    const r = await call('GET', '/catalog');
    if (r.ok) catalog = r.data;
    return r.ok;
  }

  async function loadGames() {
    if (!(await ensureCatalog())) return;
    const r = await call('GET', '/games');
    if (!r.ok) return;
    games = r.data.games;
    if (!gameCode) gameCode = games[0].code;
    $('#game-picker').innerHTML = games.map(g => '<button type="button" class="chip" data-game="' + g.code + '" aria-pressed="'
      + (g.code === gameCode) + '">' + esc(g.name) + (g.enabled ? '' : ' · off') + '</button>').join('');
    renderGame();
  }

  $('#game-picker').addEventListener('click', e => {
    const b = e.target.closest('[data-game]');
    if (!b) return;
    gameCode = b.dataset.game;
    $$('#game-picker .chip').forEach(c => c.setAttribute('aria-pressed', String(c === b)));
    renderGame();
  });

  function renderGame() {
    const g = games.find(x => x.code === gameCode);
    const bounds = catalog.bounds[g.code];
    const fixed = bounds.min === bounds.max;
    $('#game-form').innerHTML = '<div class="dossier__head"><span class="classified classified--red">Réglages</span>'
      + '<span class="dossier__ref">Modifié ' + esc(when(g.updated_at)) + '</span></div>'
      + '<h2>' + esc(g.name) + '</h2>'
      + fieldHtml({ key: 'enabled', label: 'Jeu ouvert aux joueurs', type: 'bool' }, g.enabled, 'g.')
      + (fixed ? '' : '<div class="admin-grid admin-grid--tight">'
        + fieldHtml({ key: 'min_players', label: 'Joueurs minimum', type: 'int', min: bounds.min, max: bounds.max }, g.min_players, 'g.')
        + fieldHtml({ key: 'max_players', label: 'Joueurs maximum', type: 'int', min: bounds.min, max: bounds.max }, g.max_players, 'g.')
        + '</div>')
      + catalog.rules[g.code].map(f => fieldHtml(f, g.config[f.key], 'cfg.')).join('')
      + '<p class="form__hint">Les parties déjà créées gardent les règles en vigueur à leur création.</p>'
      + '<button class="btn btn--primary" type="submit">Enregistrer les réglages</button>';

    const extras = [];
    if (catalog.powerGames.includes(g.code)) extras.push(sectionHtml('powers', 'Pouvoirs spéciaux', 'Nouveau pouvoir'));
    if (catalog.questGames.includes(g.code)) extras.push(sectionHtml('quests', 'Quêtes flash', 'Nouvelle quête'));
    $('#game-extras').innerHTML = extras.join('');
    if (catalog.powerGames.includes(g.code)) loadPowers();
    if (catalog.questGames.includes(g.code)) loadQuests();
  }

  const sectionHtml = (kind, title, add) => '<section class="section"><div class="admin-toolbar"><h2>' + esc(title) + '</h2>'
    + '<button class="btn btn--sm" type="button" data-new="' + kind + '">' + esc(add) + '</button></div>'
    + '<div class="item-grid" id="list-' + kind + '"></div></section>';

  $('#game-form').addEventListener('submit', async e => {
    e.preventDefault();
    const form = e.currentTarget;
    const g = games.find(x => x.code === gameCode);
    const base = readFields(form, [
      { key: 'enabled', type: 'bool' }, { key: 'min_players', type: 'int' }, { key: 'max_players', type: 'int' },
    ], 'g.');
    const body = {
      enabled: base.enabled,
      min_players: base.min_players ?? g.min_players,
      max_players: base.max_players ?? g.max_players,
      config: readFields(form, catalog.rules[g.code], 'cfg.'),
    };
    if (await busy(e.submitter, () => act('PUT', '/games/' + g.code, body, 'Réglages enregistrés.'))) loadGames();
  });

  $('#game-extras').addEventListener('click', async e => {
    const add = e.target.closest('[data-new]');
    if (add) return add.dataset.new === 'powers' ? editPower(null) : editQuest(null);
    const btn = e.target.closest('[data-item-act]');
    if (!btn) return;
    const card = btn.closest('[data-kind]');
    const { kind, id } = card.dataset;
    const list = kind === 'powers' ? powers : quests;
    const item = list.find(x => String(x.id) === id);
    const a = btn.dataset.itemAct;
    if (a === 'edit') return kind === 'powers' ? editPower(item) : editQuest(item);
    if (a === 'toggle') {
      const body = { ...item, enabled: !item.enabled };
      if (await act('PUT', '/' + kind + '/' + id, body, item.enabled ? 'Désactivé.' : 'Activé.')) (kind === 'powers' ? loadPowers : loadQuests)();
    }
    if (a === 'delete') {
      openModal({
        title: 'Supprimer « ' + (item.name || item.title) + ' »', ok: 'Supprimer', danger: true,
        body: '<p>S’il a déjà servi dans une partie, la suppression est refusée : désactive-le plutôt.</p>',
        onSubmit: async () => {
          const r = await call('DELETE', '/' + kind + '/' + id);
          if (!r.ok) return r.data.error;
          toast('Supprimé.', 'ok');
          (kind === 'powers' ? loadPowers : loadQuests)();
          return null;
        },
      });
    }
  });

  // Pouvoirs
  let powers = [];
  async function loadPowers() {
    const r = await call('GET', '/powers');
    if (!r.ok) return;
    powers = r.data.powers.filter(p => p.game_code === gameCode);
    const el = $('#list-powers');
    if (!el) return;
    el.innerHTML = powers.map(p => {
      const effect = catalog.effects.find(x => x.code === p.effect) || { label: p.effect };
      return '<article class="item-card' + (p.enabled ? '' : ' item-card--off') + '" data-kind="powers" data-id="' + p.id + '">'
        + '<header><h3>' + esc(p.name) + '</h3>' + badge(p.kind === 'passive' ? 'Passif' : 'Actif', p.kind === 'passive' ? '' : 'new') + '</header>'
        + '<p>' + esc(p.description) + '</p>'
        + '<p class="mono item-card__meta">' + esc(effect.label) + ' · ' + esc(label(UNLOCK, p.unlock))
        + (p.cooldown_sec ? ' · recharge ' + Math.round(p.cooldown_sec / 60) + ' min' : '') + ' · fréquence ' + p.weight + '</p>'
        + itemActions(p.enabled) + '</article>';
    }).join('') || '<p class="empty">Aucun pouvoir.</p>';
  }

  const itemActions = enabled => '<footer class="row">'
    + '<button class="linkbtn" type="button" data-item-act="edit">Modifier</button>'
    + '<button class="linkbtn" type="button" data-item-act="toggle">' + (enabled ? 'Désactiver' : 'Activer') + '</button>'
    + '<button class="linkbtn linkbtn--danger" type="button" data-item-act="delete">Supprimer</button></footer>';

  function editPower(p) {
    const cur = p || { name: '', description: '', effect: catalog.effects[0].code, kind: catalog.effects[0].kinds[0],
      cooldown_sec: 1800, unlock: 'start', weight: 1, enabled: true, params: {} };
    const effectOptions = catalog.effects.map(e => [e.code, e.label]);
    openModal({
      title: p ? 'Modifier « ' + p.name + ' »' : 'Nouveau pouvoir',
      body: fieldHtml({ key: 'name', label: 'Nom', type: 'text' }, cur.name, 'm.')
        + '<div class="field"><label for="m-desc">Description (vue par le joueur)</label><textarea class="textarea" id="m-desc" name="m.description" rows="2" maxlength="300">'
        + esc(cur.description) + '</textarea></div>'
        + fieldHtml({ key: 'effect', label: 'Brique d’effet', type: 'select', options: effectOptions }, cur.effect, 'm.')
        + '<p class="form__hint" id="m-effect-help"></p>'
        + '<div id="m-kind"></div><div id="m-params" class="stack"></div>'
        + fieldHtml({ key: 'cooldown', label: 'Temps de recharge', type: 'int', min: 0, max: 1440, unit: 'min' }, Math.round(cur.cooldown_sec / 60), 'm.')
        + fieldHtml({ key: 'unlock', label: 'Déblocage', type: 'select', options: UNLOCK }, cur.unlock, 'm.')
        + fieldHtml({ key: 'weight', label: 'Fréquence au tirage', type: 'int', min: 1, max: 10, help: 'Plus elle est haute, plus le pouvoir est distribué souvent.' }, cur.weight, 'm.')
        + fieldHtml({ key: 'enabled', label: 'Actif', type: 'bool' }, cur.enabled, 'm.'),
      onReady: body => {
        const select = body.querySelector('[name="m.effect"]');
        const paint = (keep) => {
          const effect = catalog.effects.find(e => e.code === select.value);
          body.querySelector('#m-effect-help').textContent = effect.description;
          const kind = keep && effect.kinds.includes(cur.kind) ? cur.kind : effect.kinds[0];
          body.querySelector('#m-kind').innerHTML = fieldHtml({ key: 'kind', label: 'Type', type: 'select',
            options: effect.kinds.map(k => [k, k === 'passive' ? 'Passif (se déclenche seul)' : 'Actif (le joueur l’utilise)']) }, kind, 'm.');
          const values = keep && cur.effect === effect.code ? cur.params : {};
          body.querySelector('#m-params').innerHTML = effect.params.map(f => fieldHtml(f, values[f.key] ?? f.default, 'mp.')).join('');
        };
        paint(true);
        select.addEventListener('change', () => paint(false));
      },
      onSubmit: async body => {
        const v = readFields(body, [
          { key: 'name', type: 'text' }, { key: 'effect', type: 'select' }, { key: 'kind', type: 'select' },
          { key: 'cooldown', type: 'int' }, { key: 'unlock', type: 'select' }, { key: 'weight', type: 'int' }, { key: 'enabled', type: 'bool' },
        ], 'm.');
        const effect = catalog.effects.find(e => e.code === v.effect);
        const payload = { game_code: gameCode, name: v.name, description: body.querySelector('[name="m.description"]').value,
          effect: v.effect, kind: v.kind, cooldown_sec: v.cooldown * 60, unlock: v.unlock, weight: v.weight, enabled: v.enabled,
          params: readFields(body, effect.params, 'mp.') };
        const r = await call(p ? 'PUT' : 'POST', '/powers' + (p ? '/' + p.id : ''), payload);
        if (!r.ok) return r.data.error;
        toast(p ? 'Pouvoir modifié.' : 'Pouvoir créé.', 'ok');
        loadPowers();
        return null;
      },
    });
  }

  // Quêtes
  let quests = [];
  async function loadQuests() {
    const r = await call('GET', '/quests');
    if (!r.ok) return;
    quests = r.data.quests.filter(q => q.game_code === gameCode);
    const el = $('#list-quests');
    if (!el) return;
    el.innerHTML = quests.map(q => {
      const kind = catalog.questKinds.find(k => k.code === q.kind) || { label: q.kind };
      return '<article class="item-card' + (q.enabled ? '' : ' item-card--off') + '" data-kind="quests" data-id="' + q.id + '">'
        + '<header><h3>' + esc(q.title) + '</h3>' + badge(kind.label) + '</header>'
        + '<p>' + esc(q.description) + '</p>'
        + '<p class="mono item-card__meta">' + Math.round(q.duration_sec / 60 * 10) / 10 + ' min · ' + esc(label(catalog.validations, q.validation))
        + ' · gain : ' + esc(label(catalog.rewards, q.reward)) + ' · échec : ' + esc(label(catalog.penalties, q.penalty)) + '</p>'
        + itemActions(q.enabled) + '</article>';
    }).join('') || '<p class="empty">Aucune quête.</p>';
  }

  function editQuest(q) {
    const first = catalog.questKinds[0];
    const cur = q || { title: '', description: '', kind: first.code, duration_sec: 300, validation: first.validations[0],
      reward: 'hint', penalty: 'reveal_trait_to_hunter', weight: 1, enabled: true, params: {} };
    openModal({
      title: q ? 'Modifier « ' + q.title + ' »' : 'Nouvelle quête',
      body: fieldHtml({ key: 'title', label: 'Titre', type: 'text' }, cur.title, 'm.')
        + '<div class="field"><label for="m-qdesc">Description (vue par le joueur)</label><textarea class="textarea" id="m-qdesc" name="m.description" rows="2" maxlength="300">'
        + esc(cur.description) + '</textarea></div>'
        + fieldHtml({ key: 'kind', label: 'Type', type: 'select', options: catalog.questKinds.map(k => [k.code, k.label]) }, cur.kind, 'm.')
        + '<p class="form__hint" id="m-kind-help"></p>'
        + '<div id="m-validation"></div><div id="m-params" class="stack"></div>'
        + fieldHtml({ key: 'duration', label: 'Durée', type: 'int', min: 30, max: 3600, unit: 's' }, cur.duration_sec, 'm.')
        + fieldHtml({ key: 'reward', label: 'Récompense', type: 'select', options: catalog.rewards }, cur.reward, 'm.')
        + fieldHtml({ key: 'penalty', label: 'Pénalité en cas d’échec', type: 'select', options: catalog.penalties }, cur.penalty, 'm.')
        + fieldHtml({ key: 'weight', label: 'Fréquence au tirage', type: 'int', min: 1, max: 10 }, cur.weight, 'm.')
        + fieldHtml({ key: 'enabled', label: 'Active', type: 'bool' }, cur.enabled, 'm.'),
      onReady: body => {
        const select = body.querySelector('[name="m.kind"]');
        const paint = keep => {
          const kind = catalog.questKinds.find(k => k.code === select.value);
          body.querySelector('#m-kind-help').textContent = kind.description;
          const validation = keep && kind.validations.includes(cur.validation) ? cur.validation : kind.validations[0];
          body.querySelector('#m-validation').innerHTML = fieldHtml({ key: 'validation', label: 'Validation', type: 'select',
            options: catalog.validations.filter(([v]) => kind.validations.includes(v)) }, validation, 'm.');
          const values = keep && cur.kind === kind.code ? cur.params : {};
          body.querySelector('#m-params').innerHTML = kind.params.map(f => fieldHtml(f, values[f.key] ?? f.default, 'mp.')).join('');
        };
        paint(true);
        select.addEventListener('change', () => paint(false));
      },
      onSubmit: async body => {
        const v = readFields(body, [
          { key: 'title', type: 'text' }, { key: 'kind', type: 'select' }, { key: 'validation', type: 'select' },
          { key: 'duration', type: 'int' }, { key: 'reward', type: 'select' }, { key: 'penalty', type: 'select' },
          { key: 'weight', type: 'int' }, { key: 'enabled', type: 'bool' },
        ], 'm.');
        const kind = catalog.questKinds.find(k => k.code === v.kind);
        const payload = { game_code: gameCode, title: v.title, description: body.querySelector('[name="m.description"]').value,
          kind: v.kind, validation: v.validation, duration_sec: v.duration, reward: v.reward, penalty: v.penalty,
          weight: v.weight, enabled: v.enabled, params: readFields(body, kind.params, 'mp.') };
        const r = await call(q ? 'PUT' : 'POST', '/quests' + (q ? '/' + q.id : ''), payload);
        if (!r.ok) return r.data.error;
        toast(q ? 'Quête modifiée.' : 'Quête créée.', 'ok');
        loadQuests();
        return null;
      },
    });
  }

  // ── Mots pièges ──────────────────────────────────────────────────
  let wordTimer = null;
  $('#word-q').addEventListener('input', () => { clearTimeout(wordTimer); wordTimer = setTimeout(loadWords, 250); });

  async function loadWords() {
    const r = await call('GET', '/words?q=' + encodeURIComponent($('#word-q').value.trim()));
    if (!r.ok) return;
    $('#word-count').textContent = r.data.enabled + ' actifs';
    $('#words').innerHTML = r.data.words.map(w => '<li data-id="' + w.id + '" class="' + (w.enabled ? '' : 'is-off') + '">'
      + '<span class="word">' + esc(w.word) + (w.source === 'ai' ? ' <small class="muted">IA</small>' : '') + '</span>'
      + '<select class="select select--sm" data-word-act="difficulty" aria-label="Difficulté">'
      + [1, 2, 3].map(d => '<option value="' + d + '"' + (d === w.difficulty ? ' selected' : '') + '>' + d + '</option>').join('') + '</select>'
      + '<button class="linkbtn" type="button" data-word-act="toggle">' + (w.enabled ? 'Désactiver' : 'Activer') + '</button>'
      + '<button class="linkbtn linkbtn--danger" type="button" data-word-act="delete" aria-label="Supprimer">✕</button></li>').join('')
      || '<li class="empty">Aucun mot.</li>';
  }

  $('#words').addEventListener('click', async e => {
    const btn = e.target.closest('button[data-word-act]');
    if (!btn) return;
    const li = btn.closest('li');
    if (btn.dataset.wordAct === 'toggle') {
      if (await act('PATCH', '/words/' + li.dataset.id, { enabled: li.classList.contains('is-off') })) loadWords();
    } else if (await act('DELETE', '/words/' + li.dataset.id)) loadWords();
  });
  $('#words').addEventListener('change', async e => {
    const sel = e.target.closest('select[data-word-act]');
    if (sel) await act('PATCH', '/words/' + sel.closest('li').dataset.id, { difficulty: Number(sel.value) }, 'Difficulté mise à jour.');
  });

  $('#word-form').addEventListener('submit', async e => {
    e.preventDefault();
    const data = await busy(e.submitter, () => act('POST', '/words', {
      words: $('#word-list').value, difficulty: Number($('#word-diff').value),
    }));
    if (!data) return;
    toast(data.added + ' mot(s) ajouté(s)' + (data.skipped ? ', ' + data.skipped + ' déjà présent(s)' : '') + '.', 'ok');
    $('#word-list').value = '';
    loadWords();
  });

  $('#word-ai').addEventListener('click', async e => {
    const data = await busy(e.currentTarget, () => act('POST', '/ai/try', { purpose: 'trap_words', input: 'Propose 20 mots variés.' }));
    const words = data && data.json && Array.isArray(data.json.words) ? data.json.words.filter(w => w && typeof w.word === 'string') : [];
    if (data && !words.length) return toast('Réponse de l’IA inexploitable.', 'error');
    if (!words.length) return;
    openModal({
      title: 'Suggestions de Spy', ok: 'Ajouter la sélection',
      body: '<ul class="pick-list">' + words.slice(0, 50).map((w, i) => '<li><label class="switch">' + esc(w.word)
        + ' <small class="muted">difficulté ' + esc(w.difficulty) + '</small><input type="checkbox" data-i="' + i + '" checked></label></li>').join('') + '</ul>',
      onSubmit: async body => {
        const chosen = [...body.querySelectorAll('input[data-i]:checked')].map(c => words[Number(c.dataset.i)]);
        if (!chosen.length) return 'Aucun mot sélectionné.';
        const r = await call('POST', '/words', { words: chosen, source: 'ai' });
        if (!r.ok) return r.data.error;
        toast(r.data.added + ' mot(s) ajouté(s).', 'ok');
        loadWords();
        return null;
      },
    });
  });

  // ── IA ───────────────────────────────────────────────────────────
  let aiDefaults = {};
  async function loadAi() {
    const r = await call('GET', '/ai');
    if (!r.ok) return;
    const s = r.data.settings;
    aiDefaults = r.data.defaults;
    $('#ai-key-state').textContent = s.hasKey ? 'Enregistrée ' + s.keyHint + (s.keyFromEnv ? ' (.env)' : '') : 'Aucune';
    $('#ai-key-state').className = 'badge ' + (s.hasKey ? 'badge--ok' : 'badge--danger');
    $('#ai-key-delete').hidden = !s.hasKey || s.keyFromEnv;
    if (!s.encryptionReady) showAlert(msg, 'TOTP_ENC_KEY manquante : la clé Gemini ne peut pas être chiffrée ni enregistrée.');
    $('#ai-enabled').checked = s.enabled;
    $('#ai-model').value = s.model;
    $('#ai-user-limit').value = s.userDailyLimit;
    $('#ai-global-limit').value = s.globalDailyLimit;

    const u = r.data.usage;
    $('#ai-today').textContent = u.today + ' aujourd’hui';
    $('#ai-usage').innerHTML = (u.byPurpose.length ? '<table class="table"><thead><tr><th>Usage</th><th>Appels</th><th>Réussis</th><th>Jetons</th></tr></thead><tbody>'
      + u.byPurpose.map(p => '<tr><td>' + esc(PURPOSES[p.purpose] || p.purpose) + '</td><td class="mono">' + p.calls + '</td><td class="mono">' + p.ok
        + '</td><td class="mono">' + (p.tokens_in + p.tokens_out).toLocaleString('fr-FR') + '</td></tr>').join('') + '</tbody></table>'
      : '<p class="empty">Aucun appel sur 30 jours.</p>')
      + (u.recentErrors.length ? '<h3>Erreurs récentes</h3><ul class="history">' + u.recentErrors.map(e => '<li><span>' + esc(PURPOSES[e.purpose] || e.purpose)
        + ' — ' + esc(e.error || '') + '</span><small>' + esc(when(e.created_at)) + '</small></li>').join('') + '</ul>' : '');

    $('#prompts').innerHTML = r.data.prompts.map(p => '<form class="dossier form prompt" data-purpose="' + esc(p.purpose) + '" novalidate>'
      + '<div class="dossier__head"><span class="classified classified--red">' + esc(PURPOSES[p.purpose] || p.purpose) + '</span>'
      + '<span class="dossier__ref">Modifié ' + esc(when(p.updated_at)) + '</span></div>'
      + '<textarea class="textarea mono" name="system_prompt" rows="6" aria-label="Prompt système">' + esc(p.system_prompt) + '</textarea>'
      + '<div class="admin-grid admin-grid--tight">'
      + '<div class="field"><label>Température</label><input class="input" name="temperature" type="number" min="0" max="2" step="0.1" value="' + esc(p.temperature) + '"></div>'
      + '<div class="field"><label>Modèle (vide = par défaut)</label><input class="input mono" name="model" list="ai-models" value="' + esc(p.model || '') + '"></div>'
      + '</div><div class="row">'
      + '<button class="btn btn--sm" type="button" data-prompt-act="reset">Texte d’origine</button>'
      + '<button class="btn btn--sm" type="button" data-prompt-act="try">Essayer</button>'
      + '<button class="btn btn--primary btn--sm" type="submit">Enregistrer</button></div></form>').join('');
  }

  $('#ai-key-form').addEventListener('submit', async e => {
    e.preventDefault();
    const key = $('#ai-key').value.trim();
    if (!key) return toast('Colle d’abord une clé.', 'error');
    const data = await busy(e.submitter, () => act('PUT', '/ai/key', { key }, 'Clé validée et enregistrée.'));
    if (!data) return;
    $('#ai-key').value = '';
    fillModels(data.models || []);
    loadAi();
  });

  $('#ai-key-delete').addEventListener('click', () => openModal({
    title: 'Supprimer la clé Gemini', ok: 'Supprimer', danger: true,
    body: '<p>Plus aucune génération ne sera possible tant qu’une nouvelle clé n’est pas enregistrée.</p>',
    onSubmit: async () => {
      const r = await call('PUT', '/ai/key', { key: '' });
      if (!r.ok) return r.data.error;
      toast('Clé supprimée.', 'ok');
      loadAi();
      return null;
    },
  }));

  function fillModels(models) {
    $('#ai-models').innerHTML = models.map(m => '<option value="' + esc(m.id) + '">' + esc(m.label) + '</option>').join('');
  }
  $('#ai-models-btn').addEventListener('click', async e => {
    const data = await busy(e.currentTarget, () => act('GET', '/ai/models'));
    if (data) { fillModels(data.models); toast(data.models.length + ' modèle(s) disponibles : choisis dans la liste.', 'ok'); }
  });

  $('#ai-settings-form').addEventListener('submit', async e => {
    e.preventDefault();
    await busy(e.submitter, () => act('PUT', '/ai/settings', {
      enabled: $('#ai-enabled').checked, model: $('#ai-model').value.trim(),
      userDailyLimit: Number($('#ai-user-limit').value), globalDailyLimit: Number($('#ai-global-limit').value),
    }, 'Réglages de l’IA enregistrés.'));
  });

  $('#prompts').addEventListener('submit', async e => {
    e.preventDefault();
    const form = e.target;
    await busy(e.submitter, () => act('PUT', '/ai/prompts/' + form.dataset.purpose, {
      system_prompt: form.system_prompt.value, temperature: Number(form.temperature.value), model: form.model.value.trim(),
    }, 'Prompt enregistré.'));
  });

  $('#prompts').addEventListener('click', e => {
    const btn = e.target.closest('[data-prompt-act]');
    if (!btn) return;
    const form = btn.closest('form');
    const purpose = form.dataset.purpose;
    if (btn.dataset.promptAct === 'reset') {
      form.system_prompt.value = aiDefaults[purpose] || form.system_prompt.value;
      return toast('Texte d’origine remis : enregistre pour l’appliquer.');
    }
    openModal({
      title: 'Essayer : ' + (PURPOSES[purpose] || purpose), ok: 'Générer',
      body: '<p class="form__hint">Utilise le prompt enregistré (enregistre d’abord tes modifications). Compte dans le quota global.</p>'
        + '<div class="field"><label for="try-input">Demande</label><textarea class="textarea" id="try-input" rows="3">'
        + 'Thème : une soirée chic sur un rooftop.</textarea></div><pre class="result" id="try-out" hidden></pre>',
      onSubmit: async body => {
        const r = await call('POST', '/ai/try', { purpose, input: body.querySelector('#try-input').value });
        if (!r.ok) return r.data.error;
        const out = body.querySelector('#try-out');
        out.hidden = false;
        out.textContent = JSON.stringify(r.data.json, null, 2) + '\n\n— ' + r.data.model + ' · '
          + (r.data.usage.totalTokenCount || '?') + ' jetons';
        return 'Résultat ci-dessus (rien n’est enregistré).';
      },
    });
  });

  // ── Journal ──────────────────────────────────────────────────────
  async function loadAudit() {
    const r = await call('GET', '/audit');
    if (!r.ok) return;
    $('#audit').innerHTML = r.data.entries.map(a => '<tr><td><small class="mono">' + esc(when(a.at)) + '</small></td><td>' + esc(a.admin || '—')
      + '</td><td class="mono">' + esc(a.action) + '</td><td>' + esc(a.target || '') + '</td></tr>').join('')
      || '<tr><td colspan="4" class="empty">Journal vide.</td></tr>';
  }

  // ═══ STATISTIQUES ═══════════════════════════════════════════════
  /** Histogramme SVG maison : [{ label, value }]. */
  function bars(el, data, { color = 'var(--rouge)' } = {}) {
    const max = Math.max(1, ...data.map(d => d.value));
    const w = 600, h = 160, gap = 2;
    const bw = data.length ? (w - gap * (data.length - 1)) / data.length : w;
    const rects = data.map((d, i) => {
      const bh = Math.max(d.value ? 2 : 0, (d.value / max) * (h - 20));
      return '<rect x="' + (i * (bw + gap)).toFixed(1) + '" y="' + (h - bh).toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + bh.toFixed(1)
        + '" rx="1.5"><title>' + esc(d.label + ' : ' + d.value) + '</title></rect>';
    }).join('');
    el.innerHTML = '<svg viewBox="0 0 ' + w + ' ' + h + '" class="bars" role="img" aria-label="Graphique">'
      + '<text x="0" y="12" class="bars__max">' + max.toLocaleString('fr-FR') + '</text><g fill="' + color + '">' + rects + '</g></svg>';
  }

  const kpi = (title, value, sub = '') => '<div class="kpi"><span class="kpi__title">' + esc(title) + '</span><strong class="kpi__value">'
    + esc(value) + '</strong>' + (sub ? '<span class="kpi__sub">' + esc(sub) + '</span>' : '') + '</div>';
  const pct = (a, b) => (b ? Math.round((a / b) * 100) + ' %' : '—');
  const routes = list => (list.length ? '<table class="table"><thead><tr><th>Route</th><th>Appels</th><th>Moyenne</th></tr></thead><tbody>'
    + list.map(r => '<tr><td class="mono">' + esc(r.route) + '</td><td class="mono">' + r.requests.toLocaleString('fr-FR') + '</td><td class="mono">'
      + Math.round(r.avg_ms) + ' ms</td></tr>').join('') + '</tbody></table>' : '<p class="empty">Pas encore de données.</p>');

  async function loadStats() {
    const r = await call('GET', '/stats');
    if (!r.ok) return;
    const s = r.data;
    const a = s.accounts;
    $('#kpis').innerHTML = [
      kpi('En ligne', s.live.accounts, s.live.visitors + ' visiteur(s) anonyme(s)'),
      kpi('Parties en cours', s.live.sessions, s.live.players + ' joueur(s) actif(s)'),
      kpi('Agents', a.total, '+' + a.new24h + ' / 24 h · +' + a.new7d + ' / 7 j · +' + a.new30d + ' / 30 j'),
      kpi('Actifs', a.dau + ' / ' + a.wau + ' / ' + a.mau, 'jour · semaine · mois'),
      kpi('Adresses confirmées', pct(a.verified, a.total), 'double authentification : ' + pct(a.totp, a.total)),
      kpi('Trafic', s.traffic.perMinute + ' req/min', 'p50 ' + s.traffic.p50 + ' ms · p95 ' + s.traffic.p95 + ' ms'),
      kpi('Erreurs (24 h)', s.traffic.rate5xx + ' % 5xx', s.traffic.rate4xx + ' % 4xx sur ' + s.traffic.requests24h.toLocaleString('fr-FR') + ' requêtes'),
      kpi('IA (30 j)', s.business.ai30d, s.business.alibis + ' alibi(s) · ' + s.business.packs + ' pack(s)'),
    ].join('');
    bars($('#chart-traffic'), s.traffic.hourly.map(h => ({ label: new Date(h.hour).toLocaleString('fr-FR', { day: '2-digit', hour: '2-digit' }) + ' h', value: h.requests })));
    bars($('#chart-visitors'), s.visitors.last30.map(d => ({ label: d.day, value: d.n })), { color: 'var(--radar)' });
    $('#stats-games').innerHTML = '<table class="table"><thead><tr><th>Jeu</th><th>Parties</th><th>Joueurs</th></tr></thead><tbody>'
      + s.business.byGame.map(g => '<tr><td>' + esc(g.name) + '</td><td class="mono">' + (g.code === 'solo' ? s.business.solo30d : g.sessions30d)
        + '</td><td class="mono">' + (g.code === 'solo' ? '—' : g.players30d) + '</td></tr>').join('') + '</tbody></table>';
    const sys = s.system;
    const up = sys.uptimeSec > 86400 ? Math.floor(sys.uptimeSec / 86400) + ' j' : Math.floor(sys.uptimeSec / 3600) + ' h ' + Math.floor(sys.uptimeSec % 3600 / 60) + ' min';
    $('#stats-system').innerHTML = [
      ['En ligne depuis', up], ['Mémoire', sys.rssMb + ' Mo'], ['Boucle d’événements', sys.eventLoop.meanMs + ' ms (p99 ' + sys.eventLoop.p99Ms + ' ms)'],
      ['Charge', sys.loadavg.join(' · ')], ['Base', sys.dbMb + ' Mo'],
      ['Disque libre', sys.disk ? Math.round(sys.disk.freeMb / 1024 * 10) / 10 + ' Go sur ' + Math.round(sys.disk.totalMb / 1024) + ' Go' : '—'],
      ['Node', sys.node], ['Commit', sys.commit],
    ].map(([k, v]) => '<dt>' + esc(k) + '</dt><dd>' + esc(v) + '</dd>').join('');
    $('#stats-top').innerHTML = routes(s.traffic.topRoutes);
    $('#stats-slow').innerHTML = routes(s.traffic.slowRoutes);
  }

  // ═══ SÉCURITÉ ═══════════════════════════════════════════════════
  function renderChecks(data) {
    $('#sec-at').textContent = 'Vérifié le ' + when(data.at);
    const groups = [...new Set(data.checks.map(c => c.group))];
    const names = { ok: 'OK', warn: 'À surveiller', ko: 'À corriger' };
    $('#checks').innerHTML = groups.map(g => '<section class="dossier"><h2>' + esc(g) + '</h2><ul class="checks">'
      + data.checks.filter(c => c.group === g).map(c => '<li class="check check--' + c.status + '"><span class="check__dot" aria-hidden="true"></span>'
        + '<div><strong>' + esc(c.label) + '</strong> <span class="sr-only">(' + names[c.status] + ')</span><p>' + esc(c.detail) + '</p></div></li>').join('')
      + '</ul></section>').join('');
  }
  async function loadSecurity() {
    const r = await call('GET', '/security');
    if (r.ok) renderChecks(r.data);
  }
  $('#sec-run').addEventListener('click', async e => {
    const data = await busy(e.currentTarget, () => act('POST', '/security/run', {}, 'Vérifications relancées.'));
    if (data) renderChecks(data);
  });

  // ═══ Démarrage ══════════════════════════════════════════════════
  $$('.admin-nav [data-nav]').forEach(a => { if (a.dataset.nav === VIEW) a.setAttribute('aria-current', 'page'); });

  async function start() {
    const r = await api('GET', '/admin/api/state');
    if (!r.ok || r.data.access === 'anon') return (location.href = '/connexion?suite=' + encodeURIComponent(path));
    if (r.data.access === 'no2fa') return (location.href = '/compte?admin=1');
    if (r.data.access !== 'admin') return showLock();
    $('#lock').hidden = true;
    $('#lock-btn').hidden = false;
    $('#view-' + VIEW).hidden = false;
    if (VIEW === 'agence') {
      const wanted = location.hash.slice(1);
      selectTab(loaders[wanted] ? wanted : (currentTab || 'agents'));
    } else if (VIEW === 'stats') loadStats();
    else loadSecurity();
  }
  start();
})();
