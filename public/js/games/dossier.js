/**
 * public/js/games/dossier.js — Opération Dossier Croisé côté client.
 *
 * Salon : l'hôte choisit le pack (titre, thème, nombre de fiches, « Déjà joué ») ou en fait générer un,
 * et la durée. Au lancement, si le pack est trop petit, Spy le complète d'abord (beforeStart).
 * Partie : onglets « Ma mission » (fiche recherchée, désignation, mot piège), « Mon dossier » (ma fiche
 * scellée, mes pouvoirs) et « Carnet » (renseignements reçus, notes libres enregistrées au fil de l'eau).
 * Au-dessus : quête flash en cours (morpion, décryptage, photo, défi), validations et alertes.
 *
 * Les zones avec saisie sont construites une fois et conservées entre deux états poussés.
 */
'use strict';

(function () {
  const { esc, api: http } = window.Spy;
  const sound = name => window.Spy.sound && window.Spy.sound.play(name);
  const vibrate = p => window.Spy.vibrate && window.Spy.vibrate(p);

  const SRC = { start: 'Dossier initial', hint: 'Indice de l’Agence', quest: 'Quête', power: 'Pouvoir', scanner: 'Scanner',
    error: 'Erreur de ta cible', counter: 'Contre-espionnage', brouilleur: 'Indice de l’Agence' };
  const DURATIONS = [30, 45, 60, 90, 120, 150, 180, 240, 300, 360, 480];
  let tab = 'mission';
  let sealed = true;
  let notesTimer = null;
  let notesDirty = false;
  let lastQuestId = null;
  let lastClaimId = null;
  let clock = null;
  let packFilter = 'all';
  let seenIntelCount = null;

  function shell(container, key, html, setup) {
    if (container.dataset.shell !== key) {
      container.dataset.shell = key;
      container.innerHTML = html;
      if (setup) setup(container);
    }
    return sel => container.querySelector(sel);
  }

  const time = ms => new Date(ms).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  const left = until => {
    const s = Math.max(0, Math.ceil((until - Date.now()) / 1000));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  };
  /** Un seul minuteur pour tous les comptes à rebours [data-until]. */
  function startClock() {
    if (clock) return;
    clock = setInterval(() => {
      document.querySelectorAll('[data-until]').forEach(el => {
        const until = Number(el.dataset.until);
        el.textContent = left(until);
        el.classList.toggle('is-urgent', until - Date.now() < 30_000);
      });
    }, 500);
  }
  const countdown = until => '<span class="mono countdown" data-until="' + Number(until) + '">' + left(until) + '</span>';

  function charCard(char, traits) {
    if (!char) return '';
    return '<p class="dossier-card__name">' + esc(char.code_name) + '</p><dl class="traits">'
      + traits.map(t => '<dt>' + esc(t.label) + '</dt><dd>' + esc(char[t.key]) + '</dd>').join('') + '</dl>';
  }

  // ── Salon ─────────────────────────────────────────────────────────
  function renderLobby(container, s, api) {
    const v = s.view || {};
    if (!v.host) {
      const $ = shell(container, 'd-lobby-player', '<div class="dossier"><h2>Briefing</h2><p class="muted brief"></p><p class="pack-line"></p></div>');
      $('.brief').textContent = 'Chacun incarnera un personnage fictif. Tu ne connaîtras de ta cible que ' + v.knownAtStart
        + ' critère(s) au départ : discute, recoupe, désigne-la, puis fais-lui dire le mot piège. Durée : ' + v.durationMin + ' min. Fin à 2 survivants ou au chrono : le survivant avec le plus d’éliminations l’emporte (départagé par rapidité).';
      $('.pack-line').textContent = v.pack ? 'Pack : ' + v.pack.title + ' (' + v.pack.theme + ')' : 'Pack choisi au lancement.';
      return;
    }
    const $ = shell(container, 'd-lobby-host', `
      <div class="dossier"><div class="dossier__head"><span class="classified classified--red">Préparation de l’opération</span></div>
        <div class="field"><label for="d-duration">Durée de l’opération</label><select class="select" id="d-duration"></select></div>
        <p class="classified">Pack de personnages</p>
        <p class="muted pack-need"></p>
        <div class="chips pack-filters" role="group" aria-label="Filtrer les packs">
          <button class="chip" type="button" data-pfilter="all" aria-pressed="true">Tous</button>
          <button class="chip" type="button" data-pfilter="new" aria-pressed="false">Nouveaux</button>
          <button class="chip" type="button" data-pfilter="mine" aria-pressed="false">À moi</button>
        </div>
        <ul class="pick-list pack-pick"></ul>
        <div class="row ai-row"><input class="input" maxlength="60" placeholder="Thème pour Spy (facultatif)" aria-label="Thème du pack">
          <button class="btn gen-pack" type="button">Générer un pack</button></div>
        <div class="powers-cfg" hidden>
          <div class="field"><label for="d-pdist">Distribution des pouvoirs</label>
            <select class="select" id="d-pdist">
              <option value="each">Un pouvoir pour chaque joueur</option>
              <option value="unique">Rôles uniques (1 joueur tiré par pouvoir coché)</option>
            </select>
          </div>
          <p class="classified">Pouvoirs actifs</p>
          <ul class="pick-list power-pick"></ul>
        </div></div>`,
    c => {
      c.querySelector('.pack-filters').addEventListener('click', e => {
        const b = e.target.closest('[data-pfilter]');
        if (!b) return;
        packFilter = b.dataset.pfilter;
        c.querySelectorAll('.pack-filters [data-pfilter]').forEach(x => x.setAttribute('aria-pressed', x === b ? 'true' : 'false'));
        c.querySelectorAll('.pack-pick li[data-played]').forEach(li => {
          const isNew = li.dataset.played === '0';
          const isMine = li.dataset.mine === '1';
          li.hidden = !(packFilter === 'all' || (packFilter === 'new' ? isNew : isMine));
        });
      });
      c.querySelector('#d-duration').addEventListener('change', async e => {
        if (await api.action('setup', { durationMin: Number(e.target.value) })) sound('click');
      });
      c.querySelector('#d-pdist').addEventListener('change', async e => {
        if (await api.action('setup', { powerDistribution: e.target.value })) sound('click');
      });
      c.querySelector('.power-pick').addEventListener('change', async () => {
        const ids = [...c.querySelectorAll('.power-pick input:checked')].map(i => Number(i.value));
        if (await api.action('setup', { powerIds: ids })) sound('click');
      });
      c.querySelector('.pack-pick').addEventListener('change', async e => {
        if (e.target.name !== 'pack') return;
        const id = e.target.value === '' ? null : Number(e.target.value);
        if (await api.action('setup', { packId: id })) sound('click');
      });
      c.querySelector('.gen-pack').addEventListener('click', async e => {
        const btn = e.currentTarget;
        btn.disabled = true;
        btn.textContent = 'Spy écrit…';
        const r = await http('POST', '/api/dossier/packs/generate', { theme: c.querySelector('.ai-row input').value, count: 8 });
        btn.disabled = false;
        btn.textContent = 'Générer un pack';
        if (!r.ok) return api.error(r.data.error || 'Génération impossible.');
        sound('success');
        window.Spy.toast('Nouveau pack : « ' + r.data.title + ' » (' + r.data.count + ' fiches).', 'ok');
        await api.action('setup', { packId: r.data.id });
      });
    });
    const sel = $('#d-duration');
    const options = DURATIONS.includes(v.durationMin) ? DURATIONS : [...DURATIONS, v.durationMin].sort((a, b) => a - b);
    if (document.activeElement !== sel) {
      sel.innerHTML = options.map(m => '<option value="' + m + '">' + (m < 60 ? m + ' min' : Math.floor(m / 60) + ' h' + (m % 60 ? ' ' + (m % 60) : '')) + '</option>').join('');
      sel.value = String(v.durationMin);
    }
    $('.ai-row').hidden = !v.aiPacks;
    const short = v.pack && v.pack.count < s.playerCount;
    $('.pack-need').textContent = short
      ? 'Ce pack a ' + v.pack.count + ' fiches pour ' + s.playerCount + ' joueurs : ' + (v.aiPacks ? 'Spy créera les fiches manquantes au lancement.' : 'choisis-en un plus grand.')
      : 'Tu ne vois que le titre et le thème : les fiches restent secrètes, même pour toi.';
    const current = v.pack ? v.pack.id : '';
    $('.pack-pick').innerHTML = '<li><label class="switch"><span><strong>Au hasard</strong> <small class="muted">un pack assez grand, jamais joué si possible</small></span>'
      + '<input type="radio" name="pack" value=""' + (current === '' ? ' checked' : '') + '></label></li>'
      + v.library.map(p => '<li data-played="' + (p.played ? '1' : '0') + '" data-mine="' + (p.mine ? '1' : '0') + '"'
        + (packFilter === 'all' || (packFilter === 'new' ? !p.played : p.mine) ? '' : ' hidden') + '>'
        + '<label class="switch"><span><strong>' + esc(p.title) + '</strong> <small class="muted">' + esc(p.theme) + ' · ' + p.count + ' fiches</small>'
        + ' <span class="badge' + (p.played ? '' : ' badge--ok') + '">' + (p.played ? 'Déjà joué' : 'Nouveau') + '</span>'
        + (p.mine ? ' <span class="badge">À moi</span>' : '') + '</span>'
        + '<input type="radio" name="pack" value="' + p.id + '"' + (current === p.id ? ' checked' : '') + '></label></li>').join('');
    const pcfg = $('.powers-cfg');
    pcfg.hidden = !v.powers;
    if (v.powers && v.allPowers) {
      const pdist = $('#d-pdist');
      if (document.activeElement !== pdist) pdist.value = v.powerDistribution || 'each';
      const activeSet = v.powerIds ? new Set(v.powerIds) : null;
      $('.power-pick').innerHTML = v.allPowers.map(p => '<li><label class="switch"><span><strong>' + esc(p.name) + '</strong>'
        + ' <small class="muted">' + esc(p.description) + '</small></span>'
        + '<input type="checkbox" value="' + p.id + '"' + (!activeSet || activeSet.has(p.id) ? ' checked' : '') + '></label></li>').join('');
    }
  }

  /** Avant le lancement : compléter le pack choisi s'il manque des fiches. */
  async function beforeStart(s, api) {
    const v = s.view || {};
    if (!v.host || !v.pack || v.pack.count >= s.playerCount) return true;
    if (!v.aiPacks) { api.error('Le pack choisi est trop petit : choisis-en un autre.'); return false; }
    window.Spy.toast('Spy crée ' + (s.playerCount - v.pack.count) + ' fiche(s) manquante(s)…', 'ok');
    const r = await http('POST', '/api/dossier/packs/extend', { code: api.code });
    if (!r.ok) { api.error(r.data.error || 'Impossible de compléter le pack.'); return false; }
    return true;
  }

  // ── Partie ────────────────────────────────────────────────────────
  const SHELL = `
    <section class="dossier alerts" hidden></section>
    <section class="dossier quest-zone" hidden></section>
    <div class="tabs tabs--3" role="tablist">
      <button class="tab" type="button" role="tab" data-tab="mission">Ma mission</button>
      <button class="tab" type="button" role="tab" data-tab="me">Mon dossier</button>
      <button class="tab" type="button" role="tab" data-tab="notes">Carnet</button>
    </div>
    <section class="dossier pane" data-pane="mission">
      <div class="dossier__head"><span class="classified classified--red">Dossier recherché</span><span class="badge stage"></span></div>
      <dl class="traits wanted"></dl>
      <div class="hunt"></div>
    </section>
    <section class="dossier pane" data-pane="me" hidden>
      <div class="dossier__head"><span class="classified">Ma fiche (personnage fictif)</span>
        <button class="linkbtn seal-toggle" type="button">Afficher</button></div>
      <div class="dossier-card mine"></div>
      <p class="classified">Mes pouvoirs</p>
      <ul class="powers"></ul>
    </section>
    <section class="dossier pane" data-pane="notes" hidden>
      <p class="classified">Renseignements reçus</p>
      <ol class="timeline intel"></ol>
      <div class="field"><label for="d-notes">Mes notes <small class="muted notes-state"></small></label>
        <div class="chips note-names" aria-label="Insérer un prénom"></div>
        <textarea class="input" id="d-notes" rows="8" maxlength="5000" placeholder="Qui porte quoi, qui a dit quoi…"></textarea></div>
    </section>`;

  function setup(c, api) {
    c.addEventListener('click', async e => {
      const ins = e.target.closest('[data-insert-name]');
      if (ins) {
        const ta = c.querySelector('#d-notes');
        const word = ins.dataset.insertName + ' ';
        const pos = ta.selectionStart ?? ta.value.length;
        ta.value = ta.value.slice(0, pos) + word + ta.value.slice(ta.selectionEnd ?? pos);
        ta.focus();
        ta.selectionStart = ta.selectionEnd = pos + word.length;
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        return;
      }
      const t = e.target.closest('[data-tab]');
      if (t) { tab = t.dataset.tab; sound('click'); render(c, window.Spy.lastDossier, api); return; }
      if (e.target.closest('.seal-toggle, .mission__veil')) { sealed = !sealed; render(c, window.Spy.lastDossier, api); return; }
      const b = e.target.closest('[data-act]');
      if (!b) return;
      const act = b.dataset.act;
      if (act === 'designate') {
        const sel = c.querySelector('.suspect-select');
        if (!sel.value) return api.error('Choisis un agent.');
        if (!await api.confirm('Désigner ' + api.name(Number(sel.value)) + ' ?', 'En cas d’erreur, tu devras attendre et ton chasseur recevra un indice sur toi.', 'Désigner')) return;
        const r = await api.action('designate', { playerId: Number(sel.value) }, b);
        if (!r) return;
        if (r.correct) { sound('reveal'); vibrate([80, 40, 80]); window.Spy.toast('Cible identifiée ! Fais-lui dire le mot piège.', 'ok'); }
        else { sound('denied'); vibrate(200); window.Spy.toast('Ce n’est pas ta cible.', 'error'); }
      } else if (act === 'claim' || act === 'claim-alt') {
        if (!await api.confirm('Ta cible a dit le mot ?', 'Elle devra confirmer dans l’app.', 'Elle l’a dit')) return;
        if (await api.action('claim', act === 'claim-alt' ? { word: 'alt' } : {}, b)) sound('success');
      } else if (act === 'withdraw') {
        await api.action('withdraw', {}, b);
      } else if (act === 'confirm' || act === 'contest') {
        const ok = act === 'confirm'
          ? await api.confirm('Confirmer ton élimination ?', 'Tu sortiras de la partie.', 'Je confirme')
          : await api.confirm('Contester ?', 'La déclaration sera annulée : à utiliser seulement si tu n’as pas dit le mot.', 'Contester');
        if (ok && await api.action(act, { claimId: Number(b.dataset.id) }, b)) sound(act === 'confirm' ? 'alert' : 'click');
      } else if (act === 'reveal') {
        if (await api.action('reveal', { trait: b.dataset.trait }, b)) sound('click');
      } else if (act === 'power') {
        const row = b.closest('li');
        const target = row.querySelector('select');
        if (target && !target.value) return api.error('Choisis un agent.');
        const r = await api.action('power', { powerId: Number(b.dataset.id), targetId: target ? Number(target.value) : undefined }, b);
        if (r) { sound('success'); window.Spy.toast(r.message || 'Pouvoir utilisé.', 'ok'); }
      } else if (act === 'ttt') {
        const r = await api.action('questMove', { cell: Number(b.dataset.cell) }, b);
        if (r && r.over) sound(r.over === 'won' ? 'success' : 'denied');
      } else if (act === 'quest-done') {
        if (await api.action('questDone', {}, b)) sound('success');
      } else if (act === 'vote') {
        if (await api.action('questVote', { id: Number(b.dataset.id), ok: b.dataset.ok === '1' }, b)) sound('click');
      }
    });
    c.addEventListener('submit', async e => {
      e.preventDefault();
      if (e.target.matches('.decrypt-form')) {
        const input = e.target.querySelector('input');
        const r = await api.action('questMove', { code: input.value }, e.submitter);
        if (r) { input.value = ''; if (r.over) sound(r.over === 'won' ? 'success' : 'denied'); else sound('type'); }
      }
    });
    c.addEventListener('change', async e => {
      if (!e.target.matches('.photo-input') || !e.target.files[0]) return;
      const label = c.querySelector('.photo-state');
      label.textContent = 'Envoi…';
      const blob = await shrink(e.target.files[0]);
      const res = await fetch('/api/dossier/' + encodeURIComponent(api.code) + '/photo', { method: 'POST', body: blob,
        headers: { 'Content-Type': blob.type || 'image/jpeg' }, credentials: 'same-origin' }).catch(() => null);
      const data = res ? await res.json().catch(() => ({})) : { error: 'Connexion impossible.' };
      e.target.value = '';
      if (!res || !res.ok) { label.textContent = ''; return api.error(data.error || 'Envoi impossible.'); }
      label.textContent = 'Photo envoyée.';
      sound('success');
    });
    c.querySelector('#d-notes').addEventListener('input', e => {
      notesDirty = true;
      c.querySelector('.notes-state').textContent = '· modifié';
      clearTimeout(notesTimer);
      notesTimer = setTimeout(async () => {
        const r = await api.action('notes', { text: e.target.value });
        if (r) { notesDirty = false; c.querySelector('.notes-state').textContent = '· enregistré à ' + time(r.saved); }
      }, 1200);
    });
  }

  /** Photo réduite côté téléphone (1600 px, JPEG) avant l'envoi ; le serveur la réencode de toute façon. */
  async function shrink(file) {
    try {
      const bmp = await createImageBitmap(file);
      const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(bmp.width * k);
      canvas.height = Math.round(bmp.height * k);
      canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
      return await new Promise(r => canvas.toBlob(b => r(b || file), 'image/jpeg', 0.8));
    } catch (_) { return file; }
  }

  function render(container, s, api) {
    const v = s.view;
    if (!v) return;
    window.Spy.lastDossier = s;
    startClock();
    if (!v.alive) return renderOut(container, s, api);
    const $ = shell(container, 'd-game', SHELL, c => setup(c, api));

    // Onglets + pastille nouveaux renseignements dans le Carnet.
    if (seenIntelCount === null || tab === 'notes') seenIntelCount = v.intel.length;
    const newIntel = Math.max(0, v.intel.length - seenIntelCount);
    const notesTab = container.querySelector('[data-tab="notes"]');
    if (notesTab) notesTab.innerHTML = newIntel ? 'Carnet <span class="badge badge--new">+' + newIntel + '</span>' : 'Carnet';
    container.querySelectorAll('[data-tab]').forEach(b => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
    container.querySelectorAll('[data-pane]').forEach(p => { p.hidden = p.dataset.pane !== tab; });

    renderAlerts($('.alerts'), v, s, api);
    renderQuest($('.quest-zone'), v, s);

    // Ma mission.
    $('.stage').textContent = v.stage === 'identified' ? 'Identifiée' : 'En recherche';
    $('.stage').className = 'badge stage' + (v.stage === 'identified' ? ' badge--new' : '');
    $('.wanted').innerHTML = v.traits.map(t => {
      const vals = v.dossier[t.key];
      return '<dt>' + esc(t.label) + '</dt><dd>' + (vals.length ? vals.map(esc).join(' <span class="muted">ou</span> ') : '<span class="unknown">???</span>') + '</dd>';
    }).join('');
    $('.hunt').innerHTML = huntHtml(v, api);

    // Mon dossier.
    $('.seal-toggle').textContent = sealed ? 'Afficher' : 'Masquer';
    $('.mine').innerHTML = sealed ? '<button class="mission__veil" type="button">Fiche scellée — touche pour l’ouvrir à l’abri des regards</button>' : charCard(v.char, v.traits);
    const selects = [...$('.powers').querySelectorAll('select')].map(x => x.value);
    $('.powers').innerHTML = v.powers.length ? v.powers.map((p, i) => '<li class="power"><div><strong>' + esc(p.name) + '</strong> <span class="badge">'
      + (p.kind === 'passive' ? 'Passif' : 'Actif') + '</span><br><small class="muted">' + esc(p.description) + '</small></div>'
      + (p.kind === 'active' ? '<div class="row">'
        + (p.needsTarget ? '<select class="select select--sm" aria-label="Agent visé"><option value="">Agent…</option>'
          + v.suspects.map(id => '<option value="' + id + '"' + (selects[i] === String(id) ? ' selected' : '') + '>' + esc(api.name(id)) + '</option>').join('') + '</select>' : '')
        + (!p.unlocked ? '<span class="badge">Verrouillé · réussis une quête</span>'
          : p.readyAt ? '<span class="badge">Recharge ' + countdown(p.readyAt) + '</span>'
            : '<button class="btn btn--primary" type="button" data-act="power" data-id="' + p.id + '">Utiliser</button>') + '</div>' : '')
      + '</li>').join('') : '<li class="empty">Pas de pouvoir pour cette opération.</li>';
    if (v.shieldUntil) $('.powers').insertAdjacentHTML('beforeend', '<li class="badge badge--ok">Bouclier actif · ' + countdown(v.shieldUntil) + '</li>');

    // Carnet.
    $('.intel').innerHTML = intelHtml(v);
    $('.note-names').innerHTML = v.suspects.map(id => {
      const n = api.name(id);
      return '<button class="chip" type="button" data-insert-name="' + esc(n) + '">' + esc(n) + '</button>';
    }).join('');
    const notes = $('#d-notes');
    if (document.activeElement !== notes && !notesDirty) notes.value = v.notes;
  }

  function huntHtml(v, api) {
    if (v.stage === 'identified') {
      const claim = v.myClaim
        ? '<p class="muted">Déclaration envoyée à ' + time(v.myClaim.at) + ' : ta cible doit confirmer'
          + (v.autoConfirmMin ? ' (sinon validée d’office après ' + v.autoConfirmMin + ' min)' : '') + '.</p>'
          + '<button class="btn" type="button" data-act="withdraw">Retirer ma déclaration</button>'
        : '<div class="row"><button class="btn btn--primary" type="button" data-act="claim">Elle a dit le mot</button>'
          + (v.altWord ? '<button class="btn" type="button" data-act="claim-alt">Elle a dit le mot de secours</button>' : '') + '</div>';
      return '<div class="mission__body"><p class="classified">Mot piège à lui faire prononcer</p><p class="mission__word">« ' + esc(v.word) + ' »</p>'
        + (v.altWord ? '<p class="classified">Mot de secours</p><p class="mission__word">« ' + esc(v.altWord) + ' »</p>' : '')
        + '</div>' + claim;
    }
    const cooldown = v.wrongUntil ? '<p class="muted">Erreur de cible : attends ' + countdown(v.wrongUntil) + ' avant de désigner à nouveau.</p>' : '';
    return '<p class="muted">Qui, parmi les agents, correspond à ce dossier ? Discute, observe, recoupe.</p>' + cooldown
      + '<div class="row"><select class="select suspect-select" aria-label="Agent suspecté"><option value="">Agent suspecté…</option>'
      + v.suspects.map(id => '<option value="' + id + '">' + esc(api.name(id)) + '</option>').join('') + '</select>'
      + '<button class="btn btn--primary" type="button" data-act="designate"' + (v.wrongUntil ? ' disabled' : '') + '>Désigner</button></div>';
  }

  function intelHtml(v) {
    const list = v.intel.slice().reverse();
    if (!list.length) return '<li class="empty">Rien pour l’instant.</li>';
    return list.map(e => '<li' + (e.about === 'target' && !e.current ? ' class="is-old"' : '') + '><time>' + time(e.at) + '</time>'
      + '<span class="badge">' + esc(SRC[e.src] || 'Indice') + '</span> '
      + (e.about === 'target' ? (e.current ? 'Ta cible' : 'Ancienne cible') : e.about === 'hunter' ? 'Ton chasseur' : 'Agent qui t’a visé')
      + ' · ' + esc(e.label) + ' : <strong>' + esc(e.value) + '</strong></li>').join('');
  }

  function renderAlerts(zone, v, s, api) {
    const parts = [];
    if (v.claimOnMe) {
      if (lastClaimId !== v.claimOnMe.id) { sound('alert'); vibrate([200, 80, 200]); lastClaimId = v.claimOnMe.id; }
      parts.push('<div class="alert-box"><p><strong>' + esc(api.name(v.claimOnMe.killer)) + '</strong> affirme t’avoir fait dire « <strong>'
        + esc(v.claimOnMe.word) + '</strong> ».</p><div class="row"><button class="btn" type="button" data-act="contest" data-id="' + v.claimOnMe.id + '">Contester</button>'
        + '<button class="btn btn--primary" type="button" data-act="confirm" data-id="' + v.claimOnMe.id + '">C’est vrai</button></div></div>');
    }
    if (v.reveal) {
      parts.push('<div class="alert-box"><p><strong>Tu as été scanné.</strong> Choisis le critère révélé à ton chasseur (' + countdown(v.reveal.deadline) + ', sinon au hasard).</p>'
        + '<div class="row">' + v.traits.map(t => '<button class="btn" type="button" data-act="reveal" data-trait="' + t.key + '">' + esc(t.label) + '</button>').join('') + '</div></div>');
    }
    for (const r of v.reviews) {
      parts.push('<div class="alert-box"><p>Valide la quête de <strong>' + esc(api.name(r.player)) + '</strong> : ' + esc(r.title) + '<br><small class="muted">'
        + esc(r.description) + '</small></p>'
        + (r.hasPhoto ? '<img class="quest-photo" alt="Photo de la quête" src="/api/dossier/' + encodeURIComponent(s.code) + '/photo/' + r.id + '">' : '')
        + '<div class="row"><button class="btn" type="button" data-act="vote" data-id="' + r.id + '" data-ok="0">Refuser</button>'
        + '<button class="btn btn--primary" type="button" data-act="vote" data-id="' + r.id + '" data-ok="1">Valider</button></div></div>');
    }
    const html = parts.join('');
    if (zone.dataset.html !== html) { zone.innerHTML = html; zone.dataset.html = html; }
    zone.hidden = !parts.length;
  }

  function renderQuest(zone, v, s) {
    const q = v.quest;
    zone.hidden = !q;
    if (!q) { zone.innerHTML = ''; zone.dataset.key = ''; lastQuestId = null; return; }
    if (lastQuestId !== q.id) { sound('alert'); vibrate([100, 50, 100, 50, 100]); lastQuestId = q.id; }
    let body = '';
    if (q.kind === 'tictactoe' && q.game) {
      body = '<p class="muted">Tu joues les X. ' + (q.game.lastDraw ? 'Match nul : nouvelle manche !' : 'Bats Spy avant la fin du chrono.') + '</p><div class="ttt">'
        + q.game.board.map((m, i) => '<button class="ttt__cell' + (m ? ' is-' + m.toLowerCase() : '') + '" type="button" data-act="ttt" data-cell="' + i + '"'
          + (m || q.game.over ? ' disabled' : '') + ' aria-label="Case ' + (i + 1) + '">' + (m === 'X' ? '✕' : m === 'O' ? '◯' : '') + '</button>').join('') + '</div>';
    } else if (q.kind === 'decrypt' && q.game) {
      body = '<p class="muted">' + q.game.length + ' chiffres, ' + (q.game.attempts - q.game.tries.length) + ' essai(s) restant(s). '
        + '<span class="badge badge--ok">● bien placé</span> <span class="badge">○ mal placé</span></p>'
        + '<ol class="decrypt-tries">' + q.game.tries.map(t => '<li><span class="mono">' + esc(t.guess) + '</span> ' + '●'.repeat(t.good) + '○'.repeat(t.misplaced) + '</li>').join('') + '</ol>'
        + '<form class="row decrypt-form"><input class="input mono" inputmode="numeric" maxlength="' + q.game.length + '" pattern="\\d{' + q.game.length + '}" required aria-label="Code">'
        + '<button class="btn btn--primary" type="submit">Tester</button></form>';
    } else if (q.kind === 'photo') {
      body = q.inReview ? '<p>Photo envoyée : un agent la valide.</p>'
        : (q.instruction ? '<p class="muted">' + esc(q.instruction) + '</p>' : '')
          + '<label class="btn btn--primary file-btn">Prendre la photo<input class="photo-input" type="file" accept="image/*" capture="environment"></label>'
          + ' <span class="muted photo-state"></span>';
    } else {
      body = q.inReview ? '<p>Un agent doit confirmer.</p>'
        : (q.instruction ? '<p class="muted">' + esc(q.instruction) + '</p>' : '') + '<button class="btn btn--primary" type="button" data-act="quest-done">C’est fait</button>';
    }
    // On ne reconstruit que si quelque chose change (sinon on perdrait la saisie du code).
    const key = JSON.stringify([q.id, q.game, q.inReview, q.expired]);
    if (zone.dataset.key === key) return;
    zone.dataset.key = key;
    zone.innerHTML = '<div class="dossier__head"><span class="classified classified--red">Quête flash · ' + esc(q.title) + '</span>'
      + '<span class="badge">' + countdown(q.deadline) + '</span></div><p>' + esc(q.description) + '</p>' + body
      + '<p class="form__hint">Échec ou temps écoulé : ton chasseur reçoit un indice sur toi.</p>';
  }

  function renderOut(container, s, api) {
    const v = s.view;
    const $ = shell(container, 'd-out', `
      <section class="dossier mission--dead"><p class="stamp stamp--big">Éliminé</p><p class="muted out-text"></p></section>
      <section class="dossier"><p class="classified">Ta fiche</p><div class="dossier-card mine"></div></section>
      <section class="dossier"><p class="classified">Renseignements reçus</p><ol class="timeline intel"></ol>
        <p class="classified">Mes notes</p><p class="notes-read"></p></section>`);
    $('.out-text').textContent = (v.eliminatedBy ? 'Démasqué par ' + api.name(v.eliminatedBy) + '. ' : '') + 'Reste discret : les autres jouent encore. '
      + v.kills + ' élimination(s) à ton actif.';
    $('.mine').innerHTML = charCard(v.char, v.traits);
    $('.intel').innerHTML = intelHtml(v);
    $('.notes-read').textContent = v.notes || '—';
  }

  // ── Fin ───────────────────────────────────────────────────────────
  function renderEnded(container, s, api) {
    const v = s.view;
    if (!v || !v.recap) { container.innerHTML = ''; return; }
    const r = v.recap;
    const kills = r.eliminations.filter(e => e.type !== 'left' && e.killer);
    const chain = kills.length
      ? '<p class="classified">Chaîne des éliminations</p><div class="chips">'
        + kills.map(e => '<span class="chip">' + esc(api.name(e.killer)) + ' → ' + esc(api.name(e.victim)) + '</span>').join('')
        + '</div>'
      : '';
    container.innerHTML = '<div class="recap">'
      + (r.reason === 'time' ? '<p class="muted">Temps écoulé : les survivants sont classés par éliminations (et rapidité en cas d’égalité).</p>' : '')
      + '<p class="classified">Qui était qui</p><ul class="recap-chars">'
      + r.characters.map(c => '<li><strong>' + esc(api.name(c.id)) + '</strong> · ' + esc(c.char ? c.char.code_name : '?')
        + ' <span class="badge' + (c.status === 'alive' ? ' badge--ok' : '') + '">' + (c.status === 'alive' ? 'Survivant' : 'Éliminé') + '</span>'
        + (c.char ? '<br><small class="muted">' + v.traits.map(t => esc(c.char[t.key])).join(' · ') + '</small>' : '') + '</li>').join('') + '</ul>'
      + chain
      + (r.eliminations.length ? '<p class="classified">Éliminations</p><ol class="timeline">' + r.eliminations.map(e => '<li><time>' + time(e.at) + '</time>'
        + (e.type === 'left' ? esc(api.name(e.victim)) + ' a quitté l’opération' : esc(api.name(e.killer)) + ' a démasqué ' + esc(api.name(e.victim))) + '</li>').join('') + '</ol>' : '')
      + (r.fakes.length ? '<p class="classified">Faux indices du Brouilleur</p><ul class="timeline">' + r.fakes.map(f => '<li><time>' + time(f.at) + '</time>'
        + 'à ' + esc(api.name(f.to)) + ' · ' + esc(f.trait) + ' : ' + esc(f.value) + '</li>').join('') + '</ul>' : '')
      + '</div>';
  }

  window.Spy.games = window.Spy.games || {};
  window.Spy.games.dossier = { render, renderLobby, renderEnded, beforeStart, scoreLabel: n => n + ' élim.' };
})();
