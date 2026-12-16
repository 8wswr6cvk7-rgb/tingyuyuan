// Pre-baked asset loader: KTX2 (UASTC -> GPU BC7/ASTC), WebP atlases & terrain arrays,
// quantized rockery packs (lo + hi), and generic static geometry packs (terrain / trees / architecture).
import * as THREE from 'three';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';

let _ktx2 = null;
let _maxAniso = 8;
const _manifestCache = new Map();

export function setBakedAniso(n) { _maxAniso = Math.max(1, Math.min(16, n || 8)); }

/** Release duplicate CPU-side typed arrays on pure-visual static BufferGeometry after GPU upload. */
export function freeAfterUpload(geo) {
  if (!geo || geo._freeHooked) return geo;
  geo._freeHooked = true;
  const drop = function () { this.array = null; };
  for (const attr of Object.values(geo.attributes || {})) {
    if (attr && !attr.isInterleavedBufferAttribute && !attr.onUploadCallback) attr.onUpload(drop);
  }
  if (geo.index && !geo.index.onUploadCallback) geo.index.onUpload(drop);
  return geo;
}

export function getKTX2Loader(renderer) {
  if (!_ktx2) {
    _ktx2 = new KTX2Loader();
    _ktx2.setTranscoderPath('./basis/');
    _ktx2.detectSupport(renderer);
  }
  return _ktx2;
}

export async function fetchJSON(url) {
  if (_manifestCache.has(url)) return _manifestCache.get(url);
  const p = fetch(url).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  _manifestCache.set(url, p);
  return p;
}

export async function loadKTX2(renderer, url, { srgb = false, repeat = null, anisotropy = 8 } = {}) {
  const loader = getKTX2Loader(renderer);
  const tex = await loader.loadAsync(url);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.anisotropy = Math.min(anisotropy, _maxAniso, renderer.capabilities.getMaxAnisotropy());
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  if (repeat) tex.repeat.set(repeat[0], repeat[1]);
  tex.needsUpdate = true;
  return tex;
}

export async function loadWebPBitmap(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  const blob = await res.blob();
  return createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
}

export async function loadWebPTexture(url, { srgb = false, anisotropy = 8, flipY = false, wrap = THREE.ClampToEdgeWrapping } = {}) {
  const bmp = await loadWebPBitmap(url);
  const tex = new THREE.Texture(bmp);
  tex.flipY = flipY;
  tex.wrapS = tex.wrapT = wrap;
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = Math.min(anisotropy, _maxAniso);
  tex.needsUpdate = true;
  return tex;
}

export async function loadWebPRGBA(url) {
  const bmp = await loadWebPBitmap(url);
  const w = bmp.width, h = bmp.height;
  const cv = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h });
  const g = cv.getContext('2d', { willReadFrequently: true });
  g.drawImage(bmp, 0, 0);
  const img = g.getImageData(0, 0, w, h);
  bmp.close?.();
  return { data: new Uint8Array(img.data.buffer), width: w, height: h };
}

async function gunzip(arrayBuffer) {
  const ds = new DecompressionStream('gzip');
  const stream = new Response(arrayBuffer).body.pipeThrough(ds);
  return new Response(stream).arrayBuffer();
}

/** Load quantized pre-baked rockery binary pack ('lo' or 'hi') into exact startGeneration() payload map. */
export async function loadRockeryPack(pack = 'lo') {
  const url = `./baked/rockery_${pack}.bin.gz`;
  const res = await fetch(url);
  if (!res.ok) return null;
  const rawBuf = await gunzip(await res.arrayBuffer());
  const dv = new DataView(rawBuf);
  const hdrLen = dv.getUint32(0, true);
  const manifest = JSON.parse(new TextDecoder().decode(new Uint8Array(rawBuf, 4, hdrLen)));
  const pad0 = (4 - ((4 + hdrLen) % 4)) % 4;
  const base = 4 + hdrLen + pad0;

  const out = {};
  for (const [key, m] of Object.entries(manifest.keys)) {
    const nv = m.nv;
    const [oPos, oNrm, oRk, oUv, oIdx] = m.offs;
    const posQ = new Uint16Array(rawBuf, base + oPos[0], nv * 3);
    const nrmQ = new Int8Array(rawBuf, base + oNrm[0], nv * 3);
    const rkQ = new Uint16Array(rawBuf, base + oRk[0], nv * 4);
    const uvQ = new Uint16Array(rawBuf, base + oUv[0], nv * 2);
    const index = m.idxType === 'u16'
      ? new Uint16Array(rawBuf.slice(base + oIdx[0], base + oIdx[0] + oIdx[1]))
      : new Uint32Array(rawBuf.slice(base + oIdx[0], base + oIdx[0] + oIdx[1]));

    const pos = new Float32Array(nv * 3);
    const [px0, py0, pz0] = m.pmin, [psx, psy, psz] = m.pscale;
    const inv65535 = 1 / 65535;
    for (let i = 0; i < nv; i++) {
      const i3 = i * 3;
      pos[i3] = px0 + posQ[i3] * inv65535 * psx;
      pos[i3 + 1] = py0 + posQ[i3 + 1] * inv65535 * psy;
      pos[i3 + 2] = pz0 + posQ[i3 + 2] * inv65535 * psz;
    }

    const normal = new Float32Array(nv * 3);
    const inv127 = 1 / 127;
    for (let i = 0; i < nv * 3; i++) normal[i] = nrmQ[i] * inv127;

    const rock = new Float32Array(nv * 4);
    const [r0, r1, r2, r3] = m.rmin, [rs0, rs1, rs2, rs3] = m.rscale;
    for (let i = 0; i < nv; i++) {
      const i4 = i * 4;
      rock[i4] = r0 + rkQ[i4] * inv65535 * rs0;
      rock[i4 + 1] = r1 + rkQ[i4 + 1] * inv65535 * rs1;
      rock[i4 + 2] = r2 + rkQ[i4 + 2] * inv65535 * rs2;
      rock[i4 + 3] = r3 + rkQ[i4 + 3] * inv65535 * rs3;
    }

    const uv = new Float32Array(nv * 2);
    const [u0, v0] = m.umin, [us0, vs0] = m.uscale;
    for (let i = 0; i < nv; i++) {
      const i2 = i * 2;
      uv[i2] = u0 + uvQ[i2] * inv65535 * us0;
      uv[i2 + 1] = v0 + uvQ[i2 + 1] * inv65535 * vs0;
    }

    out[key] = { pos, normal, rock, uv, index, tris: m.tris, ms: 0 };
  }
  return out;
}

const TYPED_MAP = {
  f32: Float32Array,
  u32: Uint32Array,
  u16: Uint16Array,
  u8: Uint8Array,
  i8: Int8Array,
  i16: Int16Array,
};

/**
 * Generic quantized static geometry pack loader (.bin.gz).
 * Supports arbitrary custom BufferGeometry attributes (position, normal, uv, color, mlEdge, windWeight, barkInfo, etc.)
 * plus optional extra JSON metadata (collision, dripPoints, margin texture data, etc.).
 */
export async function loadGeoPack(url) {
  const res = await fetch(url);
  if (!res.ok) return null;
  const rawBuf = await gunzip(await res.arrayBuffer());
  const dv = new DataView(rawBuf);
  const hdrLen = dv.getUint32(0, true);
  const manifest = JSON.parse(new TextDecoder().decode(new Uint8Array(rawBuf, 4, hdrLen)));
  const pad0 = (4 - ((4 + hdrLen) % 4)) % 4;
  const base = 4 + hdrLen + pad0;

  const inv65535 = 1 / 65535;
  const inv127 = 1 / 127;

  const decodeAttr = (a) => {
    if (a.q === 'u16') {
      const q = new Uint16Array(rawBuf, base + a.off, a.len);
      const out = new Float32Array(a.len);
      const s = a.itemSize, mn = a.min, sc = a.scale;
      const nv = a.len / s;
      for (let i = 0; i < nv; i++) {
        const b = i * s;
        for (let c = 0; c < s; c++) out[b + c] = mn[c] + q[b + c] * inv65535 * sc[c];
      }
      return new THREE.BufferAttribute(out, s, false);
    }
    if (a.q === 'i8n') {
      const q = new Int8Array(rawBuf, base + a.off, a.len);
      const out = new Float32Array(a.len);
      for (let i = 0; i < a.len; i++) out[i] = q[i] * inv127;
      return new THREE.BufferAttribute(out, a.itemSize, false);
    }
    const Ctor = TYPED_MAP[a.t] || Float32Array;
    const arr = new Ctor(rawBuf.slice(base + a.off, base + a.off + a.bytes));
    return new THREE.BufferAttribute(arr, a.itemSize, !!a.norm);
  };

  const geos = {};
  for (const [key, m] of Object.entries(manifest.geos || {})) {
    const g = new THREE.BufferGeometry();
    for (const [aname, a] of Object.entries(m.attrs || {})) {
      g.setAttribute(aname, decodeAttr(a));
    }
    if (m.index) {
      const Ctor = m.index.t === 'u16' ? Uint16Array : Uint32Array;
      const idx = new Ctor(rawBuf.slice(base + m.index.off, base + m.index.off + m.index.bytes));
      g.setIndex(new THREE.BufferAttribute(idx, 1));
    }
    g.computeBoundingBox();
    g.computeBoundingSphere();
    geos[key] = g;
  }

  const blobs = {};
  for (const [key, b] of Object.entries(manifest.blobs || {})) {
    const Ctor = TYPED_MAP[b.t] || Uint8Array;
    blobs[key] = new Ctor(rawBuf.slice(base + b.off, base + b.off + b.bytes));
  }

  return { geos, blobs, meta: manifest.meta || {} };
}
