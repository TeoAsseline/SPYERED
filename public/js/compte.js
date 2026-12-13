/**
 * public/js/compte.js — page /compte : dossier d'agent, préférences, historique, sécurité.
 */
'use strict';

(function () {
  const { $, $$, esc, api, showAlert, toast, busy, formData, params, formatDate } = window.Spy;
  const msg = $('#msg');
  let user = null;

  function render(u) {
    user = u;
    $('#ref').textContent = 'Réf. AG-' + String(u.id).padStart(4, '0');
    $('#d-name').textContent = u.displayName;
    $('#d-user').textContent = u.username;
    $('#d-email').textContent = u.email;
    $('#d-status').innerHTML = [
      u.isAdmin ? '<span class="badge badge--danger">Directeur</span>' : '<span class="badge">Agent</span>',
      u.emailVerified ? '<span class="badge badge--ok">Adresse confirmée</span>' : '<span class="badge badge--new">Adresse à confirmer</span>',
    ].join(' ');
    $('#unverified').hidden = u.emailVerified;
    $('#p-name').value = u.displayName;
    $('#p-sound').checked = u.sound;
    $('#p-vib').checked = u.vibration;
    window.Spy.sound.configure({ sound: u.sound, vibration: u.vibration });
    // Un compte sans mot de passe (lien e-mail seulement) n'a rien à confirmer.
    $$('.pw-field').forEach(el => { el.hidden = !u.hasPassword; });
    $('#current-wrap').hidden = !u.hasPassword;
    $('#need-password').hidden = u.hasPassword;
    $('#password button').textContent = u.hasPassword ? 'Changer le mot de passe' : 'Choisir un mot de passe';
    $('#em-code-wrap').hidden = !u.totp;
  }

  // ── Double authentification ──────────────────────────────────────
  async function loadTwofa() {
    const r = await api('GET', '/api/auth/2fa');
    if (!r.ok) return;
    const s = r.data;
    const badge = $('#twofa-badge');
    badge.textContent = s.enabled ? 'Active' : 'Inactive';
    badge.className = 'badge ' + (s.enabled ? 'badge--ok' : 'badge--danger');
    $('#admin-2fa').hidden = !(s.required && !s.enabled);
    $('#twofa-text').textContent = !s.available
      ? 'La double authentification n’est pas encore configurée sur ce serveur.'
      : s.enabled
        ? 'Un code de ton téléphone est demandé à chaque connexion. Codes de secours restants : ' + s.backupLeft + '.'
        : 'Ajoute un code de ton téléphone à chaque connexion : même avec ton mot de passe, personne ne pourra entrer.';
    $('#twofa-setup').hidden = s.enabled || !s.available;
    $('#twofa-manage').hidden = !s.enabled;
    $('#disable-2fa').hidden = s.required;
    $('#twofa-enable').hidden = true;
  }

  function showCodes(codes) {
    $('#codes').innerHTML = codes.map(c => '<span>' + esc(c) + '</span>').join('');
    $('#backup').hidden = false;
  }

  $('#twofa-setup').addEventListener('submit', e => {
    e.preventDefault();
    busy(e.submitter, async () => {
      const r = await api('POST', '/api/auth/2fa/setup', formData(e.target));
      if (!r.ok) return showAlert(msg, r.data.error);
      $('#qr').src = r.data.qr;
      $('#secret').textContent = 'Clé manuelle : ' + r.data.secret;
      $('#twofa-setup').hidden = true;
      $('#twofa-enable').hidden = false;
      $('#tf-code').focus();
    });
  });

  $('#twofa-enable').addEventListener('submit', e => {
    e.preventDefault();
    busy(e.submitter, async () => {
      const r = await api('POST', '/api/auth/2fa/enable', formData(e.target));
      if (!r.ok) return showAlert(msg, r.data.error);
      e.target.reset();
      render(r.data.user);
      showCodes(r.data.backupCodes);
      toast('Double authentification activée.', 'ok');
      loadTwofa();
    });
  });

  $('#twofa-manage').addEventListener('submit', e => {
    e.preventDefault();
    const action = e.submitter && e.submitter.dataset.action;
    busy(e.submitter, async () => {
      const url = action === 'disable' ? '/api/auth/2fa/disable' : '/api/auth/2fa/backup-codes';
      const r = await api('POST', url, formData(e.target));
      if (!r.ok) return showAlert(msg, r.data.error);
      e.target.reset();
      if (r.data.backupCodes) showCodes(r.data.backupCodes);
      if (r.data.user) render(r.data.user);
      toast(action === 'disable' ? 'Double authentification désactivée.' : 'Nouveaux codes générés.', 'ok');
      loadTwofa();
    });
  });

  // ── Préférences ──────────────────────────────────────────────────
  $('#profile').addEventListener('submit', e => {
    e.preventDefault();
    busy(e.submitter, async () => {
      const r = await api('PATCH', '/api/account/profile', {
        displayName: $('#p-name').value, sound: $('#p-sound').checked, vibration: $('#p-vib').checked,
      });
      if (!r.ok) return showAlert(msg, r.data.error);
      render(r.data.user);
      toast('Préférences enregistrées.', 'ok');
    });
  });

  $('#test-sound').addEventListener('click', () => {
    // Test avec les réglages affichés, même s'ils ne sont pas encore enregistrés.
    const before = { sound: user.sound, vibration: user.vibration };
    window.Spy.sound.unlock();
    window.Spy.sound.configure({ sound: $('#p-sound').checked, vibration: $('#p-vib').checked });
    window.Spy.sound.play('notify');
    setTimeout(() => window.Spy.sound.play('stamp'), 500);
    setTimeout(() => window.Spy.sound.play('success'), 900);
    window.Spy.vibrate([120, 60, 120]);
    setTimeout(() => window.Spy.sound.configure(before), 1600);
  });

  // ── Mot de passe ─────────────────────────────────────────────────
  $('#password').addEventListener('submit', e => {
    e.preventDefault();
    busy(e.submitter, async () => {
      const r = await api('POST', '/api/auth/password', formData(e.target));
      if (!r.ok) return showAlert(msg, r.data.error);
      e.target.reset();
      render(r.data.user);
      toast('Mot de passe enregistré. Les autres appareils sont déconnectés.', 'ok');
    });
  });

  // ── Adresse e-mail ───────────────────────────────────────────────
  $('#email').addEventListener('submit', e => {
    e.preventDefault();
    busy(e.submitter, async () => {
      const r = await api('POST', '/api/auth/email', formData(e.target));
      showAlert(msg, r.data.error || r.data.message, r.ok && !r.data.error ? 'ok' : 'error', r.data.devLink);
      if (r.ok) e.target.reset();
    });
  });

  $('#resend').addEventListener('click', e => {
    busy(e.currentTarget, async () => {
      const r = await api('POST', '/api/auth/resend', { email: user.email });
      showAlert(msg, r.data.message || r.data.error, r.ok ? 'ok' : 'error', r.data.devLink);
    });
  });

  // ── Suppression ──────────────────────────────────────────────────
  $('#delete').addEventListener('submit', e => {
    e.preventDefault();
    busy(e.submitter, async () => {
      const r = await api('POST', '/api/account/delete', formData(e.target));
      if (!r.ok) return showAlert(msg, r.data.error);
      location.href = '/';
    });
  });

  $('#logout').addEventListener('click', async () => {
    await api('POST', '/api/auth/logout');
    location.href = '/connexion';
  });

  // ── Historique ───────────────────────────────────────────────────
  async function loadHistory() {
    const r = await api('GET', '/api/account/history');
    const list = $('#history');
    const items = r.ok ? [
      ...r.data.games.map(g => ({
        at: g.ended_at,
        title: g.game_name + (g.title ? ' — ' + g.title : ''),
        detail: g.role === 'director' ? 'Directeur' : (g.final_rank ? 'Rang ' + g.final_rank + ' / ' + g.players : g.status === 'eliminated' ? 'Éliminé' : 'Survivant'),
      })),
      ...r.data.solo.map(s => ({
        at: s.ended_at || s.started_at,
        title: 'Solo — ' + s.title,
        detail: s.status === 'won' ? 'Mission réussie' : 'Mission échouée',
      })),
    ].sort((a, b) => b.at - a.at) : [];
    list.innerHTML = items.length
      ? items.map(i => '<li><span>' + esc(i.title) + '<br><small>' + esc(formatDate(i.at)) + '</small></span>'
        + '<span class="badge">' + esc(i.detail) + '</span></li>').join('')
      : '<li class="empty">Aucune mission pour l’instant. Ton premier briefing t’attend.</li>';
  }

  // ── Chargement ───────────────────────────────────────────────────
  (async function init() {
    const r = await api('GET', '/api/auth/me');
    if (!r.data.user) return (location.href = '/connexion?suite=/compte');
    render(r.data.user);
    loadTwofa();
    loadHistory();
    if (params.has('bienvenue')) toast('Adresse confirmée. Bienvenue à l’Agence !', 'ok');
    if (params.has('adresse')) toast('Nouvelle adresse confirmée.', 'ok');
    if (params.has('motdepasse') || !r.data.user.hasPassword) $('#securite').scrollIntoView();
    if (params.has('admin2fa') || params.has('admin')) {
      showAlert($('#msg'), 'Espace admin : active d’abord la double authentification ci-dessous.', 'error');
      $('#securite').scrollIntoView();
    }
  })();
})();
