/**
 * public/js/games/alibi.js — Alibi côté client.
 *
 * Salon : l'hôte choisit des alibis (titre et thème, « Déjà joué » / « Nouveau ») ou en génère.
 * Partie : briefing de phase, lecture chronométrée de SON alibi, puis confrontations : chacun voit
 * les salles ; l'investigateur a sa console (question, réponse attendue, réponse de l'autre salle,
 * verdict, chat) ; le suspect sait quand c'est son tour. Fin : classement des duos par phase.
 *
 * Les blocs avec saisie sont construits une fois et conservés entre deux états poussés.
 */
'use strict';

(function () {
  const { esc, api: http } = window.Spy;
  const sound = name => window.Spy.sound && window.Spy.sound.play(name);
  const vibrate = p => window.Spy.vibrate && window.Spy.vibrate(p);

  const PHASES = { 1: 'Phase 1 · Alibi préparé', 2: 'Phase 2 · Nouvel alibi, ordres inversés', 3: 'Phase 3 · Duel à l’aveugle' };
  let timer = null;
  let lastKey = null;           // pour ne réinitialiser la saisie qu'au changement de question
  let questionShownAt = 0;
  let lastAlertKey = null;
  let otherNotifiedKey = null;
  let lobbyFilter = 'all';

  function shell(container, key, html, setup) {
    if (container.dataset.shell !== key) {
      container.dataset.shell = key;
      container.innerHTML = html;
      if (setup) setup(container);
    }
    return sel => container.querySelector(sel);
  }

  const duoOf = (v, id) => v.duos.find(d => d.id === id);
  const duoLabel = (v, id, api) => { const d = duoOf(v, id); return d ? 'Duo ' + d.id + ' · ' + api.name(d.p1) + ' & ' + api.name(d.p2) : ''; };
  const total = arr => (arr || []).reduce((a, b) => a + b, 0);

  function countdown(el, endsAt) {
    clearInterval(timer);
    const tick = () => {
      const left = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
      el.textContent = Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0');
      el.classList.toggle('is-urgent', left <= 15);
      if (left <= 0) clearInterval(timer);
    };
    tick();
    timer = setInterval(tick, 500);
  }

  // ── Salon ─────────────────────────────────────────────────────────
  function renderLobby(container, s, api) {
    const v = s.view || {};
    if (!v.host) {
      const $ = shell(container, 'lobby-player', '<div class="dossier"><h2>Briefing</h2><p class="muted brief"></p></div>');
      $('.brief').textContent = 'Au lancement, l’app forme les duos au hasard. Chaque phase : ' + v.readingSec + ' s pour lire votre alibi, '
        + 'puis ' + v.questionsPerPhase + ' questions par duo. Restez ensemble avec votre binôme pendant la lecture.';
      return;
    }
    const need = Math.floor(s.playerCount / 2) * 2;
    const $ = shell(container, 'lobby-host', `
      <div class="dossier"><div class="dossier__head"><span class="classified classified--red">Alibis de la partie</span>
        <a class="linkbtn" href="/alibis">Atelier</a></div>
        <p class="muted need"></p>
        <div class="row ai-row"><input class="input" maxlength="60" placeholder="Thème pour l’IA (facultatif)" aria-label="Thème">
          <button class="btn gen-full" type="button">Générer un alibi</button><button class="btn gen-blind" type="button">Générer un pitch</button></div>
        <div class="chips pick-filters" role="group" aria-label="Filtrer les alibis">
          <button class="chip" type="button" data-filter="all" aria-pressed="true">Tous</button>
          <button class="chip" type="button" data-filter="full" aria-pressed="false">Alibis</button>
          <button class="chip" type="button" data-filter="blind" aria-pressed="false">Pitchs</button>
          <button class="chip" type="button" data-filter="new" aria-pressed="false">Nouveaux</button>
        </div>
        <ul class="pick-list alibi-pick"></ul>
        <div class="row"><button class="btn btn--primary save-pick" type="button">Enregistrer mon choix</button><span class="muted mono pick-count"></span></div></div>`,
    c => {
      const updateCount = () => {
        const checked = c.querySelectorAll('.alibi-pick input:checked').length;
        c.querySelector('.pick-count').textContent = checked + ' / ' + need + ' sélectionné(s)';
      };
      c.querySelector('.alibi-pick').addEventListener('change', updateCount);
      c.querySelector('.pick-filters').addEventListener('click', e => {
        const b = e.target.closest('[data-filter]');
        if (!b) return;
        lobbyFilter = b.dataset.filter;
        c.querySelectorAll('.pick-filters [data-filter]').forEach(x => x.setAttribute('aria-pressed', x === b ? 'true' : 'false'));
        c.querySelectorAll('.alibi-pick li').forEach(li => {
          const k = li.dataset.kind;
          const isNew = li.dataset.played === '0';
          li.hidden = !(lobbyFilter === 'all' || (lobbyFilter === 'new' ? isNew : k === lobbyFilter));
        });
      });
      c.querySelector('.save-pick').addEventListener('click', async e => {
        const ids = [...c.querySelectorAll('.alibi-pick input:checked')].map(i => Number(i.value));
        if (await api.action('pickAlibis', { ids }, e.currentTarget)) window.Spy.toast('Choix enregistré.', 'ok');
      });
      for (const [sel, kind] of [['.gen-full', 'full'], ['.gen-blind', 'blind']]) {
        c.querySelector(sel).addEventListener('click', async e => {
          const btn = e.currentTarget;
          btn.disabled = true;
          btn.textContent = 'Spy écrit…';
          const r = await http('POST', '/api/alibis/generate', { kind, theme: c.querySelector('.ai-row input').value });
          btn.disabled = false;
          btn.textContent = kind === 'full' ? 'Générer un alibi' : 'Générer un pitch';
          if (!r.ok) return window.Spy.toast(r.data.error || 'Génération impossible.', 'error');
          sound('success');
          window.Spy.toast('Nouveau : « ' + r.data.title + ' » (' + r.data.theme + ').', 'ok');
          const picked = [...c.querySelectorAll('.alibi-pick input:checked')].map(i => Number(i.value)).concat(r.data.id);
          await api.action('pickAlibis', { ids: picked });
        });
      }
    });
    $('.ai-row').hidden = !v.aiAlibis;
    $('.need').textContent = 'Il faut ' + need + ' alibis complets (un par duo et par phase)' + (v.phase3 ? ' et des pitchs pour le duel à l’aveugle' : '')
      + '. Coche ceux que tu veux : l’app complète avec des alibis jamais joués. Tu ne vois que le titre et le thème, pour ne rien te gâcher.';
    const picked = new Set(v.picked);
    const list = $('.alibi-pick');
    const checked = new Set([...list.querySelectorAll('input:checked')].map(i => Number(i.value)));
    const keep = list.children.length ? checked : picked;
    list.innerHTML = v.library.map(a => '<li data-kind="' + a.kind + '" data-played="' + (a.played ? '1' : '0') + '"'
      + (lobbyFilter === 'all' || (lobbyFilter === 'new' ? !a.played : a.kind === lobbyFilter) ? '' : ' hidden') + '>'
      + '<label class="switch"><span><strong>' + esc(a.title) + '</strong> <small class="muted">' + esc(a.theme) + '</small>'
      + ' <span class="badge' + (a.kind === 'blind' ? '' : ' badge--danger') + '">' + (a.kind === 'blind' ? 'Pitch' : 'Alibi') + '</span>'
      + ' <span class="badge' + (a.played ? '' : ' badge--ok') + '">' + (a.played ? 'Déjà joué' : 'Nouveau') + '</span>'
      + (a.votes ? ' <span class="badge">♥ ' + a.votes + '</span>' : '')
      + (a.mine ? ' <span class="badge">À moi</span>' : '') + '</span>'
      + '<input type="checkbox" value="' + a.id + '"' + (keep.has(a.id) || picked.has(a.id) ? ' checked' : '') + '></label></li>').join('');
    $('.pick-count').textContent = list.querySelectorAll('input:checked').length + ' / ' + need + ' sélectionné(s)';
  }

  // ── Partie ────────────────────────────────────────────────────────
  function render(container, s, api) {
    const v = s.view;
    if (!v) return;
    window.Spy.lastAlibi = s;
    const $ = shell(container, 'alibi', `
      <section class="dossier"><div class="dossier__head"><span class="classified classified--red phase-title"></span><span class="badge my-duo"></span></div>
        <div class="step"></div></section>
      <section class="dossier console-zone" hidden></section>
      <section class="dossier"><h2>Confrontations de la phase</h2><ol class="matches"></ol></section>
      <section class="dossier"><h2>Scores</h2><table class="table scoreboard"><thead><tr><th>Duo</th><th>P1</th><th>P2</th><th>P3</th><th>Total</th></tr></thead><tbody></tbody></table></section>`,
    c => {
      c.addEventListener('click', async e => {
        const b = e.target.closest('[data-act]');
        if (!b) return;
        const act = b.dataset.act;
        if (act === 'advance' || act === 'begin') { if (await api.action(act, {}, b)) sound('click'); }
        else if (act === 'verdict') { if (await api.action('verdict', { value: b.dataset.value }, b)) sound(b.dataset.value === 'coherent' ? 'success' : 'denied'); }
      });
    });

    const my = v.myDuo ? duoOf(v, v.myDuo) : null;
    $('.phase-title').textContent = PHASES[v.phase] || '';
    $('.my-duo').textContent = my ? 'Ton duo : ' + my.id + ' · avec ' + api.name(my.p1 === s.me.id ? my.p2 : my.p1) : '';

    // Étape en cours.
    const step = $('.step');
    clearInterval(timer);
    if (v.step === 'briefing') {
      step.innerHTML = '<p>' + (v.phase === 3
        ? 'Duel à l’aveugle : au plus un pitch de deux lignes, puis des questions 100 % improvisation, posées en alternance aux deux duos.'
        : 'Chaque duo va recevoir son alibi : lisez-le ensemble, il disparaîtra des écrans à la fin du chrono.') + '</p>'
        + (v.isHost ? '<button class="btn btn--primary" type="button" data-act="advance">' + (v.phase === 3 ? 'Lancer le duel' : 'Lancer la lecture') + '</button>'
          : '<p class="muted">L’hôte lance la lecture quand tout le monde est prêt.</p>');
    } else if (v.step === 'reading') {
      step.innerHTML = '<p class="classified">Lecture · <span class="countdown mono"></span></p>'
        + (v.reading ? '<h3>' + esc(v.reading.title) + ' <small class="muted">' + esc(v.reading.theme) + '</small></h3><p class="alibi-story"></p>'
          : '<p class="muted">Lecture en cours pour les duos.</p>')
        + (v.isHost ? '<button class="btn" type="button" data-act="advance">Terminer la lecture</button>' : '');
      if (v.reading) step.querySelector('.alibi-story').textContent = v.reading.story;
      countdown(step.querySelector('.countdown'), v.readingEndsAt);
    } else if (v.step === 'slot') {
      step.innerHTML = slotInfo(v, s, api);
    }

    // Console de l'investigateur.
    const zone = $('.console-zone');
    zone.hidden = !v.console;
    if (v.console) renderConsole(zone, v, s, api);
    else { zone.dataset.shell = ''; zone.innerHTML = ''; lastKey = null; }

    // Confrontations de la phase.
    $('.matches').innerHTML = v.matches.map((m, i) => '<li class="match' + (i === v.slot && v.step === 'slot' ? ' is-current' : '') + (m.status === 'done' ? ' is-done' : '') + '">'
      + '<strong>' + esc(duoLabel(v, m.first, api)) + '</strong>' + (m.second ? ' <span class="muted">(1er)</span> contre <strong>' + esc(duoLabel(v, m.second, api)) + '</strong> <span class="muted">(2e)</span>' : ' <span class="muted">passe seul</span>')
      + '<br><small class="muted">Investigateurs : ' + esc(m.inv1 ? api.name(m.inv1) : 'l’hôte') + ' (salle 1) · ' + esc(m.inv2 ? api.name(m.inv2) : 'l’hôte') + ' (salle 2) · ' + m.done + '/' + m.total + '</small></li>').join('');

    $('.scoreboard tbody').innerHTML = v.duos.slice().sort((a, b) => total(v.scores[b.id]) - total(v.scores[a.id]))
      .map(d => '<tr' + (d.id === v.myDuo ? ' class="is-me"' : '') + '><td>' + esc(duoLabel(v, d.id, api)) + '</td>' + v.scores[d.id].map(x => '<td class="mono">' + x + '</td>').join('')
        + '<td class="mono"><strong>' + total(v.scores[d.id]) + '</strong></td></tr>').join('');
  }

  /** Qui va où : les deux salles de la confrontation en cours. */
  function slotInfo(v, s, api) {
    const m = v.matches[v.slot];
    if (!m) return '';
    const a = duoOf(v, m.first), b = m.second ? duoOf(v, m.second) : null;
    const room = n => '<div class="room"><p class="classified">Salle ' + n + '</p><ul>'
      + '<li>' + esc(api.name(n === 1 ? a.p1 : a.p2)) + ' <small class="muted">Duo ' + a.id + '</small></li>'
      + (b ? '<li>' + esc(api.name(n === 1 ? b.p1 : b.p2)) + ' <small class="muted">Duo ' + b.id + '</small></li>' : '')
      + '<li class="room__inv">Investigateur : ' + esc((n === 1 ? m.inv1 : m.inv2) ? api.name(n === 1 ? m.inv1 : m.inv2) : 'l’hôte') + '</li></ul></div>';
    let me = '';
    if (v.suspect) {
      const key = v.slot + ':' + v.phase + ':' + v.suspect.status;
      if (v.suspect.status === 'ready' && lastAlertKey !== key) { sound('alert'); vibrate([150, 60, 150]); }
      lastAlertKey = key;
      me = '<div class="suspect' + (v.suspect.onTurn && v.suspect.status === 'questioning' ? ' is-turn' : '') + '"><p class="classified">Toi</p><p>'
        + (v.suspect.status === 'ready' ? 'Rejoins la <strong>salle ' + v.suspect.room + '</strong> : ton duo passe en ' + (v.suspect.order === 1 ? '1er' : '2e') + '.'
          : v.suspect.onTurn ? 'C’est à ton duo de répondre. Question ' + v.suspect.position + '/' + v.suspect.total + '.'
            : 'Écoute… mais garde ton alibi en tête. Question ' + v.suspect.position + '/' + v.suspect.total + '.') + '</p></div>';
    }
    return '<p>Confrontation ' + (v.slot + 1) + '/' + v.matches.length + (m.status === 'ready' ? ' · tout le monde en place' : ' · interrogatoire en cours') + '</p>'
      + '<div class="rooms">' + room(1) + room(2) + '</div>' + me
      + (m.status === 'ready' && (v.console || v.isHost) ? '<button class="btn btn--primary" type="button" data-act="begin">Ouvrir l’interrogatoire</button>' : '');
  }

  function renderConsole(zone, v, s, api) {
    const c = v.console;
    const $ = shell(zone, 'console', `
      <div class="dossier__head"><span class="classified classified--red">Console · Investigateur salle <span class="c-room"></span></span><span class="badge c-progress"></span></div>
      <div class="c-current"></div>
      <form class="form c-free" hidden><div class="field"><label for="c-free-q">Ta question (improvisation)</label>
        <input class="input" id="c-free-q" maxlength="200" required></div><button class="btn" type="submit">Poser cette question</button></form>
      <form class="form c-answer"><div class="field"><label for="c-ans">Réponse entendue dans ta salle</label>
        <textarea class="input" id="c-ans" maxlength="300" rows="2" required></textarea></div>
        <button class="btn" type="submit">Enregistrer la réponse</button></form>
      <div class="c-compare"></div>
      <div class="row c-verdict"><button class="btn" type="button" data-act="verdict" data-value="contradiction">Contradiction · 0</button>
        <button class="btn btn--primary" type="button" data-act="verdict" data-value="coherent">Cohérent · +1</button></div>
      <details class="c-history"><summary>Questions précédentes</summary><ol class="timeline c-past"></ol></details>
      <div class="chat"><p class="classified">Canal des investigateurs</p><ul class="chat__log"></ul>
        <form class="chat__form"><input class="input" maxlength="300" placeholder="Message à l’autre salle" aria-label="Message"><button class="btn" type="submit">Envoyer</button></form></div>`,
    root => {
      root.querySelector('.c-answer').addEventListener('submit', async e => {
        e.preventDefault();
        if (await api.action('answer', { text: e.target.querySelector('textarea').value }, e.submitter)) sound('click');
      });
      root.querySelector('.c-free').addEventListener('submit', async e => {
        e.preventDefault();
        await api.action('question', { text: e.target.querySelector('input').value }, e.submitter);
      });
      root.querySelector('.chat__form').addEventListener('submit', async e => {
        e.preventDefault();
        const input = e.target.querySelector('input');
        if (input.value.trim() && await api.action('chat', { text: input.value }, e.submitter)) input.value = '';
      });
    });

    $('.c-room').textContent = c.room;
    const total = v.matches[v.slot] ? v.matches[v.slot].total : 0;
    $('.c-progress').textContent = c.status === 'questioning' ? 'Question ' + Math.min(c.cursor + 1, total) + '/' + total : 'En attente';
    const q = c.questions[c.cursor];
    const show = !!q && c.status === 'questioning';
    for (const sel of ['.c-answer', '.c-compare', '.c-verdict']) $(sel).hidden = !show;
    $('.c-free').hidden = !(show && q.free && !q.text);
    if (show && q.free && !q.text) $('.c-answer').hidden = true;

    const key = v.phase + ':' + v.slot + ':' + c.cursor;
    if (key !== lastKey) {
      lastKey = key;
      questionShownAt = Date.now();
      $('#c-ans').value = '';
      $('#c-free-q').value = '';
    }
    if (show) {
      const d = duoOf(v, q.duo);
      const suspect = c.room === 1 ? d.p1 : d.p2;
      $('.c-current').innerHTML = '<p class="muted">À poser à <strong>' + esc(api.name(suspect)) + '</strong> (Duo ' + d.id + ')'
        + (v.answerSec ? ' · <span class="mono q-timer"></span>' : '') + '</p>'
        + (q.text ? '<p class="question">' + esc(q.text) + '</p>' : '')
        + (q.kind === 'prepared' ? '<p class="expected"><span class="badge badge--ok">Préparée</span> Réponse attendue : ' + esc(q.expected) + '</p>'
          : '<p class="expected"><span class="badge">Imprévue</span> Pas de réponse dans le texte : compare les deux salles.</p>');
      if (v.answerSec) {
        const el = $('.q-timer');
        countdown(el, questionShownAt + v.answerSec * 1000);
      }
      if (q.mine && !$('#c-ans').value) $('#c-ans').value = q.mine;
      if (q.otherAnswered && !q.mine && otherNotifiedKey !== key) {
        otherNotifiedKey = key;
        sound('notify');
      }
      $('.c-compare').innerHTML = '<div class="compare"><div><p class="classified">Salle ' + c.room + ' (toi)</p><p>' + (q.mine ? esc(q.mine) : '<span class="muted">—</span>') + '</p></div>'
        + '<div' + (q.otherAnswered && !q.mine ? ' class="is-ready"' : '') + '><p class="classified">Salle ' + (c.room === 1 ? 2 : 1) + '</p><p>'
        + (q.other ? esc(q.other) : q.otherAnswered ? '<span class="muted">Reçue, visible après ta saisie</span>' : '<span class="muted">En attente…</span>') + '</p></div></div>';
      $('.c-verdict').querySelectorAll('button').forEach(b => { b.disabled = !(q.mine && q.other); });
    } else {
      $('.c-current').innerHTML = '<p class="muted">Les questions apparaîtront ici quand l’interrogatoire sera ouvert.</p>';
    }

    const past = c.questions.slice(0, c.cursor);
    $('.c-history').hidden = !past.length;
    $('.c-past').innerHTML = past.map(p => '<li><span class="badge' + (p.verdict === 'coherent' ? ' badge--ok' : ' badge--danger') + '">'
      + (p.verdict === 'coherent' ? '+1' : '0') + '</span> Duo ' + p.duo + ' · ' + esc(p.text) + '<br><small class="muted">' + esc(p.mine || '') + ' / ' + esc(p.other || '') + '</small></li>').join('');

    const log = $('.chat__log');
    const atBottom = log.scrollTop + log.clientHeight >= log.scrollHeight - 8;
    log.innerHTML = c.chat.map(m => '<li class="' + (m.by === s.me.id ? 'is-me' : '') + '"><strong>' + esc(api.name(m.by)) + '</strong> ' + esc(m.text) + '</li>').join('');
    if (atBottom) log.scrollTop = log.scrollHeight;
  }

  // ── Fin ───────────────────────────────────────────────────────────
  function renderEnded(container, s, api) {
    const v = s.view;
    if (!v || !v.recap) { container.innerHTML = ''; return; }
    const rows = v.recap.duos.slice().sort((a, b) => total(b.scores) - total(a.scores));
    container.innerHTML = '<div class="recap"><p class="classified">Classement des duos</p><table class="table"><thead><tr><th>Duo</th><th>P1</th><th>P2</th><th>P3</th><th>Total</th></tr></thead><tbody>'
      + rows.map(d => '<tr><td>' + esc(duoLabel(v, d.id, api)) + '</td>' + d.scores.map(x => '<td class="mono">' + x + '</td>').join('')
        + '<td class="mono"><strong>' + total(d.scores) + '</strong></td></tr>').join('') + '</tbody></table>'
      + '<p class="classified">Alibis joués</p><ul class="timeline end-alibis">' + rows.map(d => '<li>Duo ' + d.id + ' : '
        + d.alibis.map((a, i) => a ? 'P' + (i + 1) + ' « ' + esc(a.title) + ' »'
          + (a.isPublic ? ' <button class="chip" type="button" data-vote-alibi="' + a.id + '" aria-pressed="false">♥</button>' : '') : '').filter(Boolean).join(' · ') + '</li>').join('') + '</ul></div>';
    container.querySelector('.end-alibis').addEventListener('click', async e => {
      const b = e.target.closest('[data-vote-alibi]');
      if (!b) return;
      const r = await http('POST', '/api/alibis/' + Number(b.dataset.voteAlibi) + '/vote', {});
      if (r.ok) {
        b.setAttribute('aria-pressed', r.data.voted ? 'true' : 'false');
        b.textContent = '♥ ' + r.data.votes;
      }
    });
  }

  window.Spy.games = window.Spy.games || {};
  window.Spy.games.alibi = { render, renderLobby, renderEnded, scoreLabel: n => n + ' pts' };
})();
