// =============================================================================
//  video/zip.js — store-only ZIP writer (PNG-sequence fallback of the 视频 mode, r4). No packages.
// =============================================================================
//  createZip() -> { add(name, Uint8Array), size, count, finish() -> Blob }
//  Entries are stored (method 0: PNG is already deflated), UTF-8 names (flag 0x0800), CRC-32, one central
//  directory. Classic ZIP limits apply: < 65535 entries and < 4 GiB in total (add() throws past them).

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
export function crc32(b) {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function dosTime(d) {
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (Math.floor(d.getSeconds() / 2)),
    date: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}
const te = new TextEncoder();

export function createZip() {
  const parts = [], central = [];
  let offset = 0;
  const { time, date } = dosTime(new Date());
  return {
    get size() { return offset; },
    get count() { return central.length; },
    add(name, data) {
      if (central.length >= 65534) throw new Error('zip: too many entries');
      if (offset + data.length + 30 + 512 > 0xfff00000) throw new Error('zip: archive would exceed 4 GiB');
      const nm = te.encode(name), crc = crc32(data);
      const h = new Uint8Array(30 + nm.length), v = new DataView(h.buffer);
      v.setUint32(0, 0x04034b50, true); v.setUint16(4, 20, true); v.setUint16(6, 0x0800, true); v.setUint16(8, 0, true);
      v.setUint16(10, time, true); v.setUint16(12, date, true); v.setUint32(14, crc, true);
      v.setUint32(18, data.length, true); v.setUint32(22, data.length, true); v.setUint16(26, nm.length, true); v.setUint16(28, 0, true);
      h.set(nm, 30);
      const c = new Uint8Array(46 + nm.length), w = new DataView(c.buffer);
      w.setUint32(0, 0x02014b50, true); w.setUint16(4, 20, true); w.setUint16(6, 20, true); w.setUint16(8, 0x0800, true); w.setUint16(10, 0, true);
      w.setUint16(12, time, true); w.setUint16(14, date, true); w.setUint32(16, crc, true); w.setUint32(20, data.length, true); w.setUint32(24, data.length, true);
      w.setUint16(28, nm.length, true); w.setUint32(42, offset, true);
      c.set(nm, 46);
      central.push(c);
      parts.push(h, data);
      offset += h.length + data.length;
    },
    finish() {
      let cdSize = 0; for (const c of central) cdSize += c.length;
      const e = new Uint8Array(22), v = new DataView(e.buffer);
      v.setUint32(0, 0x06054b50, true); v.setUint16(8, central.length, true); v.setUint16(10, central.length, true);
      v.setUint32(12, cdSize, true); v.setUint32(16, offset, true);
      return new Blob([...parts, ...central, e], { type: 'application/zip' });
    },
  };
}
