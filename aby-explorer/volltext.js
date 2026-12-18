'use strict';
/*
 * Volltextsuche: Text aus Word/Excel/PowerPoint (.docx/.xlsx/.pptx), PDF (Textebene, auch OCR-PDFs),
 * OpenDocument (.odt/.ods/.odp) und Textdateien lesen, zwischenspeichern und durchsuchen.
 * Reine Bild-Scans ohne Texterkennung enthalten keinen Text.
 * Teil des AB-Dateibrowsers (Andreas Beyer).
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const zip = require('./zip');

const TEXT_ENDUNGEN = new Set(['txt', 'md', 'csv', 'log', 'json', 'xml', 'html', 'htm', 'ini', 'cfg', 'conf', 'bat', 'cmd', 'ps1', 'js', 'css', 'sql', 'yml', 'yaml', 'rtf', 'eml', 'vcf']);
const OFFICE = new Set(['docx', 'docm', 'dotx', 'xlsx', 'xlsm', 'pptx', 'pptm', 'odt', 'ods', 'odp']);
const MAX_TEXT = 400000;                 // Zeichen je Datei im Zwischenspeicher
const endung = p => path.extname(p).toLowerCase().slice(1);
const unterstuetzt = p => { const x = endung(p); return x === 'pdf' || OFFICE.has(x) || TEXT_ENDUNGEN.has(x); };

const xmlAus = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&amp;/g, '&');
function xmlText(xml) {
  return xmlAus(xml
    .replace(/<w:tab\/>|<w:br\/>|<a:br\/>|<text:tab\/>|<text:line-break\/>/g, ' ')
    .replace(/<\/(w:p|a:p|text:p|text:h|si|row|table:table-row)>/g, '\n')
    .replace(/<\/(c|table:table-cell)>/g, '\t')
    .replace(/<[^>]+>/g, ''))
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
}

async function officeText(datei) {
  const x = endung(datei);
  const passt = n => x.startsWith('doc') ? /^word\/(document|header\d*|footer\d*|footnotes|endnotes|comments)\.xml$/.test(n)
    : x.startsWith('xls') ? /^xl\/(sharedStrings\.xml|worksheets\/sheet\d+\.xml)$/.test(n)
    : x.startsWith('ppt') ? /^ppt\/(slides\/slide\d+|notesSlides\/notesSlide\d+)\.xml$/.test(n)
    : n === 'content.xml';
  const eintraege = await zip.leseAlle(datei, passt);
  const teile = [];
  for (const e of eintraege) {
    if (!e.daten) continue;
    let xml = e.daten.toString('utf8');
    if (/worksheets\/sheet/.test(e.name)) xml = (xml.match(/<is>[\s\S]*?<\/is>/g) || []).join('\n');   // nur Text direkt in der Zelle; Zahlen weglassen
    teile.push(xmlText(xml));
  }
  return teile.join('\n');
}

let pdfjs = null;
function pdfLib() {
  if (!pdfjs) {
    pdfjs = require(path.join(__dirname, 'programm', 'lib', 'pdf.min.js'));
    pdfjs.GlobalWorkerOptions.workerSrc = path.join(__dirname, 'programm', 'lib', 'pdf.worker.min.js');
  }
  return pdfjs;
}
async function pdfText(datei) {
  const data = new Uint8Array(await fsp.readFile(datei));
  const doc = await pdfLib().getDocument({ data, isEvalSupported: false, useSystemFonts: false, verbosity: 0 }).promise;
  const teile = []; let laenge = 0;
  try {
    for (let s = 1; s <= doc.numPages && laenge < MAX_TEXT; s++) {
      const seite = await doc.getPage(s); const t = await seite.getTextContent();
      let z = ''; for (const it of t.items) { z += it.str; z += it.hasEOL ? '\n' : (it.str && !/\s$/.test(it.str) ? ' ' : ''); }
      teile.push(z); laenge += z.length; seite.cleanup();
    }
  } finally { await doc.destroy(); }
  return teile.join('\n');
}

const utf8 = new TextDecoder('utf-8', { fatal: true });
async function textDatei(datei) {
  const fh = await fsp.open(datei, 'r'); const buf = Buffer.alloc(Math.min((await fh.stat()).size, 5e6));
  try { await fh.read(buf, 0, buf.length, 0); } finally { await fh.close(); }
  let t; try { t = utf8.decode(buf); } catch (e) { t = buf.toString('latin1'); }
  if (endung(datei) === 'rtf') t = t.replace(/\\'([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/\\[a-z]+-?\d* ?|[{}]/gi, ' ');
  if (/^html?$/.test(endung(datei))) t = xmlAus(t.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' '));
  return t;
}

async function textAus(datei) {
  const x = endung(datei);
  if (x === 'pdf') return pdfText(datei);
  if (OFFICE.has(x)) return officeText(datei);
  return textDatei(datei);
}

// ---------- Zwischenspeicher ----------
class Speicher {
  constructor(datei) { this.datei = datei; this.m = new Map(); this.geaendert = false; try { const d = JSON.parse(fs.readFileSync(datei, 'utf8')); for (const [k, v] of Object.entries(d)) this.m.set(k, v); } catch (e) {} }
  hol(p, st) { const v = this.m.get(p); return v && v.g === st.size && v.z === Math.round(st.mtimeMs) ? v.t : null; }
  setz(p, st, t) { this.m.set(p, { g: st.size, z: Math.round(st.mtimeMs), t }); this.geaendert = true; this.planen(); }
  planen() {
    clearTimeout(this.uhr);
    this.uhr = setTimeout(() => {
      // Größe begrenzen: älteste Einträge (Einfügereihenfolge) zuerst entfernen
      let summe = 0; for (const v of this.m.values()) summe += v.t.length;
      for (const k of this.m.keys()) { if (summe < 60e6) break; summe -= this.m.get(k).t.length; this.m.delete(k); }
      const tmp = this.datei + '.tmp';
      fsp.writeFile(tmp, JSON.stringify(Object.fromEntries(this.m))).then(() => fsp.rename(tmp, this.datei)).catch(() => {});
      this.geaendert = false;
    }, 3000);
  }
}

const normal = s => s.toLowerCase().normalize('NFC');
function ausschnitt(text, woerter) {
  const t = text.replace(/\s+/g, ' '); const n = normal(t);
  let pos = -1, wl = 0; for (const w of woerter) { const p = n.indexOf(w); if (p >= 0 && (pos < 0 || p < pos)) { pos = p; wl = w.length; } }
  if (pos < 0) return '';
  const a = Math.max(0, pos - 70), e = Math.min(t.length, pos + wl + 90);
  return (a > 0 ? '… ' : '') + t.slice(a, e).trim() + (e < t.length ? ' …' : '');
}

// start: Ordner; begriff: Wörter (alle müssen vorkommen), "in Anführungszeichen" = genaue Wortfolge
async function suche(start, begriff, opt) {
  const { speicher, ausschliessen, versteckte, eintrag, frist = 90e3, max = 300 } = opt;
  const woerter = []; String(begriff || '').replace(/"([^"]+)"|(\S+)/g, (_, a, b) => { woerter.push(normal(a || b)); return ''; });
  if (!woerter.length || woerter.every(w => w.length < 2)) return { eintraege: [], durchsucht: 0, unvollstaendig: false };
  const ende = Date.now() + frist; const erg = []; let durchsucht = 0, gelesen = 0, unlesbar = 0, unvollstaendig = false;
  const stapel = [start];
  while (stapel.length) {
    if (Date.now() > ende || erg.length >= max) { unvollstaendig = true; break; }
    const ordner = stapel.pop(); let liste;
    try { liste = await fsp.readdir(ordner, { withFileTypes: true }); } catch (e) { continue; }
    for (const x of liste) {
      if (!versteckte && x.name.startsWith('.')) continue;
      const p = path.join(ordner, x.name);
      if (x.isDirectory()) { if (!ausschliessen(p) && !/^(node_modules|\$RECYCLE\.BIN|System Volume Information)$/i.test(x.name)) stapel.push(p); continue; }
      if (!x.isFile() || !unterstuetzt(p) || /^~\$/.test(x.name)) continue;
      let st; try { st = await fsp.stat(p); } catch (e) { continue; }
      if (st.size > 150e6) continue;
      durchsucht++;
      let t = speicher.hol(p, st);
      if (t == null) {
        try { t = (await textAus(p)).slice(0, MAX_TEXT); gelesen++; } catch (e) { t = ''; unlesbar++; }
        speicher.setz(p, st, t);
      }
      if (!t) continue;
      const n = normal(t);
      if (woerter.every(w => n.includes(w))) {
        const e = await eintrag(p, st); e.treffer = ausschnitt(t, woerter); e.ort = path.relative(start, path.dirname(p)); erg.push(e);
        if (erg.length >= max) break;
      }
      if (Date.now() > ende) { unvollstaendig = true; break; }
    }
  }
  return { eintraege: erg, durchsucht, neuGelesen: gelesen, unlesbar, unvollstaendig };
}

module.exports = { suche, textAus, Speicher, unterstuetzt };
