/**
 * tests/auth.test.js — authentification : parcours complet, réponses neutres, liens à usage
 * unique, anti pré-détournement, sessions coupées, CSRF, freins, 2FA, profil, suppression.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { execFileSync } = require('child_process');
const Database = require('better-sqlite3');
const { authenticator } = require('otplib');
const { startServer, client, registerAndLogin, tokenOf, PASSWORD, ROOT } = require('./helpers');

test('authentification', { timeout: 120_000 }, async t => {
  const srv = await startServer();
  t.after(() => srv.stop());
  const base = srv.url;

  await t.test('règles d’inscription : mot de passe, pseudo, prénom', async () => {
    const c = client(base);
    const short = await c.post('/api/auth/register', { username: 'court', displayName: 'Court', email: 'court@example.org', password: 'abc12345' });
    assert.equal(short.status, 400);
    assert.match(short.data.error, /12 caractères/);

    const badUser = await c.post('/api/auth/register', { username: 'a b', displayName: 'Ab', email: 'ab@example.org', password: PASSWORD });
    assert.equal(badUser.status, 400);
    assert.match(badUser.data.error, /Pseudo/);

    const badName = await c.post('/api/auth/register', { username: 'okpseudo', displayName: '<b>', email: 'ok@example.org', password: PASSWORD });
    assert.equal(badName.status, 400);

    const guessable = await c.post('/api/auth/register', { username: 'devine', displayName: 'Devine', email: 'devine@example.org', password: 'spyered spyered' });
    assert.equal(guessable.status, 400);
    assert.match(guessable.data.error, /trop facile/);
  });

  const alice = await registerAndLogin(base, 'alice');

  await t.test('inscription, confirmation, déconnexion, connexion', async () => {
    assert.equal(alice.user.username, 'alice');
    assert.equal(alice.user.displayName, 'Agent alice');
    assert.equal(alice.user.emailVerified, true);
    assert.equal(alice.user.hasPassword, true, 'même navigateur : mot de passe conservé');

    assert.equal((await alice.c.post('/api/auth/logout')).status, 200);
    assert.equal((await alice.c.get('/api/auth/me')).data.user, null);

    const bad = await alice.c.post('/api/auth/login', { identifier: 'alice', password: 'mauvais mot de passe' });
    const ghost = await client(base).post('/api/auth/login', { identifier: 'personne', password: 'mauvais mot de passe' });
    assert.equal(bad.status, 401);
    assert.deepEqual(bad.data, ghost.data, 'même réponse, compte existant ou non');

    const ok = await alice.c.post('/api/auth/login', { identifier: 'ALICE@example.org', password: alice.password });
    assert.equal(ok.status, 200);
    assert.equal(ok.data.user.username, 'alice');
  });

  await t.test('adresse déjà inscrite : réponse neutre, sans lien', async () => {
    const r = await client(base).post('/api/auth/register', { username: 'alice2', displayName: 'Alice', email: 'alice@example.org', password: 'encore une phrase longue' });
    assert.equal(r.status, 201);
    assert.equal(r.data.needsVerification, true);
    assert.equal(r.data.devLink, undefined);
  });

  await t.test('pseudo déjà pris : refusé', async () => {
    const r = await client(base).post('/api/auth/register', { username: 'Alice', displayName: 'Alice', email: 'autre@example.org', password: PASSWORD });
    assert.equal(r.status, 409);
  });

  await t.test('un lien ne se consomme qu’en POST, et une seule fois', async () => {
    const c = client(base);
    const reg = await c.post('/api/auth/register', { username: 'bruno', displayName: 'Bruno', email: 'bruno@example.org', password: PASSWORD });
    const token = tokenOf(reg.data.devLink);
    assert.match((await c.get('/lien/' + token)).data, /data-mode="continue"/);
    assert.match((await c.get('/lien/' + token)).data, /data-mode="continue"/, 'le GET ne consomme rien');
    const first = await c.post('/lien/' + token);
    assert.equal(first.status, 303);
    assert.equal(first.headers.get('location'), '/app?bienvenue=1');
    const again = await client(base).post('/lien/' + token);
    assert.equal(again.headers.get('location'), '/connexion?erreur=lien');
    assert.match((await c.get('/lien/' + token)).data, /data-mode="invalid"/);
    assert.match((await c.get('/lien/pas-un-jeton')).data, /data-mode="invalid"/);
  });

  await t.test('adresse non confirmée : connexion possible, statut visible', async () => {
    const c = client(base);
    await c.post('/api/auth/register', { username: 'chloe', displayName: 'Chloé', email: 'chloe@example.org', password: PASSWORD });
    const login = await client(base).post('/api/auth/login', { identifier: 'chloe', password: PASSWORD });
    assert.equal(login.status, 200);
    assert.equal(login.data.user.emailVerified, false);
  });

  await t.test('anti pré-détournement : le mot de passe de l’usurpateur est effacé', async () => {
    const attacker = client(base);
    const reg = await attacker.post('/api/auth/register', { username: 'usurpateur', displayName: 'Faux', email: 'victime@example.org', password: 'mot de passe du pirate' });
    assert.equal((await attacker.post('/api/auth/login', { identifier: 'usurpateur', password: 'mot de passe du pirate' })).status, 200);

    // Le lien de confirmation arrive dans la boîte de la vraie propriétaire, qui l'ouvre dans SON navigateur.
    const victim = client(base);
    const confirm = await victim.post('/lien/' + tokenOf(reg.data.devLink));
    assert.equal(confirm.status, 303);
    assert.match(confirm.headers.get('location'), /motdepasse=1/);

    const me = await victim.get('/api/auth/me');
    assert.equal(me.data.user.hasPassword, false, 'mot de passe effacé');
    assert.equal((await attacker.get('/api/auth/me')).data.user, null, 'session de l’usurpateur coupée');
    assert.equal((await client(base).post('/api/auth/login', { identifier: 'usurpateur', password: 'mot de passe du pirate' })).status, 401);

    // Elle choisit son mot de passe sans en connaître d'ancien.
    const set = await victim.post('/api/auth/password', { password: 'ma vraie phrase secrète' });
    assert.equal(set.status, 200);
    assert.equal(set.data.user.hasPassword, true);
  });

  await t.test('CSRF : écriture sans origine du site refusée', async () => {
    const r = await alice.c.post('/api/auth/logout', {}, { origin: 'https://pirate.example' });
    assert.equal(r.status, 403);
    assert.ok((await alice.c.get('/api/auth/me')).data.user, 'toujours connectée');
  });

  await t.test('changer de mot de passe coupe les autres sessions', async () => {
    const other = client(base);
    await other.post('/api/auth/login', { identifier: 'alice', password: alice.password });
    assert.ok((await other.get('/api/auth/me')).data.user);
    const wrong = await alice.c.post('/api/auth/password', { current: 'pas le bon', password: 'nouvelle phrase de passe 2026' });
    assert.equal(wrong.status, 403);
    const r = await alice.c.post('/api/auth/password', { current: alice.password, password: 'nouvelle phrase de passe 2026' });
    assert.equal(r.status, 200);
    alice.password = 'nouvelle phrase de passe 2026';
    assert.equal((await other.get('/api/auth/me')).data.user, null, 'autre session coupée');
    assert.ok((await alice.c.get('/api/auth/me')).data.user, 'session courante gardée');
  });

  await t.test('mot de passe oublié : lien, politique vérifiée sans griller le lien, sessions coupées', async () => {
    const bob = await registerAndLogin(base, 'bob');
    const ghost = await client(base).post('/api/auth/forgot', { email: 'inconnu@example.org' });
    const r = await client(base).post('/api/auth/forgot', { email: bob.email });
    assert.equal(r.data.message, ghost.data.message, 'réponse neutre');
    const token = tokenOf(r.data.devLink);
    assert.match((await client(base).get('/lien/' + token)).data, /data-mode="reset"/);

    const weak = await client(base).post('/api/auth/reset', { token, password: 'court' });
    assert.equal(weak.status, 400);
    const ok = await client(base).post('/api/auth/reset', { token, password: 'phrase toute neuve 2026' });
    assert.equal(ok.status, 200, 'le lien a survécu à la faute de frappe');
    assert.equal((await client(base).post('/api/auth/reset', { token, password: 'encore une autre phrase' })).status, 400, 'usage unique');

    assert.equal((await bob.c.get('/api/auth/me')).data.user, null, 'sessions coupées');
    assert.equal((await client(base).post('/api/auth/login', { identifier: 'bob', password: PASSWORD })).status, 401);
    assert.equal((await client(base).post('/api/auth/login', { identifier: 'bob', password: 'phrase toute neuve 2026' })).status, 200);
  });

  await t.test('2FA : activation, connexion en deux étapes, rejeu refusé, code de secours unique', async () => {
    const setup = await alice.c.post('/api/auth/2fa/setup', { password: alice.password });
    assert.equal(setup.status, 200);
    assert.match(setup.data.qr, /^data:image\/png;base64,/);
    const code = authenticator.generate(setup.data.secret);
    const enable = await alice.c.post('/api/auth/2fa/enable', { code });
    assert.equal(enable.status, 200);
    assert.equal(enable.data.backupCodes.length, 10);
    assert.equal(enable.data.user.totp, true);

    const c = client(base);
    const step1 = await c.post('/api/auth/login', { identifier: 'alice', password: alice.password });
    assert.equal(step1.data.needs2fa, true);
    assert.equal((await c.get('/api/auth/me')).data.user, null, 'pas connectée avant le code');
    assert.equal((await c.post('/api/auth/2fa/login', { code })).status, 401, 'code déjà utilisé : rejeu refusé');
    const step2 = await c.post('/api/auth/2fa/login', { code: enable.data.backupCodes[0] });
    assert.equal(step2.status, 200);

    const again = client(base);
    await again.post('/api/auth/login', { identifier: 'alice', password: alice.password });
    assert.equal((await again.post('/api/auth/2fa/login', { code: enable.data.backupCodes[0] })).status, 401,
      'un code de secours ne sert qu’une fois');

    const status = await alice.c.get('/api/auth/2fa');
    assert.equal(status.data.backupLeft, 9);
  });

  await t.test('un lien de connexion ne contourne pas la 2FA', async () => {
    const magic = await client(base).post('/api/auth/magic', { email: alice.email });
    const c = client(base);
    const r = await c.post('/lien/' + tokenOf(magic.data.devLink));
    assert.equal(r.headers.get('location'), '/connexion?etape=2fa');
    assert.equal((await c.get('/api/auth/me')).data.user, null);
  });

  await t.test('changement d’adresse : mot de passe exigé, lien vers la nouvelle adresse', async () => {
    const dan = await registerAndLogin(base, 'dan');
    assert.equal((await dan.c.post('/api/auth/email', { email: 'dan2@example.org', password: 'faux' })).status, 403);
    const r = await dan.c.post('/api/auth/email', { email: 'dan2@example.org', password: dan.password });
    assert.equal(r.status, 200);
    const go = await dan.c.post('/lien/' + tokenOf(r.data.devLink));
    assert.equal(go.headers.get('location'), '/compte?adresse=1');
    assert.equal((await dan.c.get('/api/auth/me')).data.user.email, 'dan2@example.org');
    assert.equal((await client(base).post('/api/auth/login', { identifier: 'dan@example.org', password: dan.password })).status, 401);
  });

  await t.test('profil et historique', async () => {
    const eve = await registerAndLogin(base, 'eve');
    const p = await eve.c.patch('/api/account/profile', { displayName: 'Ève', sound: false, vibration: true });
    assert.equal(p.status, 200);
    assert.equal(p.data.user.displayName, 'Ève');
    assert.equal(p.data.user.sound, false);
    assert.equal((await eve.c.patch('/api/account/profile', { displayName: 'x' })).status, 400);
    const h = await eve.c.get('/api/account/history');
    assert.deepEqual(h.data, { games: [], solo: [] });
    assert.equal((await client(base).get('/api/account/history')).status, 401);
  });

  await t.test('pages : /compte exige une connexion, les pages restent sans style en ligne', async () => {
    const anon = await client(base).get('/compte');
    assert.equal(anon.status, 302);
    assert.equal(anon.headers.get('location'), '/connexion?suite=%2Fcompte');
    for (const p of ['/connexion', '/lien/abc']) {
      const r = await client(base).get(p);
      assert.equal(r.status, 200, p);
      assert.doesNotMatch(r.data, /\sstyle="|\son\w+="/, p + ' : CSP stricte');
    }
    const logged = await alice.c.get('/compte');
    assert.equal(logged.status, 200);
  });

  await t.test('suppression du compte', async () => {
    const zoe = await registerAndLogin(base, 'zoe');
    assert.equal((await zoe.c.post('/api/account/delete', { password: zoe.password, confirm: 'non' })).status, 400);
    const r = await zoe.c.post('/api/account/delete', { password: zoe.password, confirm: 'SUPPRIMER' });
    assert.equal(r.status, 200);
    assert.equal((await client(base).post('/api/auth/login', { identifier: 'zoe', password: zoe.password })).status, 401);
  });

  await t.test('admin : promotion en ligne de commande, 2FA exigée et non désactivable', async () => {
    const fred = await registerAndLogin(base, 'fred');
    execFileSync(process.execPath, ['scripts/make-admin.js', fred.email], { cwd: ROOT, env: { ...process.env, DB_PATH: srv.env.DB_PATH } });
    assert.equal((await fred.c.get('/api/auth/me')).data.user, null, 'sessions coupées à la promotion');
    const login = await fred.c.post('/api/auth/login', { identifier: 'fred', password: fred.password });
    assert.equal(login.data.user.isAdmin, true);
    assert.equal(login.data.setup2fa, true);
    const setup = await fred.c.post('/api/auth/2fa/setup', { password: fred.password });
    const enable = await fred.c.post('/api/auth/2fa/enable', { code: authenticator.generate(setup.data.secret) });
    const off = await fred.c.post('/api/auth/2fa/disable', { password: fred.password, code: enable.data.backupCodes[0] });
    assert.equal(off.status, 403);
  });

  // En dernier : après ce test, l'IP des tests est ralentie (comportement voulu).
  await t.test('freins : trop d’échecs sur un compte → 429', async () => {
    const c = client(base);
    let last;
    for (let i = 0; i < 7; i++) last = await c.post('/api/auth/login', { identifier: 'eve', password: 'mauvais essai ' + i });
    assert.equal(last.status, 429);
    assert.ok(Number(last.headers.get('retry-after')) > 0);
  });

  await t.test('accès invité : prénom validé, session ouverte sans e-mail', async () => {
    const g = client(base);
    assert.equal((await g.post('/api/auth/guest', { displayName: 'A' })).status, 400);
    const ok = await g.post('/api/auth/guest', { displayName: 'Léo' });
    assert.equal(ok.status, 201);
    assert.equal(ok.data.user.isGuest, true);
    assert.equal(ok.data.user.displayName, 'Léo');
    assert.equal((await g.get('/api/solo')).status, 200);
    assert.equal((await g.post('/api/sessions', { game: 'foulard' })).status, 403);

    const conv = await g.post('/api/auth/convert', {
      displayName: 'Léo', username: 'leo_conv', email: 'leo_conv@example.org', password: PASSWORD,
    });
    assert.equal(conv.status, 200);
    assert.equal(conv.data.user.isGuest, false);
    assert.equal(conv.data.user.username, 'leo_conv');
  });

  await t.test('comptes jamais confirmés purgés après 7 jours (au démarrage)', async () => {
    await srv.stop();
    const db = new Database(srv.env.DB_PATH);
    const old = Date.now() - 8 * 24 * 60 * 60_000;
    db.prepare("UPDATE users SET created_at = ? WHERE username IN ('chloe', 'alice')").run(old);
    db.close();
    const srv2 = await startServer({}, path.dirname(srv.env.DB_PATH));
    t.after(() => srv2.stop());
    const db2 = new Database(srv.env.DB_PATH, { readonly: true });
    const names = db2.prepare('SELECT username FROM users').all().map(r => r.username);
    db2.close();
    assert.ok(!names.includes('chloe'), 'compte non confirmé supprimé');
    assert.ok(names.includes('alice'), 'compte confirmé conservé');
  });
});
