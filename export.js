// Archive ZIP du dossier complet, écrite au fil de l'eau (sans compression : PDF et JPEG le sont déjà).
import { once } from 'node:events';
import { extname } from 'node:path';
import { crc32 } from 'node:zlib';
import { getFile, reads } from './orqual.js';

const clean = s => String(s ?? '').replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').replace(/^[. ]+|[. ]+$/g, '').slice(0, 100).trim();
const text = html => String(html ?? '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, '')
  .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&amp;/g, '&');
// Point-virgule et BOM : s'ouvre directement dans Excel et LibreOffice en français.
const csv = rows => Buffer.from('\ufeff' + rows.map(r => r.map(v => `"${text(v).replace(/"/g, '""')}"`).join(';')).join('\r\n'));

class Zip {
  constructor(out) { this.out = out; this.offset = 0; this.entries = []; this.names = new Set(); }
  async write(buf) {
    if (this.out.destroyed) throw new Error('téléchargement interrompu');
    this.offset += buf.length;
    if (this.out.write(buf)) return;
    // Le premier événement gagne ; l'abandon retire les écouteurs de l'autre.
    const waiting = new AbortController(), { signal } = waiting;
    try {
      await Promise.race([once(this.out, 'drain', { signal }), once(this.out, 'close', { signal })]);
    } finally { waiting.abort(); }
  }
  async add(dir, base, ext, data) {
    let name = `${dir}${base}${ext}`;
    for (let i = 2; this.names.has(name.toLowerCase()); i++) name = `${dir}${base} (${i})${ext}`;
    this.names.add(name.toLowerCase());
    if (this.offset + data.length > 0xf0000000 || this.entries.length >= 65000) throw new Error('dossier trop volumineux');
    const nameBuf = Buffer.from(name), common = Buffer.alloc(26), d = new Date();
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE(0x800, 2); // noms en UTF-8
    common.writeUInt16LE(d.getHours() << 11 | d.getMinutes() << 5 | d.getSeconds() >> 1, 6);
    common.writeUInt16LE(d.getFullYear() - 1980 << 9 | d.getMonth() + 1 << 5 | d.getDate(), 8);
    common.writeUInt32LE(crc32(data), 10);
    common.writeUInt32LE(data.length, 14);
    common.writeUInt32LE(data.length, 18);
    common.writeUInt16LE(nameBuf.length, 22);
    this.entries.push({ nameBuf, common, offset: this.offset });
    await this.write(Buffer.concat([Buffer.from('PK\x03\x04'), common, nameBuf]));
    await this.write(data);
  }
  async end() {
    const start = this.offset;
    for (const { nameBuf, common, offset } of this.entries) {
      const tail = Buffer.alloc(14);
      tail.writeUInt32LE(offset, 10);
      await this.write(Buffer.concat([Buffer.from('PK\x01\x02\x14\x00'), common, tail, nameBuf]));
    }
    const eocd = Buffer.alloc(22);
    eocd.write('PK\x05\x06', 'latin1');
    eocd.writeUInt16LE(this.entries.length, 8);
    eocd.writeUInt16LE(this.entries.length, 10);
    eocd.writeUInt32LE(this.offset - start, 12);
    eocd.writeUInt32LE(start, 16);
    this.out.end(eocd);
  }
}

async function download(session, path) {
  const res = await getFile(session, path), chunks = [];
  for await (const c of res) chunks.push(c);
  return Buffer.concat(chunks);
}

export async function exportAll(session, res) {
  // Tout ce qui peut échouer globalement est lu avant d'envoyer le moindre octet.
  const data = await reads.patient(session);
  const { practice } = session;
  const canPay = practice.ui_paiements && (data.isResponsable || practice.ui_paiements_enfant);
  const [appointments, payments, notifications] = await Promise.all([
    reads.appointments(session), canPay ? reads.payments(session) : [], reads.notifications(session)]);

  res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="dentapoche.zip"' });
  const zip = new Zip(res), errors = [];
  const who = id => { const p = data.listPatient.find(x => x.idPersonne === id); return p ? `${p.prenom ?? ''} ${p.nom ?? ''}`.trim() : ''; };
  const sorted = l => [...l].sort((a, b) => String(a.date ?? '').localeCompare(String(b.date ?? '')));
  const rdv = [...new Map(appointments.map(r => [r.id ?? JSON.stringify(r), r])).values()];

  await zip.add('', 'rendez-vous', '.csv', csv([['Patient', 'Date', 'Praticien', 'Description', 'Durée (min)', 'Statut'],
    ...sorted(rdv).map(r => [who(r.idPatient), r.date, practice.ui_nom_praticien_rdv ? `${r.nom ?? ''} ${r.prenom ?? ''}`.trim() : practice.nom,
      r.description, r.duree, { 1: 'Arrivé', 4: 'Absent' }[r.statut]])]));
  if (canPay) await zip.add('', 'paiements', '.csv', csv([['Patient', 'Date', 'Libellé', 'Montant', 'Réglé', 'Règlements'],
    ...sorted(payments).map(p => [who(p.idPatient), p.date, p.libelle, p.montant, p.montantRegle,
      (p.listReglement ?? []).map(r => `${r.dateEncPrevu} : ${r.montantRegle} ${r.mode ?? ''}`).join(' | ')])]));
  await zip.add('', 'notifications', '.csv', csv([['Patient', 'Date', 'Titre', 'Message'],
    ...sorted(notifications).map(n => [who(n.idPatient), n.date, n.title, n.body])]));

  for (const p of data.listPatient) {
    const root = clean(who(p.idPersonne)) || `Patient ${p.idPersonne}`;
    const files = [
      ...(p.documents ?? []).map(d => ['Documents', d.url, d, d.convertPdf]),
      ...(p.photos ?? []).map(f => ['Photos/Résultats du traitement', f.photo, f]),
      ...(p.galeriePhotos ?? []).map(f => ['Photos/Galerie', f.photo, f]),
    ].filter(f => f[1]);
    for (const [folder, path, item, pdf] of files) { // un par un, pour ménager le serveur du cabinet
      const base = clean(`${String(item.date ?? '').slice(0, 10)} ${item.libelle ?? ''}`) || 'Sans titre';
      let content;
      try { content = await download(session, path); } catch (e) {
        if (e.status === 401) throw e;
        errors.push(`${root}/${folder}/${base} : ${e.message}`);
        continue;
      }
      await zip.add(`${root}/${folder}/`, base, pdf ? '.pdf' : clean(extname(path)).toLowerCase().replace(/^(?=[^.])/, '.'), content);
    }
  }
  if (errors.length) await zip.add('', 'FICHIERS MANQUANTS', '.txt', Buffer.from('\ufeff' + errors.join('\r\n')));
  await zip.end();
}
