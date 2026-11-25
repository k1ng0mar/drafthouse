'use strict';
/*
 * Openly licensed photographs for designs.
 *
 * The model cannot fetch pictures, so it marks a photo slot instead:
 *
 *   <img data-dh-photo="sourdough loaves cooling on a bakery rack" alt="…">
 *
 * fill() searches Wikimedia Commons and Openverse for that subject, keeps only
 * licences that allow reuse with credit (public domain, CC0, CC BY, CC BY-SA),
 * downloads the best match into the project's attachments and points the
 * image at it. credits() writes one line naming every photo, its author and
 * licence, which CC BY and BY-SA require.
 *
 * Search terms go to commons.wikimedia.org and api.openverse.org. Turn this
 * off with "photos": false in data/config.json or DRAFTHOUSE_PHOTOS=0.
 */

const store = require('./store');
const attachments = require('./attachments');
const netguard = require('./netguard');

const UA = `DrafthouseStudio/${require('../package.json').version} (open-source design studio)`;
const MAX_PER_PASS = 6;
const MAX_BYTES = 8 * 1024 * 1024;
const TIMEOUT_MS = 15000;
const MIN_WIDTH = 900;

const SLOT_RE = /<img\b[^>]*\bdata-dh-photo\s*=\s*(["'])([^"']*)\1[^>]*>/gi;
const CREDITS_RE = /\s*<p\b[^>]*\bdata-dh-credits\b[^>]*>[\s\S]*?<\/p>/gi;

function enabled() {
  if (process.env.DRAFTHOUSE_PHOTOS === '0') return false;
  try { return store.loadConfig().photos !== false; } catch { return true; }
}

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/** Decode the entities a model may write into an attribute (it rewrites credits with &ldquo; and friends). */
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', mdash: '—', ndash: '–', hellip: '…', copy: '©' };
const unesc = (s) => String(s || '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
  if (e[0] === '#') {
    const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
  }
  return NAMED[e.toLowerCase()] !== undefined ? NAMED[e.toLowerCase()] : m;
});
const plain = (html) => String(html || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

/** A licence that allows reuse in a client design, as a short label, or null. */
function licenceLabel(raw, version) {
  const v = String(raw || '').trim();
  if (/\b(?:nc|nd)\b|non-?commercial|no-?deriv|fair use|gfdl/i.test(v)) return null;
  if (/^(?:pdm|public domain|pd\b|pd-)/i.test(v)) return 'Public domain';
  if (/^cc0/i.test(v)) return 'CC0';
  const m = v.match(/^(?:cc[\s-]?)?(by-sa|by)(?:[\s-]*([\d.]+))?(?:\s+[a-z]{2,})?$/i);
  if (!m) return null;
  const kind = /sa/i.test(m[1] || '') ? 'BY-SA' : 'BY';
  const ver = m[2] || version || '';
  return `CC ${kind}${ver ? ' ' + ver : ''}`;
}

function licenceUrl(label) {
  const m = String(label).match(/^CC (BY(?:-SA)?) ([\d.]+)$/);
  if (m) return `https://creativecommons.org/licenses/${m[1].toLowerCase()}/${m[2]}/`;
  if (label === 'CC0') return 'https://creativecommons.org/publicdomain/zero/1.0/';
  return null;
}

async function getJson(url, signal) {
  const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: anySignal(signal) });
  if (!r.ok) throw new Error(`${new URL(url).host} answered ${r.status}`);
  return r.json();
}

function anySignal(signal) {
  const t = AbortSignal.timeout(TIMEOUT_MS);
  return signal ? AbortSignal.any([signal, t]) : t;
}

async function searchCommons(query, signal) {
  const u = new URL('https://commons.wikimedia.org/w/api.php');
  Object.entries({
    action: 'query', format: 'json', generator: 'search', gsrnamespace: '6', gsrlimit: '12',
    gsrsearch: `${query} filetype:bitmap`, prop: 'imageinfo', iiprop: 'url|size|mime|extmetadata',
    iiurlwidth: '1600', iiextmetadatafilter: 'LicenseShortName|Artist|ObjectName',
  }).forEach(([k, v]) => u.searchParams.set(k, v));
  const d = await getJson(u, signal);
  const pages = Object.values((d.query && d.query.pages) || {}).sort((a, b) => (a.index || 0) - (b.index || 0));
  const out = [];
  for (const p of pages) {
    const ii = (p.imageinfo || [])[0];
    if (!ii || !/^image\/(jpeg|png|webp)$/.test(ii.mime) || ii.width < MIN_WIDTH) continue;
    const m = ii.extmetadata || {};
    const licence = licenceLabel(plain(m.LicenseShortName && m.LicenseShortName.value));
    if (!licence) continue;
    out.push({
      url: ii.thumburl || ii.url,
      width: ii.thumbwidth || ii.width,
      height: ii.thumbheight || ii.height,
      title: plain(m.ObjectName && m.ObjectName.value) || p.title.replace(/^File:/, '').replace(/\.\w+$/, ''),
      words: `${p.title} ${plain(m.ObjectName && m.ObjectName.value)}`,
      creator: plain(m.Artist && m.Artist.value).slice(0, 80) || 'Unknown author',
      licence,
      landing: ii.descriptionurl || `https://commons.wikimedia.org/wiki/${encodeURIComponent(p.title)}`,
      source: 'Wikimedia Commons',
    });
  }
  return out;
}

async function searchOpenverse(query, signal) {
  const u = new URL('https://api.openverse.org/v1/images/');
  Object.entries({ q: query, license: 'cc0,pdm,by,by-sa', page_size: '12', mature: 'false' })
    .forEach(([k, v]) => u.searchParams.set(k, v));
  const d = await getJson(u, signal);
  const out = [];
  for (const r of d.results || []) {
    if (!r.url || (r.width && r.width < MIN_WIDTH)) continue;
    const licence = licenceLabel(r.license, r.license_version);
    if (!licence) continue;
    out.push({
      url: r.url,
      width: r.width || null,
      height: r.height || null,
      title: plain(r.title).slice(0, 90) || 'Untitled',
      words: [plain(r.title), ...(r.tags || []).map((t) => t && t.name)].filter(Boolean).join(' '),
      creator: plain(r.creator).slice(0, 80) || 'Unknown author',
      licence,
      landing: r.foreign_landing_url || r.url,
      source: r.source ? `${r.source[0].toUpperCase()}${r.source.slice(1)} via Openverse` : 'Openverse',
    });
  }
  return out;
}

const STOP = new Set('with from that this their there into onto over under near small large close view interior exterior photo image picture shot daytime night natural light some very'.split(' '));
/** The words of a subject that a matching photo's title or tags should share. */
function keywords(query) {
  return [...new Set(String(query).toLowerCase().split(/[^a-z\u00c0-\u024f]+/).filter((w) => w.length > 3 && !STOP.has(w)))];
}
/** How many subject words a candidate's title and tags mention (5-letter stems, so "bicycles" meets "bicycle"). */
function relevance(c, keys) {
  const hay = String(c.words || c.title || '').toLowerCase();
  return keys.filter((k) => hay.includes(k.slice(0, 5))).length;
}

/**
 * Candidates for a subject from both sources, most relevant first. Archive
 * search matches loosely (a long query once returned a 1928 shopping arcade
 * for "bicycle repair workshop"), so a candidate must mention at least one
 * word of the subject, and two when the subject has three or more.
 */
async function search(query, signal) {
  const keys = keywords(query);
  const need = keys.length >= 3 ? 2 : 1;
  const run = async (q) => {
    const [a, b] = await Promise.all([searchOpenverse(q, signal).catch(() => []), searchCommons(q, signal).catch(() => [])]);
    const out = [];
    for (let i = 0; i < Math.max(a.length, b.length); i++) { if (a[i]) out.push(a[i]); if (b[i]) out.push(b[i]); }
    return out
      .map((c, i) => ({ c, i, score: relevance(c, keys) }))
      .filter((x) => x.score >= need)
      .sort((x, y) => y.score - x.score || x.i - y.i)
      .map((x) => x.c);
  };
  let found = await run(query);
  if (!found.length && keys.length > 3) found = await run(keys.slice(0, 3).join(' '));
  return found;
}

/** Download one image over https, refusing internal hosts at every redirect. */
async function download(url, signal) {
  let current = url;
  for (let hop = 0; hop < 4; hop++) {
    const u = new URL(current);
    if (u.protocol !== 'https:') throw new Error('photo URL is not https');
    await netguard.assertPublicHost(u.hostname);
    const r = await fetch(u, { redirect: 'manual', headers: { 'User-Agent': UA, Accept: 'image/*' }, signal: anySignal(signal) });
    if (r.status >= 300 && r.status < 400 && r.headers.get('location')) { current = new URL(r.headers.get('location'), u).href; continue; }
    if (!r.ok) throw new Error(`photo host answered ${r.status}`);
    const type = String(r.headers.get('content-type') || '').split(';')[0].trim();
    const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }[type];
    if (!ext) throw new Error(`not a photo (${type || 'no type'})`);
    if (Number(r.headers.get('content-length') || 0) > MAX_BYTES) throw new Error('photo too large');
    const chunks = [];
    let size = 0;
    for await (const c of r.body) {
      size += c.length;
      if (size > MAX_BYTES) throw new Error('photo too large');
      chunks.push(Buffer.from(c));
    }
    return { data: Buffer.concat(chunks), ext };
  }
  throw new Error('too many redirects');
}

const attr = (tag, name) => {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*(["'])([^"']*)\\1`, 'i'));
  return m ? m[2] : null;
};
const hasSrc = (tag) => /\ssrc\s*=\s*(["'])(?!\1)(?!#)[^"']+\1/i.test(tag);

/** Pick the candidate closest to the slot's shape (from its width/height attributes). */
function bestFor(cands, tag) {
  const w = Number(attr(tag, 'width')), h = Number(attr(tag, 'height'));
  if (!(w > 0 && h > 0)) return cands[0] || null;
  const want = w / h;
  const top = cands.slice(0, 4).filter((c) => c.width && c.height);
  if (!top.length) return cands[0] || null;
  return top.reduce((best, c) => (Math.abs(Math.log((c.width / c.height) / want)) < Math.abs(Math.log((best.width / best.height) / want)) ? c : best));
}

/**
 * Fill every empty photo slot. Returns { html, filled, missing }. Never throws:
 * a slot it cannot fill stays empty, and the gate reports it as a broken image.
 */
async function fill(html, project, opts = {}) {
  const slots = [...String(html || '').matchAll(SLOT_RE)].filter((m) => !hasSrc(m[0]));
  const result = { html, filled: [], missing: [] };
  if (!slots.length || !enabled()) return result;
  const byQuery = new Map();
  const used = new Set();
  // A subject already fetched for this project is reused, not downloaded again.
  for (const a of (project && project.attachments) || []) if (a.photo && a.photo.query) byQuery.set(a.photo.query.toLowerCase(), { att: a, meta: a.photo });
  let fetched = 0;
  let out = html;
  for (const m of slots) {
    const tag = m[0];
    const query = m[2].trim().slice(0, 120);
    if (!query) continue;
    let hit = byQuery.get(query.toLowerCase());
    if (!hit && fetched < MAX_PER_PASS) {
      fetched++;
      try {
        const cands = (await search(query, opts.signal)).filter((c) => !used.has(c.url));
        const order = [bestFor(cands, tag), ...cands].filter(Boolean);
        for (const c of order.slice(0, 3)) {
          try {
            let att = null;
            if (project) {
              const { data, ext } = await download(c.url, opts.signal);
              const slug = query.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'photo';
              att = attachments.add(project, { name: `${slug}.${ext}`, data });
              att.photo = { query, title: c.title, creator: c.creator, licence: c.licence, landing: c.landing, source: c.source };
            }
            hit = { att, meta: { query, ...c } };
            byQuery.set(query.toLowerCase(), hit);
            used.add(c.url);
            break;
          } catch (e) { if (opts.signal && opts.signal.aborted) throw e; /* try the next candidate */ }
        }
      } catch (e) {
        if (opts.signal && opts.signal.aborted) return result;
      }
    }
    if (!hit) { result.missing.push(query); continue; }
    const src = hit.att ? attachments.urlFor(project.id, hit.att.id) : hit.meta.url;
    const credit = `“${hit.meta.title}” by ${hit.meta.creator}, ${hit.meta.licence}`;
    const cleaned = tag.replace(/\s(?:src|data-dh-credit|data-dh-credit-href)\s*=\s*(["'])[^"']*\1/gi, '');
    const filled = cleaned.replace(/^<img\b/i, `<img src="${esc(src)}" data-dh-credit="${esc(credit)}" data-dh-credit-href="${esc(hit.meta.landing)}"`);
    out = out.replace(tag, () => filled);
    result.filled.push({ query, credit });
  }
  result.html = out;
  return result;
}

/**
 * Rewrite the credits line from the photos the page uses: in the last footer
 * when there is one, else at the end of the body. Removed when no credited
 * photo is left.
 */
function credits(html) {
  let out = String(html || '').replace(CREDITS_RE, '');
  const seen = new Set();
  const items = [];
  for (const m of out.matchAll(/<img\b[^>]*>/gi)) {
    const credit = unesc(attr(m[0], 'data-dh-credit'));
    if (!credit || seen.has(credit)) continue;
    seen.add(credit);
    const href = unesc(attr(m[0], 'data-dh-credit-href'));
    const lic = (credit.match(/, ([^,]+)$/) || [])[1] || '';
    const licHref = licenceUrl(lic);
    const text = esc(lic ? credit.slice(0, credit.length - lic.length - 2) : credit);
    const link = /^https:\/\/[^\s"'<>]+$/i.test(href) ? esc(href) : null;
    // Links take the line's colour: the browser's default blue failed contrast on dark pages.
    const a = (href, label) => `<a href="${href}" style="color:inherit">${label}</a>`;
    items.push(`${link ? a(link, text) : text}${lic ? `, ${licHref ? a(licHref, esc(lic)) : esc(lic)}` : ''}`);
  }
  if (!items.length) return out;
  // Its own block with the page's width and gutter, after the footer: inside
  // a footer's flex or grid layout it landed under the footer's buttons.
  const line = `<p data-dh-credits style="box-sizing:border-box;max-width:1120px;margin:1.25rem auto;padding:0 clamp(20px,5vw,48px);font-size:0.8125rem;line-height:1.5">Photos: ${items.join('; ')}.</p>`;
  const at = out.toLowerCase().lastIndexOf('</footer>');
  if (at >= 0) return out.slice(0, at + 9) + '\n' + line + out.slice(at + 9);
  const body = out.toLowerCase().lastIndexOf('</body>');
  return body >= 0 ? out.slice(0, body) + line + '\n' + out.slice(body) : out + line;
}

/** fill() then credits(), for the pipeline. */
async function prepare(html, project, opts = {}) {
  const r = await fill(html, project, opts);
  if (opts.onFilled && (r.filled.length || r.missing.length)) {
    try { opts.onFilled(r); } catch { /* a UI note must not stop the run */ }
  }
  return credits(r.html);
}

module.exports = { enabled, fill, credits, prepare, licenceLabel, search, keywords, relevance };
