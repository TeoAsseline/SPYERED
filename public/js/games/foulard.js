/**
 * public/js/games/foulard.js — Protocole Foulard Rouge côté client.
 *
 * Agent : sa carte (cible, mode, mot), masquée par défaut, signalement et confirmation des éliminations.
 * Directeur : la boucle complète en direct, les signalements à arbitrer, les indices vrais ou faux,
 * les trêves. Tout vient de la vue calculée par le serveur : rien d'autre n'est connu ici.
 *
 * La page est redessinée à chaque état poussé : les formulaires (indice, trêves) sont construits une
 * seule fois et conservés, pour ne jamais effacer ce que le Directeur est en train d'écrire.
 */
'use strict';

(function () {
  const { esc } = window.Spy;
  const sound = name => window.Spy.sound && window.Spy.sound.play(name);
  const vibrate = p => window.Spy.vibrate && window.Spy.vibrate(p);
  const time = ms => new Date(ms).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });

  const MODE = {
    poison: { label: 'Poison', icon: '●', how: 'Colle discrètement une gommette rouge sous son gobelet, puis fais-la boire.' },
    password: { label: 'Mot de passe', icon: '“ ”', how: 'Fais-lui prononcer ce mot naturellement, sans jamais le dire toi-même :' },
  };

  let revealed = false;                 // carte de mission dévoilée (l'agent la cache dès qu'il le veut)
  let lastClaimOnMe = null;
  let blitzTick = null;
  const fmtLeft = ms => { const s = Math.max(0, Math.ceil(ms / 1000)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };

  /** Construit une fois le squelette d'un rôle dans le conteneur. */
  function shell(container, key, html, setup) {
    if (container.dataset.shell !== key) {
      container.dataset.shell = key;
      container.innerHTML = html;
      if (setup) setup(container);
    }
    return sel => container.querySelector(sel);
  }

  const truceBanner = v => v.inTruce
    ? '<div class="truce"><span class="truce__title">Trêve en cours</span><span>Aucune élimination jusqu’à ' + esc(v.inTruce.to) + '.</span></div>' : '';
  const truceList = v => v.trucesEnabled && v.truces.length
    ? v.truces.map(t => '<span class="chip">' + esc(t.from) + ' – ' + esc(t.to) + '</span>').join(' ') : '<span class="muted">Aucune</span>';

  // ── Éditeur de trêves (Directeur, salon et partie) ────────────────
  function truceEditor(root, initial, api) {
    const rows = root.querySelector('.truce-rows');
    const add = (t = { from: '', to: '' }) => {
      const li = document.createElement('li');
      li.className = 'truce-row';
      li.innerHTML = '<input class="input" type="time" required aria-label="Début"> <span>→</span> '
        + '<input class="input" type="time" required aria-label="Fin"> <button class="linkbtn linkbtn--danger" type="button">Retirer</button>';
      const [a, b] = li.querySelectorAll('input');
      a.value = t.from; b.value = t.to;
      li.querySelector('button').addEventListener('click', () => li.remove());
      rows.append(li);
    };
    initial.forEach(add);
    root.querySelector('.truce-add').addEventListener('click', () => add({ from: '23:50', to: '00:15' }));
    root.querySelector('form').addEventListener('submit', async e => {
      e.preventDefault();
      const truces = [...rows.querySelectorAll('.truce-row')].map(li => {
        const [a, b] = li.querySelectorAll('input');
        return { from: a.value, to: b.value };
      });
      const r = await api.action('truces', { truces }, e.submitter);
      if (r) { window.Spy.toast('Trêves enregistrées.', 'ok'); sound('success'); }
    });
  }
  const TRUCE_FORM = '<form class="form truce-form"><ul class="truce-rows"></ul>'
    + '<div class="row"><button class="btn truce-add" type="button">Ajouter une trêve</button>'
    + '<button class="btn btn--primary" type="submit">Enregistrer les trêves</button></div></form>';

  // ── Salon ─────────────────────────────────────────────────────────
  function renderLobby(container, s, api) {
    const v = s.view || {};
    if (v.role === 'director') {
      const $ = shell(container, 'lobby-director', '<div class="dossier"><h2>Préparer l’opération</h2>'
        + '<p class="muted modes-line"></p>'
        + '<div class="truce-zone"><h3>Plages de trêve</h3><p class="form__hint">Pas d’élimination pendant ces créneaux (ex. 23 h 50 – 0 h 15). Heure de la soirée.</p>'
        + TRUCE_FORM + '</div></div>',
      c => { if (v.trucesEnabled) truceEditor(c.querySelector('.truce-zone'), v.truces, api); });
      $('.truce-zone').hidden = !v.trucesEnabled;
      $('.modes-line').textContent = 'Modes : ' + v.modes.map(m => MODE[m].label).join(' et ') + ' · fin à ' + v.finalists + ' survivants (le vainqueur est celui qui a le plus d’éliminations, départagé par rapidité). Au lancement, la boucle de cibles est tirée au hasard.';
    } else {
      const $ = shell(container, 'lobby-agent', '<div class="dossier"><h2>Briefing</h2><p class="muted">Au lancement, tu recevras une cible et un mode d’élimination. Fin à ' + (v.finalists || 2) + ' survivants : celui qui a le plus d’éliminations gagne (départagé par rapidité). '
        + 'Garde ton téléphone à l’abri des regards.</p><p class="truces-line"></p></div>');
      $('.truces-line').innerHTML = v.trucesEnabled ? 'Trêves : ' + truceList(v) : '';
    }
  }

  // ── Agent ─────────────────────────────────────────────────────────
  function renderAgent(container, s, api) {
    const v = s.view;
    const $ = shell(container, 'agent', `
      <div class="claim-alert" hidden></div>
      <div class="truce-slot"></div>
      <section class="dossier mission">
        <div class="dossier__head"><span class="classified classified--red">Top secret · Ta mission</span>
          <button class="linkbtn mission-toggle" type="button">Afficher</button></div>
        <div class="mission__body"></div>
      </section>
      <div class="claim-zone"></div>
      <section class="dossier"><div class="kpis kpis--small">
        <div><strong class="k-alive"></strong><span>agents en jeu</span></div>
        <div><strong class="k-kills"></strong><span>mes éliminations</span></div></div>
        <ul class="timeline my-kills" hidden></ul>
        <p class="form__hint truces-line"></p></section>
      <section class="dossier"><h2>Messages du Directeur</h2><ul class="inbox hints"></ul></section>`,
    c => {
      c.querySelector('.mission-toggle').addEventListener('click', () => { revealed = !revealed; sound('click'); renderAgent(container, window.Spy.lastState, api); });
      c.addEventListener('click', async e => {
        const b = e.target.closest('[data-act]');
        if (!b) return;
        const act = b.dataset.act;
        if (act === 'kill') {
          const name = api.name(window.Spy.lastState.view.target);
          if (!await api.confirm('Mission accomplie ?', 'Tu affirmes avoir éliminé ' + name + '. ' + (window.Spy.lastState.view.victimConfirms ? 'Ta cible devra confirmer.' : 'L’élimination est immédiate.'), 'Oui, éliminé')) return;
          if (await api.action('kill', {}, b)) { sound('stamp'); vibrate([60, 40, 120]); }
        } else if (act === 'withdraw') {
          await api.action('withdraw', {}, b);
        } else if (act === 'confirm') {
          if (!await api.confirm('Confirmer ton élimination ?', 'Tu sors de la partie. Action définitive.', 'Je suis éliminé')) return;
          if (await api.action('confirm', { claimId: Number(b.dataset.claim) }, b)) sound('stamp');
        } else if (act === 'contest') {
          if (await api.action('contest', { claimId: Number(b.dataset.claim) }, b)) window.Spy.toast('Contestation envoyée au Directeur.', 'ok');
        } else if (act === 'vote-hint') {
          if (await api.action('voteHint', { targetId: Number(b.dataset.id) }, b)) { sound('click'); window.Spy.toast('Vote enregistré pour le Directeur.', 'ok'); }
        }
      });
    });

    $('.truce-slot').innerHTML = truceBanner(v)
      + (v.lastEvent ? '<div class="alert">' + esc(v.lastEvent.label) + '</div>' : '');
    $('.k-alive').textContent = v.aliveCount;
    $('.k-kills').textContent = v.kills;
    const mk = v.myKills || [];
    $('.my-kills').hidden = !mk.length;
    $('.my-kills').innerHTML = mk.map(k => '<li><time class="mono">' + time(k.at) + '</time> ' + esc(api.name(k.victimId))
      + (k.blitz ? ' <span class="badge badge--new">Éclair</span>' : '')
      + (k.bounty ? ' <span class="badge badge--ok">Prime</span>' : '') + '</li>').join('');
    $('.truces-line').innerHTML = v.trucesEnabled ? 'Trêves : ' + truceList(v) : '';
    $('.hints').innerHTML = v.hints.length ? v.hints.map(h => '<li class="inbox__item"><div><span>' + esc(h.text) + '</span><time class="mono">' + time(h.at) + '</time></div></li>').join('')
      : '<li class="empty">Aucun message. Le Directeur vend ses indices… à toi de négocier.</li>';

    const mission = $('.mission');
    const toggle = $('.mission-toggle');
    if (!v.alive) {
      toggle.hidden = true;
      mission.classList.add('mission--dead');
      const voteHtml = v.directorHints && v.status === 'eliminated' && v.aliveTargets && v.aliveTargets.length
        ? '<div class="dossier council-box"><p class="classified">Conseil des ombres</p>'
          + '<p class="muted">Vote pour l’agent sur lequel le Directeur devrait envoyer un indice :</p>'
          + '<div class="chips">' + v.aliveTargets.map(t =>
            '<button class="chip" type="button" data-act="vote-hint" data-id="' + t.id + '"'
            + (v.myHintVote === t.id ? ' aria-pressed="true"' : '') + '>' + esc(api.name(t.id)) + '</button>').join('') + '</div></div>'
        : '';
      $('.mission__body').innerHTML = '<span class="stamp stamp--big">' + (v.status === 'left' ? 'Parti' : 'Éliminé') + '</span>'
        + '<p class="muted">' + (v.eliminatedBy ? 'Par ' + esc(api.name(v.eliminatedBy)) + ' à ' + time(v.eliminatedAt) + '.' : v.status === 'left' ? 'Tu as quitté la partie.' : 'Retiré par le Directeur.')
        + ' Reste dans les parages : la partie continue sans toi.</p>';
      $('.claim-zone').innerHTML = voteHtml;
      $('.claim-alert').hidden = true;
      return;
    }

    toggle.textContent = revealed ? 'Masquer' : 'Afficher';
    const m = MODE[v.mode];
    const blitz = v.blitzUntil && v.blitzUntil > Date.now()
      ? '<p class="badge badge--new">Contrat éclair · <span class="mono" data-blitz-until="' + v.blitzUntil + '">' + fmtLeft(v.blitzUntil - Date.now()) + '</span></p>'
      : '';
    clearInterval(blitzTick);
    if (revealed && v.blitzUntil && v.blitzUntil > Date.now()) {
      blitzTick = setInterval(() => {
        const el = container.querySelector('[data-blitz-until]');
        if (!el) return clearInterval(blitzTick);
        const ms = Number(el.dataset.blitzUntil) - Date.now();
        el.textContent = fmtLeft(ms);
        if (ms <= 0) clearInterval(blitzTick);
      }, 1000);
    }
    $('.mission__body').innerHTML = revealed
      ? '<p class="classified">Cible</p><p class="mission__target">' + esc(api.name(v.target)) + '</p>'
        + blitz
        + '<p class="classified">Mode · ' + esc(m.label) + '</p><p>' + esc(m.how) + '</p>'
        + (v.mode === 'password' ? '<p class="mission__word mono">« ' + esc(v.word) + ' »</p>' : '')
      : '<button class="mission__veil" type="button">Dossier scellé — touche « Afficher » à l’abri des regards</button>';
    const veil = mission.querySelector('.mission__veil');
    if (veil) veil.addEventListener('click', () => toggle.click());

    // Signalement de l'agent.
    const mine = v.myClaim;
    $('.claim-zone').innerHTML = mine && mine.status === 'pending'
      ? '<div class="dossier center"><p>Élimination signalée à ' + time(mine.at) + '. En attente de la confirmation de ta cible'
        + (v.autoConfirmMin ? ' (validée d’office après ' + v.autoConfirmMin + ' min)' : '') + '.</p>'
        + '<button class="btn" type="button" data-act="withdraw">Retirer mon signalement</button></div>'
      : (mine && mine.status === 'contested' ? '<p class="alert alert--error">Ta cible conteste. Le Directeur va trancher.</p>' : '')
        + '<button class="btn btn--primary btn--kill" type="button" data-act="kill"' + (v.inTruce || (mine && mine.status === 'contested') ? ' disabled' : '') + '>J’ai éliminé ma cible</button>';

    // Quelqu'un affirme m'avoir éliminé.
    const alert = $('.claim-alert');
    const c = v.claimOnMe;
    alert.hidden = !c;
    if (c) {
      alert.innerHTML = '<p class="classified">Alerte</p><p><strong>' + esc(api.name(c.killer)) + '</strong> affirme t’avoir éliminé'
        + (c.mode ? ' (' + esc(MODE[c.mode].label.toLowerCase()) + ')' : '') + '.</p>'
        + '<div class="row"><button class="btn" type="button" data-act="contest" data-claim="' + c.id + '">Je conteste</button>'
        + '<button class="btn btn--danger" type="button" data-act="confirm" data-claim="' + c.id + '">Oui, je suis éliminé</button></div>';
      if (lastClaimOnMe !== c.id) { sound('alert'); vibrate([200, 80, 200, 80, 200]); }
    }
    lastClaimOnMe = c ? c.id : null;
  }

  // ── Directeur ─────────────────────────────────────────────────────
  function renderDirector(container, s, api) {
    const v = s.view;
    const $ = shell(container, 'director', `
      <div class="truce-slot"></div>
      <section class="dossier"><div class="dossier__head"><span class="classified classified--red">Directeur · Boucle des cibles</span>
        <span class="badge badge--new k-alive"></span></div>
        <ol class="loop"></ol>
        <details class="fallen"><summary>Agents tombés</summary><ul class="players dead-list"></ul></details></section>
      <section class="dossier claims-zone" hidden><h2>Signalements</h2><ul class="claims"></ul></section>
      <section class="dossier hint-zone"><h2>Vendre un indice</h2>
        <p class="form__hint hint-votes" hidden></p>
        <form class="form hint-form">
          <div class="field"><label for="hint-to">Destinataire</label><select class="input" id="hint-to" name="to"></select></div>
          <div class="field"><label for="hint-text">Indice</label><textarea class="input" id="hint-text" name="text" maxlength="300" rows="3" placeholder="Ta cible porte quelque chose de rouge…" required></textarea></div>
          <label class="switch fake-switch">Faux indice (l’agent ne le saura jamais) <input type="checkbox" name="fake"></label>
          <button class="btn btn--primary" type="submit">Envoyer</button>
        </form>
        <ul class="inbox sent"></ul></section>
      <section class="dossier"><h2>Événements de soirée</h2>
        <p class="muted">Relance la partie à tout moment avec un événement spécial.</p>
        <div class="row">
          <button class="btn" type="button" data-act="event" data-kind="double_blitz">Contrat éclair (10 min)</button>
          <button class="btn" type="button" data-act="event" data-kind="swap_words">Échanger les mots</button>
          <button class="btn" type="button" data-act="event" data-kind="shuffle_loop">Remanier la boucle</button>
        </div>
      </section>
      <section class="dossier truce-zone"><h2>Trêves</h2>${TRUCE_FORM}</section>`,
    c => {
      if (v.trucesEnabled) truceEditor(c.querySelector('.truce-zone'), v.truces, api);
      c.querySelector('.hint-form').addEventListener('submit', async e => {
        e.preventDefault();
        const f = e.target;
        const to = f.to.value === 'all' ? 'all' : Number(f.to.value);
        const r = await api.action('hint', { to, text: f.text.value, fake: f.fake.checked }, e.submitter);
        if (r) { f.text.value = ''; f.fake.checked = false; window.Spy.toast('Indice envoyé (' + r.sent + ').', 'ok'); sound('notify'); }
      });
      c.addEventListener('click', async e => {
        const b = e.target.closest('[data-act]');
        if (!b) return;
        if (b.dataset.act === 'arbitrate') {
          await api.action('arbitrate', { claimId: Number(b.dataset.claim), valid: b.dataset.valid === '1' }, b);
        } else if (b.dataset.act === 'exclude') {
          const name = api.name(Number(b.dataset.id));
          if (await api.confirm('Exclure ' + name + ' ?', 'Son chasseur hérite de sa cible. Action définitive.', 'Exclure')) await api.action('exclude', { playerId: Number(b.dataset.id) }, b);
        } else if (b.dataset.act === 'event') {
          const labels = { double_blitz: 'Activer un contrat éclair de 10 min ?', swap_words: 'Échanger les mots pièges entre agents ?', shuffle_loop: 'Remanier toute la boucle de cibles ?' };
          if (await api.confirm('Événement spécial', labels[b.dataset.kind] || 'Déclencher ?', 'Déclencher')) {
            const r = await api.action('directorEvent', { kind: b.dataset.kind }, b);
            if (r) { window.Spy.toast('Événement déclenché.', 'ok'); sound('alert'); }
          }
        } else if (b.dataset.act === 'focus-hint') {
          const sel = c.querySelector('#hint-to');
          if (sel) { sel.value = b.dataset.id; c.querySelector('#hint-text').focus(); }
        }
      });
    });

    $('.truce-slot').innerHTML = truceBanner(v)
      + (v.lastEvent ? '<div class="alert">' + esc(v.lastEvent.label) + '</div>' : '');
    $('.truce-zone').hidden = !v.trucesEnabled;
    $('.hint-zone').hidden = !v.directorHints;
    $('.fake-switch').hidden = !v.fakeHints;
    $('.k-alive').textContent = v.aliveCount + ' en jeu';

    // La boucle, dans l'ordre : on suit les cibles à partir du premier agent en vie.
    const agents = new Map(v.agents.map(a => [a.id, a]));
    const living = v.agents.filter(a => a.status === 'alive');
    const order = [];
    let cur = living[0];
    while (cur && !order.includes(cur) && order.length <= living.length) { order.push(cur); cur = agents.get(cur.target); }
    const missed = living.filter(a => !order.includes(a));                 // ne devrait pas arriver
    $('.loop').innerHTML = order.concat(missed).map(a => '<li class="loop__item">'
      + '<div class="loop__who"><strong>' + esc(api.name(a.id)) + '</strong><small class="muted">' + a.kills + ' élim.</small>'
      + (a.kills >= 2 ? ' <span class="badge badge--danger">Recherché ×' + a.kills + '</span>' : '') + '</div>'
      + '<div class="loop__how"><span class="badge' + (a.mode === 'poison' ? ' badge--danger' : '') + '">' + esc(MODE[a.mode].label) + '</span>'
      + (a.word ? ' <span class="mono">« ' + esc(a.word) + ' »</span>' : '') + '</div>'
      + '<div class="loop__target">→ ' + esc(api.name(a.target)) + '</div>'
      + '<div class="row"><button class="linkbtn" type="button" data-act="focus-hint" data-id="' + a.id + '">Indice</button>'
      + '<button class="linkbtn linkbtn--danger" type="button" data-act="exclude" data-id="' + a.id + '">Exclure</button></div></li>').join('');

    const dead = v.agents.filter(a => a.status !== 'alive').sort((a, b) => (b.eliminatedAt || 0) - (a.eliminatedAt || 0));
    $('.fallen').hidden = !dead.length;
    $('.dead-list').innerHTML = dead.map(a => '<li><span class="players__name">' + esc(api.name(a.id)) + '</span>'
      + '<small class="muted">' + (a.status === 'left' ? 'parti' : a.eliminatedBy ? 'par ' + esc(api.name(a.eliminatedBy)) : 'exclu')
      + (a.eliminatedAt ? ' · ' + time(a.eliminatedAt) : '') + '</small></li>').join('');

    $('.claims-zone').hidden = !v.claims.length;
    $('.claims').innerHTML = v.claims.map(c => '<li class="claim' + (c.status === 'contested' ? ' claim--contested' : '') + '">'
      + '<span><strong>' + esc(api.name(c.killer)) + '</strong> → ' + esc(api.name(c.victim)) + ' · ' + time(c.at)
      + (c.status === 'pending' && v.autoConfirmMin ? ' <small class="muted">(auto ' + time(c.at + v.autoConfirmMin * 60_000) + ')</small>' : '')
      + ' <span class="badge">' + (c.status === 'contested' ? 'Contesté' : 'En attente') + '</span></span>'
      + '<span class="row"><button class="btn" type="button" data-act="arbitrate" data-claim="' + c.id + '" data-valid="0">Rejeter</button>'
      + '<button class="btn btn--primary" type="button" data-act="arbitrate" data-claim="' + c.id + '" data-valid="1">Valider</button></span></li>').join('');

    // Destinataires : conserve le choix en cours.
    const select = $('#hint-to');
    const keep = select.value;
    select.innerHTML = '<option value="all">Tous les agents en jeu</option>' + living.map(a => '<option value="' + a.id + '">' + esc(api.name(a.id)) + '</option>').join('');
    if ([...select.options].some(o => o.value === keep)) select.value = keep;

    const hv = v.hintVotes || [];
    $('.hint-votes').hidden = !hv.length;
    if (hv.length) {
      $('.hint-votes').textContent = 'Votes des éliminés : ' + hv.map(x => api.name(x.id) + ' (' + x.count + ')').join(', ');
    }

    $('.sent').innerHTML = v.hints.map(h => '<li class="inbox__item"><div><strong>' + (h.to === 'all' ? 'Tous' : esc(api.name(h.to)))
      + ' <span class="badge' + (h.fake ? ' badge--danger' : ' badge--ok') + '">' + (h.fake ? 'Faux' : 'Vrai') + '</span></strong>'
      + '<span>' + esc(h.text) + '</span><time class="mono">' + time(h.at) + '</time></div></li>').join('');
  }

  // ── Fin : récapitulatif ───────────────────────────────────────────
  function renderEnded(container, s, api) {
    const v = s.view;
    if (!v || !v.recap) { container.innerHTML = ''; return; }
    const r = v.recap;
    const how = e => e.type === 'kill'
      ? esc(api.name(e.killer)) + ' a éliminé ' + esc(api.name(e.victim)) + (e.mode ? ' · ' + esc(MODE[e.mode].label.toLowerCase()) : '') + (e.word ? ' « ' + esc(e.word) + ' »' : '')
      : esc(api.name(e.victim)) + (e.type === 'left' ? ' a quitté la partie' : ' a été exclu par le Directeur');
    const kills = r.eliminations.filter(e => e.type === 'kill' && e.killer);
    const chain = kills.length
      ? '<p class="classified">Chaîne des éliminations</p><div class="chips">'
        + kills.map(e => '<span class="chip">' + esc(api.name(e.killer)) + ' → ' + esc(api.name(e.victim)) + '</span>').join('')
        + '</div>'
      : '';
    container.innerHTML = '<div class="recap">'
      + (r.winners.length ? '<p class="classified">' + (r.winners.length > 1 ? 'Vainqueurs' : 'Vainqueur') + '</p><p class="recap__winners">' + r.winners.map(w => esc(api.name(w.id))).join(' & ') + '</p>' : '')
      + chain
      + '<p class="classified">Chronologie</p><ol class="timeline">' + r.eliminations.map(e => '<li><time class="mono">' + time(e.at) + '</time> ' + how(e) + '</li>').join('') + '</ol>'
      + (r.hints.length ? '<p class="classified">Indices du Directeur</p><ul class="timeline">' + r.hints.map(h => '<li><span class="badge' + (h.fake ? ' badge--danger' : ' badge--ok') + '">'
        + (h.fake ? 'Faux' : 'Vrai') + '</span> ' + (h.to === 'all' ? 'À tous' : 'À ' + esc(api.name(h.to))) + ' : ' + esc(h.text) + '</li>').join('') + '</ul>' : '')
      + '</div>';
  }

  window.Spy.games = window.Spy.games || {};
  window.Spy.games.foulard = {
    renderLobby,
    renderEnded,
    scoreLabel: n => n + ' élim.',
    render(container, s, api) {
      window.Spy.lastState = s;
      if (!s.view) return;
      if (s.view.role === 'director') renderDirector(container, s, api);
      else renderAgent(container, s, api);
    },
  };
})();
