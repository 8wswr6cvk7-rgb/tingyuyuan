// plants/tex.js — procedural canvas atlases (colour+alpha with edge dilation, height -> normal map)
// and a toolbox of botanical painters (leaf outlines, veins, mottling, necrosis, droplets, tears).
import * as THREE from 'three';
import { rng } from '../../core/util.js';

export function canvas(w, h) {
  const c = document.createElement('canvas'); c.width = w; c.height = h; return c;
}
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
export const rgb = (r, g, b, a = 1) => `rgba(${r | 0},${g | 0},${b | 0},${a})`;
export function mixc(a, b, t) { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]; }
export function jit(c, r, amt = 12) { return [c[0] + (r() * 2 - 1) * amt, c[1] + (r() * 2 - 1) * amt, c[2] + (r() * 2 - 1) * amt * 0.7]; }
const H = (v, a = 1) => `rgba(${v | 0},${v | 0},${v | 0},${a})`; // height grey

let maxAniso = 8;
export const atlasTimes = {};
/**
 * Make an atlas. paint(c, h, W, Hh) draws colour+alpha into c (transparent) and height into h (grey 128 = flat).
 * opts: { bg:[r,g,b] dilation fill colour, normal: strength (0 = none), opaque: false, repeat: false }
 * returns { map, normalMap, W, H, uv(x0,y0,x1,y1) -> [u0,v0,u1,v1] }
 */
export function makeAtlas(renderer, W, Hh, paint, opts = {}) {
  maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy?.() || 8);
  const T0 = performance.now();
  const cc = canvas(W, Hh), c = cc.getContext('2d', { willReadFrequently: true });   // CPU raster: fastest for many small paths
  const hc = canvas(W, Hh), h = hc.getContext('2d', { willReadFrequently: true });
  h.fillStyle = H(128); h.fillRect(0, 0, W, Hh);
  if (opts.opaque && opts.bg) { c.fillStyle = rgb(...opts.bg); c.fillRect(0, 0, W, Hh); }
  // r5: optional surface channel (grey 128 = neutral) -> normalMap.a; plants/mat.js reads it when plRoughTex > 0:
  //     darker = wet film / glossier streak, lighter = drier, matte
  let rcc = null, rc = null;
  if (opts.rough) { rcc = canvas(W, Hh); rc = rcc.getContext('2d', { willReadFrequently: true }); rc.fillStyle = H(128); rc.fillRect(0, 0, W, Hh); }
  paint(c, h, W, Hh, rc);
  c.getImageData(0, 0, 1, 1); h.getImageData(0, 0, 1, 1);   // flush (timing)
  const T1 = performance.now();
  // ---- colour: GPU push-pull dilation (premultiplied mip chain fills RGB under transparent texels)
  const tC = new THREE.CanvasTexture(cc); tC.flipY = false; tC.premultiplyAlpha = true; tC.colorSpace = THREE.SRGBColorSpace;
  tC.generateMipmaps = true; tC.minFilter = THREE.LinearMipmapLinearFilter; tC.magFilter = THREE.NearestFilter;
  if (opts.repeat) tC.wrapS = tC.wrapT = THREE.RepeatWrapping;
  const bg = opts.bg || [70, 95, 45];
  const bgLin = new THREE.Color().setRGB(bg[0] / 255, bg[1] / 255, bg[2] / 255, THREE.SRGBColorSpace);
  const levels = Math.floor(Math.log2(Math.max(W, Hh)));
  const map = gpuPass(renderer, W, Hh, true, opts.repeat, /* glsl */`
    uniform sampler2D tC; uniform vec3 bg; varying vec2 vUv;
    void main() {
      vec4 c0 = textureLod( tC, vUv, 0.0 );
      ${opts.opaque ? 'gl_FragColor = vec4( c0.rgb / max( c0.a, 1e-4 ), 1.0 );' : `
      vec3 fill = bg; float acc = 0.0;
      for ( int i = 1; i <= ${levels}; i ++ ) {
        vec4 m = textureLod( tC, vUv, float( i ) );
        if ( m.a > 0.004 ) { fill = m.rgb / m.a; break; }
      }
      vec3 col = c0.a > 0.0 ? mix( fill, c0.rgb / c0.a, smoothstep( 0.0, 0.6, c0.a ) ) : fill;
      gl_FragColor = vec4( col, c0.a );`}
    }`, { tC: { value: tC }, bg: { value: new THREE.Vector3(bgLin.r, bgLin.g, bgLin.b) } });
  let normalMap = null;
  if (opts.normal !== 0) {
    const tH = new THREE.CanvasTexture(hc); tH.flipY = false; tH.generateMipmaps = false; tH.minFilter = tH.magFilter = THREE.NearestFilter; tH.colorSpace = THREE.NoColorSpace;
    if (opts.repeat) tH.wrapS = tH.wrapT = THREE.RepeatWrapping;
    let tR = null;
    if (rcc) { tR = new THREE.CanvasTexture(rcc); tR.flipY = false; tR.generateMipmaps = false; tR.minFilter = tR.magFilter = THREE.NearestFilter; tR.colorSpace = THREE.NoColorSpace; }
    normalMap = gpuPass(renderer, W, Hh, false, opts.repeat, /* glsl */`
      uniform sampler2D tH; uniform vec2 px; uniform float str; varying vec2 vUv;
      ${tR ? 'uniform sampler2D tR;' : ''}
      float hh( vec2 o ) { return texture2D( tH, vUv + o * px ).r; }
      void main() {
        float dx = ( hh( vec2( 1.0, 0.0 ) ) - hh( vec2( -1.0, 0.0 ) ) ) * str;
        float dy = ( hh( vec2( 0.0, 1.0 ) ) - hh( vec2( 0.0, -1.0 ) ) ) * str;
        vec3 n = normalize( vec3( -dx, -dy, 1.0 ) );
        gl_FragColor = vec4( n * 0.5 + 0.5, ${tR ? 'texture2D( tR, vUv ).r' : '1.0'} );
      }`, { tH: { value: tH }, px: { value: new THREE.Vector2(1 / W, 1 / Hh) }, str: { value: opts.normal ?? 2.0 }, ...(tR ? { tR: { value: tR } } : {}) });
    tH.dispose(); if (tR) tR.dispose();
  }
  tC.dispose();
  const uv = (x0, y0, x1, y1) => [x0 / W, y0 / Hh, x1 / W, y1 / Hh];
  if (opts.name) atlasTimes[opts.name] = [T1 - T0, performance.now() - T1].map(Math.round).join('/');
  return { map, normalMap, W, H: Hh, uv, canvas: cc };
}

const _quad = { scene: null, cam: null, mesh: null };
/** Render a full-screen fragment pass into a mipmapped texture (v=0 row = canvas top, like our UVs). */
function gpuPass(renderer, W, Hh, srgb, repeat, frag, uniforms) {
  if (!_quad.scene) {
    _quad.scene = new THREE.Scene(); _quad.cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    _quad.mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2)); _quad.mesh.frustumCulled = false; _quad.scene.add(_quad.mesh);
  }
  const rt = new THREE.WebGLRenderTarget(W, Hh, {
    depthBuffer: false, stencilBuffer: false, generateMipmaps: true, type: THREE.UnsignedByteType,
    minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter,
    wrapS: repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping, wrapT: repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping,
    colorSpace: srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace, anisotropy: maxAniso,
  });
  const mat = new THREE.ShaderMaterial({
    uniforms, fragmentShader: frag, depthTest: false, depthWrite: false,
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }',
  });
  _quad.mesh.material = mat;
  const prev = renderer.getRenderTarget(), prevAuto = renderer.autoClear;
  renderer.autoClear = false;
  renderer.setRenderTarget(rt); renderer.render(_quad.scene, _quad.cam);
  renderer.setRenderTarget(prev); renderer.autoClear = prevAuto;
  mat.dispose();
  return rt.texture;
}

function setupTex(t, repeat) {
  t.wrapS = t.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true; t.anisotropy = maxAniso; t.needsUpdate = true;
}

/** Sobel height -> tangent-space normal map (v grows with canvas y, matching our UV convention). */
export function heightToNormal(hd, W, Hh, strength, repeat) {
  const out = new Uint8Array(W * Hh * 4);
  const hgt = new Float32Array(W * Hh);
  for (let i = 0, n = W * Hh; i < n; i++) hgt[i] = hd[i * 4] / 255;
  const s = strength;
  for (let y = 0; y < Hh; y++) {
    const ym = repeat ? (y - 1 + Hh) % Hh : Math.max(0, y - 1), yp = repeat ? (y + 1) % Hh : Math.min(Hh - 1, y + 1);
    for (let x = 0; x < W; x++) {
      const xm = repeat ? (x - 1 + W) % W : Math.max(0, x - 1), xp = repeat ? (x + 1) % W : Math.min(W - 1, x + 1);
      const dx = (hgt[y * W + xp] - hgt[y * W + xm]) * s;
      const dy = (hgt[yp * W + x] - hgt[ym * W + x]) * s;
      const il = 1 / Math.sqrt(dx * dx + dy * dy + 1);
      const k = (y * W + x) * 4;
      out[k] = (-dx * il * 0.5 + 0.5) * 255; out[k + 1] = (-dy * il * 0.5 + 0.5) * 255; out[k + 2] = (il * 0.5 + 0.5) * 255; out[k + 3] = 255;
    }
  }
  const t = new THREE.DataTexture(out, W, Hh, THREE.RGBAFormat);
  t.colorSpace = THREE.NoColorSpace;
  setupTex(t, repeat);
  return t;
}

// ============================================================================ painters
/** Leaf outline path. Base at (0,0), tip at (0,L), x across. hw(t)->half width px. */
export function leafPath(L, hw, o = {}) {
  const p = new Path2D(); const n = o.steps || 40;
  const serr = o.serr; const asym = o.asym || 0;
  const edge = (t, side) => {
    let w = hw(t) * (1 + side * asym * Math.sin(t * Math.PI));
    if (serr && t > (serr.from ?? 0.08) && t < 0.98) {
      const ph = (t * serr.n) % 1;
      w *= 1 - serr.d * (serr.sharp ? Math.pow(ph, 1.6) : 0.5 - 0.5 * Math.cos(ph * Math.PI * 2));
    }
    return w;
  };
  const N2 = serr ? Math.max(n, serr.n * 6) : n;
  p.moveTo(0, 0);
  for (let i = 1; i <= N2; i++) { const t = i / N2; p.lineTo(-edge(t, -1), t * L); }
  for (let i = N2 - 1; i >= 0; i--) { const t = i / N2; p.lineTo(edge(t, 1), t * L); }
  p.closePath();
  return p;
}

/** Common half-width profiles. */
export const SHAPES = {
  lanceolate: (W) => (t) => W * Math.pow(Math.sin(Math.PI * Math.pow(t, 0.75)), 0.9) * (1 - 0.15 * t),
  elliptic: (W) => (t) => W * Math.pow(Math.sin(Math.PI * t), 0.75),
  ovate: (W) => (t) => W * Math.pow(Math.sin(Math.PI * Math.pow(t, 0.62)), 0.8),
  obovate: (W) => (t) => W * Math.pow(Math.sin(Math.PI * Math.pow(t, 1.35)), 0.7),
  linear: (W) => (t) => W * Math.min(1, t * 8) * Math.min(1, (1 - t) * 3.2),
  strap: (W) => (t) => W * Math.min(1, 0.35 + t * 6) * Math.pow(Math.max(0, 1 - t), 0.35),
  oblong: (W) => (t) => W * Math.pow(Math.min(1, Math.sin(Math.PI * t) * 1.35), 0.55) * (t < 0.06 ? 0.75 + t * 4 : 1),
};

/**
 * Paint one leaf. (x,y) = base point in atlas pixels, ang = rotation (0 = tip pointing +y), sc = scale.
 * s: { L, hw(fn), serr, asym, c0 (base colour), c1 (tip colour), edgeCol, mid:{w,col,h}, veins:{n,ang,curve,col,w,a,h},
 *      mottle:{n,a}, brown:{a,w,col}, spots:{n}, holes:{n}, drops:{n,r}, sheen, petiole:{len,w,col}, hgt (body height)}
 */
export function paintLeaf(c, h, x, y, ang, sc, s, r) {
  const L = s.L;
  const path = leafPath(L, s.hw, { serr: s.serr, asym: s.asym, steps: s.steps ?? (L * sc < 40 ? 12 : 40) });
  if (L * sc < 26 && !s.holes) { // tiny leaflet: no clipping/detail passes (cheap; detail is sub-pixel anyway)
    for (const [g, isH] of [[c, false], [h, true]]) {
      g.save(); g.translate(x, y); g.rotate(ang); g.scale(sc, sc);
      if (isH) g.fillStyle = H(s.hgt ?? 150); else { const gr = g.createLinearGradient(0, 0, 0, L); gr.addColorStop(0, rgb(...s.c0)); gr.addColorStop(1, rgb(...(s.c1 || s.c0))); g.fillStyle = gr; }
      g.fill(path);
      if (s.mid) { g.strokeStyle = isH ? H(s.mid.h ?? 170) : rgb(...s.mid.col, s.mid.a ?? 0.8); g.lineWidth = Math.max(0.8, s.mid.w * 0.6); g.beginPath(); g.moveTo(0, 0); g.lineTo(0, L * 0.9); g.stroke(); }
      g.restore();
    }
    return;
  }
  for (const [g, isH] of [[c, false], [h, true]]) {
    if (!g) continue;
    g.save(); g.translate(x, y); g.rotate(ang); g.scale(sc, sc);
    // petiole
    if (s.petiole) {
      g.strokeStyle = isH ? H(150) : rgb(...s.petiole.col); g.lineWidth = s.petiole.w; g.lineCap = 'round';
      g.beginPath(); g.moveTo(0, -s.petiole.len); g.lineTo(0, 2); g.stroke();
    }
    if (!isH) {
      const gr = g.createLinearGradient(0, 0, 0, L);
      gr.addColorStop(0, rgb(...s.c0)); gr.addColorStop(1, rgb(...(s.c1 || s.c0)));
      g.fillStyle = gr; g.fill(path);
    } else { g.fillStyle = H(s.hgt ?? 150); g.fill(path); }
    g.save(); g.clip(path);
    if (!isH) {
      // across-blade shading: paler toward midrib or toward edge
      if (s.edgeCol) {
        g.strokeStyle = rgb(...s.edgeCol, 0.55); g.lineWidth = (s.edgeW || 0.12) * 2 * maxHW(s.hw);
        g.filter = `blur(${Math.max(1, maxHW(s.hw) * 0.25 * sc) | 0}px)`; g.stroke(path); g.filter = 'none';
      }
      // mottling
      const mt = s.mottle || { n: 10, a: 0.12 };
      for (let i = 0; i < mt.n; i++) {
        const mx = (r() * 2 - 1) * maxHW(s.hw), my = r() * L, rr = (0.15 + r() * 0.45) * maxHW(s.hw) * (mt.size || 1);
        const lighter = r() < 0.5;
        const gg = g.createRadialGradient(mx, my, 0, mx, my, rr);
        const cc = lighter ? (mt.c1 || [255, 255, 200]) : (mt.c2 || [20, 30, 5]);
        gg.addColorStop(0, rgb(...cc, mt.a * r())); gg.addColorStop(1, rgb(...cc, 0));
        g.fillStyle = gg; g.fillRect(mx - rr, my - rr, rr * 2, rr * 2);
      }
    }
    // lateral veins
    if (s.veins) {
      const v = s.veins; const n = v.n;
      g.lineCap = 'round';
      for (let side = -1; side <= 1; side += 2) {
        for (let i = 0; i < n; i++) {
          const t0 = (v.from ?? 0.04) + (i + 0.5 + (r() - 0.5) * (v.jit ?? 0.3)) / n * ((v.to ?? 0.95) - (v.from ?? 0.04));
          const y0 = t0 * L; const wE = s.hw(Math.min(1, t0 + 0.05)) * 1.05;
          const a = (v.ang ?? 50) * Math.PI / 180;
          const len = wE / Math.sin(a);
          const x1 = side * wE, y1 = y0 + len * Math.cos(a);
          const cx = side * wE * (v.curve ?? 0.4), cy = y0 + len * Math.cos(a) * 0.15;
          const ex = side * wE * 0.96, ey = y1 + (v.curve ?? 0.4) * len * 0.5 * (v.tipward ?? 1);
          if (isH) { g.strokeStyle = H(v.h ?? 120, 0.9); g.lineWidth = (v.w || 1.5) * 1.6; }
          else { g.strokeStyle = rgb(...(v.col || [200, 220, 140]), v.a ?? 0.35); g.lineWidth = v.w || 1.5; }
          g.beginPath(); g.moveTo(side * (s.mid ? s.mid.w * 0.3 : 0), y0); g.quadraticCurveTo(cx, cy, v.straight ? x1 : ex, v.straight ? y1 : ey); g.stroke();
        }
      }
    }
    if (s.parallel) { // parallel veins (monocots): lines along the length
      const pv = s.parallel;
      for (let i = 1; i < pv.n; i++) {
        const f = i / pv.n * 2 - 1;
        g.beginPath();
        for (let k = 0; k <= 20; k++) { const t = k / 20; const xx = f * s.hw(t) * 0.97; if (k === 0) g.moveTo(xx, t * L); else g.lineTo(xx, t * L); }
        if (isH) { g.strokeStyle = H(pv.h ?? 122, 0.8); g.lineWidth = pv.w * 1.4; } else { g.strokeStyle = rgb(...pv.col, pv.a ?? 0.25); g.lineWidth = pv.w; }
        g.stroke();
      }
    }
    // midrib
    if (s.mid) {
      const m = s.mid;
      g.beginPath(); g.moveTo(-m.w / 2, 0); g.lineTo(-m.w * 0.12, L * (m.len ?? 0.97)); g.lineTo(m.w * 0.12, L * (m.len ?? 0.97)); g.lineTo(m.w / 2, 0); g.closePath();
      g.fillStyle = isH ? H(m.h ?? 175) : rgb(...m.col, m.a ?? 0.85); g.fill();
    }
    if (!isH) {
      // necrotic / dry margin
      if (s.brown) {
        const b = s.brown;
        g.strokeStyle = rgb(...(b.col || [120, 90, 40]), b.a); g.lineWidth = b.w * 2;
        g.filter = `blur(${Math.max(1, b.w * 0.35 * sc) | 0}px)`; g.stroke(path); g.filter = 'none';
        g.strokeStyle = rgb(60, 45, 20, b.a * 0.6); g.lineWidth = Math.max(1, b.w * 0.25); g.stroke(path);
      }
      if (s.tipBrown) { // dried tip
        const tb = s.tipBrown; const gg = g.createLinearGradient(0, L * (1 - tb.len), 0, L);
        gg.addColorStop(0, rgb(...(tb.col || [150, 120, 60]), 0)); gg.addColorStop(0.35, rgb(...(tb.col || [150, 120, 60]), tb.a ?? 0.9));
        gg.addColorStop(1, rgb(...(tb.col || [150, 120, 60]), tb.a ?? 0.9));
        g.fillStyle = gg; g.fillRect(-maxHW(s.hw) * 1.2, L * (1 - tb.len), maxHW(s.hw) * 2.4, L * tb.len);
      }
      // spots
      if (s.spots) for (let i = 0; i < s.spots.n; i++) {
        const sx = (r() * 2 - 1) * maxHW(s.hw) * 0.8, sy = r() * L, sr = (0.5 + r()) * (s.spots.r || 2);
        g.fillStyle = rgb(...(s.spots.col || [70, 55, 25]), 0.5 + r() * 0.4);
        g.beginPath(); g.ellipse(sx, sy, sr, sr * (0.6 + r() * 0.6), r() * 3, 0, Math.PI * 2); g.fill();
        g.strokeStyle = rgb(160, 150, 60, 0.35); g.lineWidth = Math.max(0.6, sr * 0.35); g.stroke();
      }
      if (s.sheen) { // waxy specular band painted very lightly along midrib
        g.fillStyle = rgb(255, 255, 240, s.sheen); g.fillRect(-maxHW(s.hw) * 0.35, 0, maxHW(s.hw) * 0.7, L);
      }
    }
    // droplets (height domes only)
    if (isH && s.drops) {
      for (let i = 0; i < s.drops.n; i++) {
        const dx = (r() * 2 - 1) * maxHW(s.hw) * 0.75, dy = (0.08 + r() * 0.85) * L, dr = (0.4 + r() * 0.8) * s.drops.r;
        const gg = g.createRadialGradient(dx, dy, 0, dx, dy, dr);
        gg.addColorStop(0, H(250)); gg.addColorStop(0.7, H(190, 0.8)); gg.addColorStop(1, H(150, 0));
        g.fillStyle = gg; g.beginPath(); g.ellipse(dx, dy, dr, dr * (0.8 + r() * 0.3), 0, 0, Math.PI * 2); g.fill();
      }
    }
    g.restore();
    g.restore();
  }
  // insect holes / tears (alpha punch) — colour canvas only
  if (s.holes && s.holes.n) {
    c.save(); c.translate(x, y); c.rotate(ang); c.scale(sc, sc);
    c.globalCompositeOperation = 'destination-out';
    for (let i = 0; i < s.holes.n; i++) {
      const t = 0.15 + r() * 0.75; const hx = (r() * 2 - 1) * s.hw(t) * 0.7, hy = t * L, hr = (0.4 + r()) * (s.holes.r || 2.5);
      c.beginPath(); c.ellipse(hx, hy, hr, hr * (0.6 + r() * 0.8), r() * 3, 0, Math.PI * 2); c.fill();
    }
    c.restore();
  }
}
function maxHW(hw) { let m = 0; for (let i = 0; i <= 10; i++) m = Math.max(m, hw(i / 10)); return m; }

/** Thin tapering twig stroke along a quadratic curve (colour + height). */
export function twig(c, h, pts, w0, w1, col) {
  for (const [g, isH] of [[c, false], [h, true]]) {
    if (!g) continue;
    const n = pts.length;
    g.lineCap = 'round';
    for (let i = 0; i < n - 1; i++) {
      const t = i / (n - 1);
      g.strokeStyle = isH ? H(160) : rgb(...col); g.lineWidth = w0 + (w1 - w0) * t;
      g.beginPath(); g.moveTo(pts[i][0], pts[i][1]); g.lineTo(pts[i + 1][0], pts[i + 1][1]); g.stroke();
    }
  }
}

/** Fill a rect with organic noise texture (bark, stems, sheaths). fn(x,y)->[r,g,b] evaluated on a coarse grid then blurred. */
export function noiseFill(c, x0, y0, w, hgt, r, base, opts = {}) {
  c.fillStyle = rgb(...base); c.fillRect(x0, y0, w, hgt);
  const n = opts.n ?? Math.round(w * hgt / 120);
  for (let i = 0; i < n; i++) {
    const x = x0 + r() * w, y = y0 + r() * hgt;
    const len = (opts.streak ?? 0) * (0.3 + r());
    const k = (r() * 2 - 1) * (opts.amt ?? 25);
    c.fillStyle = rgb(base[0] + k, base[1] + k, base[2] + k * 0.8, opts.a ?? 0.35);
    if (len > 0) c.fillRect(x, y, opts.sw ?? 1.2, len); else { c.beginPath(); c.arc(x, y, (opts.dot ?? 2) * (0.4 + r()), 0, Math.PI * 2); c.fill(); }
  }
}

export { rng, clamp01, H as hgrey };
