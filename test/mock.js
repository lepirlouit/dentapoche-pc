// Faux annuaire + faux cabinet, qui vérifie la signature comme le ferait le vrai serveur.
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { createHmac } from 'node:crypto';
export const calls = [];
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
export const mock = http.createServer(async (req, res) => {
  let raw = ''; for await (const c of req) raw += c;
  const send = (s, d) => { res.writeHead(s, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(d)); };
  if (req.url.startsWith('/cabinet/')) return req.url === '/cabinet/demo'
    ? send(200, { nom: 'Cabinet Démo', url: `http://127.0.0.1:${mock.address().port}`, id_crm: 7, devise: '€', ui_paiements: true, ui_nom_praticien_rdv: true }) : send(500, {});
  const h = req.headers, body = raw ? JSON.parse(raw) : undefined;
  calls.push({ url: req.url, body });
  const sig = createHmac('sha1', 'cle-de-test').update(`${req.method},OrqualAPI,${h['content-md5']},${req.url},${h.date}`).digest('base64');
  if (h.token !== `APIAuth id-test:${sig}`) return send(403, { error: 9 });
  if (req.url === '/API/Auth') return send(200, body.mdp === 'ok' ? { error: 0, idPersonne: 5, perType: 0, tokenAuth: 'T' } : { error: 1 });
  if (h['token-auth'] !== 'T' || h['current-user-id'] !== '5') return send(401, { error: -1 });
  const page = (key, list) => send(200, { error: 0, allCount: list.length, count: 1, [key]: list.slice(body.idx, body.idx + 1) });
  switch (req.url) {
    case '/API/OrthalisPatGet': if (body.os !== 'android' || !body.token || mock.failPatient) return send(200, { error: -3, message: 'secret' });
      return send(200, { isResponsable: true, listPatient: [
      { idPersonne: 5, perType: 0, prenom: 'Parent', nom: 'Test', solde: 0, documents: [], photos: [], galeriePhotos: [] },
      { idPersonne: 6, perType: 1, prenom: 'Enfant', nom: 'Test', solde: 120.5,
        documents: [{ url: '/docs/devis été.docx', date: '2026-03-02', libelle: 'Devis', convertPdf: true }, { url: '/docs/b.pdf', date: '2026-03-02', libelle: 'Devis' }, { url: '/docs/c.pdf', date: '2026-03-03', libelle: '../../évil/x' }],
        photos: [{ photo: '/p/a.png', date: '2026-01-01', libelle: 'Début' }], galeriePhotos: mock.many ? Array.from({ length: 30 }, (_, i) => ({ photo: `/p/gros-${i}.jpg`, date: '2026-01-02', libelle: `n${i}` })) : mock.lost ? [{ photo: '/p/perdue.jpg', date: '2026-01-02', libelle: 'Perdue' }] : [] }] });
    case '/API/OrthalisPatGetRendezVous': return page('listRendezVous', body.typeRendezVous === 0
      ? [{ id: 1, idPatient: 6, date: '2026-01-05 10:00', nom: 'Martin', prenom: 'A', description: 'Contrôle', duree: 20, statut: 1 }, { id: 2, idPatient: 6, date: '2026-02-05 10:00', description: '<b>Pose</b>', duree: 30 }]
      : [{ id: 3, idPatient: 6, date: '2099-02-05 14:30', nom: 'Martin', prenom: 'A', description: 'Suivi', duree: 15 }]);
    case '/API/OrthalisPatGetEcheances': return page('listEcheance', body.typeEcheance === 0 ? [{ idPatient: 6, date: '2026-01-10', libelle: 'Semestre 1', montant: 300, montantRegle: 300, listReglement: [{ dateEncPrevu: '2026-01-11', montantRegle: 300, mode: 'CB' }] }] : []);
    case '/API/OrthalisPatGetNotifications': return page('listNotification', [{ idPatient: 6, title: 'Rappel', date: '2026-02-01', body: 'Ligne 1<br>Ligne 2<img src=x onerror=alert(1)>' }]);
  }
  if (req.url === '/p/perdue.jpg') return send(404, {});
  if (req.url.startsWith('/p/gros-')) return res.end(Buffer.alloc(1e6, 1));
  if (req.method === 'GET') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end(PNG); }
  send(404, {});
});
await new Promise(r => mock.listen(0, '127.0.0.1', r));
process.env.DENTAPOCHE_KEY_FILE = fileURLToPath(new URL('./cle-test.json', import.meta.url));
process.env.DENTAPOCHE_DIRECTORY = `http://127.0.0.1:${mock.address().port}`;
