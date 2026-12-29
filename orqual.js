// Client de l'API utilisée par l'app mobile Dentapoche 5.11.10 (fr.orqual.monortho).
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';

const DIRECTORY = process.env.DENTAPOCHE_DIRECTORY || 'https://www.groupeorqual.com:3000';
const APP_VERSION = '5.11.10';
// Identifiants de l'application mobile elle-même (pas d'un patient). Ils appartiennent à l'éditeur
// et ne sont donc pas versionnés : voir README.
const { id: APP_ID, key: APP_KEY } = loadAppKey();
function loadAppKey() {
  try {
    const conf = JSON.parse(readFileSync(process.env.DENTAPOCHE_KEY_FILE || new URL('./cle-app.json', import.meta.url), 'utf8'));
    if (conf.id && conf.key) return conf;
  } catch {}
  console.error('Fichier cle-app.json absent ou invalide : voir README.md');
  process.exit(1);
}
// L'app passe un objet (et non une chaîne) à crypto-js/MD5 : le résultat est toujours
// cette constante, quel que soit le contenu. Sans corps, c'est le MD5 de la chaîne vide.
const MD5_OBJECT = 'SH97IvaDEtLBu8k7GupEWw==';
const FAKE_TOKEN = 'FAKE_TOKEN_c8252ff57eb245a2';
const MD5_EMPTY = '1B2M2Y8AsgTpgAmY7PhCfg==';

export class ApiError extends Error {
  constructor(message, status = 502) { super(message); this.status = status; }
}

function assertSecure(url) {
  const local = ['127.0.0.1', 'localhost'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(local && process.env.DENTAPOCHE_DIRECTORY)) {
    throw new ApiError("Le serveur du cabinet n'utilise pas HTTPS : connexion refusée pour protéger votre mot de passe.");
  }
}

function send(target, { method, headers = {}, body }) {
  const url = new URL(target);
  assertSecure(url);
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    const req = (url.protocol === 'https:' ? https : http).request(url, {
      method,
      headers: { ...headers, ...(payload && { 'Content-Length': payload.length }) },
      timeout: 30000,
    }, resolve);
    req.on('timeout', () => req.destroy(new Error('délai dépassé')));
    req.on('error', e => reject(new ApiError(`Serveur injoignable (${e.code || e.message})`)));
    req.end(payload);
  });
}

async function readJson(res) {
  const chunks = [];
  try {
    for await (const c of res) chunks.push(c);
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new ApiError(`Réponse illisible du serveur (HTTP ${res.statusCode})`);
  }
}

export function sign({ method, path, hasBody, date }) {
  const md5 = hasBody ? MD5_OBJECT : MD5_EMPTY;
  const signature = createHmac('sha1', APP_KEY)
    .update(`${method},OrqualAPI,${md5},${path},${date}`).digest('base64');
  return { md5, token: `APIAuth ${APP_ID}:${signature}` };
}

function signedRequest(practiceUrl, rawPath, { method, body, user }) {
  const path = encodeURI(rawPath).replace('#', '%23');
  const date = new Date().toUTCString();
  const { md5, token } = sign({ method, path, hasBody: body !== undefined, date });
  const headers = {
    Date: date, 'Content-Type': 'application/json', 'Content-MD5': md5,
    Token: token, Version: '3', 'Dentapoche-Version': APP_VERSION,
  };
  if (user) {
    headers['Current-User-Id'] = String(user.id);
    headers['Current-User-Type'] = String(user.type);
    headers['Token-Auth'] = String(user.tokenAuth ?? '');
  }
  return send(practiceUrl + path, { method, headers, body });
}

export async function getPractice(code) {
  const res = await send(`${DIRECTORY}/cabinet/${encodeURIComponent(code)}`, { method: 'GET' });
  if (res.statusCode !== 200) {
    res.resume();
    throw new ApiError(`Cabinet introuvable : vérifiez le code (HTTP ${res.statusCode}).`, 404);
  }
  const practice = await readJson(res);
  if (!practice?.url) throw new ApiError('Cabinet introuvable : vérifiez le code.', 404);
  assertSecure(new URL(practice.url));
  return practice;
}

export async function login(practice, username, password) {
  const res = await signedRequest(practice.url, '/API/Auth', {
    method: 'POST',
    body: { login: username.replace(/[“”«»„]/g, '"').replace(/’/g, "'"), mdp: password },
  });
  const data = await readJson(res);
  if (data.error !== 0) {
    throw data.error === undefined
      ? new ApiError(`Connexion refusée par le serveur (HTTP ${res.statusCode}).`)
      : new ApiError(`Identifiant ou mot de passe refusé (code ${data.error}).`, 401);
  }
  if (![0, 1, -999].includes(data.perType)) {
    throw new ApiError('Seuls les comptes patient ou responsable sont pris en charge.', 403);
  }
  return { id: data.idPersonne, type: data.perType, tokenAuth: data.tokenAuth };
}

async function call(session, path, body) {
  const res = await signedRequest(session.practice.url, path, { method: 'POST', body, user: session.user });
  const data = await readJson(res);
  if (res.statusCode === 401) throw new ApiError('Session expirée, reconnectez-vous.', 401);
  if (res.statusCode !== 200) throw new ApiError(`Erreur du serveur du cabinet (HTTP ${res.statusCode}).`);
  return data;
}

async function allPages(session, path, params, key) {
  const items = [];
  for (let idx = 0; idx < 100; idx++) {
    const page = await call(session, path, { idx, ...params, idPersonne: null });
    const list = page?.[key] ?? [];
    items.push(...list);
    if (!list.length || items.length >= (page.allCount ?? 0)) break;
  }
  return items;
}

// Lecture seule : aucune route de modification de l'API n'est appelée dans ce fichier.
export const reads = {
  // Le serveur exige un jeton de notifications (sinon : erreur -3). On envoie un faux jeton, au
  // format que l'app utilise elle-même quand les notifications sont indisponibles.
  patient: async s => {
    const data = await call(s, '/API/OrthalisPatGet', {
      idCrm: s.practice.id_crm, os: 'android', token: FAKE_TOKEN,
    });
    if (!data?.listPatient?.length) {
      // Structure seulement (noms des champs), jamais les valeurs : le message peut être partagé.
      const code = typeof data?.error === 'number' ? data.error : 'absent';
      const list = Array.isArray(data?.listPatient) ? 'vide' : typeof data?.listPatient;
      throw new ApiError(`Aucun dossier reçu (code ${code}, listPatient ${list}, champs : ${Object.keys(data ?? {}).join(', ') || 'aucun'}).`);
    }
    return data;
  },
  appointments: async s => (await Promise.all([0, 1].map(typeRendezVous =>
    allPages(s, '/API/OrthalisPatGetRendezVous', { typeRendezVous }, 'listRendezVous')))).flat(),
  payments: async s => (await Promise.all([0, 2].map(typeEcheance =>
    allPages(s, '/API/OrthalisPatGetEcheances', { typeEcheance, order: 'asc' }, 'listEcheance')))).flat(),
  notifications: s => allPages(s, '/API/OrthalisPatGetNotifications', {}, 'listNotification'),
};

export async function getFile(session, path) {
  // Le chemin est concaténé à l'URL du cabinet : il ne doit pas pouvoir changer d'hôte.
  if (!/^\/(?!\/)/.test(path) || path.includes('\\')
      || new URL(session.practice.url + encodeURI(path)).origin !== new URL(session.practice.url).origin) {
    throw new ApiError('Chemin de fichier invalide.', 400);
  }
  const res = await signedRequest(session.practice.url, path, { method: 'GET', user: session.user });
  if (res.statusCode !== 200) {
    res.resume();
    throw new ApiError(`Fichier indisponible (HTTP ${res.statusCode}).`, res.statusCode === 401 ? 401 : 502);
  }
  return res;
}
