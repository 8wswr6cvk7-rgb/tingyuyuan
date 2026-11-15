// =============================================================================
//  video/encode.js — browser encoding for the 视频 mode (r4): WebCodecs VideoEncoder / AudioEncoder ->
//  our own muxers (mp4.js, webm.js), or a store-only ZIP of PNG frames (zip.js).
// =============================================================================
//  probeFormats(w, h, fps)  -> { mp4: VideoEncoderConfig | null (H.264 High), webm: config | null (VP9), png: true,
//                               aac: bool, opus: bool }
//  createSink({ format: 'mp4' | 'webm' | 'png', width, height, fps, bitrate, gop, name })
//    .addFrame(rgba: Uint8Array (width x height x 4, top row first), index)   (awaits encoder back-pressure)
//    .finish(audio?) -> { blob, mime, ext, codec, frames, bytes, audio: null | { codec, seconds } }
//    .salvage() -> the same for the frames encoded so far, no audio (r6: after a failure), or null
//    .abort()
//  audio (optional): { sampleRate, numberOfChannels, length, getChannelData(c) } (an AudioBuffer), resampled to
//  48 kHz stereo; AAC-LC in MP4, Opus in WebM. PNG sequences carry no audio (a WAV is added to the ZIP).
import { muxMP4 } from './mp4.js';
import { muxWebM, opusHead } from './webm.js';
import { createZip } from './zip.js';

export const BITRATES = { 1080: 24e6, 1440: 40e6, 2160: 80e6 };
/** per height at 24 / 30 fps; r8_rt60: above 30 fps x1.75 (60 fps: 1440p 70 Mbit/s, 4K 140 Mbit/s) so a frame keeps most of its bits */
export function bitrateFor(h, fps = 30) { const b = h >= 2000 ? BITRATES[2160] : h >= 1400 ? BITRATES[1440] : BITRATES[1080]; return fps > 30 ? Math.round(b * 1.75) : b; }

/** H.264 High profile codec strings whose level fits (frame size in macroblocks, macroblocks / s) */
function avcCandidates(w, h, fps) {
  const fs = Math.ceil(w / 16) * Math.ceil(h / 16), mbps = fs * fps;
  const L = [[0x28, 8192, 245760], [0x2a, 8704, 522240], [0x32, 22080, 589824], [0x33, 36864, 983040], [0x34, 36864, 2073600], [0x3c, 139264, 4177920]];
  return L.filter(([, f, m]) => fs <= f && mbps <= m).map(([c]) => 'avc1.6400' + c.toString(16).padStart(2, '0'));
}
const vp9Codec = (h) => (h > 1440 ? 'vp09.00.51.08' : h > 1080 ? 'vp09.00.50.08' : 'vp09.00.41.08');

export async function probeFormats(w, h, fps, bitrate = bitrateFor(h, fps)) {
  const out = { mp4: null, webm: null, png: typeof OffscreenCanvas !== 'undefined', aac: false, opus: false, webcodecs: typeof VideoEncoder !== 'undefined' };
  if (!out.webcodecs) return out;
  const base = { width: w, height: h, framerate: fps, bitrate, bitrateMode: 'variable', latencyMode: 'quality' };
  for (const codec of avcCandidates(w, h, fps)) {
    const c = { ...base, codec, avc: { format: 'avc' } };
    try { if ((await VideoEncoder.isConfigSupported(c)).supported) { out.mp4 = c; break; } } catch { /* next */ }
  }
  for (const codec of [vp9Codec(h), 'vp09.00.51.08', 'vp09.00.61.08']) {
    const c = { ...base, codec };
    try { if ((await VideoEncoder.isConfigSupported(c)).supported) { out.webm = c; break; } } catch { /* next */ }
  }
  if (typeof AudioEncoder !== 'undefined') {
    try { out.aac = (await AudioEncoder.isConfigSupported({ codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2, bitrate: 192000 })).supported; } catch { out.aac = false; }
    try { out.opus = (await AudioEncoder.isConfigSupported({ codec: 'opus', sampleRate: 48000, numberOfChannels: 2, bitrate: 160000 })).supported; } catch { out.opus = false; }
  }
  return out;
}

const copyDesc = (d) => {
  if (!d) return null;
  if (d instanceof ArrayBuffer) return new Uint8Array(d.slice(0));
  return new Uint8Array(d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength));
};

// ------------------------------------------------------------------------------------------------- audio
async function to48kStereo(buf) {
  if (buf.sampleRate === 48000 && buf.numberOfChannels === 2) return buf;
  const len = Math.ceil(buf.length * 48000 / buf.sampleRate);
  const oac = new OfflineAudioContext(2, len, 48000);
  const src = oac.createBufferSource();
  let b = buf;
  if (!(buf instanceof AudioBuffer)) {   // plain { sampleRate, numberOfChannels, getChannelData } object
    b = new AudioBuffer({ length: buf.length, numberOfChannels: buf.numberOfChannels, sampleRate: buf.sampleRate });
    for (let c = 0; c < buf.numberOfChannels; c++) b.copyToChannel(buf.getChannelData(c), c);
  }
  src.buffer = b; src.connect(oac.destination); src.start();
  return oac.startRendering();
}
async function encodeAudio(kind, buf) {
  const ab = await to48kStereo(buf);
  const chunks = []; let desc = null, err = null;
  const ae = new AudioEncoder({
    output: (c, m) => {
      if (!desc && m?.decoderConfig?.description) desc = copyDesc(m.decoderConfig.description);
      const data = new Uint8Array(c.byteLength); c.copyTo(data);
      chunks.push({ data, ts: c.timestamp, dur: c.duration || 0 });
    },
    error: (e) => { err = e; },
  });
  ae.configure(kind === 'aac' ? { codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2, bitrate: 192000 } : { codec: 'opus', sampleRate: 48000, numberOfChannels: 2, bitrate: 160000 });
  const L = ab.getChannelData(0), R = ab.getChannelData(1), n = ab.length, step = 4800;
  for (let off = 0; off < n && !err; off += step) {
    const k = Math.min(step, n - off), d = new Float32Array(k * 2);
    d.set(L.subarray(off, off + k), 0); d.set(R.subarray(off, off + k), k);
    const a = new AudioData({ format: 'f32-planar', sampleRate: 48000, numberOfFrames: k, numberOfChannels: 2, timestamp: Math.round(off * 1e6 / 48000), data: d });
    ae.encode(a); a.close();
    while (ae.encodeQueueSize > 8) await new Promise((r) => ae.addEventListener('dequeue', r, { once: true }));
  }
  await ae.flush(); ae.close();
  if (err) throw err;
  return { chunks, desc, seconds: n / 48000 };
}
function wavBytes(buf) {
  const ch = buf.numberOfChannels, n = buf.length, sr = buf.sampleRate;
  const out = new Uint8Array(44 + n * ch * 2), v = new DataView(out.buffer);
  const s = (o, t) => { for (let i = 0; i < t.length; i++) out[o + i] = t.charCodeAt(i); };
  s(0, 'RIFF'); v.setUint32(4, 36 + n * ch * 2, true); s(8, 'WAVE'); s(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
  v.setUint16(22, ch, true); v.setUint32(24, sr, true); v.setUint32(28, sr * ch * 2, true); v.setUint16(32, ch * 2, true); v.setUint16(34, 16, true);
  s(36, 'data'); v.setUint32(40, n * ch * 2, true);
  const C = []; for (let c = 0; c < ch; c++) C.push(buf.getChannelData(c));
  let p = 44;
  for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) { const x = Math.max(-1, Math.min(1, C[c][i])); v.setInt16(p, x < 0 ? x * 32768 : x * 32767, true); p += 2; }
  return out;
}

// ------------------------------------------------------------------------------------------------- sinks
export async function createSink(o) {
  const { format, width: W, height: H, fps } = o;
  const name = o.name || 'video';
  if (format === 'png') return pngSink(o, name);
  const caps = o.caps || await probeFormats(W, H, fps, o.bitrate);
  const config = format === 'mp4' ? caps.mp4 : caps.webm;
  if (!config) throw new Error(format === 'mp4' ? '此浏览器不支持 H.264 编码' : '此浏览器不支持 VP9 编码');
  const cfg = { ...config, bitrate: o.bitrate || config.bitrate };
  const samples = []; let description = null, colorSpace = null, error = null, closed = false;
  const enc = new VideoEncoder({
    output: (chunk, meta) => {
      if (meta?.decoderConfig) {
        if (!description && meta.decoderConfig.description) description = copyDesc(meta.decoderConfig.description);
        if (!colorSpace && meta.decoderConfig.colorSpace) colorSpace = { ...meta.decoderConfig.colorSpace };
      }
      const data = new Uint8Array(chunk.byteLength); chunk.copyTo(data);
      samples.push({ data, key: chunk.type === 'key', ts: chunk.timestamp, dur: chunk.duration ?? Math.round(1e6 / fps) });
    },
    error: (e) => { error = e; },
  });
  enc.configure(cfg);
  const gop = o.gop || Math.round(fps);
  let bytes = 0;
  return {
    codec: cfg.codec, format, config: cfg,
    async addFrame(rgba, i) {
      if (error) throw error;
      const vf = new VideoFrame(rgba, { format: 'RGBX', codedWidth: W, codedHeight: H, timestamp: Math.round(i * 1e6 / fps), duration: Math.round(1e6 / fps) });
      enc.encode(vf, { keyFrame: i % gop === 0 });
      vf.close();
      while (enc.encodeQueueSize > 4 && !error) await new Promise((r) => enc.addEventListener('dequeue', r, { once: true }));
      if (error) throw error;
    },
    async finish(audio = null) {
      await enc.flush(); enc.close(); closed = true;
      if (error) throw error;
      return mux(audio);
    },
    /** r6: the frames encoded before a failure (e.g. a lost WebGL context hours into a 路径追踪 film), without sound:
     *  flush what the encoder still holds (bounded wait, errors ignored) and mux it. null when nothing was encoded. */
    async salvage() {
      if (!closed) {
        try { await Promise.race([enc.flush(), new Promise((r) => setTimeout(r, 8000))]); } catch { /* keep what was output */ }
        try { enc.close(); } catch { /* closed */ }
        closed = true;
      }
      return samples.length ? mux(null) : null;
    },
    abort() { if (!closed) { try { enc.close(); } catch { /* closed */ } closed = true; } samples.length = 0; },
  };
  async function mux(audio) {
      let a = null;
      if (audio) {
        const kind = format === 'mp4' ? 'aac' : 'opus';
        if (format === 'mp4' ? caps.aac : caps.opus) a = await encodeAudio(kind, audio);
        else console.warn('[video] no', kind, 'encoder: the sound track is left out');
      }
      let blob;
      if (format === 'mp4') {
        const TS = 90000, delta = Math.round(TS / fps);
        // presentation order: the rank of each chunk's timestamp (decode order = output order)
        const order = samples.map((s, i) => [s.ts, i]).sort((x, y) => x[0] - y[0]);
        const rank = new Array(samples.length); order.forEach(([, i], r) => { rank[i] = r; });
        let shift = 0; samples.forEach((s, i) => { shift = Math.max(shift, i - rank[i]); });
        const vs = samples.map((s, i) => ({ data: s.data, key: s.key, dts: i * delta, pts: (rank[i] + shift) * delta, dur: delta }));
        let au = null;
        if (a) {
          let t = 0;
          const as = a.chunks.map((c) => { const dur = Math.max(1, Math.round((c.dur || 21333) * 48000 / 1e6)); const s = { data: c.data, dts: t, dur }; t += dur; return s; });
          au = { sampleRate: 48000, channels: 2, samples: as, description: a.desc, bitrate: 192000 };
        }
        blob = muxMP4({ video: { width: W, height: H, timescale: TS, samples: vs, description, colorSpace }, audio: au });
      } else {
        let au = null;
        if (a) {
          const priv = a.desc && a.desc.length >= 19 && String.fromCharCode(...a.desc.slice(0, 8)) === 'OpusHead' ? a.desc : opusHead(2, 312, 48000);
          au = { sampleRate: 48000, channels: 2, codecPrivate: priv, samples: a.chunks.map((c) => ({ data: c.data, ts: c.ts, dur: c.dur })) };
        }
        // no colour from the encoder: what Chrome's RGB -> YUV conversion produces (see webm.js: the <video> pipeline needs it)
        const cs = colorSpace || { primaries: 'bt709', transfer: 'iec61966-2-1', matrix: 'bt709', fullRange: true };
        blob = muxWebM({ video: { width: W, height: H, fps, codecId: 'V_VP9', colorSpace: cs, samples: samples.map((s) => ({ data: s.data, key: s.key, ts: s.ts })) }, audio: au });
      }
      for (const s of samples) bytes += s.data.length;
      return { blob, mime: blob.type, ext: format, codec: cfg.codec, frames: samples.length, bytes: blob.size, videoBytes: bytes, audio: a ? { codec: format === 'mp4' ? 'aac' : 'opus', seconds: a.seconds, packets: a.chunks.length } : null };
  }
}

function pngSink(o, name) {
  const { width: W, height: H } = o;
  const zip = createZip();
  const cv = new OffscreenCanvas(W, H), g = cv.getContext('2d');
  let frames = 0;
  return {
    codec: 'png', format: 'png',
    async addFrame(rgba, i) {
      g.putImageData(new ImageData(new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, W * H * 4), W, H), 0, 0);
      const blob = await cv.convertToBlob({ type: 'image/png' });
      zip.add(`${name}/${name}_${String(i).padStart(5, '0')}.png`, new Uint8Array(await blob.arrayBuffer()));
      frames++;
    },
    async finish(audio = null) {
      if (audio) zip.add(`${name}/${name}_audio.wav`, wavBytes(await to48kStereo(audio)));
      const blob = zip.finish();
      return { blob, mime: blob.type, ext: 'zip', codec: 'png', frames, bytes: blob.size, audio: audio ? { codec: 'wav' } : null };
    },
    async salvage() { return frames ? { blob: zip.finish(), mime: 'application/zip', ext: 'zip', codec: 'png', frames, bytes: 0, audio: null } : null; },
    abort() { frames = 0; },
  };
}
