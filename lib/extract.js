'use strict';
/*
 * Attachment intake: classify an uploaded file and pull out what the model can
 * use. Images go to the model as pixels and can be placed in the design;
 * documents become plain text.
 *
 * Office formats are read straight from their XML: DOCX paragraphs, PPTX slide
 * text in slide order, XLSX sheets as tab-separated rows.
 */

const zip = require('./zip');

const IMAGE_MIME = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', svg: 'image/svg+xml',
};
const TEXT_EXT = new Set(['txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'html', 'htm', 'css', 'xml', 'yaml', 'yml']);
const OFFICE_EXT = new Set(['docx', 'pptx', 'xlsx']);
const MAX_TEXT = 60000;

function ext(name) {
  const m = String(name || '').toLowerCase().match(/\.([a-z0-9]+)$/);
  return m ? m[1] : '';
}

/** Which kind of attachment a file is, or null when the studio can't use it. */
function classify(name, mime) {
  const e = ext(name);
  if (IMAGE_MIME[e]) return { kind: 'image', ext: e, mime: IMAGE_MIME[e] };
  if (TEXT_EXT.has(e)) return { kind: 'doc', ext: e, mime: mime || 'text/plain' };
  if (OFFICE_EXT.has(e)) return { kind: 'doc', ext: e, mime: mime || 'application/octet-stream' };
  return null;
}

/** A code point a string can hold, else U+FFFD (hostile files carry &#99999999;). */
function codePoint(n) {
  return Number.isInteger(n) && n >= 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '\ufffd';
}

function decodeXml(s) {
  return s
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d{1,8});/g, (_, n) => codePoint(Number(n)))
    .replace(/&#x([0-9a-f]{1,8});/gi, (_, n) => codePoint(parseInt(n, 16)))
    .replace(/&amp;/g, '&');
}

/**
 * Inner text of every <tag …>…</tag> in `xml`, in order. An indexOf scan,
 * not a lazy regex: on a hostile file with thousands of unclosed tags the
 * regex retries from every one (quadratic); this stops at the first one.
 */
function elements(xml, tag) {
  const out = [];
  const open = '<' + tag;
  const close = '</' + tag + '>';
  let i = 0;
  for (;;) {
    i = xml.indexOf(open, i);
    if (i < 0) break;
    const after = xml.charCodeAt(i + open.length);
    // '>', '/', or whitespace: the tag itself, not a longer name (<w:tbl vs <w:t)
    if (after !== 62 && after !== 47 && after !== 32 && after !== 9 && after !== 10 && after !== 13) { i += open.length; continue; }
    const gt = xml.indexOf('>', i);
    if (gt < 0) break;
    if (xml.charCodeAt(gt - 1) === 47) { out.push({ attrs: xml.slice(i + open.length, gt - 1), inner: '' }); i = gt + 1; continue; }
    const end = xml.indexOf(close, gt + 1);
    if (end < 0) break;
    out.push({ attrs: xml.slice(i + open.length, gt), inner: xml.slice(gt + 1, end) });
    i = end + close.length;
  }
  return out;
}

/** Text runs of one OOXML paragraph-ish block, joined. */
function runs(xml, tag) {
  return elements(xml, tag).map((e) => decodeXml(e.inner)).join('');
}

function docxText(files) {
  const doc = files.get('word/document.xml');
  if (!doc) throw new Error('DOCX has no word/document.xml');
  const xml = doc.toString('utf8');
  const paras = xml.split(/<\/w:p>/);
  const lines = [];
  let size = 0;
  for (const p of paras) {
    if (size > MAX_TEXT) break;
    const withTabs = p.replace(/<w:tab\/>/g, '<w:t>\t</w:t>').replace(/<w:br\/>/g, '<w:t>\n</w:t>');
    const text = runs(withTabs, 'w:t');
    const heading = /<w:pStyle w:val="(Heading\d|Title)"/.exec(p);
    if (text.trim()) { lines.push(heading ? `## ${text.trim()}` : text); size += text.length; }
  }
  return lines.join('\n');
}

function pptxText(files) {
  const slides = [...files.keys()]
    .map((k) => /^ppt\/slides\/slide(\d+)\.xml$/.exec(k))
    .filter(Boolean)
    .sort((a, b) => Number(a[1]) - Number(b[1]));
  if (!slides.length) throw new Error('PPTX has no slides');
  const out = [];
  for (const m of slides) {
    const xml = files.get(m[0]).toString('utf8');
    const paras = xml.split(/<\/a:p>/).map((p) => runs(p, 'a:t').trim()).filter(Boolean);
    out.push(`--- Slide ${m[1]} ---\n${paras.join('\n')}`);
    const notes = files.get(`ppt/notesSlides/notesSlide${m[1]}.xml`);
    if (notes) {
      const n = notes.toString('utf8').split(/<\/a:p>/).map((p) => runs(p, 'a:t').trim()).filter((t) => t && !/^\d+$/.test(t));
      if (n.length) out.push(`Notes: ${n.join(' ')}`);
    }
  }
  return out.join('\n\n');
}

/** Excel's last column is XFD (index 16383); anything past it is not a real cell. */
const MAX_COL = 16383;
function colIndex(ref) {
  const letters = (ref.match(/^[A-Z]{1,3}/) || [''])[0];
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function xlsxText(files) {
  const shared = [];
  const ss = files.get('xl/sharedStrings.xml');
  if (ss) {
    for (const si of ss.toString('utf8').split(/<\/si>/)) {
      if (/<si[\s>]/.test(si)) shared.push(runs(si, 't'));
    }
  }
  const names = [];
  const wb = files.get('xl/workbook.xml');
  if (wb) {
    const re = /<sheet\b[^>]*name="([^"]*)"/g;
    let m;
    while ((m = re.exec(wb.toString('utf8')))) names.push(decodeXml(m[1]));
  }
  const sheets = [...files.keys()]
    .map((k) => /^xl\/worksheets\/sheet(\d+)\.xml$/.exec(k))
    .filter(Boolean)
    .sort((a, b) => Number(a[1]) - Number(b[1]));
  const out = [];
  let size = 0;
  for (const m of sheets) {
    if (size > MAX_TEXT) break;
    const xml = files.get(m[0]).toString('utf8');
    const rows = [];
    for (const row of elements(xml, 'row')) {
      if (size > MAX_TEXT) break;
      // Sparse cells: keep (column, value) pairs; a cell at column 50 000 000
      // must not allocate a 50-million-slot array.
      const cells = [];
      let next = 0;
      for (const c of elements(row.inner, 'c')) {
        const ref = (/\br="([A-Z]+\d+)"/.exec(c.attrs) || [])[1];
        const t = (/\bt="(\w+)"/.exec(c.attrs) || [])[1];
        const vEl = elements(c.inner, 'v')[0];
        let v = vEl ? vEl.inner : null;
        if (t === 's' && v != null) v = shared[Number(v)];
        else if (t === 'inlineStr') v = runs(c.inner, 't');
        else if (v != null) v = decodeXml(v);
        const col = ref ? colIndex(ref) : next;
        next = col + 1;
        if (v == null || col > MAX_COL) continue;
        cells.push([col, v]);
      }
      if (!cells.length) continue;
      cells.sort((a, b) => a[0] - b[0]);
      // Gaps become empty columns, but never more than a sheet's width of tabs.
      let line = '';
      let at = 0;
      for (const [col, v] of cells) {
        line += '\t'.repeat(Math.min(col - at, 50)) + v;
        at = col;
      }
      rows.push(line);
      size += line.length;
    }
    const label = names[Number(m[1]) - 1] || `Sheet ${m[1]}`;
    out.push(`--- ${label} ---\n${rows.join('\n')}`);
  }
  return out.join('\n\n');
}

/** Remove <script>/<style> blocks with an indexOf scan (an unclosed one removes the rest). */
function stripBlocks(html, tags) {
  const lower = html.toLowerCase();
  let out = '';
  let i = 0;
  for (;;) {
    let best = -1;
    let tag = null;
    for (const t of tags) {
      const at = lower.indexOf('<' + t, i);
      if (at >= 0 && (best < 0 || at < best)) { best = at; tag = t; }
    }
    if (best < 0) { out += html.slice(i); break; }
    out += html.slice(i, best);
    const end = lower.indexOf('</' + tag, best);
    if (end < 0) break;
    const gt = lower.indexOf('>', end);
    i = gt < 0 ? html.length : gt + 1;
  }
  return out;
}

/** Turn a document buffer into model-ready text, capped to MAX_TEXT. */
function documentText(buf, name) {
  const e = ext(name);
  let text;
  if (OFFICE_EXT.has(e)) {
    let files;
    try { files = zip.read(buf); } catch (err) { throw new Error(`Could not open ${name}: ${err.message}`); }
    text = e === 'docx' ? docxText(files) : e === 'pptx' ? pptxText(files) : xlsxText(files);
  } else {
    text = buf.toString('utf8');
    if (e === 'html' || e === 'htm') {
      text = decodeXml(stripBlocks(text, ['script', 'style']).replace(/<[^>]*>/g, ' ').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n\n'));
    }
  }
  text = text.replace(/\r\n/g, '\n').trim();
  const truncated = text.length > MAX_TEXT;
  return { text: truncated ? text.slice(0, MAX_TEXT) : text, truncated, chars: text.length };
}

/** Pixel size of PNG, JPEG, GIF or WebP from its header; null when unknown. */
function imageSize(buf, e) {
  try {
    if (e === 'png' && buf.readUInt32BE(0) === 0x89504e47) return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    if (e === 'gif') return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
    if (e === 'webp' && buf.toString('ascii', 0, 4) === 'RIFF') {
      const kind = buf.toString('ascii', 12, 16);
      if (kind === 'VP8 ') return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
      if (kind === 'VP8L') {
        const b = buf.readUInt32LE(21);
        return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 };
      }
      if (kind === 'VP8X') return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
    }
    if (e === 'jpg' || e === 'jpeg') {
      let p = 2;
      while (p < buf.length) {
        if (buf[p] !== 0xff) return null;
        const marker = buf[p + 1];
        const len = buf.readUInt16BE(p + 2);
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
          return { width: buf.readUInt16BE(p + 7), height: buf.readUInt16BE(p + 5) };
        }
        p += 2 + len;
      }
    }
    if (e === 'svg') {
      const s = buf.toString('utf8', 0, 4000);
      const vb = /viewBox="[\d.\s-]*?([\d.]+)[\s,]+([\d.]+)"/.exec(s);
      if (vb) return { width: Math.round(Number(vb[1])), height: Math.round(Number(vb[2])) };
    }
  } catch { /* fall through */ }
  return null;
}

module.exports = { classify, documentText, imageSize, ext, IMAGE_MIME };
