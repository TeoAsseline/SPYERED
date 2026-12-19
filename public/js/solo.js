/**
 * public/js/solo.js — Dossier Croisé en solo (/solo) : choix de l'enquête, enquête, duel, fin.
 *
 * Le serveur fait foi (game/solo/engine.js) : la page affiche sa vue et lui envoie les actions.
 * Les chronos tournent ici en tenant compte du décalage d'horloge (view.now) ; quand l'un expire,
 * la page redemande la vue (le serveur applique alors le délai).
 */
'use strict';

(function () {
  const { $, esc, api, showAlert, toast, busy, params } = window.Spy;
  const sound = name => window.Spy.sound && window.Spy.sound.play(name);
  const vibrate = p => window.Spy.vibrate && window.Spy.vibrate(p);

  const RESULTS = {
    caught: ['Suspect confondu', 'Le mot piège est tombé : le réseau est démantelé.'],
    exposed: ['Démasqué', 'Ta couverture n’a pas tenu : le réseau t’a repéré.'],
    escaped: ['Suspect envolé', 'Le suspect a flairé le piège et s’est évaporé.'],
    timeout: ['Réseau en fuite', 'Le compte à rebours est tombé à zéro.'],
    abandoned: ['Enquête abandonnée', 'Le dossier retourne aux archives.'],
  };
  let view = null;
  let offset = 0;                // horloge serveur - horloge locale
  let refreshing = false;
  let lastStep = null;
  let difficulty = 'agent';
  let urgentPlayed = false;
  const DIFF_LABELS = { recrue: 'Recrue', agent: 'Agent', maitre: 'Maître' };

  const serverNow = () => Date.now() + offset;
  const fmt = ms => { const s = Math.max(0, Math.ceil(ms / 1000)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };

  function confirmDialog(title, text, ok) {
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

  function show(id) { for (const s of ['#pick', '#play', '#end']) $(s).hidden = s !== id; $('#loading').hidden = true; }

  // ── Choix de l'enquête ──────────────────────────────────────────
  async function loadHome() {
    const r = await api('GET', '/api/solo');
    if (!r.ok) { $('#loading').hidden = true; return showAlert($('#msg'), r.data.error || 'Chargement impossible.'); }
    if (r.data.current) return setView(r.data.current);
    const R = r.data.rules;
    if (!R.enabled) { $('#loading').hidden = true; return showAlert($('#msg'), 'Le mode solo est fermé pour le moment.'); }
    show('#pick');
    $('#rules-line').textContent = 'Trouve le suspect qui correspond aux 5 critères du dossier, puis fais-lui lâcher le mot piège en duel. '
      + R.timerMin + ' min avant la fuite du réseau, ' + R.actions + ' actions, ' + R.maxErrors + ' erreurs au plus, '
      + R.duelReplies + ' répliques de ' + R.replySec + ' s.';
    $('#ai-row').hidden = !R.verified;
    const st = r.data.streak || 0;
    $('#streak-badge').hidden = st < 1;
    if (st >= 1) $('#streak-badge').textContent = 'Série : ' + st + ' jour' + (st > 1 ? 's' : '');
    const challengedId = Number(params.get('case')) || 0;
    $('#cases').innerHTML = r.data.cases.map(c => '<li' + (c.id === challengedId ? ' class="is-challenged"' : '') + '><div><strong>' + esc(c.title) + '</strong> <small class="muted">' + esc(c.theme) + '</small><br>'
      + (c.id === challengedId ? '<span class="badge badge--danger">Défi d’un ami</span> ' : '')
      + (c.daily ? '<span class="badge badge--new">Mission du jour · +150</span> ' : '')
      + '<span class="badge">' + (c.source === 'system' ? 'Agence' : 'Spy') + '</span> '
      + '<span class="badge' + (c.played ? '' : ' badge--ok') + '">' + (c.played ? 'Déjà jouée' : 'Nouvelle') + '</span>'
      + (c.best ? ' <small class="muted mono">record ' + c.best + ' pts' + (c.bestDiff && DIFF_LABELS[c.bestDiff] ? ' (' + DIFF_LABELS[c.bestDiff] + ')' : '') + '</small>' : '') + '</div>'
      + '<button class="btn btn--primary" type="button" data-case="' + c.id + '">Ouvrir</button></li>').join('')
      || '<li class="empty">Aucune enquête disponible.</li>';
    const dt = r.data.dailyTop;
    const topBox = $('#daily-top-box');
    if (dt && dt.caseId) {
      topBox.hidden = false;
      $('#daily-top').innerHTML = dt.top.length
        ? dt.top.map((x, i) => '<li><span class="players__name">' + (i + 1) + '. ' + esc(x.name) + '</span><span class="mono">' + x.score + ' pts</span></li>').join('')
        : '<li class="empty">Personne n’a encore bouclé la Mission du jour. Sois le premier !</li>';
    } else {
      topBox.hidden = true;
    }
  }

  $('#diff-pick').addEventListener('click', e => {
    const b = e.target.closest('[data-diff]');
    if (!b) return;
    difficulty = b.dataset.diff;
    $('#diff-pick').querySelectorAll('[data-diff]').forEach(x => x.setAttribute('aria-pressed', x === b ? 'true' : 'false'));
  });

  $('#cases').addEventListener('click', async e => {
    const b = e.target.closest('[data-case]');
    if (!b) return;
    const r = await busy(b, () => api('POST', '/api/solo/runs', { caseId: Number(b.dataset.case), difficulty }));
    if (!r.ok) return showAlert($('#msg'), r.data.error || 'Impossible d’ouvrir l’enquête.');
    sound('reveal');
    setView(r.data.run);
  });

  $('#ai-btn').addEventListener('click', async e => {
    const btn = e.currentTarget;
    btn.textContent = 'Spy écrit…';
    const r = await busy(btn, () => api('POST', '/api/solo/generate', { theme: $('#ai-theme').value }));
    btn.textContent = 'Nouvelle enquête par Spy';
    if (!r.ok) return showAlert($('#msg'), r.data.error || 'Génération impossible.');
    sound('success');
    toast('Nouvelle enquête : « ' + r.data.title + ' ».', 'ok');
    loadHome();
  });

  // ── Partie ──────────────────────────────────────────────────────
  async function action(name, data, button) {
    const r = await busy(button || null, () => api('POST', '/api/solo/action', { action: name, data: data || {} }));
    if (!r.ok) { sound('denied'); showAlert($('#msg'), r.data.error || 'Action impossible.'); return null; }
    $('#msg').hidden = true;
    setView(r.data.run);
    return r.data.result;
  }

  function setView(v) {
    if (!view || view.id !== v.id) urgentPlayed = false;
    view = v;
    offset = v.now - Date.now();
    if (v.status !== 'running') return renderEnd(v);
    show('#play');
    renderPlay(v);
  }

  function traitCells(v, s, playing) {
    return v.traits.map(t => {
      const val = s.known[t.key];
      if (val === undefined) {
        return '<dt>' + esc(t.label) + '</dt><dd>' + (playing
          ? '<button class="btn-reveal" type="button" data-reveal="' + s.i + '" data-trait="' + t.key + '"' + (v.actions ? '' : ' disabled') + '>Révéler · 1</button>'
          : '<span class="unknown">???</span>') + '</dd>';
      }
      const match = val === v.wanted[t.key];
      return '<dt>' + esc(t.label) + '</dt><dd class="' + (match ? 'is-match' : 'is-miss') + '">' + esc(val) + '</dd>';
    }).join('');
  }

  function renderPlay(v) {
    $('#case-title').textContent = v.title;
    $('#case-theme').textContent = v.theme;
    $('#hud-cover').innerHTML = Array.from({ length: v.maxCover }, (_, i) => '<span class="pip' + (i < v.cover ? ' is-on' : '') + '"></span>').join('');
    $('#hud-cover').setAttribute('aria-label', v.cover + ' sur ' + v.maxCover);
    $('#hud-actions').textContent = v.actions;
    $('#wanted').innerHTML = v.traits.map(t => {
      const count = v.suspects.filter(s => !s.accused && s.known[t.key] === v.wanted[t.key]).length;
      return '<dt>' + esc(t.label) + '</dt><dd>' + esc(v.wanted[t.key])
        + (count ? ' <small class="muted mono">(' + count + ')</small>' : '') + '</dd>';
    }).join('');

    const investigating = v.phase === 'investigate';
    $('#investigate').hidden = !investigating;
    $('#challenge-btns').hidden = !v.challengesLeft || !!v.challenge;
    $('#challenge-btns').classList.toggle('is-needed', v.actions === 0 && v.challengesLeft > 0 && !v.challenge);
    $('#suspects').innerHTML = v.suspects.map(s => {
      let matches = 0, misses = 0;
      for (const t of v.traits) {
        const val = s.known[t.key];
        if (val === undefined) continue;
        if (val === v.wanted[t.key]) matches++; else misses++;
      }
      const ruledOut = !s.accused && misses > 0;
      const candidate = !s.accused && misses === 0 && matches >= 2;
      const cls = 'suspect-card' + (s.accused ? ' is-accused' : '') + (ruledOut ? ' is-ruled-out' : '') + (candidate ? ' is-candidate' : '');
      const statusBadge = s.accused ? '<span class="badge badge--danger">Innocent</span>'
        : (ruledOut ? '<span class="badge">Écarté</span>'
        : (matches ? '<span class="badge badge--ok">' + matches + '/' + v.traits.length + '</span>' : ''));
      return '<article class="' + cls + '">'
        + '<div class="suspect-card__head"><p class="suspect-card__name">' + esc(s.code_name) + '</p>' + statusBadge + '</div>'
        + '<dl class="traits">' + traitCells(v, s, investigating && !s.accused) + '</dl>'
        + (s.accused ? '' : '<button class="btn btn--accuse" type="button" data-accuse="' + s.i + '">Accuser</button>') + '</article>';
    }).join('');

    renderChallenge(v);
    renderDuel(v);
    $('#log').innerHTML = v.log.map(l => '<li><time>' + new Date(l.at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
      + '</time>' + esc(l.text) + '</li>').join('') || '<li class="empty">L’enquête commence.</li>';
    tick();
  }

  function renderChallenge(v) {
    const zone = $('#challenge');
    const c = v.challenge;
    zone.hidden = !c;
    if (!c) { zone.innerHTML = ''; zone.dataset.key = ''; return; }
    const key = JSON.stringify(c.game) + c.done;
    if (zone.dataset.key === key) return;
    zone.dataset.key = key;
    const g = c.game;
    let body;
    if (c.kind === 'tictactoe') {
      body = '<p class="muted">Tu joues les X. ' + (g.lastDraw ? 'Match nul : nouvelle manche !' : 'Bats Spy pour gagner ' + c.reward + ' actions.') + '</p><div class="ttt">'
        + g.board.map((m, i) => '<button class="ttt__cell' + (m ? ' is-' + m.toLowerCase() : '') + '" type="button" data-cell="' + i + '"'
          + (m || g.over ? ' disabled' : '') + ' aria-label="Case ' + (i + 1) + '">' + (m === 'X' ? '✕' : m === 'O' ? '◯' : '') + '</button>').join('') + '</div>';
    } else {
      body = '<p class="muted">' + g.length + ' chiffres, ' + (g.attempts - g.tries.length) + ' essai(s). ● bien placé, ○ mal placé.</p>'
        + '<ol class="decrypt-tries">' + g.tries.map(t => '<li><span class="mono">' + esc(t.guess) + '</span> ' + '●'.repeat(t.good) + '○'.repeat(t.misplaced) + '</li>').join('') + '</ol>'
        + (g.over ? '' : '<form class="row decrypt-form"><input class="input mono" inputmode="numeric" maxlength="' + g.length + '" pattern="\\d{' + g.length + '}" required aria-label="Code">'
          + '<button class="btn btn--primary" type="submit">Tester</button></form>');
    }
    const outcome = g.over ? '<p><strong>' + (g.over === 'won' ? 'Réussi : +' + c.reward + ' actions.' : 'Raté.' + (g.code ? ' Le code était ' + esc(g.code) + '.' : '')) + '</strong></p>'
      + '<button class="btn" type="button" data-dismiss>Retour à l’enquête</button>' : '';
    zone.innerHTML = '<div class="dossier__head"><span class="classified classified--red">Mini-défi · ' + (c.kind === 'tictactoe' ? 'Morpion contre Spy' : 'Décryptage')
      + '</span>' + (g.over ? '' : '<span class="badge mono" data-until="' + c.deadline + '"></span>') + '</div>' + body + outcome;
  }

  function renderDuel(v) {
    const zone = $('#duel');
    const d = v.duel;
    zone.hidden = !d;
    if (!d) { lastStep = null; return; }
    if (lastStep !== d.step) { sound('alert'); vibrate([120, 60, 120]); lastStep = d.step; }
    zone.innerHTML = '<div class="dossier__head"><span class="classified classified--red">Duel · réplique ' + d.step + '/' + d.total + '</span>'
      + '<span class="badge mono" data-until="' + d.deadline + '"></span></div>'
      + '<blockquote class="duel__prompt">' + esc(d.prompt) + '</blockquote>'
      + '<div class="duel__replies">' + d.replies.map(r => '<button class="btn" type="button" data-reply="' + r.k + '">' + esc(r.text) + '</button>').join('') + '</div>'
      + '<p class="form__hint">' + d.good + ' bonne(s) réplique(s). Il en faut une majorité pour qu’il lâche le mot piège.</p>';
  }

  /** Chronos : global, mini-défi, réplique. À l'expiration, le serveur tranche. */
  function tick() {
    if (!view || view.status !== 'running') return;
    const now = serverNow();
    const left = view.endsAt - now;
    $('#hud-timer').textContent = fmt(left);
    $('#hud-timer').classList.toggle('is-urgent', left < 60_000);
    if (left > 0 && left <= 60_000 && !urgentPlayed) { urgentPlayed = true; sound('alert'); }
    document.querySelectorAll('#play [data-until]').forEach(el => {
      const ms = Number(el.dataset.until) - now;
      el.textContent = fmt(ms);
      el.classList.toggle('is-urgent', ms < 10_000);
    });
    const expired = left <= 0 || (view.duel && view.duel.deadline <= now) || (view.challenge && !view.challenge.game.over && view.challenge.deadline <= now);
    if (expired && !refreshing) {
      refreshing = true;
      api('GET', '/api/solo').then(r => {
        refreshing = false;
        if (!r.ok) return;
        if (r.data.current) setView(r.data.current);
        else if (view) api('GET', '/api/solo/runs/' + view.id).then(x => { if (x.ok) setView(x.data.run); });
      });
    }
  }
  setInterval(tick, 500);

  $('#play').addEventListener('click', async e => {
    const t = e.target;
    const rev = t.closest('[data-reveal]');
    if (rev) { if (await action('reveal', { suspect: Number(rev.dataset.reveal), trait: rev.dataset.trait }, rev)) sound('click'); return; }
    const acc = t.closest('[data-accuse]');
    if (acc) {
      const name = view.suspects[Number(acc.dataset.accuse)].code_name;
      if (!await confirmDialog('Accuser ' + name + ' ?', 'Une accusation à tort coûte 1 point de couverture.', 'Accuser')) return;
      const r = await action('accuse', { suspect: Number(acc.dataset.accuse) }, acc);
      if (r && r.correct) { sound('reveal'); toast('C’est lui ! Le duel commence.', 'ok'); }
      else if (r) { sound('denied'); vibrate(200); }
      return;
    }
    const ch = t.closest('[data-challenge]');
    if (ch) { if (await action('challenge', { kind: ch.dataset.challenge }, ch)) sound('click'); return; }
    const cell = t.closest('[data-cell]');
    if (cell) { await action('move', { cell: Number(cell.dataset.cell) }, cell); return; }
    if (t.closest('[data-dismiss]')) { await action('dismiss', {}); return; }
    const rep = t.closest('[data-reply]');
    if (rep) {
      const r = await action('reply', { choice: Number(rep.dataset.reply) }, rep);
      if (r && 'good' in r) { sound(r.good ? 'success' : 'denied'); if (!r.good) vibrate(200); }
    }
  });
  $('#play').addEventListener('submit', async e => {
    e.preventDefault();
    if (!e.target.matches('.decrypt-form')) return;
    await action('move', { code: e.target.querySelector('input').value }, e.submitter);
  });
  $('#abandon-btn').addEventListener('click', async e => {
    if (!await confirmDialog('Abandonner l’enquête ?', 'Elle sera comptée comme abandonnée.', 'Abandonner')) return;
    await action('abandon', {}, e.currentTarget);
  });

  // ── Fin ─────────────────────────────────────────────────────────
  function renderEnd(v) {
    show('#end');
    const won = v.status === 'won';
    const [title, text] = RESULTS[v.result] || ['Enquête terminée', ''];
    $('#end-stamp').textContent = won ? 'Mission accomplie' : 'Échec';
    $('#end-stamp').className = 'stamp stamp--big' + (won ? ' stamp--green' : '');
    $('#end-title').textContent = title;
    $('#end-text').textContent = won && v.end.slip ? v.end.slip : text;
    $('#end-word').hidden = false;
    $('#end-word').textContent = 'Mot piège : « ' + v.end.trapWord + ' »';
    $('#end-score').textContent = won ? v.score + ' points · ' + v.cover + '/' + v.maxCover + ' de couverture · ' + v.actions + ' action(s) restante(s)' : '';
    $('#end-suspects').innerHTML = v.suspects.map(s => '<article class="suspect-card' + (s.i === v.end.culprit ? ' is-culprit' : '') + '">'
      + '<p class="suspect-card__name">' + esc(s.code_name) + (s.i === v.end.culprit ? ' <span class="badge badge--new">Coupable</span>' : '') + '</p>'
      + '<dl class="traits">' + traitCells(v, s, false) + '</dl></article>').join('');
    sound(won ? 'success' : 'denied');
  }
  $('#again-btn').addEventListener('click', () => { view = null; loadHome(); });
  $('#share-score-btn').addEventListener('click', async () => {
    if (!view) return;
    const diffLabel = { recrue: 'Recrue', agent: 'Agent', maitre: 'Maître' }[view.difficulty] || 'Agent';
    const url = location.origin + '/solo?case=' + view.caseId;
    const summary = view.status === 'won'
      ? 'SPYERED · « ' + view.title + ' » (' + diffLabel + ') — ' + view.score + ' pts · Couverture ' + view.cover + '/' + view.maxCover
      : 'SPYERED · « ' + view.title + ' » (' + diffLabel + ') — Enquête échouée';
    const text = summary + '\nDéfie mon score : ' + url;
    if (navigator.share) { try { await navigator.share({ title: 'SPYERED', text, url }); return; } catch (_) { /* annulé */ } }
    try { await navigator.clipboard.writeText(text); toast('Score copié pour le partage.', 'ok'); } catch (_) { toast(summary); }
  });

  $('#card-score-btn').addEventListener('click', () => {
    if (!view) return;
    const c = document.createElement('canvas');
    c.width = 720; c.height = 380;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#09090B'; ctx.fillRect(0, 0, c.width, c.height);
    ctx.fillStyle = '#141418'; ctx.fillRect(24, 24, c.width - 48, c.height - 48);
    ctx.fillStyle = '#E11D48'; ctx.fillRect(24, 24, c.width - 48, 5);
    ctx.font = '700 18px monospace'; ctx.fillStyle = '#E11D48';
    ctx.fillText('SPYERED · DOSSIER CROISÉ SOLO', 52, 74);
    ctx.font = '800 32px system-ui, sans-serif'; ctx.fillStyle = '#FAFAFA';
    ctx.fillText(view.title.slice(0, 34), 52, 130);
    const won = view.status === 'won';
    const diffLabel = { recrue: 'Recrue', agent: 'Agent', maitre: 'Maître' }[view.difficulty] || 'Agent';
    ctx.font = '600 20px monospace'; ctx.fillStyle = won ? '#10B981' : '#F43F5E';
    ctx.fillText(won ? 'MISSION ACCOMPLIE' : 'ÉCHEC DE MISSION', 52, 180);
    ctx.font = '700 44px monospace'; ctx.fillStyle = '#FAFAFA';
    ctx.fillText((won ? view.score + ' PTS' : '0 PTS'), 52, 245);
    ctx.font = '500 18px monospace'; ctx.fillStyle = '#A1A1AA';
    ctx.fillText('Difficulté : ' + diffLabel + ' · Couverture : ' + view.cover + '/' + view.maxCover, 52, 290);
    ctx.fillText(location.host + '/solo?case=' + view.caseId, 52, 328);
    const a = document.createElement('a');
    a.download = 'spyered-score.png';
    a.href = c.toDataURL('image/png');
    a.click();
    toast('Carte téléchargée.', 'ok');
  });
  $('#hide-ruled').addEventListener('change', e => $('#suspects').classList.toggle('hide-ruled', e.currentTarget.checked));

  loadHome();
})();
