/**
 * public/js/alibis.js — atelier d'alibis (/alibis) : mes alibis, créer, modifier, supprimer.
 * La génération par l'IA se fait depuis le salon d'une partie (l'alibi généré arrive ici).
 */
'use strict';

(function () {
  const { $, esc, api, showAlert, toast, busy } = window.Spy;
  let editing = null;       // id en cours d'édition, ou null pour un nouvel alibi
  let communityList = [];
  let communityTab = 'full';

  const SOURCE = { user: 'Écrit par toi', ai: 'Généré par Spy', system: 'Agence' };

  async function loadList() {
    const [r, pub] = await Promise.all([api('GET', '/api/alibis'), api('GET', '/api/alibis/public')]);
    if (!r.ok) return showAlert($('#msg'), r.data.error || 'Chargement impossible.');
    const list = r.data.alibis;
    $('#mine').innerHTML = list.length ? list.map(a => '<li><div><strong>' + esc(a.title) + '</strong> <small class="muted">' + esc(a.theme) + '</small><br>'
      + '<span class="badge' + (a.kind === 'blind' ? '' : ' badge--danger') + '">' + (a.kind === 'blind' ? 'Pitch' : 'Alibi') + '</span> '
      + '<span class="badge">' + (a.visibility === 'public' ? 'Public' : 'Privé') + '</span> '
      + '<small class="muted">' + a.questions + ' questions · ' + esc(SOURCE[a.source] || '') + '</small></div>'
      + '<button class="btn" type="button" data-edit="' + a.id + '">Modifier</button></li>').join('')
      : '<li class="empty">Aucun alibi pour l’instant.</li>';
    if (pub.ok) {
      communityList = pub.data.alibis || [];
      renderCommunity();
    }
  }

  function renderCommunity() {
    const fullCount = communityList.filter(a => a.kind !== 'blind').length;
    const blindCount = communityList.filter(a => a.kind === 'blind').length;
    $('#count-full').textContent = fullCount;
    $('#count-blind').textContent = blindCount;
    const filtered = communityList.filter(a => (communityTab === 'blind' ? a.kind === 'blind' : a.kind !== 'blind'));
    $('#community').innerHTML = filtered.length ? filtered.map(a => '<li><div><strong>' + esc(a.title) + '</strong> <small class="muted">' + esc(a.theme) + '</small><br>'
      + '<small class="muted">par ' + esc(a.author) + '</small></div>'
      + '<button class="chip" type="button" data-vote="' + a.id + '" aria-pressed="' + (a.voted ? 'true' : 'false') + '">♥ ' + a.votes + '</button></li>').join('')
      : '<li class="empty">' + (communityTab === 'blind' ? 'Aucun pitch public pour l’instant.' : 'Aucun alibi public pour l’instant.') + '</li>';
  }

  $('#community-tabs').addEventListener('click', e => {
    const b = e.target.closest('[data-ckind]');
    if (!b) return;
    communityTab = b.dataset.ckind;
    $('#community-tabs').querySelectorAll('[data-ckind]').forEach(t => t.setAttribute('aria-selected', t === b ? 'true' : 'false'));
    renderCommunity();
  });

  $('#community').addEventListener('click', async e => {
    const b = e.target.closest('[data-vote]');
    if (!b) return;
    const id = Number(b.dataset.vote);
    const r = await busy(b, () => api('POST', '/api/alibis/' + id + '/vote', {}));
    if (r.ok) {
      const item = communityList.find(a => a.id === id);
      if (item) { item.voted = r.data.voted; item.votes = r.data.votes; }
      b.setAttribute('aria-pressed', r.data.voted ? 'true' : 'false');
      b.textContent = '♥ ' + r.data.votes;
    }
  });

  function addQuestion(q = { kind: 'prepared', question: '', answer: '' }) {
    const li = document.createElement('li');
    li.className = 'q-row';
    li.innerHTML = '<div class="q-row__head"><select class="select q-kind" aria-label="Type de question">'
      + '<option value="prepared">Préparée</option><option value="improvised">Imprévue</option></select>'
      + '<button class="linkbtn linkbtn--danger" type="button">Retirer</button></div>'
      + '<input class="input q-text" maxlength="200" placeholder="Question" aria-label="Question">'
      + '<input class="input q-answer" maxlength="300" placeholder="Réponse attendue" aria-label="Réponse attendue">';
    li.querySelector('.q-kind').value = q.kind;
    li.querySelector('.q-text').value = q.question;
    li.querySelector('.q-answer').value = q.answer || '';
    li.querySelector('button').addEventListener('click', () => li.remove());
    li.querySelector('.q-kind').addEventListener('change', syncKinds);
    $('#q-rows').append(li);
    syncKinds();
  }

  /** Pitch : questions imprévues seulement ; réponse facultative pour une imprévue. */
  function syncKinds() {
    const blind = $('#f-kind').value === 'blind';
    $('#f-story-label').textContent = blind ? 'Pitch (deux lignes)' : 'Texte de l’alibi';
    $('#f-story').maxLength = blind ? 400 : 3000;
    $('#f-story').rows = blind ? 3 : 8;
    $('#f-story-hint').textContent = blind ? 'Juste le décor : les suspects improvisent tout le reste.' : 'Horaires, lieux, objets, personnes croisées : les détails précis font les bonnes questions.';
    for (const li of $('#q-rows').children) {
      const kind = li.querySelector('.q-kind');
      if (blind) kind.value = 'improvised';
      kind.disabled = blind;
      li.querySelector('.q-answer').placeholder = kind.value === 'prepared' ? 'Réponse attendue (dans le texte)' : 'Réponse suggérée (facultatif)';
    }
  }

  function openForm(a = null) {
    editing = a ? a.id : null;
    $('#form').reset();
    $('#form-msg').hidden = true;
    $('#form-title').textContent = a ? 'Modifier l’alibi' : 'Nouvel alibi';
    $('#delete-btn').hidden = !a;
    $('#q-rows').innerHTML = '';
    if (a) {
      $('#f-kind').value = a.kind;
      $('#f-title').value = a.title;
      $('#f-theme').value = a.theme;
      $('#f-story').value = a.story;
      $('#f-public').checked = a.visibility === 'public';
      a.questions.forEach(addQuestion);
    } else {
      for (let i = 0; i < 6; i++) addQuestion({ kind: 'prepared', question: '', answer: '' });
      for (let i = 0; i < 6; i++) addQuestion({ kind: 'improvised', question: '', answer: '' });
    }
    syncKinds();
    $('#list-view').hidden = true;
    $('#community-view').hidden = true;
    $('#edit-view').hidden = false;
    window.scrollTo(0, 0);
  }

  function closeForm() {
    $('#edit-view').hidden = true;
    $('#list-view').hidden = false;
    $('#community-view').hidden = false;
    loadList();
  }

  $('#new-btn').addEventListener('click', () => openForm());
  $('#q-add').addEventListener('click', () => addQuestion({ kind: $('#f-kind').value === 'blind' ? 'improvised' : 'prepared', question: '', answer: '' }));
  $('#f-kind').addEventListener('change', syncKinds);
  $('#cancel-btn').addEventListener('click', closeForm);

  $('#mine').addEventListener('click', async e => {
    const b = e.target.closest('[data-edit]');
    if (!b) return;
    const r = await busy(b, () => api('GET', '/api/alibis/' + Number(b.dataset.edit)));
    if (!r.ok) return showAlert($('#msg'), r.data.error || 'Alibi introuvable.');
    openForm(r.data.alibi);
  });

  $('#form').addEventListener('submit', async e => {
    e.preventDefault();
    const body = {
      kind: $('#f-kind').value, title: $('#f-title').value, theme: $('#f-theme').value, story: $('#f-story').value,
      visibility: $('#f-public').checked ? 'public' : 'private',
      // Les lignes laissées vides sont ignorées.
      questions: [...$('#q-rows').children].map(li => ({ kind: li.querySelector('.q-kind').value,
        question: li.querySelector('.q-text').value.trim(), answer: li.querySelector('.q-answer').value.trim() })).filter(q => q.question),
    };
    const r = await busy(e.submitter, () => editing ? api('PUT', '/api/alibis/' + editing, body) : api('POST', '/api/alibis', body));
    if (!r.ok) { window.Spy.sound.play('denied'); return showAlert($('#form-msg'), r.data.error || 'Enregistrement impossible.'); }
    window.Spy.sound.play('success');
    toast('Alibi enregistré.', 'ok');
    closeForm();
  });

  $('#delete-btn').addEventListener('click', async e => {
    if (!editing || !window.confirm('Supprimer cet alibi ? Action définitive.')) return;
    const r = await busy(e.currentTarget, () => api('DELETE', '/api/alibis/' + editing));
    if (!r.ok) return showAlert($('#form-msg'), r.data.error || 'Suppression impossible.');
    toast('Alibi supprimé.', 'ok');
    closeForm();
  });

  loadList();
})();
