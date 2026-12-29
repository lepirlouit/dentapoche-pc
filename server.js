import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { extname, basename } from 'node:path';
import { exportAll } from './export.js';
import { ApiError, getFile, getPractice, login, reads } from './orqual.js';

const PORT = Number(process.env.PORT ?? 4780);
const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
};
const TYPES = { '.pdf': 'application/pdf', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png' };
const sessions = new Map(); // en mémoire uniquement

const json = (res, status, data, headers = {}) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers });
  res.end(JSON.stringify(data));
};

async function body(req) {
  let raw = '';
  for await (const c of req) if ((raw += c).length > 10000) throw new ApiError('Requête trop grande', 413);
  try { return JSON.parse(raw); } catch { throw new ApiError('Requête invalide', 400); }
}

async function handle(req, res) {
  const port = server.address().port;
  // Bloque le DNS rebinding et les requêtes venant d'autres sites.
  if (![`localhost:${port}`, `127.0.0.1:${port}`].includes(req.headers.host)) throw new ApiError('Hôte refusé', 403);
  const url = new URL(req.url, `http://${req.headers.host}`);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');

  if (req.method === 'GET' && Object.hasOwn(STATIC, url.pathname)) {
    const [file, type] = STATIC[url.pathname];
    const content = await readFile(new URL(`./public/${file}`, import.meta.url));
    res.writeHead(200, { 'Content-Type': type,
      'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'" });
    return res.end(content);
  }
  if (req.method === 'POST' && req.headers['x-dentapoche'] !== '1') throw new ApiError('Requête refusée', 403);

  const sid = /(?:^|;\s*)dp_sid=([a-f0-9]+)/.exec(req.headers.cookie ?? '')?.[1];
  if (req.method === 'POST' && url.pathname === '/api/login') {
    const { code, username, password } = await body(req);
    if (![code, username, password].every(v => typeof v === 'string' && v)) throw new ApiError('Tous les champs sont requis.', 400);
    const practice = await getPractice(code.trim());
    const user = await login(practice, username.trim(), password);
    sessions.delete(sid);
    const id = randomBytes(32).toString('hex');
    sessions.set(id, { practice, user });
    return json(res, 200, { ok: true }, { 'Set-Cookie': `dp_sid=${id}; HttpOnly; SameSite=Strict; Path=/` });
  }
  if (req.method === 'POST' && url.pathname === '/api/logout') {
    sessions.delete(sid);
    return json(res, 200, { ok: true });
  }

  const session = sessions.get(sid);
  if (!session) throw new ApiError('Non connecté', 401);
  try {
    if (req.method === 'GET' && url.pathname === '/api/practice') {
      const { nom, devise, ui_paiements, ui_paiements_enfant, ui_nom_praticien_rdv } = session.practice;
      return json(res, 200, { nom, devise, ui_paiements, ui_paiements_enfant, ui_nom_praticien_rdv });
    }
    const name = url.pathname.replace('/api/', '');
    if (req.method === 'GET' && Object.hasOwn(reads, name)) return json(res, 200, await reads[name](session));
    if (req.method === 'GET' && url.pathname === '/api/export') return await exportAll(session, res);
    if (req.method === 'GET' && url.pathname === '/file') {
      const path = url.searchParams.get('path') ?? '';
      const ext = url.searchParams.has('pdf') ? '.pdf' : extname(path).toLowerCase();
      const upstream = await getFile(session, path);
      const name = basename(path, extname(path)) + ext;
      res.writeHead(200, {
        'Content-Type': TYPES[ext] ?? 'application/octet-stream',
        'Content-Disposition': `${TYPES[ext] ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(name)}`,
      });
      upstream.on('error', () => res.destroy());
      return upstream.pipe(res);
    }
  } catch (e) {
    if (e.status === 401) sessions.delete(sid);
    throw e;
  }
  throw new ApiError('Introuvable', 404);
}

export const server = http.createServer((req, res) => handle(req, res).catch(e => {
  if (!(e instanceof ApiError)) console.error(e);
  if (res.headersSent) return res.destroy();
  json(res, e.status ?? 500, { error: e instanceof ApiError ? e.message : 'Erreur interne' });
}));
server.listen(PORT, '127.0.0.1', () => console.log(`Dentapoche PC : http://localhost:${server.address().port}`));
