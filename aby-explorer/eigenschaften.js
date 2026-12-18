'use strict';
/*
 * Dokument-Eigenschaften lesen und schreiben (Titel, Autor, Stichwörter, EXIF …)
 * Word/Excel/PowerPoint (docProps/core.xml, app.xml), PDF (Info-Verzeichnis, pdf-lib),
 * JPEG (EXIF, piexifjs), PNG (Textblöcke).
 * Teil des AB-Dateibrowsers (Andreas Beyer).
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const zlib = require('zlib');
const zip = require('./zip');

class EigFehler extends Error { constructor(text) { super(text); this.code = 400; } }
let PDFLib = null, piexif = null;
const pdfLib = () => PDFLib || (PDFLib = require(path.join(__dirname, 'programm', 'lib', 'pdf-lib.min.js')));
const exifLib = () => piexif || (piexif = require(path.join(__dirname, 'programm', 'lib', 'piexif.js')));

// Felder, die der Dialog kennt. art: text | datum. Welche Formate welches Feld haben, steht in FORMATE.
const FELDER = {
  titel: 'Titel', betreff: 'Betreff', autor: 'Autor / Ersteller', stichwoerter: 'Stichwörter', kommentar: 'Kommentar',
  firma: 'Firma', kategorie: 'Kategorie', copyright: 'Copyright', zuletztVon: 'Zuletzt gespeichert von',
  programm: 'Erstellt mit (Programm)', erstelltIntern: 'Erstellt am (im Dokument)', geaendertIntern: 'Geändert am (im Dokument)', aufnahme: 'Aufnahmedatum'
};
const FORMATE = {
  office: ['titel', 'betreff', 'autor', 'stichwoerter', 'kommentar', 'kategorie', 'firma', 'zuletztVon', 'erstelltIntern', 'geaendertIntern'],
  pdf: ['titel', 'betreff', 'autor', 'stichwoerter', 'programm', 'erstelltIntern', 'geaendertIntern'],
  jpg: ['titel', 'betreff', 'autor', 'stichwoerter', 'kommentar', 'copyright', 'aufnahme'],
  png: ['titel', 'betreff', 'autor', 'kommentar', 'copyright', 'erstelltIntern']
};
function formatVon(datei) {
  const x = path.extname(datei).toLowerCase().slice(1);
  if (['docx', 'docm', 'dotx', 'xlsx', 'xlsm', 'xltx', 'pptx', 'pptm', 'potx'].includes(x)) return 'office';
  if (x === 'pdf') return 'pdf';
  if (x === 'jpg' || x === 'jpeg') return 'jpg';
  if (x === 'png') return 'png';
  return null;
}

// ---------- Office ----------
const xmlAus = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&amp;/g, '&');
const xmlEin = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const KERN = { titel: 'dc:title', betreff: 'dc:subject', autor: 'dc:creator', stichwoerter: 'cp:keywords', kommentar: 'dc:description', kategorie: 'cp:category', zuletztVon: 'cp:lastModifiedBy', erstelltIntern: 'dcterms:created', geaendertIntern: 'dcterms:modified' };
const tagRe = t => new RegExp(`<${t}(\\s[^>]*)?(?:/>|>([\\s\\S]*?)</${t}>)`);
function xmlWert(xml, t) { const m = tagRe(t).exec(xml || ''); return m ? xmlAus(m[2] || '') : ''; }
function xmlSetze(xml, t, wert, attr) {
  const neu = `<${t}${attr || ''}>${xmlEin(wert)}</${t}>`;
  const re = tagRe(t);
  if (re.test(xml)) return xml.replace(re, (all, a) => `<${t}${a || attr || ''}>${xmlEin(wert)}</${t}>`);
  return xml.replace(/<\/cp:coreProperties>|<\/Properties>/, m => neu + m);
}
const KERN_LEER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"></cp:coreProperties>';

async function officeLesen(datei) {
  const e = await zip.leseAlle(datei, n => n === 'docProps/core.xml' || n === 'docProps/app.xml');
  const kern = e.find(x => x.name === 'docProps/core.xml')?.daten?.toString('utf8') || '';
  const app = e.find(x => x.name === 'docProps/app.xml')?.daten?.toString('utf8') || '';
  const w = {};
  for (const [k, t] of Object.entries(KERN)) w[k] = xmlWert(kern, t);
  w.firma = xmlWert(app, 'Company');
  const info = {};
  const prog = xmlWert(app, 'Application'); if (prog) info['Programm'] = prog + (xmlWert(app, 'AppVersion') ? ' ' + xmlWert(app, 'AppVersion') : '');
  for (const [t, n] of [['Pages', 'Seiten'], ['Words', 'Wörter'], ['Slides', 'Folien'], ['TotalTime', 'Bearbeitungszeit (Min.)']]) { const v = xmlWert(app, t); if (v) info[n] = v; }
  const rev = xmlWert(kern, 'cp:revision'); if (rev) info['Überarbeitung'] = rev;
  return { werte: w, info };
}
async function officeSchreiben(datei, felder) {
  const alle = await zip.leseAlle(datei);
  let kern = alle.find(x => x.name === 'docProps/core.xml');
  if (!kern) {                                   // ohne core.xml: anlegen und eintragen
    kern = { name: 'docProps/core.xml', daten: Buffer.from(KERN_LEER), geaendert: new Date() }; alle.push(kern);
    const ct = alle.find(x => x.name === '[Content_Types].xml');
    if (ct) ct.daten = Buffer.from(ct.daten.toString('utf8').replace('</Types>', '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>'));
    const rels = alle.find(x => x.name === '_rels/.rels');
    if (rels) rels.daten = Buffer.from(rels.daten.toString('utf8').replace('</Relationships>', '<Relationship Id="rIdAbKern" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>'));
  }
  let x = kern.daten.toString('utf8');
  for (const [k, t] of Object.entries(KERN)) {
    if (!(k in felder)) continue;
    let v = felder[k];
    if (k === 'erstelltIntern' || k === 'geaendertIntern') { if (!v) continue; v = new Date(v).toISOString().replace(/\.\d+Z$/, 'Z'); x = xmlSetze(x, t, v, ' xsi:type="dcterms:W3CDTF"'); }
    else x = xmlSetze(x, t, v);
  }
  // Namensräume am Wurzelelement sicherstellen (manche Programme deklarieren sie nur je Element)
  const NS = { cp: 'http://schemas.openxmlformats.org/package/2006/metadata/core-properties', dc: 'http://purl.org/dc/elements/1.1/', dcterms: 'http://purl.org/dc/terms/', xsi: 'http://www.w3.org/2001/XMLSchema-instance' };
  x = x.replace(/<cp:coreProperties\b([^>]*)>/, (all, attr) => '<cp:coreProperties' + attr + Object.entries(NS).filter(([k]) => !new RegExp('xmlns:' + k + '=').test(attr)).map(([k, u]) => ` xmlns:${k}="${u}"`).join('') + '>');
  kern.daten = Buffer.from(x, 'utf8'); kern.geaendert = new Date();
  if ('firma' in felder) {
    const app = alle.find(e => e.name === 'docProps/app.xml');
    if (app) { app.daten = Buffer.from(xmlSetze(app.daten.toString('utf8'), 'Company', felder.firma), 'utf8'); app.geaendert = new Date(); }
  }
  return zip.schreibeAlle(alle);
}

// ---------- PDF ----------
async function pdfLaden(buf) {
  try { return await pdfLib().PDFDocument.load(buf, { updateMetadata: false }); }
  catch (e) { if (/encrypt/i.test(e.message)) throw new EigFehler('Das PDF ist verschlüsselt oder kennwortgeschützt.'); throw new EigFehler('PDF kann nicht gelesen werden: ' + e.message); }
}
async function pdfLesen(datei) {
  const buf = await fsp.readFile(datei); const d = await pdfLaden(buf);
  const iso = x => x ? x.toISOString() : '';
  const w = { titel: d.getTitle() || '', betreff: d.getSubject() || '', autor: d.getAuthor() || '', stichwoerter: d.getKeywords() || '', programm: d.getCreator() || '', erstelltIntern: iso(d.getCreationDate()), geaendertIntern: iso(d.getModificationDate()) };
  const info = { Seiten: String(d.getPageCount()) };
  if (d.getProducer()) info['PDF erzeugt von'] = d.getProducer();
  if (buf.includes('/ByteRange')) info['Signatur'] = 'Ja – Ändern macht die Signatur ungültig';
  return { werte: w, info };
}
async function pdfSchreiben(datei, felder) {
  const buf = await fsp.readFile(datei);
  if (buf.includes('/ByteRange')) throw new EigFehler('Das PDF ist digital signiert. Eine Änderung würde die Signatur ungültig machen.');
  const d = await pdfLaden(buf);
  if ('titel' in felder) d.setTitle(felder.titel);
  if ('betreff' in felder) d.setSubject(felder.betreff);
  if ('autor' in felder) d.setAuthor(felder.autor);
  if ('stichwoerter' in felder) d.setKeywords(felder.stichwoerter ? [String(felder.stichwoerter)] : []);
  if ('programm' in felder) d.setCreator(felder.programm);
  if (felder.erstelltIntern) d.setCreationDate(new Date(felder.erstelltIntern));
  d.setModificationDate(felder.geaendertIntern ? new Date(felder.geaendertIntern) : new Date());
  return Buffer.from(await d.save());
}

// ---------- JPEG (EXIF) ----------
const utf8 = new TextDecoder('utf-8', { fatal: true });
const asciiAus = s => { if (!s) return ''; const b = Buffer.from(String(s), 'binary'); let t; try { t = utf8.decode(b); } catch (e) { t = b.toString('latin1'); } return t.replace(/\0+$/, '').trim(); };
const asciiEin = s => Buffer.from(String(s), 'utf8').toString('binary');
const xpAus = a => { if (!a || !a.length) return ''; return Buffer.from(a).toString('utf16le').replace(/\0+$/, ''); };
const xpEin = s => [...Buffer.from(String(s) + '\0', 'utf16le')];
const ucAus = s => { if (!s) return ''; const b = Buffer.from(String(s), 'binary'); const kopf = b.subarray(0, 8).toString('latin1'); const r = b.subarray(8); if (kopf.startsWith('UNICODE')) return r.toString('utf16le').replace(/\0+$/, ''); return r.toString('utf8').replace(/\0+$/, '').trim(); };
const exifDatumAus = s => { const m = /^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)/.exec(asciiAus(s)); return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}` : ''; };
const exifDatumEin = v => { const d = new Date(v); const z = n => String(n).padStart(2, '0'); return `${d.getFullYear()}:${z(d.getMonth() + 1)}:${z(d.getDate())} ${z(d.getHours())}:${z(d.getMinutes())}:${z(d.getSeconds())}`; };
const bruch = r => Array.isArray(r) && r[1] ? r[0] / r[1] : null;
function gpsAus(g) {
  const P = exifLib().GPSIFD;
  const um = (w, ref) => { if (!w) return null; const v = bruch(w[0]) + bruch(w[1]) / 60 + bruch(w[2]) / 3600; return /[SW]/.test(ref || '') ? -v : v; };
  const lat = um(g[P.GPSLatitude], g[P.GPSLatitudeRef]), lon = um(g[P.GPSLongitude], g[P.GPSLongitudeRef]);
  return lat != null && lon != null && isFinite(lat) && isFinite(lon) ? { lat: +lat.toFixed(6), lon: +lon.toFixed(6) } : null;
}
function exifLaden(bin) {
  try { return exifLib().load(bin); } catch (e) { return { '0th': {}, Exif: {}, GPS: {}, Interop: {}, '1st': {}, thumbnail: null }; }
}
async function jpgLesen(datei) {
  const { ImageIFD: I, ExifIFD: E } = exifLib();
  const bin = (await fsp.readFile(datei)).toString('binary');
  const x = exifLaden(bin); const o = x['0th'] || {}, e = x.Exif || {};
  const w = {
    titel: xpAus(o[I.XPTitle]) || asciiAus(o[I.ImageDescription]), betreff: xpAus(o[I.XPSubject]),
    autor: xpAus(o[I.XPAuthor]) || asciiAus(o[I.Artist]), stichwoerter: xpAus(o[I.XPKeywords]),
    kommentar: xpAus(o[I.XPComment]) || ucAus(e[E.UserComment]), copyright: asciiAus(o[I.Copyright]),
    aufnahme: exifDatumAus(e[E.DateTimeOriginal] || o[I.DateTime])
  };
  const info = {};
  const kamera = [asciiAus(o[I.Make]), asciiAus(o[I.Model])].filter(Boolean).join(' '); if (kamera) info['Kamera'] = kamera;
  if (e[E.LensModel]) info['Objektiv'] = asciiAus(e[E.LensModel]);
  const bz = bruch(e[E.ExposureTime]); if (bz) info['Belichtung'] = bz < 1 ? `1/${Math.round(1 / bz)} s` : `${bz} s`;
  const bl = bruch(e[E.FNumber]); if (bl) info['Blende'] = 'f/' + bl.toFixed(1).replace('.0', '');
  const iso = e[E.ISOSpeedRatings]; if (iso) info['ISO'] = String(Array.isArray(iso) ? iso[0] : iso);
  const bw = bruch(e[E.FocalLength]); if (bw) info['Brennweite'] = Math.round(bw) + ' mm';
  const bx = e[E.PixelXDimension], by = e[E.PixelYDimension]; if (bx && by) info['Abmessungen'] = `${bx} × ${by} Pixel`;
  if (o[I.Software]) info['Software'] = asciiAus(o[I.Software]);
  const gps = gpsAus(x.GPS || {}); if (gps) info['Ort (GPS)'] = `${gps.lat}, ${gps.lon}`;
  return { werte: w, info, gps };
}
async function jpgSchreiben(datei, felder, opt) {
  const P = exifLib(); const { ImageIFD: I, ExifIFD: E } = P;
  const bin = (await fsp.readFile(datei)).toString('binary');
  if (!bin.startsWith('\xff\xd8')) throw new EigFehler('Keine gültige JPEG-Datei.');
  const x = exifLaden(bin); x['0th'] = x['0th'] || {}; x.Exif = x.Exif || {};
  const o = x['0th'], e = x.Exif;
  const setze = (ifd, tag, wert, f) => { if (wert === '' || wert == null) delete ifd[tag]; else ifd[tag] = f(wert); };
  if ('titel' in felder) { setze(o, I.XPTitle, felder.titel, xpEin); setze(o, I.ImageDescription, felder.titel, asciiEin); }
  if ('betreff' in felder) setze(o, I.XPSubject, felder.betreff, xpEin);
  if ('autor' in felder) { setze(o, I.XPAuthor, felder.autor, xpEin); setze(o, I.Artist, felder.autor, asciiEin); }
  if ('stichwoerter' in felder) setze(o, I.XPKeywords, felder.stichwoerter, xpEin);
  if ('kommentar' in felder) { setze(o, I.XPComment, felder.kommentar, xpEin); delete e[E.UserComment]; }
  if ('copyright' in felder) setze(o, I.Copyright, felder.copyright, asciiEin);
  if (felder.aufnahme) { e[E.DateTimeOriginal] = exifDatumEin(felder.aufnahme); e[E.DateTimeDigitized] = e[E.DateTimeOriginal]; }
  if (opt && opt.gpsEntfernen) x.GPS = {};
  // Herstellerdaten (MakerNote) enthalten oft feste Positionen und gehen beim Neuschreiben kaputt: weglassen
  delete e[E.MakerNote];
  let neu;
  try { neu = P.insert(P.dump(x), P.remove(bin)); }
  catch (err) { throw new EigFehler('Die EXIF-Daten dieses Bildes lassen sich nicht schreiben: ' + err.message); }
  return Buffer.from(neu, 'binary');
}

// ---------- PNG ----------
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_SCHL = { titel: 'Title', betreff: 'Description', autor: 'Author', kommentar: 'Comment', copyright: 'Copyright', erstelltIntern: 'Creation Time' };
function pngBloecke(buf) {
  if (!buf.subarray(0, 8).equals(PNG_SIG)) throw new EigFehler('Keine gültige PNG-Datei.');
  const l = []; let p = 8;
  while (p + 12 <= buf.length) { const n = buf.readUInt32BE(p), t = buf.toString('latin1', p + 4, p + 8); l.push({ typ: t, daten: buf.subarray(p + 8, p + 8 + n), roh: buf.subarray(p, p + 12 + n) }); p += 12 + n; if (t === 'IEND') break; }
  return l;
}
function pngText(b) {
  const d = b.daten; const z = d.indexOf(0); if (z < 0) return null; const k = d.toString('latin1', 0, z);
  if (b.typ === 'tEXt') return { k, v: d.toString('latin1', z + 1) };
  if (b.typ === 'zTXt') { try { return { k, v: zlib.inflateSync(d.subarray(z + 2)).toString('latin1') }; } catch (e) { return null; } }
  if (b.typ === 'iTXt') {
    const komp = d[z + 1]; let p = z + 3; const s1 = d.indexOf(0, p); const s2 = d.indexOf(0, s1 + 1); if (s1 < 0 || s2 < 0) return null;
    const r = d.subarray(s2 + 1); try { return { k, v: (komp ? zlib.inflateSync(r) : r).toString('utf8') }; } catch (e) { return null; }
  }
  return null;
}
async function pngLesen(datei) {
  const bl = pngBloecke(await fsp.readFile(datei)); const t = {};
  for (const b of bl) if (/^(tEXt|zTXt|iTXt)$/.test(b.typ)) { const x = pngText(b); if (x) t[x.k] = x.v; }
  const w = {}; for (const [f, k] of Object.entries(PNG_SCHL)) w[f] = t[k] || '';
  if (w.erstelltIntern) { const d = new Date(w.erstelltIntern); w.erstelltIntern = isNaN(d) ? '' : d.toISOString(); }
  const info = {}; const ihdr = bl.find(b => b.typ === 'IHDR'); if (ihdr) info['Abmessungen'] = `${ihdr.daten.readUInt32BE(0)} × ${ihdr.daten.readUInt32BE(4)} Pixel`;
  if (t.Software) info['Software'] = t.Software;
  return { werte: w, info };
}
function pngBlock(typ, daten) {
  const k = Buffer.alloc(8); k.writeUInt32BE(daten.length, 0); k.write(typ, 4, 'latin1');
  const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(Buffer.concat([k.subarray(4), daten])) >>> 0);
  return Buffer.concat([k, daten, crc]);
}
async function pngSchreiben(datei, felder) {
  const buf = await fsp.readFile(datei); const bl = pngBloecke(buf);
  const ersetzt = new Set(Object.entries(PNG_SCHL).filter(([f]) => f in felder).map(([, k]) => k));
  const neu = [];
  for (const [f, k] of Object.entries(PNG_SCHL)) {
    if (!(f in felder) || felder[f] === '') continue;
    let v = felder[f]; if (f === 'erstelltIntern') v = new Date(v).toISOString();
    neu.push(pngBlock('iTXt', Buffer.concat([Buffer.from(k, 'latin1'), Buffer.from([0, 0, 0, 0, 0]), Buffer.from(String(v), 'utf8')])));
  }
  const teile = [PNG_SIG];
  for (const b of bl) {
    if (/^(tEXt|zTXt|iTXt)$/.test(b.typ)) { const x = pngText(b); if (x && ersetzt.has(x.k)) continue; }
    teile.push(b.roh);
    if (b.typ === 'IHDR') teile.push(...neu);
  }
  return Buffer.concat(teile);
}

// ---------- öffentlich ----------
async function lesen(datei) {
  const f = formatVon(datei);
  if (!f) return { format: null, felder: [], werte: {}, info: {} };
  const r = f === 'office' ? await officeLesen(datei) : f === 'pdf' ? await pdfLesen(datei) : f === 'jpg' ? await jpgLesen(datei) : await pngLesen(datei);
  return Object.assign({ format: f, felder: FORMATE[f].map(k => ({ k, name: FELDER[k], datum: /Intern$|^aufnahme$/.test(k) })) }, r);
}
// liefert den neuen Dateiinhalt (Buffer); nur Felder, die in "felder" stehen, werden geändert
async function schreiben(datei, felder, opt) {
  const f = formatVon(datei); if (!f) throw new EigFehler('Für diesen Dateityp lassen sich keine Dokument-Eigenschaften speichern.');
  const erlaubt = {}; for (const k of FORMATE[f]) if (k in felder) erlaubt[k] = String(felder[k] ?? '').slice(0, 2000);
  if (!Object.keys(erlaubt).length && !(opt && opt.gpsEntfernen && f === 'jpg')) return null;
  if (f === 'office') return officeSchreiben(datei, erlaubt);
  if (f === 'pdf') return pdfSchreiben(datei, erlaubt);
  if (f === 'jpg') return jpgSchreiben(datei, erlaubt, opt);
  return pngSchreiben(datei, erlaubt);
}

module.exports = { lesen, schreiben, formatVon, FELDER, FORMATE, EigFehler };
