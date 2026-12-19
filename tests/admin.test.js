/**
 * tests/admin.test.js — Directeur de l'Agence : accès (2FA, déverrouillage, cookie séparé), comptes,
 * parties, configuration des jeux, pouvoirs, quêtes, mots pièges, IA (faux serveur Gemini), stats, sécurité.
 */
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { execFileSync } = require('child_process');
const { authenticator } = require('otplib');
const Database = require('better-sqlite3');
const { startServer, client, registerAndLogin, ROOT } = require('./helpers');

// ── Faux serveur Gemini ──────────────────────────────────────────
let fake;
let fakeCalls = 0;
function startFakeGemini() {
  return new Promise(resolve => {
    fake = http.createServer((req, res) => {
      fakeCalls++;
      const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
      if (req.headers['x-goog-api-key'] === 'cle-refusee') return send(400, { error: { message: 'API key not valid: cle-refusee' } });
      if (req.method === 'GET' && req.url.startsWith('/v1beta/models')) {
        return send(200, { models: [
          { name: 'models/gemini-test', displayName: 'Gemini Test', supportedGenerationMethods: ['generateContent'] },
          { name: 'models/embedding-x', supportedGenerationMethods: ['embedContent'] },
        ] });
      }
      if (req.method === 'POST' && /:generateContent$/.test(req.url)) {
        let raw = '';
        req.on('data', c => { raw += c; });
        return req.on('end', () => {
          const body = JSON.parse(raw);
          assert.ok(body.systemInstruction.parts[0].text.length > 20, 'prompt système envoyé');
          send(200, {
            candidates: [{ content: { parts: [{ text: '{"words":[{"word":"saxophone","difficulty":3}]}' }] } }],
            usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 30, totalTokenCount: 150 },
          });
        });
      }
      send(404, { error: { message: 'inconnu' } });
    }).listen(0, '127.0.0.1', () => resolve('http://127.0.0.1:' + fake.address().port));
  });
}

let srv;
let admin;          // client admin déverrouillé
let adminInfo;
before(async () => {
  const geminiBase = await startFakeGemini();
  srv = await startServer({ GEMINI_API_BASE: geminiBase });
});
after(async () => { await srv.stop(); fake.close(); });

const promote = email => execFileSync(process.execPath, ['scripts/make-admin.js', email],
  { cwd: ROOT, env: { ...process.env, DB_PATH: srv.env.DB_PATH } });

test('accès : visiteur, joueur, admin sans 2FA, admin verrouillé puis déverrouillé', async () => {
  const anon = await fetch(srv.url + '/admin', { redirect: 'manual' });
  assert.equal(anon.status, 302);
  assert.match(anon.headers.get('location'), /^\/connexion\?suite=%2Fadmin/);

  const joe = await registerAndLogin(srv.url, 'joe_joueur');
  assert.equal((await joe.c.get('/admin')).status, 404, 'l’admin ne s’annonce pas');
  assert.equal((await joe.c.get('/admin/api/users')).status, 404);
  assert.equal((await joe.c.post('/admin/api/unlock', { code: '123456' })).status, 404);

  adminInfo = await registerAndLogin(srv.url, 'directrice');
  promote(adminInfo.email);
  const c = client(srv.url);
  await c.post('/api/auth/login', { identifier: 'directrice', password: adminInfo.password });
  const noTotp = await c.get('/admin');
  assert.equal(noTotp.status, 302);
  assert.equal(noTotp.headers.get('location'), '/compte?admin=1');

  const setup = await c.post('/api/auth/2fa/setup', { password: adminInfo.password });
  const enable = await c.post('/api/auth/2fa/enable', { code: authenticator.generate(setup.data.secret) });
  assert.equal(enable.status, 200);
  adminInfo.backup = enable.data.backupCodes;

  assert.equal((await c.get('/admin')).status, 200, 'la page s’affiche (écran de déverrouillage)');
  const locked = await c.get('/admin/api/users');
  assert.equal(locked.status, 403);
  assert.equal(locked.data.code, 'locked');
  assert.equal((await c.post('/admin/api/unlock', { code: '000000' })).status, 401);

  const unlock = await c.post('/admin/api/unlock', { code: adminInfo.backup[0] });
  assert.equal(unlock.status, 200);
  const cookie = unlock.headers.getSetCookie().find(x => x.startsWith('spyered.admin='));
  assert.match(cookie, /Path=\/admin/);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  assert.equal((await c.get('/admin/api/users')).status, 200);
  assert.equal((await c.post('/admin/api/unlock', { code: adminInfo.backup[0] })).status, 401, 'code de secours à usage unique');
  admin = c;

  // CSRF : une requête venue d'ailleurs est refusée même déverrouillé.
  const foreign = await c.post('/admin/api/lock', {}, { origin: 'https://evil.example' });
  assert.equal(foreign.status, 403);
});

test('agents : liste, suspension (sessions coupées), droits, suppression confirmée', async () => {
  const bob = await registerAndLogin(srv.url, 'bob_agent');
  const list = await admin.get('/admin/api/users?q=bob');
  const row = list.data.users.find(u => u.username === 'bob_agent');
  assert.ok(row);
  assert.equal(row.password_hash, undefined, 'aucun hash renvoyé');

  assert.equal((await admin.post('/admin/api/users/' + list.data.me + '/disable', { disabled: true })).status, 400, 'pas sur soi-même');
  assert.equal((await admin.post('/admin/api/users/' + row.id + '/disable', { disabled: true })).status, 200);
  assert.equal((await bob.c.get('/api/auth/me')).data.user, null, 'session de bob coupée');
  assert.equal((await client(srv.url).post('/api/auth/login', { identifier: 'bob_agent', password: bob.password })).status, 403);
  await admin.post('/admin/api/users/' + row.id + '/disable', { disabled: false });

  const bad = await admin.patch('/admin/api/users/' + row.id, {});
  assert.equal(bad.status, 404);
  const del = await fetch(srv.url + '/admin/api/users/' + row.id, {
    method: 'DELETE', headers: { cookie: admin.cookie, origin: srv.url, 'content-type': 'application/json' }, body: JSON.stringify({ confirm: 'pas-lui' }),
  });
  assert.equal(del.status, 400);
  const ok = await fetch(srv.url + '/admin/api/users/' + row.id, {
    method: 'DELETE', headers: { cookie: admin.cookie, origin: srv.url, 'content-type': 'application/json' }, body: JSON.stringify({ confirm: 'bob_agent' }),
  });
  assert.equal(ok.status, 200);
  const audit = (await admin.get('/admin/api/audit')).data.entries.map(e => e.action);
  for (const a of ['compte.suspendre', 'compte.reactiver', 'compte.supprimer', 'admin.deverrouillage']) assert.ok(audit.includes(a), a);
});

test('jeux : réglages par défaut, bornes et cohérence vérifiées côté serveur', async () => {
  const { games } = (await admin.get('/admin/api/games')).data;
  const alibi = games.find(g => g.code === 'alibi');
  assert.equal(alibi.config.readingSec, 120);
  assert.equal(alibi.min_players, 6);

  const put = body => fetch(srv.url + '/admin/api/games/alibi', {
    method: 'PUT', headers: { cookie: admin.cookie, origin: srv.url, 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  assert.equal((await put({ ...alibi, min_players: 4 })).status, 400, 'pas moins de 6 joueurs à Alibi');
  assert.equal((await put({ ...alibi, config: { ...alibi.config, readingSec: 5 } })).status, 400);
  assert.equal((await put({ ...alibi, config: { ...alibi.config, phase1Prepared: 15 } })).status, 400);
  assert.equal((await put({ ...alibi, config: { ...alibi.config, phase3: 'oui' } })).status, 400, 'booléen strict');
  assert.equal((await put({ ...alibi, max_players: 20, config: { ...alibi.config, readingSec: 90 } })).status, 200);
  const after = (await admin.get('/admin/api/games')).data.games.find(g => g.code === 'alibi');
  assert.equal(after.config.readingSec, 90);
  assert.equal(after.max_players, 20);
});

test('pouvoirs et quêtes : création à partir des briques, validation, désactivation, suppression', async () => {
  const cat = (await admin.get('/admin/api/catalog')).data;
  assert.ok(cat.effects.some(e => e.code === 'fake_hint'));
  const seeded = (await admin.get('/admin/api/powers')).data.powers;
  assert.deepEqual(seeded.map(p => p.slug).sort(), [
    'bouclier', 'brouilleur', 'contre-espionnage', 'indice-supp', 'mot-secours', 'oreille-discrete', 'scanner',
  ]);

  const base = { game_code: 'dossier', name: 'Le Bouclier', description: 'Protège dix minutes.', effect: 'shield', kind: 'active',
    cooldown_sec: 1200, unlock: 'cooldown', weight: 2, enabled: true, params: { durationMin: 10 } };
  assert.equal((await admin.post('/admin/api/powers', { ...base, kind: 'passive' })).status, 400, 'brique active seulement');
  assert.equal((await admin.post('/admin/api/powers', { ...base, params: { durationMin: 999 } })).status, 400);
  assert.equal((await admin.post('/admin/api/powers', { ...base, game_code: 'foulard' })).status, 400);
  assert.equal((await admin.post('/admin/api/powers', { ...base, effect: 'rm_rf' })).status, 400);
  const created = await admin.post('/admin/api/powers', base);
  assert.equal(created.status, 201);
  assert.equal(created.data.power.slug, 'le-bouclier');
  const twin = await admin.post('/admin/api/powers', base);
  assert.equal(twin.data.power.slug, 'le-bouclier-2', 'slug unique');

  const id = created.data.power.id;
  const off = await fetch(srv.url + '/admin/api/powers/' + id, {
    method: 'PUT', headers: { cookie: admin.cookie, origin: srv.url, 'content-type': 'application/json' },
    body: JSON.stringify({ ...base, enabled: false }),
  });
  assert.equal((await off.json()).power.enabled, false);
  const del = await fetch(srv.url + '/admin/api/powers/' + twin.data.power.id, { method: 'DELETE', headers: { cookie: admin.cookie, origin: srv.url } });
  assert.equal(del.status, 200);

  const quest = { game_code: 'dossier', title: 'Code à 5 chiffres', description: 'Plus dur.', kind: 'decrypt', duration_sec: 300,
    validation: 'auto', reward: 'hint', penalty: 'reveal_trait_to_hunter', params: { length: 5, attempts: 10 } };
  assert.equal((await admin.post('/admin/api/quests', { ...quest, validation: 'vote' })).status, 400, 'un décryptage se valide seul');
  assert.equal((await admin.post('/admin/api/quests', { ...quest, params: { length: 12, attempts: 10 } })).status, 400);
  assert.equal((await admin.post('/admin/api/quests', { ...quest, reward: 'tout' })).status, 400);
  const q = await admin.post('/admin/api/quests', quest);
  assert.equal(q.status, 201);
  assert.deepEqual(q.data.quest.params, { length: 5, attempts: 10 });
});

test('mots pièges : ajout en lot sans doublon, désactivation, suppression', async () => {
  const before = (await admin.get('/admin/api/words')).data.enabled;
  assert.ok(before >= 50, 'banque de départ');
  const add = await admin.post('/admin/api/words', { words: 'Hélicoptère\nfranchement\n  hélicoptère  \nmarmotte', difficulty: 3 });
  assert.equal(add.status, 201);
  assert.equal(add.data.added, 2, 'hélicoptère (une fois) et marmotte');
  assert.equal(add.data.skipped, 2);
  assert.equal((await admin.post('/admin/api/words', { words: '<script>' })).status, 400);
  const { words } = (await admin.get('/admin/api/words?q=marmotte')).data;
  assert.equal(words.length, 1);
  await admin.patch('/admin/api/words/' + words[0].id, { enabled: false });
  assert.equal((await admin.get('/admin/api/words')).data.enabled, before + 1);
});

test('IA : clé testée puis chiffrée, réglages, prompts, génération journalisée', async () => {
  const refused = await fetch(srv.url + '/admin/api/ai/key', {
    method: 'PUT', headers: { cookie: admin.cookie, origin: srv.url, 'content-type': 'application/json' }, body: JSON.stringify({ key: 'cle-refusee' }),
  });
  assert.equal(refused.status, 400);
  const refusedBody = await refused.json();
  assert.doesNotMatch(refusedBody.error, /cle-refusee/, 'la clé n’est jamais renvoyée');

  const put = await fetch(srv.url + '/admin/api/ai/key', {
    method: 'PUT', headers: { cookie: admin.cookie, origin: srv.url, 'content-type': 'application/json' }, body: JSON.stringify({ key: 'AIzaCleDeTest1234' }),
  });
  const saved = await put.json();
  assert.equal(put.status, 200);
  assert.deepEqual(saved.models.map(m => m.id), ['gemini-test'], 'seuls les modèles de génération');
  assert.equal(saved.settings.keyHint, '…1234');

  const db = new Database(srv.env.DB_PATH, { readonly: true });
  const stored = db.prepare("SELECT value FROM app_settings WHERE key = 'ai.key'").get().value;
  assert.doesNotMatch(stored, /AIzaCleDeTest1234/, 'clé chiffrée en base');

  const s = await fetch(srv.url + '/admin/api/ai/settings', {
    method: 'PUT', headers: { cookie: admin.cookie, origin: srv.url, 'content-type': 'application/json' },
    body: JSON.stringify({ enabled: true, model: 'gemini-test', userDailyLimit: 5, globalDailyLimit: 100 }),
  });
  assert.equal(s.status, 200);

  const prompt = await fetch(srv.url + '/admin/api/ai/prompts/trap_words', {
    method: 'PUT', headers: { cookie: admin.cookie, origin: srv.url, 'content-type': 'application/json' },
    body: JSON.stringify({ system_prompt: 'Propose des mots pièges naturels, en JSON {"words": []}.', temperature: 0.5, model: '' }),
  });
  assert.equal(prompt.status, 200);

  const calls = fakeCalls;
  const tried = await admin.post('/admin/api/ai/try', { purpose: 'trap_words', input: 'Dix mots.' });
  assert.equal(tried.status, 200);
  assert.equal(tried.data.json.words[0].word, 'saxophone');
  assert.equal(fakeCalls, calls + 1);
  const log = db.prepare('SELECT * FROM ai_generations ORDER BY id DESC LIMIT 1').get();
  assert.equal(log.status, 'ok');
  assert.equal(log.tokens_in, 120);
  db.close();
  const ai = (await admin.get('/admin/api/ai')).data;
  assert.equal(ai.usage.today, 1);
  assert.equal(ai.settings.hasKey, true);
  assert.equal(JSON.stringify(ai).includes('AIzaCleDeTest1234'), false);
});

test('statistiques et sécurité répondent ; parties annulables', async () => {
  const stats = await admin.get('/admin/api/stats');
  assert.equal(stats.status, 200);
  assert.ok(stats.data.accounts.total >= 2);
  assert.equal(stats.data.traffic.hourly.length, 48);
  const sec = await admin.get('/admin/api/security');
  assert.equal(sec.status, 200);
  const labels = sec.data.checks.map(c => c.label);
  for (const l of ['2FA des admins', 'En-têtes de sécurité', 'trust proxy']) assert.ok(labels.includes(l), l);
  assert.equal(sec.data.checks.find(c => c.label === '2FA des admins').status, 'ok');
  assert.equal(sec.data.checks.find(c => c.label === 'En-têtes de sécurité').status, 'ok');

  const db = new Database(srv.env.DB_PATH);
  const id = db.prepare(`INSERT INTO game_sessions (code, game_code, host_user_id, status, created_at)
    VALUES ('ABC123', 'foulard', NULL, 'running', ?)`).run(Date.now()).lastInsertRowid;
  db.close();
  const live = (await admin.get('/admin/api/sessions?status=live')).data.sessions;
  assert.ok(live.some(s => s.code === 'ABC123'));
  assert.equal((await admin.post('/admin/api/sessions/' + id + '/cancel', {})).status, 200);
  assert.equal((await admin.post('/admin/api/sessions/' + id + '/cancel', {})).status, 409);
});

test('verrouillage : bouton « Verrouiller » et coupure par changement de mot de passe', async () => {
  assert.equal((await admin.post('/admin/api/lock', {})).status, 200);
  assert.equal((await admin.get('/admin/api/users')).data.code, 'locked');
  assert.equal((await admin.post('/admin/api/unlock', { code: adminInfo.backup[1] })).status, 200);
  assert.equal((await admin.get('/admin/api/users')).status, 200);

  const change = await admin.post('/api/auth/password', { current: adminInfo.password, password: 'nouvelle phrase de passe 2026' });
  assert.equal(change.status, 200);
  const after = await admin.get('/admin/api/users');
  assert.notEqual(after.status, 200, 'session admin invalidée avec session_version');
});
