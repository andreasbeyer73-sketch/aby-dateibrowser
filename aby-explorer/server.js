'use strict';
/*
 * AB-Dateibrowser – lokale Explorer-Ausgabe (Entwurf 0.1)
 * Entwickler: Andreas Beyer
 *
 * Start: node server.js   → öffnet http://127.0.0.1:8091
 * Läuft nur auf dem eigenen Rechner (lauscht ausschließlich auf 127.0.0.1).
 * Keine npm-Abhängigkeiten. Daten (Farben, Favoriten, Vorlagen, Papierkorb) in daten/.
 */
const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const zip = require('./zip');
const eig = require('./eigenschaften');
const volltext = require('./volltext');

const VERSION = '0.6 (Entwurf)';
let PORT = parseInt(process.env.AB_PORT || '8091', 10);
const WIN = process.platform === 'win32';
const PROGRAMM = path.join(__dirname, 'programm');
// Programmfenster (Setup-Version): Daten im Benutzerprofil, z. B. %LOCALAPPDATA%\AB-Dateibrowser\daten
const DATEN = process.env.AB_DATEN ? path.resolve(process.env.AB_DATEN) : path.join(__dirname, 'daten');
const AUTO_ENDE = process.argv.includes('--auto-ende');      // beendet sich, wenn kein Fenster mehr offen ist
const PORT_SUCHE = process.argv.includes('--port-suche');    // Port belegt: nächsten freien nehmen (8091…8110)
if (process.env.AB_LOG) {
  const logDatei = path.resolve(process.env.AB_LOG);
  try { if (fs.statSync(logDatei).size > 1e6) fs.renameSync(logDatei, logDatei + '.alt'); } catch (e) {}
  const schreibe = (...a) => { try { fs.appendFileSync(logDatei, new Date().toISOString() + ' ' + a.map(x => x instanceof Error ? x.stack : typeof x === 'string' ? x : JSON.stringify(x)).join(' ') + '\n'); } catch (e) {} };
  console.log = schreibe; console.error = schreibe;
}
let letzteAnfrage = Date.now();
const META_DATEI = path.join(DATEN, 'meta.json');
const PK_ORDNER = path.join(DATEN, 'papierkorb');
const PK_INDEX = path.join(DATEN, 'papierkorb.json');
fs.mkdirSync(PK_ORDNER, { recursive: true });

class Fehler extends Error { constructor(code, text) { super(text); this.code = code; } }

// ---------- Hilfen ----------
const leseJson = (d, s) => { try { return JSON.parse(fs.readFileSync(d, 'utf8').replace(/^\uFEFF/, '')); } catch (e) { return s; } };
async function schreibeJson(d, obj) { const t = d + '.tmp'; await fsp.writeFile(t, JSON.stringify(obj, null, 2), 'utf8'); await fsp.rename(t, d); }
const schluessel = p => WIN ? p.toLowerCase() : p;

const STANDARD_VORLAGEN = [
  { name: 'Personal', farbe: '#1E88E5', symbol: '👥' }, { name: 'Verträge', farbe: '#5E35B1', symbol: '📄' },
  { name: 'Kunden', farbe: '#00897B', symbol: '👤' }, { name: 'Angebote', farbe: '#FB8C00', symbol: '🏷️' },
  { name: 'Rechnungen', farbe: '#43A047', symbol: '🧮' }, { name: 'Schulungen', farbe: '#FDD835', symbol: '🎓' },
  { name: 'Sicherheit', farbe: '#E53935', symbol: '🛡️' }, { name: 'Wichtig', farbe: '#D81B60', symbol: '⭐' },
  { name: 'Erledigt', farbe: '#757575', symbol: '✔' }, { name: 'Archiv', farbe: '#6D4C41', symbol: '📚' }
];
const STANDARD_DOKUMENTARTEN = ['Urlaubsantrag', 'Urlaubstag', 'Krankmeldung', 'Stundenzettel', 'Arbeitsvertrag', 'Rechnung', 'Angebot', 'Lieferschein', 'Schriftverkehr', 'Foto', 'Sonstiges'];
let meta = Object.assign({ farben: {}, favoriten: [], vorlagen: STANDARD_VORLAGEN, dokumentarten: STANDARD_DOKUMENTARTEN, muster: [], einst: {} }, leseJson(META_DATEI, {}));
const HELFER = path.join(__dirname, 'helfer', 'ab-helfer.exe');
const helferDa = () => WIN && fs.existsSync(HELFER);
meta.einst = Object.assign({ papierkorb: helferDa() ? 'windows' : 'eigen', explorerFarben: true }, meta.einst || {});
// Vorhandene Vorlagen aus dem Programm „Ordner einfärben“ einmalig übernehmen
(function vorlagenImport() {
  if (meta.ordnerFarbeImportiert || !process.env.APPDATA) return;
  const datei = path.join(process.env.APPDATA, 'OrdnerFarbe', 'vorlagen.txt'); if (!fs.existsSync(datei)) return;
  try {
    const aus = codes => String(codes || '').split('-').filter(Boolean).map(h => String.fromCodePoint(parseInt(h, 16))).join('');
    const l = fs.readFileSync(datei, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).filter(z => z && !z.startsWith('#')).map(z => z.split('\t')).filter(f => f.length >= 7)
      .map(f => ({ name: f[0], farbe: f[1], symbol: f[2] === 'Keins' ? '' : aus(f[3]), symbolfarbe: f[4].toLowerCase(), fett: f[5] === '1', notiz: f[6] }));
    const namen = new Set(meta.vorlagen.map(v => v.name.toLowerCase()));
    meta.vorlagen = meta.vorlagen.concat(l.filter(v => !namen.has(v.name.toLowerCase())));
    meta.ordnerFarbeImportiert = true; fs.writeFileSync(META_DATEI, JSON.stringify(meta, null, 2));
    console.log(`${l.length} Vorlagen aus „Ordner einfärben“ übernommen.`);
  } catch (e) { console.error('Vorlagen-Import:', e.message); }
})();
// Vorlagen des AB-Dateibrowsers auch dem Fenster „Ordner einfärben“ (Rechtsklick im Windows-Explorer) geben:
// gleichnamige Einträge in %APPDATA%\OrdnerFarbe\vorlagen.txt werden aktualisiert, neue angehängt, andere bleiben.
function vorlagenNachOrdnerFarbe() {
  if (!WIN || !process.env.APPDATA) return;
  try {
    const ordner = path.join(process.env.APPDATA, 'OrdnerFarbe'), datei = path.join(ordner, 'vorlagen.txt');
    const sauber = t => String(t || '').replace(/[\t\r\n]+/g, ' ');
    const typ = { keins: 'Keins', glyph: 'Glyph', emoji: 'Emoji', text: 'Text' };
    const sf = { auto: 'Auto', weiss: 'Weiss', dunkel: 'Dunkel', ton: 'Ton' };
    const zeile = v => [sauber(v.name), /^#[0-9a-f]{6}$/i.test(v.farbe) ? v.farbe.toUpperCase() : '#F4C542', typ[symbolTyp(v.symbol)], zuCodes(v.symbol), sf[String(v.symbolfarbe || 'auto').toLowerCase()] || 'Auto', v.fett === false ? '0' : '1', sauber(v.notiz)].join('\t');
    let alt = [];
    if (fs.existsSync(datei)) alt = fs.readFileSync(datei, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).filter(z => z && !z.startsWith('#'));
    const ab = new Map(meta.vorlagen.filter(v => v && v.name).map(v => [v.name.toLowerCase(), v]));
    const raus = alt.map(z => { const n = z.split('\t')[0].toLowerCase(); if (ab.has(n)) { const v = ab.get(n); ab.delete(n); return zeile(v); } return z; });
    for (const v of ab.values()) raus.push(zeile(v));
    fs.mkdirSync(ordner, { recursive: true });
    fs.writeFileSync(datei, '\uFEFF# Name\tFarbe\tTyp\tSymbol\tSymbolfarbe\tFett\tTooltip\r\n' + raus.join('\r\n') + '\r\n', 'utf8');
  } catch (e) { console.error('Vorlagen für „Ordner einfärben“:', e.message); }
}
function helfer(args) {
  // Lange Pfadlisten (Windows erlaubt höchstens 32 767 Zeichen je Befehlszeile) über eine Listendatei übergeben
  let liste = null;
  if (args.join(' ').length > 6000) {
    const ab = args.indexOf('--') >= 0 ? args.indexOf('--') + 1 : 1;
    liste = path.join(DATEN, `helfer-liste-${process.pid}-${Date.now()}.txt`);
    fs.writeFileSync(liste, args.slice(ab).join('\r\n'), 'utf8');
    args = args.slice(0, ab).concat('--liste=' + liste);
  }
  return new Promise(ok_ => {
    const ok = r => { if (liste) fs.rm(liste, { force: true }, () => {}); ok_(r); };
    execFile(HELFER, args, { windowsHide: true, encoding: 'utf8', maxBuffer: 4e6, timeout: 30 * 60000 }, (err, out, fehl) => {
      const zeilen = String(out || '').split(/\r?\n/).filter(Boolean).map(z => z.split('\t'));
      const fehler = zeilen.filter(z => z[0] === 'FEHLER').map(z => `${path.basename(z[1])}: ${z[2] || 'Fehler'}`);
      const ok_ = zeilen.filter(z => z[0] === 'OK').map(z => z[1]);
      if (err && !zeilen.length) fehler.push('Hilfsprogramm: ' + (String(fehl || '').trim() || err.message));
      ok({ ok: ok_, fehler });
    });
  });
}
const symbolTyp = s => !s ? 'keins' : /^[\uE000-\uF8FF]$/.test(s) ? 'glyph' : /^[\p{L}\p{N}]{1,4}$/u.test(s) ? 'text' : 'emoji';
const zuCodes = s => [...String(s || '')].map(c => c.codePointAt(0).toString(16).toUpperCase()).join('-');
async function iconAusIni(ordner) {
  try {
    const roh = await fsp.readFile(path.join(ordner, 'desktop.ini'));
    const txt = roh[0] === 0xFF && roh[1] === 0xFE ? roh.toString('utf16le') : roh.toString('utf8');
    const m = /^\s*IconResource\s*=\s*(\.ordnerfarbe_[^,\r\n]+\.ico)/im.exec(txt); return m ? path.join(ordner, m[1].trim()) : null;
  } catch (e) { return null; }
}
const speichereMeta = () => schreibeJson(META_DATEI, meta);
let papierkorb = leseJson(PK_INDEX, []);
const speicherePK = () => schreibeJson(PK_INDEX, papierkorb);

function pruefePfad(p) {
  if (typeof p !== 'string' || !p.trim()) throw new Fehler(400, 'Kein Pfad angegeben.');
  const abs = path.resolve(p);
  if (schluessel(abs).startsWith(schluessel(DATEN))) throw new Fehler(403, 'Dieser Ordner gehört zum Programm.');
  return abs;
}
function pruefeName(n) {
  n = String(n || '').trim();
  if (!n || n === '.' || n === '..') throw new Fehler(400, 'Der Name darf nicht leer sein.');
  if (/[\\/:*?"<>|\x00-\x1f]/.test(n)) throw new Fehler(400, `„${n}“ enthält unzulässige Zeichen (\\ / : * ? " < > |).`);
  if (WIN && /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(n)) throw new Fehler(400, `„${n}“ ist unter Windows reserviert.`);
  if (/[. ]$/.test(n)) throw new Fehler(400, 'Der Name darf nicht mit Punkt oder Leerzeichen enden.');
  return n;
}
const existiert = async p => { try { await fsp.lstat(p); return true; } catch (e) { return false; } };
async function freierName(ordner, name) {
  let ziel = path.join(ordner, name);
  if (!await existiert(ziel)) return ziel;
  const ext = path.extname(name), basis = name.slice(0, name.length - ext.length);
  for (let i = 2; i < 1000; i++) { ziel = path.join(ordner, `${basis} (${i})${ext}`); if (!await existiert(ziel)) return ziel; }
  throw new Fehler(409, 'Kein freier Name gefunden.');
}
async function verschiebeRoh(von, nach) {
  try { await fsp.rename(von, nach); }
  catch (e) {
    if (e.code !== 'EXDEV') throw e;                       // anderes Laufwerk: kopieren + löschen
    await fsp.cp(von, nach, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true });
    await fsp.rm(von, { recursive: true, force: true });
  }
}
function metaUmziehen(von, nach) {                       // Farben folgen beim Umbenennen/Verschieben
  const kv = schluessel(von); let geaendert = false;
  for (const k of Object.keys(meta.farben)) {
    if (k === kv || k.startsWith(kv + path.sep)) { meta.farben[schluessel(nach) + k.slice(kv.length)] = meta.farben[k]; delete meta.farben[k]; geaendert = true; }
  }
  meta.favoriten = meta.favoriten.map(f => schluessel(f.pfad) === kv ? Object.assign({}, f, { pfad: nach }) : f);
  if (geaendert) speichereMeta();
}
const fehlerText = (e, name) => ({ EACCES: 'Keine Berechtigung', EPERM: 'Keine Berechtigung oder Datei ist geöffnet', EBUSY: 'Datei ist in einem anderen Programm geöffnet', ENOENT: 'Nicht mehr vorhanden', EEXIST: 'Name existiert bereits', ENOTEMPTY: 'Ordner ist nicht leer' }[e.code] || e.message) + (name ? `: ${name}` : '');

// ---------- Dateisystem ----------
async function laufwerke() {
  const h = os.homedir();
  // OneDrive: privat (OneDriveConsumer) und Arbeit/Schule (OneDriveCommercial). Bei aktivierter
  // OneDrive-Sicherung liegen Desktop/Dokumente/Bilder im OneDrive-Ordner, nicht im Benutzerordner.
  const od = [...new Set([process.env.OneDriveConsumer, process.env.OneDriveCommercial, process.env.OneDrive].filter(Boolean))].filter(p => fs.existsSync(p));
  if (WIN && !od.length) { try { for (const n of fs.readdirSync(h)) if (/^OneDrive( - |$)/i.test(n)) od.push(path.join(h, n)); } catch (e) {} }
  const finde = (...namen) => { for (const basis of [h, ...od]) for (const n of namen) { const p = path.join(basis, n); if (fs.existsSync(p)) return p; } return null; };
  const schnell = [
    { name: 'Desktop', pfad: finde('Desktop', 'Schreibtisch'), ikon: 'desktop' },
    { name: 'Downloads', pfad: finde('Downloads'), ikon: 'download' },
    { name: 'Dokumente', pfad: finde('Documents', 'Dokumente'), ikon: 'doku' },
    { name: 'Bilder', pfad: finde('Pictures', 'Bilder'), ikon: 'bild' },
    ...od.map(p => ({ name: path.basename(p), pfad: p, ikon: 'wolke' })),
    { name: 'Benutzerordner', pfad: h, ikon: 'haus' }
  ].filter(x => x.pfad);
  const lw = [];
  if (WIN) { for (const b of 'CDEFGHIJKLMNOPQRSTUVWXYZ') { const p = b + ':\\'; try { await fsp.access(p); lw.push({ name: `Laufwerk ${b}:`, pfad: p }); } catch (e) {} } }
  else lw.push({ name: 'System (/)', pfad: '/' });
  return { schnell, laufwerke: lw };
}
async function liste(ordner, versteckte) {
  let namen;
  try { namen = await fsp.readdir(ordner, { withFileTypes: true }); }
  catch (e) { throw new Fehler(e.code === 'ENOENT' ? 404 : 403, fehlerText(e, ordner)); }
  const aus = [];
  await Promise.all(namen.map(async d => {
    if (!versteckte && (d.name.startsWith('.') || /^(desktop\.ini|thumbs\.db|\$recycle\.bin|system volume information)$/i.test(d.name))) return;
    const p = path.join(ordner, d.name);
    try {
      const st = await fsp.stat(p);
      const e = { name: d.name, pfad: p, ordner: st.isDirectory(), groesse: st.isDirectory() ? null : st.size, geaendert: st.mtimeMs, erstellt: st.birthtimeMs || st.ctimeMs };
      const f = meta.farben[schluessel(p)]; if (f) e.farbe = f;
      else if (e.ordner) { const ico = await iconAusIni(p); if (ico) e.ico = ico; }
      aus.push(e);
    } catch (e) { /* nicht lesbar: auslassen */ }
  }));
  return aus;
}
async function ordnerInfo(p) {
  let dateien = 0, ordner = 0, groesse = 0, n = 0; const ende = Date.now() + 1500;
  async function lauf(d) {
    let ein; try { ein = await fsp.readdir(d, { withFileTypes: true }); } catch (e) { return; }
    for (const x of ein) {
      if (++n > 20000 || Date.now() > ende) return;
      const q = path.join(d, x.name);
      if (x.isDirectory()) { ordner++; await lauf(q); } else { dateien++; try { groesse += (await fsp.stat(q)).size; } catch (e) {} }
    }
  }
  await lauf(p);
  return { dateien, ordner, groesse, unvollstaendig: n > 20000 || Date.now() > ende };
}

async function suche(start, begriff, versteckte) {
  const q = String(begriff || '').toLowerCase().trim(); const treffer = []; const ende = Date.now() + 5000; let n = 0;
  if (q.length < 2) return { eintraege: [], unvollstaendig: false };
  const warteschlange = [start];
  while (warteschlange.length && treffer.length < 500 && Date.now() < ende) {
    const d = warteschlange.shift(); let ein;
    try { ein = await fsp.readdir(d, { withFileTypes: true }); } catch (e) { continue; }
    for (const x of ein) {
      if (++n > 200000) break;
      if (!versteckte && (x.name.startsWith('.') || /^(desktop\.ini|thumbs\.db|\$recycle\.bin|system volume information|node_modules)$/i.test(x.name))) continue;
      const p = path.join(d, x.name);
      if (x.isDirectory()) warteschlange.push(p);
      if (x.name.toLowerCase().includes(q)) {
        try { const st = await fsp.stat(p); const e = { name: x.name, pfad: p, ordner: st.isDirectory(), groesse: st.isDirectory() ? null : st.size, geaendert: st.mtimeMs, erstellt: st.birthtimeMs || st.ctimeMs, ort: path.relative(start, d) }; const f = meta.farben[schluessel(p)]; if (f) e.farbe = f; treffer.push(e); } catch (e) {}
      }
    }
  }
  return { eintraege: treffer, unvollstaendig: warteschlange.length > 0 || treffer.length >= 500 };
}

// ---------- Volltextsuche ----------
let vtSpeicher = null; let vtLaeuft = 0;
async function volltextSuche(start, q, versteckte) {
  if (!vtSpeicher) vtSpeicher = new volltext.Speicher(path.join(DATEN, 'volltext.json'));
  if (vtLaeuft > 1) throw new Fehler(429, 'Es laufen schon zwei Volltextsuchen. Bitte kurz warten.');
  vtLaeuft++;
  try {
    return await volltext.suche(start, q, {
      speicher: vtSpeicher, versteckte, ausschliessen: p => schluessel(p) === schluessel(DATEN),
      eintrag: async (p, st) => { const e = { name: path.basename(p), pfad: p, ordner: false, groesse: st.size, geaendert: st.mtimeMs, erstellt: st.birthtimeMs || st.ctimeMs }; const f = meta.farben[schluessel(p)]; if (f) e.farbe = f; return e; }
    });
  } finally { vtLaeuft--; }
}

// ---------- Doppelte Dateien (gleiche Größe → gleicher Inhalt per SHA-1) ----------
async function duplikate(start, minGroesse) {
  const nachGroesse = new Map(); const ende = Date.now() + 20000; let n = 0; const stapel = [start];
  while (stapel.length && Date.now() < ende && n < 300000) {
    const d = stapel.pop(); let ein; try { ein = await fsp.readdir(d, { withFileTypes: true }); } catch (e) { continue; }
    for (const x of ein) {
      n++; if (x.name.startsWith('.') || /^(desktop\.ini|thumbs\.db|\$recycle\.bin|system volume information|node_modules)$/i.test(x.name)) continue;
      const p = path.join(d, x.name);
      if (x.isDirectory()) { if (schluessel(p) !== schluessel(DATEN)) stapel.push(p); continue; }
      if (!x.isFile()) continue;
      try { const st = await fsp.stat(p); if (st.size < minGroesse) continue; const l = nachGroesse.get(st.size) || []; l.push({ name: x.name, pfad: p, groesse: st.size, geaendert: st.mtimeMs, ort: path.relative(start, d) }); nachGroesse.set(st.size, l); } catch (e) {}
    }
  }
  const hash = p => new Promise(ok => { const h = crypto.createHash('sha1'); fs.createReadStream(p).on('data', c => h.update(c)).on('end', () => ok(h.digest('hex'))).on('error', () => ok(null)); });
  const gruppen = [];
  for (const [g, l] of [...nachGroesse].filter(([, l]) => l.length > 1).sort((a, b) => b[0] - a[0])) {
    if (Date.now() > ende + 40000) break;
    const nachHash = new Map();
    for (const e of l) { const h = await hash(e.pfad); if (!h) continue; const x = nachHash.get(h) || []; x.push(e); nachHash.set(h, x); }
    for (const x of nachHash.values()) if (x.length > 1) gruppen.push({ groesse: g, dateien: x.sort((a, b) => a.geaendert - b.geaendert) });
  }
  return { gruppen, gesucht: n, unvollstaendig: stapel.length > 0 };
}

// ---------- Papierkorb (eigener, mit Wiederherstellen) ----------
async function inPapierkorb(p) {
  const id = Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
  const st = await fsp.stat(p);
  const ziel = path.join(PK_ORDNER, id);
  await verschiebeRoh(p, ziel);
  papierkorb.push({ id, name: path.basename(p), herkunft: p, ordner: st.isDirectory(), groesse: st.isDirectory() ? null : st.size, geloescht: Date.now() });
  const f = meta.farben[schluessel(p)]; if (f) { papierkorb[papierkorb.length - 1].farbe = f; delete meta.farben[schluessel(p)]; speichereMeta(); }
  await speicherePK();
  return id;
}
async function sicherungAnlegen(p) {          // Kopie der alten Fassung in den eigenen Papierkorb (für Rückgängig)
  const id = Date.now().toString(36) + crypto.randomBytes(3).toString('hex'); const st = await fsp.stat(p);
  await fsp.copyFile(p, path.join(PK_ORDNER, id));
  papierkorb.push({ id, name: path.basename(p), herkunft: p, ordner: false, groesse: st.size, geloescht: Date.now(), ersetzt: true }); await speicherePK();
  return id;
}
async function ausPapierkorb(id) {
  const e = papierkorb.find(x => x.id === id); if (!e) throw new Fehler(404, 'Nicht im Papierkorb.');
  await fsp.mkdir(path.dirname(e.herkunft), { recursive: true });
  const ziel = e.ersetzt ? e.herkunft : await freierName(path.dirname(e.herkunft), e.name);
  if (e.ersetzt) await fsp.rm(ziel, { force: true });
  await verschiebeRoh(path.join(PK_ORDNER, id), ziel);
  if (e.farbe) { meta.farben[schluessel(ziel)] = e.farbe; speichereMeta(); }
  papierkorb = papierkorb.filter(x => x.id !== id); await speicherePK();
  return ziel;
}
async function endgueltig(id) {
  await fsp.rm(path.join(PK_ORDNER, id), { recursive: true, force: true });
  papierkorb = papierkorb.filter(x => x.id !== id); await speicherePK();
}

// ---------- Eigenschaften und Attribute ----------
function attribAufruf(args) { return new Promise(ok => execFile('attrib', args, { windowsHide: true, encoding: 'utf8' }, (e, out) => ok(e ? null : String(out || '')))); }
async function dateiAttribute(p) {
  const st = await fsp.stat(p);
  let versteckt = path.basename(p).startsWith('.'), schreibschutz = !(st.mode & 0o200);
  if (WIN) { const out = await attribAufruf([p]); if (out) { const vorn = out.split(/\r?\n/)[0].slice(0, Math.max(0, out.toLowerCase().indexOf(p.toLowerCase()))); versteckt = /H/.test(vorn); schreibschutz = /R/.test(vorn); } }
  return { erstellt: st.birthtimeMs, geaendert: st.mtimeMs, zugriff: st.atimeMs, groesse: st.size, ordner: st.isDirectory(), schreibschutz, versteckt, erstelltAenderbar: helferDa() };
}
async function setzeSchreibschutz(p, an) { const st = await fsp.stat(p); await fsp.chmod(p, an ? (st.mode & ~0o222) : (st.mode | 0o200)); }
async function setzeVersteckt(p, an) { if (WIN) { const r = await attribAufruf([an ? '+H' : '-H', p]); if (r == null) throw new Fehler(400, 'Attribut „Versteckt“ konnte nicht gesetzt werden.'); } }
// Zeiten/Attribute setzen; Rückgabe: Fehlertexte
async function setzeDateiAngaben(p, d) {
  const f = [];
  if (typeof d.versteckt === 'boolean') { try { await setzeVersteckt(p, d.versteckt); } catch (e) { f.push(e.message); } }
  if (d.geaendert) { try { const st = await fsp.stat(p); await fsp.utimes(p, st.atime, new Date(d.geaendert)); } catch (e) { f.push('Änderungsdatum: ' + fehlerText(e)); } }
  if (d.erstellt) {
    if (helferDa()) { const r = await helfer(['erstellt', new Date(d.erstellt).toISOString(), '--', p]); f.push(...r.fehler); }
    else f.push('Das Erstellungsdatum lässt sich nur unter Windows ändern.');
  }
  if (typeof d.schreibschutz === 'boolean') { try { await setzeSchreibschutz(p, d.schreibschutz); } catch (e) { f.push('Schreibschutz: ' + fehlerText(e)); } }
  return f;
}
async function eigenschaftenSchreiben(b) {
  const pfade = (b.pfade || []).map(pruefePfad); const felder = b.felder || {}; const opt = b.opt || {}; const d = b.datei || {};
  const fehler = [], vorher = []; let ok = 0;
  for (const p of pfade) {
    const name = path.basename(p);
    try {
      const alt = await dateiAttribute(p);
      const v = { pfad: p, erstellt: alt.erstellt, geaendert: alt.geaendert, schreibschutz: alt.schreibschutz, versteckt: alt.versteckt, altId: null };
      if (!alt.ordner && eig.formatVon(p) && (Object.keys(felder).length || opt.gpsEntfernen)) {
        const neu = await eig.schreiben(p, felder, opt);
        if (neu) {
          v.altId = await sicherungAnlegen(p);
          if (alt.schreibschutz) await setzeSchreibschutz(p, false);
          try { await fsp.writeFile(p, neu); }                       // an Ort und Stelle: Erstellungsdatum bleibt
          finally { if (alt.schreibschutz && d.schreibschutz !== false) await setzeSchreibschutz(p, true).catch(() => {}); }
          if (opt.zeitBehalten !== false && !d.geaendert) await fsp.utimes(p, new Date(alt.zugriff), new Date(alt.geaendert)).catch(() => {});
        }
      }
      const f = await setzeDateiAngaben(p, d);
      vorher.push(v);
      if (f.length) fehler.push(...f.map(x => `${name}: ${x}`)); else ok++;
    } catch (e) { fehler.push(`${name}: ${e instanceof eig.EigFehler || e instanceof Fehler ? e.message : fehlerText(e)}`); }
  }
  return { ok, fehler, vorher };
}

// ---------- API ----------
const api = {
  'GET /api/ich': async () => ({ app: 'AB-Dateibrowser', version: VERSION, windows: WIN, trenner: path.sep, home: os.homedir(), demo: false }),
  'GET /api/orte': async () => Object.assign(await laufwerke(), { favoriten: meta.favoriten }),
  'GET /api/liste': async q => { const p = pruefePfad(q.get('pfad')); return { pfad: p, eltern: path.dirname(p) === p ? null : path.dirname(p), eintraege: await liste(p, q.get('versteckte') === '1') }; },
  'GET /api/suche': async q => suche(pruefePfad(q.get('pfad')), q.get('q'), q.get('versteckte') === '1'),
  'GET /api/volltext': async q => volltextSuche(pruefePfad(q.get('pfad')), q.get('q'), q.get('versteckte') === '1'),
  'GET /api/info': async q => ordnerInfo(pruefePfad(q.get('pfad'))),
  'GET /api/meta': async () => ({ vorlagen: meta.vorlagen, dokumentarten: meta.dokumentarten, muster: meta.muster }),
  'POST /api/meta': async b => {
    if (Array.isArray(b.vorlagen)) { meta.vorlagen = b.vorlagen.slice(0, 60); setImmediate(vorlagenNachOrdnerFarbe); }
    if (Array.isArray(b.dokumentarten)) meta.dokumentarten = b.dokumentarten.map(String).filter(Boolean).slice(0, 200);
    if (Array.isArray(b.muster)) meta.muster = b.muster.slice(0, 40);
    if (Array.isArray(b.favoriten)) meta.favoriten = b.favoriten.filter(f => f && f.pfad).slice(0, 60);
    await speichereMeta(); return { ok: true };
  },
  'POST /api/umbenennen': async b => {
    // b.aenderungen: [{pfad, neu}] – zweistufig, damit auch Tausch (a↔b) klappt
    const liste = (b.aenderungen || []).map(a => ({ von: pruefePfad(a.pfad), name: pruefeName(a.neu) })).filter(a => path.basename(a.von) !== a.name);
    const ziele = new Set(); const fehler = []; const ok = [];
    for (const a of liste) {
      a.nach = path.join(path.dirname(a.von), a.name);
      if (ziele.has(schluessel(a.nach))) { fehler.push(`Doppelter Name: ${a.name}`); a.skip = true; continue; }
      ziele.add(schluessel(a.nach));
    }
    const quellen = new Set(liste.map(a => schluessel(a.von)));
    for (const a of liste) {
      if (a.skip) continue;
      const nurGross = schluessel(a.von) === schluessel(a.nach);
      if (!nurGross && !quellen.has(schluessel(a.nach)) && await existiert(a.nach)) { fehler.push(`Existiert bereits: ${a.name}`); a.skip = true; continue; }
      a.tmp = a.von + '.~ab' + crypto.randomBytes(3).toString('hex');
      try { await fsp.rename(a.von, a.tmp); } catch (e) { fehler.push(fehlerText(e, path.basename(a.von))); a.skip = true; }
    }
    for (const a of liste) {
      if (a.skip) continue;
      try { await fsp.rename(a.tmp, a.nach); metaUmziehen(a.von, a.nach); ok.push({ von: a.von, nach: a.nach }); }
      catch (e) { fehler.push(fehlerText(e, a.name)); try { await fsp.rename(a.tmp, a.von); } catch (x) {} }
    }
    return { ok: ok.length, paare: ok, fehler };
  },
  'POST /api/verschieben': async b => {
    const ziel = pruefePfad(b.ziel); const fehler = []; let ok = 0; const paare = [];
    for (const q of b.quellen || []) {
      try {
        const von = pruefePfad(q);
        if (schluessel(ziel) === schluessel(von) || schluessel(ziel).startsWith(schluessel(von) + path.sep)) throw new Fehler(400, `Ordner kann nicht in sich selbst: ${path.basename(von)}`);
        if (!b.kopieren && schluessel(path.dirname(von)) === schluessel(ziel)) continue;
        const nach = await freierName(ziel, path.basename(von));
        if (b.kopieren) await fsp.cp(von, nach, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true });
        else { await verschiebeRoh(von, nach); metaUmziehen(von, nach); }
        ok++; paare.push({ von, nach });
      } catch (e) { fehler.push(e instanceof Fehler ? e.message : fehlerText(e, path.basename(q))); }
    }
    return { ok, paare, fehler };
  },
  'POST /api/ordner-neu': async b => { const o = pruefePfad(b.pfad); const z = await freierName(o, pruefeName(b.name || 'Neuer Ordner')); await fsp.mkdir(z); return { pfad: z }; },
  'POST /api/datei-neu': async b => { const o = pruefePfad(b.pfad); const z = await freierName(o, pruefeName(b.name || 'Neues Textdokument.txt')); await fsp.writeFile(z, ''); return { pfad: z }; },
  'POST /api/loeschen': async b => {
    const fehler = []; let ok = 0; const ids = [];
    if (!b.endgueltig && meta.einst.papierkorb === 'windows' && helferDa()) {
      const pfade = []; for (const q of b.pfade || []) { try { pfade.push(pruefePfad(q)); } catch (e) { fehler.push(e.message); } }
      const r = await helfer(['papierkorb', ...pfade]);
      for (const p of r.ok) { const k = schluessel(p); if (meta.farben[k]) { delete meta.farben[k]; } }
      if (r.ok.length) speichereMeta();
      return { ok: r.ok.length, ids: [], windows: true, fehler: fehler.concat(r.fehler) };
    }
    for (const q of b.pfade || []) {
      try { const p = pruefePfad(q); if (b.endgueltig) await fsp.rm(p, { recursive: true }); else ids.push(await inPapierkorb(p)); ok++; }
      catch (e) { fehler.push(e instanceof Fehler ? e.message : fehlerText(e, path.basename(q))); }
    }
    return { ok, ids, fehler };
  },
  'POST /api/farbe': async b => {
    for (const q of b.pfade || []) {
      const k = schluessel(pruefePfad(q));
      if (!b.farbe) delete meta.farben[k];
      else meta.farben[k] = { farbe: String(b.farbe).slice(0, 9), symbol: String(b.symbol || '').slice(0, 8), notiz: String(b.notiz || '').slice(0, 300) };
    }
    await speichereMeta();
    // Auch im Windows-Explorer einfärben (desktop.ini + .ico), nur für Ordner
    if (helferDa() && meta.einst.explorerFarben && b.explorer !== false) {
      const ordner = []; for (const q of b.pfade || []) { try { if ((await fsp.stat(q)).isDirectory()) ordner.push(path.resolve(q)); } catch (e) {} }
      if (ordner.length) {
        const r = b.farbe ? await helfer(['farbe', String(b.farbe), symbolTyp(b.symbol), zuCodes(b.symbol), b.fett === false ? '0' : '1', b.symbolfarbe || 'auto', String(b.notiz || ''), '--', ...ordner])
          : await helfer(['zuruecksetzen', ...ordner]);
        return { ok: true, explorer: r.ok.length, fehler: r.fehler };
      }
    }
    return { ok: true, fehler: [] };
  },
  'GET /api/einst': async () => Object.assign({ helfer: helferDa(), windows: WIN }, meta.einst, { meineAngaben: meta.meineAngaben || {} }),
  'POST /api/einst': async b => { if (['windows', 'eigen'].includes(b.papierkorb)) meta.einst.papierkorb = b.papierkorb; if (typeof b.explorerFarben === 'boolean') meta.einst.explorerFarben = b.explorerFarben; if (b.meineAngaben && typeof b.meineAngaben === 'object') meta.meineAngaben = Object.fromEntries(Object.entries(b.meineAngaben).filter(([k, v]) => typeof v === 'string' && ['autor', 'firma', 'copyright', 'zuletztVon', 'programm'].includes(k)).map(([k, v]) => [k, v.slice(0, 300)])); await speichereMeta(); return meta.einst; },
  'POST /api/leer-entfernen': async b => {   // nach Rückgängig: angelegte, jetzt leere Ordner wieder entfernen
    for (const x of b.paare || []) {
      let d = pruefePfad(x.ordner); const bis = pruefePfad(x.bis);
      while (schluessel(d) !== schluessel(bis) && schluessel(d).startsWith(schluessel(bis) + path.sep)) { try { await fsp.rmdir(d); } catch (e) { break; } d = path.dirname(d); }
    }
    return { ok: true };
  },
  'POST /api/ordner-sicher': async b => { const z = pruefePfad(b.pfad); await fsp.mkdir(z, { recursive: true }); return { pfad: z }; },
  'GET /api/duplikate': async q => duplikate(pruefePfad(q.get('pfad')), +(q.get('min') || 1)),
  'GET /api/papierkorb': async () => ({ eintraege: papierkorb.slice().sort((a, b) => b.geloescht - a.geloescht) }),
  'POST /api/papierkorb/wiederherstellen': async b => { const r = []; for (const id of b.ids || []) r.push(await ausPapierkorb(id)); return { pfade: r }; },
  'POST /api/papierkorb/endgueltig': async b => { for (const id of b.ids || []) await endgueltig(id); return { ok: true }; },
  'POST /api/zip': async b => {
    const quellen = (b.pfade || []).map(pruefePfad);
    if (!quellen.length) throw new Fehler(400, 'Nichts ausgewählt.');
    const ordner = b.ordner ? pruefePfad(b.ordner) : path.dirname(quellen[0]);
    let name = String(b.name || '').trim() || (quellen.length === 1 ? path.basename(quellen[0]).replace(/\.[^.]+$/, '') : path.basename(ordner) || 'Archiv');
    if (!/\.zip$/i.test(name)) name += '.zip';
    const ziel = await freierName(ordner, pruefeName(name));
    if (quellen.some(q => schluessel(ziel).startsWith(schluessel(q) + path.sep))) throw new Fehler(400, 'Das ZIP kann nicht im gepackten Ordner selbst liegen.');
    return zip.packe(quellen, ziel);
  },
  'GET /api/eigenschaften': async q => {
    const p = pruefePfad(q.get('pfad'));
    const datei = await dateiAttribute(p);
    if (datei.ordner) return { format: null, felder: [], werte: {}, info: {}, datei };
    let r; try { r = await eig.lesen(p); } catch (e) { r = { format: eig.formatVon(p), felder: [], werte: {}, info: {}, fehler: e.message }; }
    return Object.assign(r, { datei });
  },
  'POST /api/eigenschaften': async b => eigenschaftenSchreiben(b),
  'POST /api/eigenschaften/zurueck': async b => {
    const fehler = [];
    for (const v of b.vorher || []) {
      const p = pruefePfad(v.pfad);
      try {
        if (v.altId) { const st = await dateiAttribute(p).catch(() => null); if (st && st.schreibschutz) await setzeSchreibschutz(p, false); await ausPapierkorb(v.altId); }
        fehler.push(...await setzeDateiAngaben(p, { geaendert: v.geaendert, erstellt: helferDa() ? v.erstellt : null, versteckt: v.versteckt, schreibschutz: v.schreibschutz }));
      } catch (e) { fehler.push(path.basename(p) + ': ' + (e.message || fehlerText(e))); }
    }
    return { fehler };
  },
  'GET /api/zip-inhalt': async q => zip.inhalt(pruefePfad(q.get('pfad'))),
  'POST /api/entpacken': async b => {
    const datei = pruefePfad(b.pfad);
    let ziel = b.ziel ? pruefePfad(b.ziel) : path.dirname(datei);
    let eigenerOrdner = null;
    if (b.eigenerOrdner !== false) {                 // Standard: in neuen Unterordner mit dem Namen des ZIPs
      eigenerOrdner = await freierName(ziel, path.basename(datei).replace(/\.zip$/i, '') || 'Entpackt');
      await fsp.mkdir(eigenerOrdner); ziel = eigenerOrdner;
    }
    try {
      const r = await zip.entpacke(datei, ziel, freierName);
      return { ordner: ziel, anzahl: r.anzahl, neu: eigenerOrdner ? [eigenerOrdner] : r.neu };
    } catch (e) {
      if (eigenerOrdner) await fsp.rm(eigenerOrdner, { recursive: true, force: true }).catch(() => {});
      throw e;
    }
  },
  'POST /api/oeffnen': async b => {
    const p = pruefePfad(b.pfad);
    if (WIN) spawn('cmd.exe', b.explorer ? ['/c', 'start', '""', 'explorer.exe', '/select,', p] : ['/c', 'start', '""', p], { detached: true, stdio: 'ignore', windowsVerbatimArguments: false }).unref();
    else spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [b.explorer ? path.dirname(p) : p], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
    return { ok: true };
  }
};

// ---------- HTTP ----------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.pdf': 'application/pdf', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.bmp': 'image/bmp', '.webp': 'image/webp', '.avif': 'image/avif', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4', '.txt': 'text/plain; charset=utf-8'
};
function sende(res, code, obj) { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); }
function leseBody(req) {
  return new Promise((ok, nein) => {
    let d = ''; req.setEncoding('utf8');
    req.on('data', c => { d += c; if (d.length > 2e6) { nein(new Fehler(413, 'Anfrage zu groß.')); req.destroy(); } });
    req.on('end', () => { try { ok(d ? JSON.parse(d) : {}); } catch (e) { nein(new Fehler(400, 'Ungültige Anfrage.')); } });
  });
}
async function sendeDatei(req, res, abs) {
  const st = await fsp.stat(abs);
  if (st.isDirectory()) throw new Fehler(400, 'Das ist ein Ordner.');
  const ext = path.extname(abs).toLowerCase();
  const kopf = { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-store', 'Accept-Ranges': 'bytes', 'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(path.basename(abs))}`, 'Content-Security-Policy': "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; media-src 'self'" };
  if (ext === '.pdf') delete kopf['Content-Security-Policy'];        // PDF-Anzeige des Browsers braucht das
  const r = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (r && (r[1] || r[2])) {
    let a = r[1] ? +r[1] : st.size - +r[2], e = r[1] && r[2] ? +r[2] : st.size - 1;
    if (a < 0) a = 0; if (e >= st.size) e = st.size - 1;
    if (a > e) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
    kopf['Content-Range'] = `bytes ${a}-${e}/${st.size}`; kopf['Content-Length'] = e - a + 1; res.writeHead(206, kopf);
    return fs.createReadStream(abs, { start: a, end: e }).pipe(res);
  }
  kopf['Content-Length'] = st.size; res.writeHead(200, kopf); fs.createReadStream(abs).pipe(res);
}
async function statisch(res, rel) {
  if (rel === '/' || rel === '') rel = '/index.html';
  const abs = path.resolve(PROGRAMM, '.' + decodeURIComponent(rel));
  if (!abs.startsWith(PROGRAMM + path.sep)) throw new Fehler(404, 'Nicht gefunden.');
  let inhalt; try { inhalt = await fsp.readFile(abs); } catch (e) { throw new Fehler(404, 'Nicht gefunden.'); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache' }); res.end(inhalt);
}

const server = http.createServer(async (req, res) => {
  letzteAnfrage = Date.now();
  try {
    // Schutz: nur dieser Rechner, nur eigene Seite (gegen fremde Webseiten, die localhost ansprechen)
    const host = String(req.headers.host || '').replace(/:\d+$/, '');
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(host)) throw new Fehler(403, 'Nur lokal erreichbar.');
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/api/datei') return await sendeDatei(req, res, pruefePfad(url.searchParams.get('pfad')));
    if (url.pathname === '/api/zip-datei') {      // einzelne Datei aus einem ZIP für die Vorschau
      const name = String(url.searchParams.get('eintrag') || '');
      const { strom, groesse } = await zip.eintragStrom(pruefePfad(url.searchParams.get('pfad')), name);
      const kopf = { 'Content-Type': MIME[path.extname(name).toLowerCase()] || 'application/octet-stream', 'Content-Length': groesse, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; media-src 'self'" };
      if (/\.pdf$/i.test(name)) delete kopf['Content-Security-Policy'];
      res.writeHead(200, kopf);
      strom.on('error', () => res.destroy()); return strom.pipe(res);
    }
    if (url.pathname === '/api/schreiben' && req.method === 'POST') {
      if (req.headers['x-ab'] !== '1') throw new Fehler(403, 'Ungültige Anfrage.');
      const ordner = pruefePfad(url.searchParams.get('ordner')); const name = pruefeName(url.searchParams.get('name'));
      let ziel = path.join(ordner, name); let altId = null;
      if (await existiert(ziel)) { if (url.searchParams.get('ersetzen') === '1') altId = await sicherungAnlegen(ziel); else ziel = await freierName(ordner, name); }
      const teile = []; let laenge = 0;
      await new Promise((ok, nein) => { req.on('data', c => { laenge += c.length; if (laenge > 500e6) { nein(new Fehler(413, 'Datei zu groß.')); req.destroy(); } else teile.push(c); }); req.on('end', ok); req.on('error', nein); });
      await fsp.writeFile(ziel, Buffer.concat(teile));
      return sende(res, 200, { pfad: ziel, altId });
    }
    if (url.pathname.startsWith('/api/')) {
      if (req.method !== 'GET' && req.headers['x-ab'] !== '1') throw new Fehler(403, 'Ungültige Anfrage.');
      const f = api[`${req.method} ${url.pathname}`]; if (!f) throw new Fehler(404, 'Unbekannte Funktion.');
      const arg = req.method === 'GET' ? url.searchParams : await leseBody(req);
      return sende(res, 200, await f(arg));
    }
    await statisch(res, url.pathname);
  } catch (e) {
    if (e instanceof zip.ZipFehler) e = new Fehler(400, e.message);
    if (!(e instanceof Fehler)) console.error(e);
    if (!res.headersSent) sende(res, e.code && typeof e.code === 'number' ? e.code : 500, { fehler: e instanceof Fehler ? e.message : fehlerText(e) });
  }
});
function starte() { server.listen(PORT, '127.0.0.1'); }
if (WIN && !meta.vorlagenExportiert) setTimeout(() => { vorlagenNachOrdnerFarbe(); meta.vorlagenExportiert = true; speichereMeta(); }, 2000);
server.on('listening', () => {
  const adr = `http://127.0.0.1:${PORT}`;
  console.log(`AB-Dateibrowser ${VERSION} – Entwickler: Andreas Beyer\nLäuft: ${adr}\nZum Beenden dieses Fenster schließen.`);
  try { fs.writeFileSync(path.join(DATEN, 'port.txt'), String(PORT)); } catch (e) {}
  if (!process.argv.includes('--kein-browser')) {
    if (WIN) spawn('cmd.exe', ['/c', 'start', '""', adr], { detached: true, stdio: 'ignore' }).unref();
  }
  if (AUTO_ENDE) setInterval(() => {               // Programmfenster melden sich alle 20 s; ohne Meldung beenden
    if (Date.now() - letzteAnfrage > 90e3) { try { fs.unlinkSync(path.join(DATEN, 'port.txt')); } catch (e) {} process.exit(0); }
  }, 15e3);
});
server.on('error', e => {
  if (e.code === 'EADDRINUSE' && PORT_SUCHE && PORT < 8110) { PORT++; return setTimeout(starte, 50); }
  console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} ist belegt. Läuft der AB-Dateibrowser schon?` : e.message); setTimeout(() => process.exit(1), 800);
});
starte();
