'use strict';
/*
 * Minimal ZIP reader and writer on node:zlib. Office files (DOCX, PPTX, XLSX)
 * are ZIP containers, and the PPTX and folder exports are ZIPs we write, so a
 * small codec here keeps the studio free of runtime dependencies.
 *
 * Supports stored (0) and deflate (8) entries. No ZIP64, no encryption: an
 * archive that needs either is rejected with a clear error.
 */

const zlib = require('zlib');

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** DOS date/time for the local header. Fixed so identical input gives identical bytes. */
const DOS_TIME = 0;
const DOS_DATE = (2026 - 1980) << 9 | 1 << 5 | 1;

/**
 * entries: [{ name, data: Buffer|string, store?: boolean }]
 * Returns a Buffer. `store: true` keeps an entry uncompressed (the OOXML
 * [Content_Types].xml does not need it, but mimetype-style entries do).
 */
function write(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const raw = Buffer.isBuffer(e.data) ? e.data : Buffer.from(String(e.data), 'utf8');
    const crc = crc32(raw);
    const deflated = e.store ? null : zlib.deflateRawSync(raw, { level: 6 });
    const useDeflate = deflated && deflated.length < raw.length;
    const body = useDeflate ? deflated : raw;
    const method = useDeflate ? 8 : 0;

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6); // UTF-8 names
    lh.writeUInt16LE(method, 8);
    lh.writeUInt16LE(DOS_TIME, 10);
    lh.writeUInt16LE(DOS_DATE, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(body.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(name.length, 26);
    lh.writeUInt16LE(0, 28);
    locals.push(lh, name, body);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(method, 10);
    ch.writeUInt16LE(DOS_TIME, 12);
    ch.writeUInt16LE(DOS_DATE, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(body.length, 20);
    ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, name);

    offset += lh.length + name.length + body.length;
  }
  const central = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, central, end]);
}

/**
 * Read a ZIP into a Map(name → Buffer). Built for untrusted uploads:
 *  - at most maxEntries files and maxTotal bytes after decompression, counted
 *    from the real output, not the sizes the archive claims;
 *  - every offset is bounds-checked and every local header verified;
 *  - entries may not overlap (one payload listed many times is a bomb);
 *  - stored entries must be the size they claim; CRCs are checked.
 * Anything else throws an Error with a plain message.
 */
function read(buf, { maxEntries = 4000, maxTotal = 200 * 1024 * 1024 } = {}) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw new Error('Not a ZIP file');
  const need = (off, len) => { if (off < 0 || off + len > buf.length) throw new Error('Corrupt ZIP: offset out of range'); };
  // End-of-central-directory sits in the last 64 KB (comment may follow it).
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Not a ZIP file (no central directory)');
  const count = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdOffset === 0xffffffff) throw new Error('ZIP64 archives are not supported');
  if (count > maxEntries) throw new Error(`Archive has ${count} entries, more than the ${maxEntries} allowed`);

  const out = new Map();
  const spans = [];
  let total = 0;
  let p = cdOffset;
  for (let n = 0; n < count; n++) {
    need(p, 46);
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('Corrupt ZIP central directory');
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28);
    const xlen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const lho = buf.readUInt32LE(p + 42);
    need(p + 46, nlen);
    const name = buf.slice(p + 46, p + 46 + nlen).toString('utf8');
    p += 46 + nlen + xlen + clen;
    if (flags & 1) throw new Error('Encrypted ZIP entries are not supported');
    if (name.endsWith('/')) continue;
    need(lho, 30);
    if (buf.readUInt32LE(lho) !== 0x04034b50) throw new Error(`Corrupt ZIP: bad local header for ${name}`);
    const start = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
    need(start, csize);
    for (const [s0, e0] of spans) {
      if (start < e0 && start + csize > s0) throw new Error('Corrupt ZIP: entries overlap');
    }
    spans.push([start, start + csize]);
    const data = buf.slice(start, start + csize);
    let raw;
    if (method === 0) {
      if (csize !== usize) throw new Error(`Corrupt ZIP: stored entry ${name} has inconsistent sizes`);
      raw = data;
    } else if (method === 8) {
      const room = maxTotal - total;
      if (room <= 0) throw new Error('Archive expands past the size limit');
      try { raw = zlib.inflateRawSync(data, { maxOutputLength: Math.min(room, Math.max(usize, 1)) }); }
      catch (e) { throw new Error(/maxOutputLength|buffer/i.test(e.message) ? 'Archive expands past the size limit or lies about its sizes' : `Corrupt ZIP data in ${name}`); }
      if (raw.length !== usize) throw new Error(`Corrupt ZIP: ${name} is not the size it claims`);
    } else {
      throw new Error(`Unsupported ZIP compression method ${method} in ${name}`);
    }
    total += raw.length;
    if (total > maxTotal) throw new Error('Archive expands past the size limit');
    if (crc32(raw) !== crc) throw new Error(`Corrupt ZIP: checksum mismatch in ${name}`);
    out.set(name, raw);
  }
  return out;
}

module.exports = { write, read, crc32 };
