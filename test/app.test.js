import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock, calls } from './mock.js';
process.env.PORT = '0';
const { server } = await import('../server.js');
if (!server.listening) await new Promise(r => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}`;
after(() => { server.close(); mock.close(); server.closeAllConnections(); mock.closeAllConnections(); });
let cookie = '';
const get = p => fetch(base + p, { headers: { cookie } });
const login = (b, headers = { 'X-Dentapoche': '1' }) => fetch(base + '/api/login', { method: 'POST', headers, body: JSON.stringify(b) });
const good = { code: 'demo', username: 'u', password: 'ok' };

test('accès refusé sans session, sans en-tête ou avec un autre hôte', async () => {
  assert.equal((await get('/api/patient')).status, 401);
  assert.equal((await login(good, {})).status, 403);
  const status = await new Promise(r => http.get(base, { headers: { Host: 'evil.test' } }, x => { x.resume(); r(x.statusCode); }));
  assert.equal(status, 403);
});
test('mauvais code et mauvais mot de passe', async () => {
  assert.equal((await login({ ...good, code: 'x' })).status, 404);
  assert.equal((await login({ ...good, password: 'non' })).status, 401);
});
test('connexion puis lecture paginée', async () => {
  const r = await login(good);
  assert.equal(r.status, 200);
  cookie = r.headers.get('set-cookie').split(';')[0];
  assert.equal((await (await get('/api/patient')).json()).listPatient.length, 2);
  assert.equal((await (await get('/api/appointments')).json()).length, 3);
  assert.equal((await (await get('/api/payments')).json()).length, 1);
  assert.equal((await (await get('/api/notifications')).json()).length, 1);
  assert.match(calls.find(c => c.url === '/API/OrthalisPatGet').body.token, /^FAKE_TOKEN_/);
});
test('dossier absent : diagnostic sans valeurs', async () => {
  mock.failPatient = true;
  const r = await get('/api/patient');
  const { error } = await r.json();
  assert.equal(r.status, 502);
  assert.match(error, /code -3, listPatient undefined, champs : error, message/);
  assert.doesNotMatch(error, /secret/);
  mock.failPatient = false;
});
test('fichiers : type sûr, accents, pas de changement d\'hôte', async () => {
  const f = await get('/file?pdf=1&path=' + encodeURIComponent('/docs/devis été.docx'));
  assert.equal(f.status, 200);
  assert.equal(f.headers.get('content-type'), 'application/pdf');
  for (const p of ['@evil.test/x', '//evil.test/x', '.evil.test/x', 'http://evil.test/x', ''])
    assert.equal((await get('/file?path=' + encodeURIComponent(p))).status, 400, p);
});
test('export ZIP : valide, noms sûrs, fichiers manquants signalés', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dentapoche-'));
  try {
    for (const lost of [false, true]) {
      mock.lost = lost;
      const r = await get('/api/export');
      assert.equal(r.status, 200);
      const file = join(dir, 'a.zip');
      writeFileSync(file, Buffer.from(await r.arrayBuffer()));
      const out = execFileSync('python3', ['-I', '-c', `import zipfile,sys,json
z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None
print(json.dumps({n:z.read(n).decode('utf-8','replace') for n in z.namelist()}))`, file]);
      const files = JSON.parse(out);
      assert.deepEqual(Object.keys(files), ['rendez-vous.csv', 'paiements.csv', 'notifications.csv',
        'Enfant Test/Documents/2026-03-02 Devis.pdf', 'Enfant Test/Documents/2026-03-02 Devis (2).pdf',
        'Enfant Test/Documents/2026-03-03 .. .. évil x.pdf', 'Enfant Test/Photos/Résultats du traitement/2026-01-01 Début.png',
        ...(lost ? ['FICHIERS MANQUANTS.txt'] : [])]);
      assert.match(files['rendez-vous.csv'], /"Enfant Test";"2099-02-05 14:30";"Martin A";"Suivi";"15";""/);
      if (lost) assert.match(files['FICHIERS MANQUANTS.txt'], /Perdue : Fichier indisponible \(HTTP 404\)/);
    }
  } finally { mock.lost = false; rmSync(dir, { recursive: true }); }
});
test('export volumineux : aucune fuite d\'écouteurs', async () => {
  const warnings = [], onWarning = w => warnings.push(w.name);
  process.on('warning', onWarning);
  mock.many = true;
  try {
    const r = await get('/api/export');
    assert.ok((await r.arrayBuffer()).byteLength > 30e6);
    await new Promise(setImmediate);
    assert.deepEqual(warnings, []);
  } finally { mock.many = false; process.off('warning', onWarning); }
});
test('export : une erreur du dossier est signalée avant tout envoi', async () => {
  mock.failPatient = true;
  assert.equal((await get('/api/export')).status, 502);
  mock.failPatient = false;
});
test('aucun appel de modification', () => {
  assert.ok(calls.every(c => !/Set|Upload|Send|Change|Register|Prise/.test(c.url)));
});
