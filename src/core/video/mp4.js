// =============================================================================
//  video/mp4.js — a small ISO-BMFF (MP4) muxer for the 视频 mode (r4). No packages.
// =============================================================================
//  Writes a plain (non-fragmented) progressive MP4: ftyp | moov | mdat ("fast start": moov before mdat, so a
//  player can start before it has read the whole file). Tracks:
//    video  H.264 / AVC: sample entry 'avc1' + the encoder's avcC (WebCodecs decoderConfig.description, avc
//           format = length-prefixed NAL units), colr from decoderConfig.colorSpace, pasp 1:1, stss (key frames),
//           ctts when presentation order differs from decode order.
//    audio  (optional) AAC-LC: 'mp4a' + esds (AudioSpecificConfig from decoderConfig.description).
//  Samples are interleaved in ~0.5 s chunks per track. 64-bit chunk offsets (co64) above 4 GiB.
//  The file is returned as a Blob made of the sample buffers themselves (no big copy).
//
//  muxMP4({ video: { width, height, timescale, samples: [{ data: Uint8Array, key, dts, pts, dur }], description },
//           audio: { sampleRate, channels, samples: [{ data, dts, dur }], description } | null })  -> Blob
//  (dts / pts / dur in the track's timescale; audio timescale = sampleRate)

const te = new TextEncoder();
const u8 = (n) => new Uint8Array(n);

/** big-endian byte writer */
class W {
  constructor() { this.parts = []; this.len = 0; }
  bytes(b) { this.parts.push(b); this.len += b.length; return this; }
  u8(v) { return this.bytes(Uint8Array.of(v & 255)); }
  u16(v) { const b = u8(2); new DataView(b.buffer).setUint16(0, v); return this.bytes(b); }
  u24(v) { return this.bytes(Uint8Array.of((v >>> 16) & 255, (v >>> 8) & 255, v & 255)); }
  u32(v) { const b = u8(4); new DataView(b.buffer).setUint32(0, v >>> 0); return this.bytes(b); }
  i32(v) { const b = u8(4); new DataView(b.buffer).setInt32(0, v | 0); return this.bytes(b); }
  u64(v) { const b = u8(8); const d = new DataView(b.buffer); d.setUint32(0, Math.floor(v / 4294967296)); d.setUint32(4, v >>> 0); return this.bytes(b); }
  str(s) { return this.bytes(te.encode(s)); }
  zeros(n) { return this.bytes(u8(n)); }
  out() { const o = u8(this.len); let p = 0; for (const b of this.parts) { o.set(b, p); p += b.length; } return o; }
}
function box(type, ...content) {
  const w = new W();
  let n = 8; for (const c of content) n += c.length;
  w.u32(n).str(type);
  for (const c of content) w.bytes(c);
  return w.out();
}
const fullbox = (type, version, flags, ...content) => box(type, new W().u8(version).u24(flags).out(), ...content);
const MATRIX = [0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000];

function mvhd(durMs, nextTrack) {
  const w = new W().u32(0).u32(0).u32(1000).u32(durMs).u32(0x00010000).u16(0x0100).zeros(10);
  for (const m of MATRIX) w.u32(m);
  w.zeros(24).u32(nextTrack);
  return fullbox('mvhd', 0, 0, w.out());
}
function tkhd(id, durMs, audio, width, height) {
  const w = new W().u32(0).u32(0).u32(id).u32(0).u32(durMs).zeros(8).u16(0).u16(0).u16(audio ? 0x0100 : 0).u16(0);
  for (const m of MATRIX) w.u32(m);
  w.u32(audio ? 0 : width * 65536).u32(audio ? 0 : height * 65536);
  return fullbox('tkhd', 0, 3, w.out());
}
const mdhd = (timescale, dur) => fullbox('mdhd', 0, 0, new W().u32(0).u32(0).u32(timescale).u32(dur).u16(0x55c4).u16(0).out());
const hdlr = (type, name) => fullbox('hdlr', 0, 0, new W().u32(0).str(type).zeros(12).str(name).u8(0).out());
const dinf = () => box('dinf', fullbox('dref', 0, 0, new W().u32(1).out(), fullbox('url ', 0, 1)));

function avc1(t) {
  const w = new W().zeros(6).u16(1).u16(0).u16(0).zeros(12).u16(t.width).u16(t.height).u32(0x00480000).u32(0x00480000).u32(0).u16(1);
  const name = te.encode('听雨园 H.264').slice(0, 31);
  w.u8(name.length).bytes(name).zeros(31 - name.length).u16(0x0018).u16(0xffff);
  // colour description: what the encoder reported (decoderConfig.colorSpace), else none (the SPS VUI decides)
  const cs = t.colorSpace, P = { bt709: 1, bt470bg: 5, smpte170m: 6, bt2020: 9, smpte432: 12 },
    T = { bt709: 1, smpte170m: 6, linear: 8, 'iec61966-2-1': 13, pq: 16, hlg: 18 }, M = { rgb: 0, bt709: 1, bt470bg: 5, smpte170m: 6, 'bt2020-ncl': 9 };
  const extra = [];
  if (cs && P[cs.primaries] && T[cs.transfer] && M[cs.matrix] !== undefined) extra.push(box('colr', new W().str('nclx').u16(P[cs.primaries]).u16(T[cs.transfer]).u16(M[cs.matrix]).u8(cs.fullRange ? 0x80 : 0).out()));
  extra.push(box('pasp', new W().u32(1).u32(1).out()));
  return box('avc1', w.out(), box('avcC', t.description), ...extra);
}
function descr(tag, payload) {   // MPEG-4 descriptor with a 4-byte length (always valid)
  const n = payload.length;
  return new W().u8(tag).u8(0x80 | ((n >>> 21) & 127)).u8(0x80 | ((n >>> 14) & 127)).u8(0x80 | ((n >>> 7) & 127)).u8(n & 127).bytes(payload).out();
}
function mp4a(t) {
  const asc = t.description || new Uint8Array(0);
  const dsi = descr(0x05, asc);
  const dcd = descr(0x04, new W().u8(0x40).u8(0x15).u24(0).u32(t.bitrate || 0).u32(t.bitrate || 0).bytes(dsi).out());
  const sl = descr(0x06, Uint8Array.of(2));
  const es = descr(0x03, new W().u16(0).u8(0).bytes(dcd).bytes(sl).out());
  const w = new W().zeros(6).u16(1).zeros(8).u16(t.channels).u16(16).u16(0).u16(0).u32(t.sampleRate * 65536);
  return box('mp4a', w.out(), fullbox('esds', 0, 0, es));
}

/** run-length table helper: [[count, value], ...] */
function runs(values) {
  const out = [];
  for (const v of values) { const l = out[out.length - 1]; if (l && l[1] === v) l[0]++; else out.push([1, v]); }
  return out;
}
function stbl(t, chunks, offsets, big) {
  const S = t.samples;
  const sttsRuns = runs(S.map((s) => s.dur));
  const stts = fullbox('stts', 0, 0, (() => { const w = new W().u32(sttsRuns.length); for (const [c, v] of sttsRuns) w.u32(c).u32(v); return w.out(); })());
  const parts = [fullbox('stsd', 0, 0, new W().u32(1).out(), t.kind === 'video' ? avc1(t) : mp4a(t)), stts];
  if (t.kind === 'video') {
    const offs = S.map((s) => (s.pts ?? s.dts) - s.dts);
    if (offs.some((o) => o !== 0)) {
      const r = runs(offs);
      const w = new W().u32(r.length); for (const [c, v] of r) w.u32(c).i32(v);
      parts.push(fullbox('ctts', 1, 0, w.out()));
    }
    const keys = []; S.forEach((s, i) => { if (s.key) keys.push(i + 1); });
    if (keys.length < S.length) { const w = new W().u32(keys.length); for (const k of keys) w.u32(k); parts.push(fullbox('stss', 0, 0, w.out())); }
  }
  // stsc: chunks with equal sample counts collapse into one entry
  const sc = []; chunks.forEach((c, i) => { const l = sc[sc.length - 1]; if (!l || l[1] !== c.count) sc.push([i + 1, c.count]); });
  { const w = new W().u32(sc.length); for (const [f, n] of sc) w.u32(f).u32(n).u32(1); parts.push(fullbox('stsc', 0, 0, w.out())); }
  { const w = new W().u32(0).u32(S.length); for (const s of S) w.u32(s.data.length); parts.push(fullbox('stsz', 0, 0, w.out())); }
  { const w = new W().u32(offsets.length); for (const o of offsets) (big ? w.u64(o) : w.u32(o)); parts.push(fullbox(big ? 'co64' : 'stco', 0, 0, w.out())); }
  return box('stbl', ...parts);
}
function trak(t, id, chunks, offsets, big) {
  const durMs = Math.round((t.duration / t.timescale) * 1000);
  const media = t.kind === 'video'
    ? box('minf', fullbox('vmhd', 0, 1, new W().zeros(8).out()), dinf(), stbl(t, chunks, offsets, big))
    : box('minf', fullbox('smhd', 0, 0, new W().u32(0).out()), dinf(), stbl(t, chunks, offsets, big));
  return box('trak', tkhd(id, durMs, t.kind === 'audio', t.width, t.height),
    box('mdia', mdhd(t.timescale, t.duration), hdlr(t.kind === 'video' ? 'vide' : 'soun', t.kind === 'video' ? 'VideoHandler' : 'SoundHandler'), media));
}

export function muxMP4({ video, audio = null }) {
  if (!video || !video.samples.length) throw new Error('mp4: no video samples');
  if (!video.description) throw new Error('mp4: missing avcC (decoderConfig.description)');
  const tracks = [{ kind: 'video', ...video }];
  if (audio && audio.samples.length) tracks.push({ kind: 'audio', timescale: audio.sampleRate, ...audio });
  for (const t of tracks) {
    const last = t.samples[t.samples.length - 1];
    t.duration = t.samples.reduce((a, s) => a + s.dur, 0);
    t.endSec = (last.dts + last.dur) / t.timescale;
  }
  // ---- interleave: ~0.5 s chunks, ordered by start time
  const chunkSec = 0.5, list = [];
  for (const t of tracks) {
    t.chunks = [];
    let cur = null;
    t.samples.forEach((s, i) => {
      const sec = s.dts / t.timescale;
      if (!cur || sec >= cur.t0 + chunkSec) { cur = { track: t, t0: sec, first: i, count: 0, bytes: 0 }; t.chunks.push(cur); list.push(cur); }
      cur.count++; cur.bytes += s.data.length;
    });
  }
  list.sort((a, b) => a.t0 - b.t0 || (a.track.kind === 'video' ? -1 : 1));
  const mdatBytes = list.reduce((a, c) => a + c.bytes, 0);
  const ftyp = box('ftyp', new W().str('isom').u32(512).str('isom').str('iso2').str('avc1').str('mp41').out());
  const build = (base, big) => {
    let p = base;
    for (const c of list) { c.offset = p; p += c.bytes; }
    const traks = tracks.map((t, i) => trak(t, i + 1, t.chunks, t.chunks.map((c) => c.offset), big));
    const durMs = Math.round(Math.max(...tracks.map((t) => t.endSec)) * 1000);
    return box('moov', mvhd(durMs, tracks.length + 1), ...traks);
  };
  const bigMdat = mdatBytes + 8 > 0xffffffff;
  const mdatHead = bigMdat ? new W().u32(1).str('mdat').u64(mdatBytes + 16).out() : new W().u32(mdatBytes + 8).str('mdat').out();
  // moov size does not depend on the offset values, only on stco vs co64: size it once, then write real offsets
  let big = false;
  let moov = build(0, false);
  const base0 = ftyp.length + moov.length + mdatHead.length;
  if (base0 + mdatBytes > 0xffffffff) { big = true; moov = build(0, true); }
  moov = build(ftyp.length + moov.length + mdatHead.length, big);
  const parts = [ftyp, moov, mdatHead];
  for (const c of list) for (let i = c.first; i < c.first + c.count; i++) parts.push(c.track.samples[i].data);
  return new Blob(parts, { type: 'video/mp4' });
}
