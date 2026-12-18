'use strict';
/*
 * ZIP packen und entpacken – ohne npm-Abhängigkeiten (nur zlib aus Node).
 * Schreiben: Deflate, UTF-8-Namen, Datendeskriptor (Streaming, große Dateien ohne Arbeitsspeicher-Last).
 * Lesen: zentrales Verzeichnis, ZIP64, Deflate/Stored, CP437-Namen (ältere Windows-Zips), Unicode-Pfad-Feld.
 * Teil des AB-Dateibrowsers (Andreas Beyer).
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const zlib = require('zlib');
const { pipeline } = require('stream/promises');
const { Transform, Writable } = require('stream');

class ZipFehler extends Error { constructor(text) { super(text); this.code = 400; } }

// bereits komprimierte Formate nur speichern (spart Zeit, Deflate bringt dort nichts)
const GEPACKT = new Set(['.zip', '.7z', '.rar', '.gz', '.bz2', '.xz', '.jpg', '.jpeg', '.png', '.gif', '.webp', '.heic', '.mp3', '.m4a', '.aac', '.ogg', '.mp4', '.mov', '.mkv', '.avi', '.webm', '.docx', '.xlsx', '.pptx', '.odt', '.ods', '.jar', '.apk']);

function dosZeit(d) {
  const j = Math.max(1980, d.getFullYear());
  return { zeit: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), datum: ((j - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate() };
}
function ausDos(datum, zeit) {
  if (!datum) return null;
  return new Date(((datum >> 9) & 0x7f) + 1980, ((datum >> 5) & 0x0f) - 1, datum & 0x1f, (zeit >> 11) & 0x1f, (zeit >> 5) & 0x3f, (zeit & 0x1f) * 2);
}

// ---------- Packen ----------
async function sammle(quellen) {
  // quellen: absolute Pfade (Dateien/Ordner). Einträge relativ zum jeweiligen Elternordner.
  const liste = [];
  async function lauf(abs, rel) {
    const st = await fsp.lstat(abs);
    if (st.isSymbolicLink()) return;
    if (st.isDirectory()) {
      liste.push({ abs, rel: rel + '/', ordner: true, mtime: st.mtime, groesse: 0 });
      const kinder = await fsp.readdir(abs);
      kinder.sort((a, b) => a.localeCompare(b, 'de'));
      for (const k of kinder) await lauf(path.join(abs, k), rel + '/' + k);
    } else if (st.isFile()) liste.push({ abs, rel, ordner: false, mtime: st.mtime, groesse: st.size });
  }
  for (const q of quellen) await lauf(q, path.basename(q));
  return liste;
}

async function packe(quellen, zielDatei) {
  const eintraege = await sammle(quellen);
  if (!eintraege.length) throw new ZipFehler('Nichts zum Packen gefunden.');
  if (eintraege.length > 65000) throw new ZipFehler('Zu viele Dateien für ein ZIP (höchstens 65.000).');
  const summe = eintraege.reduce((s, e) => s + e.groesse, 0);
  if (summe > 3.9e9 || eintraege.some(e => e.groesse > 3.9e9)) throw new ZipFehler('Zu groß: ZIP-Dateien über 4 GB werden noch nicht unterstützt.');
  const tmp = zielDatei + '.ab-tmp';
  const aus = fs.createWriteStream(tmp);
  let pos = 0;
  const schreib = buf => new Promise((ok, nein) => { pos += buf.length; aus.write(buf, e => e ? nein(e) : ok()); });
  const zentral = [];
  try {
    for (const e of eintraege) {
      const name = Buffer.from(e.rel, 'utf8');
      const methode = e.ordner || GEPACKT.has(path.extname(e.abs).toLowerCase()) ? 0 : 8;
      const { zeit, datum } = dosZeit(e.mtime);
      const flags = 0x0800 | (e.ordner ? 0 : 0x0008);               // UTF-8, Datendeskriptor
      const kopf = Buffer.alloc(30);
      kopf.writeUInt32LE(0x04034b50, 0); kopf.writeUInt16LE(20, 4); kopf.writeUInt16LE(flags, 6); kopf.writeUInt16LE(methode, 8);
      kopf.writeUInt16LE(zeit, 10); kopf.writeUInt16LE(datum, 12); kopf.writeUInt16LE(name.length, 26);
      const offset = pos;
      await schreib(Buffer.concat([kopf, name]));
      let crc = 0, roh = 0, gepackt = 0;
      if (!e.ordner) {
        const zaehle = new Transform({ transform(c, _, cb) { crc = zlib.crc32(c, crc); roh += c.length; cb(null, c); } });
        const senke = new Writable({ write(c, _, cb) { gepackt += c.length; pos += c.length; aus.write(c, cb); } });
        const kette = [fs.createReadStream(e.abs), zaehle];
        if (methode === 8) kette.push(zlib.createDeflateRaw({ level: 6 }));
        kette.push(senke);
        await pipeline(...kette);
        const dd = Buffer.alloc(16);
        dd.writeUInt32LE(0x08074b50, 0); dd.writeUInt32LE(crc >>> 0, 4); dd.writeUInt32LE(gepackt, 8); dd.writeUInt32LE(roh, 12);
        await schreib(dd);
      }
      zentral.push({ name, methode, flags, zeit, datum, crc: crc >>> 0, gepackt, roh, offset, ordner: e.ordner });
      if (pos > 4.2e9) throw new ZipFehler('Zu groß: ZIP-Dateien über 4 GB werden noch nicht unterstützt.');
    }
    const cdStart = pos;
    for (const z of zentral) {
      const k = Buffer.alloc(46);
      k.writeUInt32LE(0x02014b50, 0); k.writeUInt16LE(0x0314, 4); k.writeUInt16LE(20, 6); k.writeUInt16LE(z.flags, 8); k.writeUInt16LE(z.methode, 10);
      k.writeUInt16LE(z.zeit, 12); k.writeUInt16LE(z.datum, 14); k.writeUInt32LE(z.crc, 16); k.writeUInt32LE(z.gepackt, 20); k.writeUInt32LE(z.roh, 24);
      k.writeUInt16LE(z.name.length, 28);
      k.writeUInt32LE(z.ordner ? 0x10 : 0x20, 38);                     // DOS-Attribut Ordner/Archiv
      k.writeUInt32LE(z.offset, 42);
      await schreib(Buffer.concat([k, z.name]));
    }
    const ende = Buffer.alloc(22);
    ende.writeUInt32LE(0x06054b50, 0); ende.writeUInt16LE(zentral.length, 8); ende.writeUInt16LE(zentral.length, 10);
    ende.writeUInt32LE(pos - cdStart, 12); ende.writeUInt32LE(cdStart, 16);
    await schreib(ende);
    await new Promise((ok, nein) => aus.end(e => e ? nein(e) : ok()));
    await fsp.rename(tmp, zielDatei);
    return { pfad: zielDatei, anzahl: eintraege.filter(e => !e.ordner).length, groesse: pos };
  } catch (err) {
    aus.destroy(); await fsp.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

// ---------- Lesen ----------
const CP437 = 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ';
// ohne UTF-8-Kennzeichen: gültiges UTF-8 mit Umlauten (Linux/macOS-Zips) als UTF-8, sonst CP437 (ältere Windows-Zips)
const utf8Dek = new TextDecoder('utf-8', { fatal: true });
const altName = buf => { if (buf.some(b => b > 127)) { try { return utf8Dek.decode(buf); } catch (e) {} } return cp437(buf); };
const cp437 = buf => { let s = ''; for (const b of buf) s += b < 128 ? String.fromCharCode(b) : CP437[b - 128]; return s; };

async function leseVerzeichnis(datei) {
  const fh = await fsp.open(datei, 'r');
  try {
    const { size } = await fh.stat();
    if (size < 22) throw new ZipFehler('Keine gültige ZIP-Datei.');
    const lang = Math.min(size, 65557);
    const schwanz = Buffer.alloc(lang);
    await fh.read(schwanz, 0, lang, size - lang);
    let e = -1;
    for (let i = lang - 22; i >= 0; i--) if (schwanz.readUInt32LE(i) === 0x06054b50) { e = i; break; }
    if (e < 0) throw new ZipFehler('Keine gültige ZIP-Datei (Verzeichnis nicht gefunden).');
    let anzahl = schwanz.readUInt16LE(e + 10), cdGroesse = schwanz.readUInt32LE(e + 12), cdStart = schwanz.readUInt32LE(e + 16);
    if (e >= 20 && schwanz.readUInt32LE(e - 20) === 0x07064b50) {   // ZIP64
      const loc = Number(schwanz.readBigUInt64LE(e - 12));
      const z64 = Buffer.alloc(56); await fh.read(z64, 0, 56, loc);
      if (z64.readUInt32LE(0) === 0x06064b50) { anzahl = Number(z64.readBigUInt64LE(32)); cdGroesse = Number(z64.readBigUInt64LE(40)); cdStart = Number(z64.readBigUInt64LE(48)); }
    }
    if (cdGroesse > 200e6) throw new ZipFehler('ZIP-Verzeichnis ist zu groß.');
    const cd = Buffer.alloc(cdGroesse); await fh.read(cd, 0, cdGroesse, cdStart);
    const liste = []; let p = 0;
    for (let n = 0; n < anzahl && p + 46 <= cd.length; n++) {
      if (cd.readUInt32LE(p) !== 0x02014b50) throw new ZipFehler('ZIP-Verzeichnis ist beschädigt.');
      const flags = cd.readUInt16LE(p + 8), methode = cd.readUInt16LE(p + 10), zeit = cd.readUInt16LE(p + 12), datum = cd.readUInt16LE(p + 14);
      const crc = cd.readUInt32LE(p + 16);
      let gepackt = cd.readUInt32LE(p + 20), roh = cd.readUInt32LE(p + 24);
      const nl = cd.readUInt16LE(p + 28), xl = cd.readUInt16LE(p + 30), kl = cd.readUInt16LE(p + 32);
      const attr = cd.readUInt32LE(p + 38);
      let offset = cd.readUInt32LE(p + 42);
      const nameRoh = cd.subarray(p + 46, p + 46 + nl);
      let name = flags & 0x0800 ? nameRoh.toString('utf8') : altName(nameRoh);
      const extra = cd.subarray(p + 46 + nl, p + 46 + nl + xl);
      for (let x = 0; x + 4 <= extra.length;) {
        const id = extra.readUInt16LE(x), l = extra.readUInt16LE(x + 2), d = extra.subarray(x + 4, x + 4 + l);
        if (id === 0x0001) {                                          // ZIP64-Größen
          let q = 0;
          if (roh === 0xffffffff && q + 8 <= l) { roh = Number(d.readBigUInt64LE(q)); q += 8; }
          if (gepackt === 0xffffffff && q + 8 <= l) { gepackt = Number(d.readBigUInt64LE(q)); q += 8; }
          if (offset === 0xffffffff && q + 8 <= l) { offset = Number(d.readBigUInt64LE(q)); q += 8; }
        } else if (id === 0x7075 && l > 5 && !(flags & 0x0800)) name = d.subarray(5).toString('utf8');  // Unicode-Pfad (7-Zip, WinRAR)
        x += 4 + l;
      }
      const ordner = name.endsWith('/') || name.endsWith('\\') || (attr & 0x10) !== 0 && roh === 0;
      liste.push({ name, ordner, methode, verschluesselt: (flags & 1) !== 0, crc, gepackt, roh, offset, geaendert: ausDos(datum, zeit) });
      p += 46 + nl + xl + kl;
    }
    return liste;
  } finally { await fh.close(); }
}

async function inhalt(datei) {
  const l = await leseVerzeichnis(datei);
  return {
    eintraege: l.slice(0, 2000).map(e => ({ name: e.name.replace(/\\/g, '/'), ordner: e.ordner, groesse: e.roh, gepackt: e.gepackt, geaendert: e.geaendert ? e.geaendert.getTime() : null, verschluesselt: e.verschluesselt })),
    anzahl: l.filter(e => !e.ordner).length, gesamt: l.reduce((s, e) => s + e.roh, 0), gekuerzt: l.length > 2000
  };
}

// sichere relative Teile: keine Laufwerke, kein "..", unzulässige Windows-Zeichen ersetzen
function sichereTeile(name) {
  const teile = name.replace(/\\/g, '/').split('/').filter(t => t && t !== '.');
  if (teile.some(t => t === '..')) return null;
  return teile.map(t => {
    t = t.replace(/[<>:"|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '');
    if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(t)) t = '_' + t;
    return t || '_';
  });
}

async function datenStrom(datei, e) {
  const kopf = Buffer.alloc(30);
  const fh = await fsp.open(datei, 'r');
  try { await fh.read(kopf, 0, 30, e.offset); } finally { await fh.close(); }
  if (kopf.readUInt32LE(0) !== 0x04034b50) throw new ZipFehler(`Beschädigter Eintrag: ${e.name}`);
  const start = e.offset + 30 + kopf.readUInt16LE(26) + kopf.readUInt16LE(28);
  return fs.createReadStream(datei, { start, end: start + e.gepackt - 1 });
}

async function entpackeEintrag(datei, e, ziel) {
  if (e.verschluesselt) throw new ZipFehler(`„${e.name}“ ist mit Kennwort geschützt. Verschlüsselte ZIPs werden nicht unterstützt.`);
  if (e.methode !== 0 && e.methode !== 8) throw new ZipFehler(`„${e.name}“ nutzt ein nicht unterstütztes Packverfahren (${e.methode}).`);
  let crc = 0;
  const pruefe = new Transform({ transform(c, _, cb) { crc = zlib.crc32(c, crc); cb(null, c); } });
  const kette = [];
  if (e.gepackt > 0) kette.push(await datenStrom(datei, e)); else kette.push(require('stream').Readable.from([]));
  if (e.methode === 8 && e.gepackt > 0) kette.push(zlib.createInflateRaw());
  kette.push(pruefe, fs.createWriteStream(ziel, { flags: 'wx' }));
  await pipeline(...kette);
  if ((crc >>> 0) !== e.crc) { await fsp.rm(ziel, { force: true }); throw new ZipFehler(`Prüfsumme falsch, Datei beschädigt: ${e.name}`); }
  if (e.geaendert) await fsp.utimes(ziel, e.geaendert, e.geaendert).catch(() => {});
}

// zielOrdner muss existieren. Konflikte auf oberster Ebene bekommen einen freien Namen ("x (2)").
// freierName(ordner, name) wird vom Server übergeben. Rückgabe: neu angelegte Einträge der obersten Ebene.
async function entpacke(datei, zielOrdner, freierName) {
  const liste = await leseVerzeichnis(datei);
  if (liste.some(e => e.verschluesselt)) throw new ZipFehler('Dieses ZIP ist mit Kennwort geschützt. Verschlüsselte ZIPs werden nicht unterstützt.');
  const oben = new Map();          // oberster Name im ZIP -> tatsächlicher Pfad
  let anzahl = 0;
  const basis = path.resolve(zielOrdner);
  for (const e of liste) {
    const teile = sichereTeile(e.name);
    if (!teile || !teile.length) continue;                     // unsichere Pfade überspringen
    if (!oben.has(teile[0])) oben.set(teile[0], await freierName(basis, teile[0]));
    const ziel = path.join(oben.get(teile[0]), ...teile.slice(1));
    if (!ziel.startsWith(basis + path.sep)) continue;
    if (e.ordner) { await fsp.mkdir(ziel, { recursive: true }); continue; }
    await fsp.mkdir(path.dirname(ziel), { recursive: true });
    await entpackeEintrag(datei, e, ziel);
    anzahl++;
  }
  return { anzahl, neu: [...oben.values()] };
}

// einzelne Datei aus dem ZIP als Strom (für die Vorschau)
async function eintragStrom(datei, name) {
  const e = (await leseVerzeichnis(datei)).find(x => x.name.replace(/\\/g, '/') === name && !x.ordner);
  if (!e) throw new ZipFehler('Eintrag nicht im ZIP gefunden.');
  if (e.verschluesselt) throw new ZipFehler('Eintrag ist mit Kennwort geschützt.');
  if (e.roh > 200e6) throw new ZipFehler('Für die Vorschau zu groß. Bitte entpacken.');
  const s = e.gepackt > 0 ? await datenStrom(datei, e) : require('stream').Readable.from([]);
  return { strom: e.methode === 8 && e.gepackt > 0 ? s.pipe(zlib.createInflateRaw()) : s, groesse: e.roh };
}

// ganze kleine ZIPs (Office-Dateien) im Speicher lesen und neu schreiben
async function leseAlle(datei, nurNamen) {
  const liste = await leseVerzeichnis(datei);
  const fh = await fsp.open(datei, 'r'); const aus = [];
  try {
    for (const e of liste) {
      if (nurNamen && !nurNamen(e.name)) { aus.push({ name: e.name, geaendert: e.geaendert, ordner: e.ordner, daten: null }); continue; }
      if (e.verschluesselt) throw new ZipFehler('Die Datei ist mit Kennwort geschützt.');
      if (e.roh > 300e6) throw new ZipFehler('Eintrag zu groß: ' + e.name);
      let daten = Buffer.alloc(0);
      if (!e.ordner && e.gepackt > 0) {
        const kopf = Buffer.alloc(30); await fh.read(kopf, 0, 30, e.offset);
        const start = e.offset + 30 + kopf.readUInt16LE(26) + kopf.readUInt16LE(28);
        const roh = Buffer.alloc(e.gepackt); await fh.read(roh, 0, e.gepackt, start);
        daten = e.methode === 8 ? zlib.inflateRawSync(roh) : e.methode === 0 ? roh : (() => { throw new ZipFehler('Nicht unterstütztes Packverfahren.'); })();
      }
      aus.push({ name: e.name, geaendert: e.geaendert, ordner: e.ordner, daten });
    }
  } finally { await fh.close(); }
  return aus;
}
function schreibeAlle(eintraege) {
  const teile = [], zentral = []; let pos = 0;
  for (const e of eintraege) {
    const name = Buffer.from(e.name, 'utf8'); const daten = e.daten || Buffer.alloc(0);
    const speichern = e.ordner || e.name === 'mimetype' || daten.length < 64;
    const gepackt = speichern ? daten : zlib.deflateRawSync(daten, { level: 6 });
    const crc = zlib.crc32(daten) >>> 0; const { zeit, datum } = dosZeit(e.geaendert || new Date());
    const k = Buffer.alloc(30);
    k.writeUInt32LE(0x04034b50, 0); k.writeUInt16LE(20, 4); k.writeUInt16LE(0x0800, 6); k.writeUInt16LE(speichern ? 0 : 8, 8);
    k.writeUInt16LE(zeit, 10); k.writeUInt16LE(datum, 12); k.writeUInt32LE(crc, 14); k.writeUInt32LE(gepackt.length, 18); k.writeUInt32LE(daten.length, 22); k.writeUInt16LE(name.length, 26);
    zentral.push({ name, methode: speichern ? 0 : 8, zeit, datum, crc, gepackt: gepackt.length, roh: daten.length, offset: pos, ordner: e.ordner });
    teile.push(k, name, gepackt); pos += 30 + name.length + gepackt.length;
  }
  const cdStart = pos;
  for (const z of zentral) {
    const k = Buffer.alloc(46);
    k.writeUInt32LE(0x02014b50, 0); k.writeUInt16LE(0x0314, 4); k.writeUInt16LE(20, 6); k.writeUInt16LE(0x0800, 8); k.writeUInt16LE(z.methode, 10);
    k.writeUInt16LE(z.zeit, 12); k.writeUInt16LE(z.datum, 14); k.writeUInt32LE(z.crc, 16); k.writeUInt32LE(z.gepackt, 20); k.writeUInt32LE(z.roh, 24);
    k.writeUInt16LE(z.name.length, 28); k.writeUInt32LE(z.ordner ? 0x10 : 0x20, 38); k.writeUInt32LE(z.offset, 42);
    teile.push(k, z.name); pos += 46 + z.name.length;
  }
  const ende = Buffer.alloc(22);
  ende.writeUInt32LE(0x06054b50, 0); ende.writeUInt16LE(zentral.length, 8); ende.writeUInt16LE(zentral.length, 10); ende.writeUInt32LE(pos - cdStart, 12); ende.writeUInt32LE(cdStart, 16);
  teile.push(ende);
  return Buffer.concat(teile);
}

module.exports = { packe, inhalt, entpacke, eintragStrom, leseAlle, schreibeAlle, ZipFehler };
