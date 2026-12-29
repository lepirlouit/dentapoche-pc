const $ = s => document.querySelector(s);
const el = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids.filter(k => k != null));
  return n;
};
// Même lecture que l'app : heure locale, avec ou sans « T ».
const toDate = s => s ? new Date(/T/.test(s) ? s : String(s).replace(/-/g, '/')) : new Date(NaN);
const fmt = (s, time) => {
  const d = toDate(s);
  return isNaN(d) ? (s ?? '') : d.toLocaleString('fr-FR', time
    ? { dateStyle: 'full', timeStyle: 'short' } : { dateStyle: 'medium' });
};
const byDate = dir => (a, b) => dir * ((+toDate(a.date) || 0) - (+toDate(b.date) || 0));
const plain = html => new DOMParser().parseFromString(String(html ?? '').replace(/<br\s*\/?>/gi, '\n'), 'text/html').body.textContent;
const fileUrl = (path, pdf) => `/file?path=${encodeURIComponent(path)}${pdf ? '&pdf=1' : ''}`;
const money = v => v == null ? '' : `${Number(v).toFixed(2)} ${state.practice.devise ?? '€'}`;

let state, tab, render = 0;

async function api(name, data) {
  const res = await fetch(`/api/${name}`, data && { method: 'POST', headers: { 'X-Dentapoche': '1' }, body: JSON.stringify(data) });
  const out = await res.json();
  if (!res.ok) {
    if (res.status === 401 && name !== 'login') showLogin();
    throw new Error(out.error);
  }
  return out;
}
// Garde les listes en mémoire pour ne pas réinterroger le cabinet à chaque onglet.
const load = name => state.cache[name] ??= api(name).catch(e => { delete state.cache[name]; throw e; });
const mine = list => list.filter(i => i.idPatient == null || i.idPatient === state.patient.idPersonne);

const table = (heads, rows) => rows.length
  ? el('table', {}, el('thead', {}, el('tr', {}, ...heads.map(h => el('th', { textContent: h })))),
      el('tbody', {}, ...rows.map(r => el('tr', {}, ...r.map(c => el('td', {}, c ?? ''))))))
  : el('p', { className: 'muted', textContent: 'Rien à afficher.' });
const section = (title, ...kids) => el('section', {}, el('h2', { textContent: title }), ...kids);
const link = (text, path, pdf) => el('a', { href: fileUrl(path, pdf), target: '_blank', rel: 'noopener', textContent: text });

function photos(list) {
  list = list.filter(p => p.photo);
  if (!list.length) return el('p', { className: 'muted', textContent: 'Aucune photo.' });
  return el('div', { className: 'photos' }, ...list.map(p => {
    const label = [p.libelle, fmt(p.date)].filter(Boolean).join(' – ') || 'Photo';
    if (!/\.(jpe?g|png)$/i.test(p.photo)) return el('figure', {}, link(label, p.photo));
    const thumb = p.photo.replace(/(\.\w+)$/, '-400$1');
    const a = link('', p.photo);
    const img = el('img', { src: fileUrl(thumb), alt: label, loading: 'lazy' });
    img.addEventListener('error', () => { img.src = fileUrl(p.photo); }, { once: true });
    a.append(img);
    return el('figure', {}, a, el('figcaption', { textContent: label }));
  }));
}

const STATUS = { 1: 'Arrivé', 4: 'Absent' };
const views = {
  'Rendez-vous': async () => {
    const all = mine(await load('appointments'));
    const list = [...new Map(all.map(r => [r.id ?? JSON.stringify(r), r])).values()];
    const today = new Date().setHours(0, 0, 0, 0);
    const rows = l => table(['Date', 'Praticien', 'Description', 'Durée', 'Statut'], l.map(r => [
      fmt(r.date, true),
      state.practice.ui_nom_praticien_rdv ? `Dr ${r.nom ?? ''} ${r.prenom ?? ''}` : state.practice.nom,
      plain(r.description), r.duree ? `${r.duree} min` : '', STATUS[r.statut]]));
    return [section('À venir', rows(list.filter(r => toDate(r.date) >= today).sort(byDate(1)))),
      section('Passés', rows(list.filter(r => !(toDate(r.date) >= today)).sort(byDate(-1))))];
  },
  Documents: async () => [section('Documents', table(['Date', 'Document'],
    [...state.patient.documents ?? []].sort(byDate(-1)).map(d => [fmt(d.date), d.url ? link(d.libelle || 'Document', d.url, d.convertPdf) : d.libelle])))],
  Photos: async () => [section('Résultats du traitement', photos(state.patient.photos ?? [])),
    section('Galerie', photos([...state.patient.galeriePhotos ?? []].sort(byDate(-1))))],
  Paiements: async () => [section('Échéances', el('p', { textContent: `Solde : ${money(state.patient.solde)}` }),
    table(['Date', 'Libellé', 'Montant', 'Réglé', 'Règlements'], mine(await load('payments')).sort(byDate(-1)).map(p => [
      fmt(p.date), p.libelle, money(p.montant), money(p.montantRegle),
      (p.listReglement ?? []).map(r => `${fmt(r.dateEncPrevu)} : ${money(r.montantRegle)} ${r.mode ?? ''}`).join(' ; ')])))],
  Notifications: async () => [section('Notifications', ...mine(await load('notifications')).sort(byDate(-1)).map(n =>
    el('article', {}, el('strong', { textContent: n.title ?? '' }), el('div', { className: 'muted', textContent: fmt(n.date) }),
      el('p', { textContent: plain(n.body) }))))],
};

async function show(name) {
  tab = name;
  const run = ++render;
  const canPay = state.practice.ui_paiements && (state.data.isResponsable || state.practice.ui_paiements_enfant);
  $('#tabs').replaceChildren(...Object.keys(views).filter(v => v !== 'Paiements' || canPay).map(v => {
    const b = el('button', { textContent: v, onclick: () => show(v) });
    if (v === name) b.setAttribute('aria-current', 'page');
    return b;
  }));
  $('#content').replaceChildren(el('p', { className: 'muted', textContent: 'Chargement…' }));
  let nodes;
  try { nodes = await views[name](); } catch (e) { nodes = [el('p', { className: 'error', textContent: e.message })]; }
  if (run === render) $('#content').replaceChildren(...nodes);
}

function showLogin() {
  render++;
  state = undefined;
  $('#content').replaceChildren();
  $('#main').hidden = true;
  $('#login').hidden = false;
  $('#login').code.value = localStorage.getItem('code') ?? '';
}

async function start() {
  const [practice, data] = await Promise.all([api('practice'), api('patient')]);
  if (!data.listPatient?.length) throw new Error('Aucun dossier patient reçu.');
  const index = Math.max(0, data.listPatient.findIndex(p => p.perType !== 0));
  state = { practice, data, patient: data.listPatient[index], cache: {} };
  $('#practice').textContent = practice.nom ?? 'Dentapoche';
  $('#patient').replaceChildren(...data.listPatient.map((p, i) => el('option', { value: i, textContent: `${p.prenom ?? ''} ${p.nom ?? ''}` })));
  $('#patient').value = index;
  $('#login').hidden = true;
  $('#main').hidden = false;
  show('Rendez-vous');
}

$('#login').addEventListener('submit', async e => {
  e.preventDefault();
  const form = e.target, button = form.querySelector('button'), error = form.querySelector('.error');
  error.textContent = '';
  button.disabled = true;
  try {
    await api('login', Object.fromEntries(new FormData(form)));
    localStorage.setItem('code', form.code.value.trim());
    form.password.value = '';
    await start();
  } catch (err) { error.textContent = err.message; } finally { button.disabled = false; }
});
$('#patient').addEventListener('change', e => { state.patient = state.data.listPatient[e.target.value]; show(tab); });
$('#export').addEventListener('click', async e => {
  const button = e.target, status = $('#export-status');
  button.disabled = true;
  status.className = 'muted';
  status.textContent = 'Préparation…';
  try {
    const res = await fetch('/api/export');
    if (!res.ok) {
      if (res.status === 401) showLogin();
      throw new Error((await res.json()).error);
    }
    const chunks = [];
    let size = 0;
    for (const reader = res.body.getReader(); ;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.length;
      status.textContent = `${(size / 1e6).toFixed(1)} Mo reçus…`;
    }
    const zip = new Blob(chunks, { type: 'application/zip' });
    const url = URL.createObjectURL(zip);
    el('a', { href: url, download: `dentapoche-${new Date().toLocaleDateString('sv')}.zip` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    // La liste des fichiers manquants, s'il y en a une, est la dernière entrée de l'archive.
    const incomplete = (await zip.slice(-100).text()).includes('FICHIERS MANQUANTS.txt');
    status.textContent = incomplete ? 'Terminé, mais incomplet : voir « FICHIERS MANQUANTS.txt »' : 'Terminé';
    if (incomplete) status.className = 'error';
  } catch (err) {
    status.className = 'error';
    status.textContent = `Échec du téléchargement : ${err.message}`;
  } finally { button.disabled = false; }
});
$('#logout').addEventListener('click', async () => { await api('logout', {}).catch(() => {}); showLogin(); });
start().catch(e => { showLogin(); if (e.message !== 'Non connecté') $('.error').textContent = e.message; });
