// =============================================================================
//  video/webm.js — a small Matroska / WebM muxer for the 视频 mode (r4). No packages.
// =============================================================================
//  EBML header | Segment (known size) { SeekHead, Info (1 ms timecodes, duration), Tracks (V_VP9 [+ A_OPUS with
//  an OpusHead CodecPrivate], Cluster per video key frame (<= 32 s, SimpleBlocks interleaved by time), Cues (one
//  CuePoint per cluster) } — seekable in browsers and players.
//
//  muxWebM({ video: { width, height, fps, codecId: 'V_VP9', colorSpace (VideoColorSpaceInit), samples: [{ data, key, ts (µs) }] },
//            audio: { sampleRate, channels, preSkip, codecPrivate?, samples: [{ data, ts (µs) }] } | null }) -> Blob

const te = new TextEncoder();

function vintSize(n) { let len = 1; while (len < 8 && n >= 2 ** (7 * len) - 1) len++; return len; }
function encSize(n, len = vintSize(n)) {
  const b = new Uint8Array(len);
  let v = n;
  for (let i = len - 1; i >= 0; i--) { b[i] = v % 256; v = Math.floor(v / 256); }
  b[0] |= 0x80 >> (len - 1);
  return b;
}
function idBytes(id) { const a = []; let v = id; while (v > 0) { a.unshift(v & 255); v = Math.floor(v / 256); } return Uint8Array.from(a); }
const cat = (parts) => { let n = 0; for (const p of parts) n += p.length; const o = new Uint8Array(n); let q = 0; for (const p of parts) { o.set(p, q); q += p.length; } return o; };
function el(id, payload, sizeLen) { return cat([idBytes(id), encSize(payload.length, sizeLen), payload]); }
function uintBytes(v, min = 1) { const a = []; let x = v; while (x > 0 || a.length < min) { a.unshift(x % 256); x = Math.floor(x / 256); } return Uint8Array.from(a); }
const uint = (id, v, min) => el(id, uintBytes(v, min));
const f64 = (id, v) => { const b = new Uint8Array(8); new DataView(b.buffer).setFloat64(0, v); return el(id, b); };
const str = (id, s) => el(id, te.encode(s));
const master = (id, ...children) => el(id, cat(children));

/** OpusHead (RFC 7845) when the encoder gives no description */
export function opusHead(channels, preSkip, sampleRate) {
  const b = new Uint8Array(19), d = new DataView(b.buffer);
  b.set(te.encode('OpusHead'), 0); b[8] = 1; b[9] = channels; d.setUint16(10, preSkip, true); d.setUint32(12, sampleRate, true); d.setInt16(16, 0, true); b[18] = 0;
  return b;
}

export function muxWebM({ video, audio = null }) {
  if (!video || !video.samples.length) throw new Error('webm: no video samples');
  const hasA = !!(audio && audio.samples.length);
  const frameNs = Math.round(1e9 / video.fps);
  const lastV = video.samples[video.samples.length - 1];
  let durMs = (lastV.ts / 1000) + 1000 / video.fps;
  if (hasA) { const la = audio.samples[audio.samples.length - 1]; durMs = Math.max(durMs, (la.ts + (la.dur || 0)) / 1000); }

  const ebml = master(0x1a45dfa3, uint(0x4286, 1), uint(0x42f7, 1), uint(0x42f2, 4), uint(0x42f3, 8), str(0x4282, 'webm'), uint(0x4287, 4), uint(0x4285, 2));
  const info = master(0x1549a966, uint(0x2ad7b1, 1000000), f64(0x4489, durMs), str(0x4d80, 'tingyu-video'), str(0x5741, 'tingyu-video'));
  // Colour: what the encoder reported (decoderConfig.colorSpace). REQUIRED in practice: an RGB-fed VP9 encoder signals
  // full range in the bitstream, and Chrome's <video> pipeline fails with 'video decode error' a few frames in when the
  // container does not say so (measured: shots/r4/video/LOG.md; WebCodecs VideoDecoder decodes either way).
  const vKids = [uint(0xb0, video.width), uint(0xba, video.height)];
  const cs = video.colorSpace;
  if (cs) {
    const M = { rgb: 0, bt709: 1, bt470bg: 5, smpte170m: 6, 'bt2020-ncl': 9 }, T = { bt709: 1, smpte170m: 6, linear: 8, 'iec61966-2-1': 13, pq: 16, hlg: 18 }, P = { bt709: 1, bt470bg: 5, smpte170m: 6, bt2020: 9, smpte432: 12 };
    const c = [];
    if (M[cs.matrix] !== undefined) c.push(uint(0x55b1, M[cs.matrix]));
    if (cs.fullRange !== undefined && cs.fullRange !== null) c.push(uint(0x55b9, cs.fullRange ? 2 : 1));
    if (T[cs.transfer]) c.push(uint(0x55ba, T[cs.transfer]));
    if (P[cs.primaries]) c.push(uint(0x55bb, P[cs.primaries]));
    if (c.length) vKids.push(master(0x55b0, ...c));
  }
  const vTrack = master(0xae, uint(0xd7, 1), uint(0x73c5, 1), uint(0x83, 1), uint(0x9c, 0), str(0x86, video.codecId || 'V_VP9'), uint(0x23e383, frameNs),
    master(0xe0, ...vKids));
  const tracksKids = [vTrack];
  if (hasA) {
    const priv = audio.codecPrivate || opusHead(audio.channels, audio.preSkip ?? 312, audio.sampleRate);
    const preSkip = new DataView(priv.buffer, priv.byteOffset).getUint16(10, true);
    tracksKids.push(master(0xae, uint(0xd7, 2), uint(0x73c5, 2), uint(0x83, 2), uint(0x9c, 0), str(0x86, 'A_OPUS'), el(0x63a2, priv),
      uint(0x56aa, Math.round(preSkip * 1e9 / 48000)), uint(0x56bb, 80000000), master(0xe1, f64(0xb5, audio.sampleRate), uint(0x9f, audio.channels))));
  }
  const tracks = master(0x1654ae6b, ...tracksKids);

  // ---- clusters: start at every video key frame (and at least every 30 s); blocks of both tracks by time
  const blocks = video.samples.map((s) => ({ track: 1, ts: s.ts, key: !!s.key, data: s.data }));
  if (hasA) for (const s of audio.samples) blocks.push({ track: 2, ts: s.ts, key: true, data: s.data });
  blocks.sort((a, b) => a.ts - b.ts || a.track - b.track);
  const clusters = [];
  let cur = null;
  for (const b of blocks) {
    const ms = Math.round(b.ts / 1000);
    if (!cur || (b.track === 1 && b.key && ms > cur.ms) || ms - cur.ms > 30000) { cur = { ms, blocks: [] }; clusters.push(cur); }
    cur.blocks.push(b);
  }
  const clusterBytes = clusters.map((c) => {
    const kids = [uint(0xe7, c.ms)];
    for (const b of c.blocks) {
      const rel = Math.round(b.ts / 1000) - c.ms;
      const head = new Uint8Array(4); head[0] = 0x80 | b.track; new DataView(head.buffer).setInt16(1, rel); head[3] = b.key ? 0x80 : 0;
      kids.push(cat([idBytes(0xa3), encSize(4 + b.data.length), head, b.data]));
    }
    return { ms: c.ms, bytes: master(0x1f43b675, ...kids) };
  });

  // ---- layout: SeekHead (fixed 8-byte positions) | Info | Tracks | Clusters | Cues; positions relative to the segment data
  const seek = (id, pos) => master(0x4dbb, el(0x53ab, idBytes(id)), el(0x53ac, uintBytes(pos, 8)));
  const seekHead = (pi, pt, pc) => master(0x114d9b74, seek(0x1549a966, pi), seek(0x1654ae6b, pt), seek(0x1c53bb6b, pc));
  const shLen = seekHead(0, 0, 0).length;
  const posInfo = shLen, posTracks = posInfo + info.length;
  let p = posTracks + tracks.length;
  const cuePoints = [];
  for (const c of clusterBytes) { cuePoints.push(master(0xbb, uint(0xb3, c.ms), master(0xb7, uint(0xf7, 1), uint(0xf1, p, 8)))); p += c.bytes.length; }
  const posCues = p;
  const cues = master(0x1c53bb6b, ...cuePoints);
  const segPayloadLen = posCues + cues.length;
  const segHead = cat([idBytes(0x18538067), encSize(segPayloadLen, 8)]);
  const parts = [ebml, segHead, seekHead(posInfo, posTracks, posCues), info, tracks, ...clusterBytes.map((c) => c.bytes), cues];
  return new Blob(parts, { type: 'video/webm' });
}
