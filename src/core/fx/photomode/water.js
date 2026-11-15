// photomode/water.js — r7 s3 W1 / W2 / W3a (r7_s3_water): the traced pond follows the live water.
//
// Client (stage 3): "湖面只有雨滴而没有湖面正常波浪，导致看起来像环氧地坪". The stage-2 traced pond was a MeshPhysical mirror whose
// only surface detail was a CPU 512² ring map on a 2 m tile (materials.js rippleNormalMap: 70 rings of one profile, no wind),
// a 10 % Lambert lobe (transmission 0.9) and half the live turbidity. The live water already exports its optics
// (water.js ctx.water.optics, CONTRACT 11.7); nothing in photo mode read them. Here:
//
//   W1  TILE: the live ripple-field shader (water/ripples.js RIPPLE_FS: three drop layers of physically sized capillary rings +
//       24 short-crested gravity-capillary wind waves on the 4 m lattice) is rendered at the photo's weather time into two
//       half-float targets: realisation A at t and B at t + dT, B rotated by 90 deg and shifted (both maps the 4 m lattice onto
//       itself, so the sum stays tileable) and weighted 0.8 like the live shader's second tap (water.js uv2, kb). Composite
//       slope = rainK (A.xy + B'.xy) + windK (A.zw + B'.zw) with the live rainAmp and the live wind factor (uWindAmp x wind.z x
//       gust) times the pond means of the live cat's-paw / shore / slick masks, written straight into a layer of the tracer's
//       1024² texture array (textures.js userData.pmRender + pmSmall: no 2048 layer, no demotion) as
//       n = (0.5 - 0.5 K s, 1): the material's normalScale 1/K restores the exact slope (tangent-space xy / z) while the sRGB8
//       layer quantises it ~K times finer than a plain normal map (step ~0.012 / K near flat).
//   MATERIAL (session.js, after the build, before the texture arrays): the converted pm:pond_water takes that map on a 4 m tile
//       (texture repeat 0.5 on the 2 m planar uv of materials.js classify; the tracer honours texture matrices),
//       W2d transmission 1 + colour white (no 10 % sky-lit Lambert lobe, no tint on every crossing) and W3a the live
//       attenuation (exp(-0.5 sigma) at 0.5 m). No materials.js edit (M1-owned): the override runs on the built material.
//   W2  DENOISE BYPASS (photos): pixels whose first hit is the pond surface (pond raster AND traced first-hit distance AOV =
//       the distance to the water plane along the pixel ray) show the accumulated radiance instead of the a-trous output,
//       optionally with a light 3 x 3 water-only bilateral: the SVGF guides (one albedo, one normal on a flat plane) let the
//       filter smear the mirrored lattice / eave across the water (stage-2 fx4 A/B). Films keep the denoised frame.
//
// Switches: ?pmwater=0 (stage-2 water), ?pmwaterwind=<k> (wind x k, default 1), ?pmwaterrain=<k> (rings x k),
// ?pmwateroptics=0 (keep the stage-2 transmission / colour / attenuation), ?pmwaterk=<K> (encode gain), ?pmdnwater=0|1|2
// (0 off, 1 raw radiance on water pixels, 2 + 3 x 3 water-only bilateral), ?pmwaterfilm=1 (W1d: films re-render the tile per
// frame), ?pmwaterdt=<s> (time offset of realisation B).
import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { RIPPLE_VS, RIPPLE_FS } from '../../../modules/water/ripples.js';

// the new water is the default since m3 (fresh-page pondClient 512: white door p95 73.5 <= 75, paper 45.4 vs 49.5, desk 1.19,
// corClip flicker 0); ?pmwater=0 = the stage-2 sheet
const WATER_DEFAULT = true;
// W11 per-hit shore band: compiled only when the page URL has it (?pmshorehit=1) until its first render is accepted (m3 never
// compiled it: the define follows the page URL, the specs set ?pmwater in-page)
const SHORE_DEFAULT = false;

export function waterOpts(P) {
  const num = (k, d) => { if (!P || !P.has(k)) return d; const v = parseFloat(P.get(k)); return Number.isFinite(v) ? v : d; };
  const on = P && P.has('pmwater') ? P.get('pmwater') !== '0' : WATER_DEFAULT;
  return {
    on,
    wind: Math.max(0, num('pmwaterwind', 1)),
    rain: Math.max(0, num('pmwaterrain', 1)),
    K: Math.max(1, num('pmwaterk', 2.5)),
    optics: on && !(P && P.get('pmwateroptics') === '0'),
    dn: on ? Math.round(num('pmdnwater', 1)) : Math.round(num('pmdnwater', 0)),
    film: P && P.has('pmwaterfilm') ? P.get('pmwaterfilm') === '1' : on,   // films re-render the tile per frame (m1 corClip flicker .0252 <= .028)
    // W11 per hit (SHORE_HIT_GLSL in ptshader under PM_SHORE, M1 hook 11-04): rocks / piers / revetment / stems; ?pmshorehit=1
    shoreHit: on && (P && P.has('pmshorehit') ? P.get('pmshorehit') !== '0' : SHORE_DEFAULT), shoreK: Math.max(0, num('pmshore', 1)),
    dT: num('pmwaterdt', 7.31),
    // W3b in-scatter as an EMISSION of the surface stand-in (?pmwateremit=k, OFF: an unlit term glows teal in shaded high-gain
    // poses, a1 g_nwBay +21 levels); the default in-scatter is baked into the lit pond floor instead (bake.js ?pmwaterscat)
    scat: on ? Math.max(0, num('pmwateremit', 0)) : 0,
    // W1 world-space wind (pond twin, vertex normals): ?pmwatertwin=0 off; ?pmwatertwink=<cell / distance> (0.0035);
    // ?pmwatertwinv=<vertex cap> (600000); ?pmwatertilew=<share of the live wind factor kept in the tile> (0.07 = paw-free calm)
    twin: on && !(P && P.get('pmwatertwin') === '0'),
    koi: P && P.has('pmkoi') ? P.get('pmkoi') !== '0' : on,   // W3c photos only (films: never)
    // W3c koi seen through the body: albedo x exp( - sigma x mean fish depth x k ) (?pmkoidim=k, 1.25 = the camera leg the sheet
    // never absorbs, as the floor in bake.js wdown; 0 = raw colours: w2 11-03 fish read as if floating on top)
    koiDim: Math.max(0, num('pmkoidim', 1.25)),
    twinK: Math.max(0.001, num('pmwatertwink', 0.0035)), twinMax: Math.max(5e4, num('pmwatertwinv', 6e5)),
    tileWk: Math.max(0, num('pmwatertilew', 0.07)),
  };
}

const COMPOSE_FS = /* glsl */`
uniform sampler2D tA, tB; uniform float uRainK, uWindK, uK, uKb; uniform vec2 uOff;
varying vec2 vUv;
// slope of h(R q + off), R = +90 deg: R^T s = ( s.y, - s.x )
vec2 rotT( vec2 s ) { return vec2( s.y, - s.x ); }
void main() {
  vec4 a = texture2D( tA, vUv );
  vec4 b = texture2D( tB, vec2( - vUv.y, vUv.x ) + uOff );
  vec2 s = uRainK * ( a.xy + uKb * rotT( b.xy ) ) + uWindK * ( a.zw + uKb * rotT( b.zw ) );
  gl_FragColor = vec4( clamp( 0.5 - 0.5 * uK * s, 0.0, 1.0 ), 1.0, 1.0 );
}`;

/**
 * The traced pond's normal tile. One instance per photo session (re-used across photos: render() follows the weather time).
 */
export class PondTile {
  constructor(renderer, size = 1024) {
    this.renderer = renderer; this.size = size;
    const mk = () => {
      const rt = new THREE.WebGLRenderTarget(size, size, { count: 2, type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false, stencilBuffer: false,
        wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false });
      for (const t of rt.textures) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.minFilter = t.magFilter = THREE.LinearFilter; t.generateMipmaps = false; }
      return rt;
    };
    this.rtA = mk(); this.rtB = mk();
    this.field = new FullScreenQuad(new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: RIPPLE_VS, fragmentShader: RIPPLE_FS,
      uniforms: { uTime: { value: 0 }, uRain: { value: 0.55 }, uTile: { value: 4 }, uWaves: { value: [] } },
      depthTest: false, depthWrite: false, blending: THREE.NoBlending,
    }));
    this.compose = new FullScreenQuad(new THREE.ShaderMaterial({
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }',
      fragmentShader: COMPOSE_FS,
      uniforms: { tA: { value: this.rtA.textures[0] }, tB: { value: this.rtB.textures[0] }, uRainK: { value: 1 }, uWindK: { value: 0.1 }, uK: { value: 2.5 }, uKb: { value: 0.8 }, uOff: { value: new THREE.Vector2(0.37, 0.71) } },
      depthTest: false, depthWrite: false, blending: THREE.NoBlending,
    }));
    // the array layer source (textures.js: pmRender draws the layer, pmSmall keeps it in the 1024² array)
    const t = new THREE.Texture(); t.name = 'pm_pond_waves';
    t.image = { width: size, height: size };
    t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.NoColorSpace;
    t.userData.pmSmall = true;
    t.userData.pmRender = (r, rt, layer) => { this._fields(r); r.setRenderTarget(rt, layer); this.compose.render(r); this.layer = { rt, layer }; };
    this.texture = t;
    this.layer = null;
    this.state = null;
  }

  /** set the weather state (live values at build time / per film frame) */
  set({ time, rain, waves, tile, rainK, windK, K, dT }) {
    const U = this.field.material.uniforms;
    U.uRain.value = rain; U.uTile.value = tile; U.uWaves.value = waves;
    const C = this.compose.material.uniforms;
    C.uRainK.value = rainK; C.uWindK.value = windK; C.uK.value = K;
    this.state = { time, dT };
  }

  _fields(r) {
    const U = this.field.material.uniforms, { time, dT } = this.state;
    const prev = r.getRenderTarget();
    U.uTime.value = time; r.setRenderTarget(this.rtA); this.field.render(r);
    U.uTime.value = time + dT; r.setRenderTarget(this.rtB); this.field.render(r);
    r.setRenderTarget(prev);
  }

  /** W1d: re-draw the tile into its array layer at a new time (films; no texture-array re-upload) */
  redraw(time) {
    if (!this.layer || !this.state) return false;
    const r = this.renderer, prev = r.getRenderTarget(), prevTM = r.toneMapping, prevAuto = r.autoClear;
    r.toneMapping = THREE.NoToneMapping; r.autoClear = false;
    try { this.state.time = time; this.texture.userData.pmRender(r, this.layer.rt, this.layer.layer); }
    finally { r.setRenderTarget(prev); r.toneMapping = prevTM; r.autoClear = prevAuto; }
    return true;
  }

  /** slope statistics of the composite (debug / log): reads the composite back through a float target */
  stats() {
    const r = this.renderer, N = 256;
    const rt = new THREE.WebGLRenderTarget(N, N, { type: THREE.FloatType, depthBuffer: false });
    const prev = r.getRenderTarget();
    try {
      this._fields(r);
      const C = this.compose.material.uniforms, K = C.uK.value;
      r.setRenderTarget(rt); this.compose.render(r);
      const px = new Float32Array(N * N * 4); r.readRenderTargetPixels(rt, 0, 0, N, N, px);
      const m = [];
      let clip = 0;
      for (let i = 0; i < N * N; i++) {
        const sx = (0.5 - px[i * 4]) * 2 / K, sz = (0.5 - px[i * 4 + 1]) * 2 / K;
        if (px[i * 4] <= 0 || px[i * 4] >= 1 || px[i * 4 + 1] <= 0 || px[i * 4 + 1] >= 1) clip++;
        m.push(Math.hypot(sx, sz));
      }
      m.sort((a, b) => a - b);
      const q = (p) => +m[Math.min(m.length - 1, Math.floor(p * m.length))].toFixed(4);
      const rms = Math.sqrt(m.reduce((a, v) => a + v * v, 0) / m.length);
      const tilt = (th) => +(m.filter((v) => v > th).length / m.length).toFixed(3);
      return { rms: +rms.toFixed(4), p50: q(0.5), p90: q(0.9), p99: q(0.99), max: q(0.9999), gt002: tilt(0.02), gt005: tilt(0.05), clip: +(clip / (N * N)).toFixed(4) };
    } finally { r.setRenderTarget(prev); rt.dispose(); }
  }

  dispose() { this.rtA.dispose(); this.rtB.dispose(); this.field.dispose(); this.field.material.dispose(); this.compose.dispose(); this.compose.material.dispose(); }
}

/**
 * Pond means of the live wind masks (water.js WATER_FS windK: cat's paws x shore calm x rain-open x slicks), sampled on a
 * 0.5 m grid over the pond field with the live noise texture when its pixels are readable, else the stage-3 estimate.
 * windK_live(x, z) = uWindAmp x wind.z x (0.55 + 0.45 gust) x (0.08 + 1.45 paw) x (0.3 + 0.7 shoreCalm) x (0.35 + 0.65 open) x (1 - 0.7 slick)
 */
function windMeans(R) {
  const f = R.field;
  let paw = 0.4, shore = 0.9, slick = 0.2, n = 0, src = 'estimate';
  const img = R.noise?.image;
  const data = img?.data;
  if (f && data && img.width && img.height) {
    const W = img.width, H = img.height, ch = data.length / (W * H);
    const tex = (u, v, c) => {   // bilinear, repeat, normalised 0..1
      const x = (u - Math.floor(u)) * W - 0.5, y = (v - Math.floor(v)) * H - 0.5;
      const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
      const at = (i, j) => { const ii = ((i % W) + W) % W, jj = ((j % H) + H) % H; const val = data[(jj * W + ii) * ch + c]; return data instanceof Uint8Array ? val / 255 : val; };
      return (at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx) * (1 - fy) + (at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx) * fy;
    };
    const w = R.wind, t = R.time;
    const wl = Math.hypot(w.x, w.y) || 1, wdx = w.x / wl, wdz = w.y / wl;
    let sP = 0, sS = 0, sK = 0;
    for (let x = f.minX; x <= f.maxX; x += 0.5) for (let z = f.minZ; z <= f.maxZ; z += 0.5) {
      if (f.depthAt(x, z) <= 0.02) continue;
      const n1 = tex(x * 0.021 - w.x * t * 0.010, z * 0.021 - w.y * t * 0.010, 0);
      const n2 = tex(x * 0.047 + w.y * t * 0.004 - w.x * t * 0.016, z * 0.047 - w.x * t * 0.004 - w.y * t * 0.016, 1);
      const sm = (a, b, v) => { const q = Math.min(1, Math.max(0, (v - a) / (b - a))); return q * q * (3 - 2 * q); };
      const p = sm(0.40, 0.80, n1 * 0.62 + n2 * 0.5);
      const sd = f.sdAt ? f.sdAt(x, z) : -1;                  // field .g = signed distance to the pond polygon (- inside)
      const sc = sm(0, 2, -sd);
      const spx = x * wdx + z * wdz, spz = -x * wdz + z * wdx;
      const ns = tex(spx * 0.018 - t * 0.0015 + 0.21, spz * 0.075 + 0.21, 1);
      const cw = Math.max(0, f.waterlineAt ? f.waterlineAt(x, z) : 1);   // ~ contactDist: field .a = distance to the waterline (+ in the water)
      const sl = (R.slick ?? 1) * (sm(0.52, 0.72, ns) * 0.55 + 0.45 * (1 - sm(0.1, 1.4, cw)) * (1 - sc * 0.5));
      sP += (0.08 + 1.45 * p) * (0.3 + 0.7 * sc) * (1 - 0.7 * sl); sS += 1 - 0.45 * sl; sK += sl; n++;
    }
    if (n > 20) return { wind: sP / n, rain: sS / n, slick: sK / n, n, src: 'noise' };
  }
  return { wind: (0.08 + 1.45 * paw) * (0.3 + 0.7 * shore) * (1 - 0.7 * slick), rain: 1 - 0.45 * slick, slick, n, src };
}

/**
 * W1 / W2d / W3a: build (or refresh) the tile and patch the converted pond stand-ins (session.js finds them with reg.slot,
 * before TextureArrays.collect). Returns { tile, stats } (stats for the scene record).
 */
export function applyPtWater(ctx, ponds, opt, prev) {
  ponds = ponds.filter(Boolean);
  const O = ctx.water?.optics;
  if (!ponds.length || !O) return { tile: prev?.tile || null, stats: { on: false, why: !ponds.length ? 'no pond material' : 'no ctx.water.optics' } };
  const R = O.ripple;
  const tile = prev?.tile || new PondTile(ctx.renderer, 1024);
  const rain = Math.min(1, Math.max(0, ctx.env.rain ?? 0.55));
  const w = R.wind || ctx.env.uniforms.uWind.value;
  const gust = 0.55 + 0.45 * (w.w ?? 0.5);
  const M = windMeans(R);
  const windK = opt.twin ? windBase(R, opt).tileW : (R.windAmpBase ?? 0.42) * (w.z ?? 0.3) * gust * M.wind * opt.wind;
  const rainK = (R.rainAmp ?? 1) * M.rain * opt.rain;
  tile.set({ time: R.time ?? ctx.env.uniforms.uTime.value, rain, waves: R.waves, tile: R.tile || 4, rainK, windK, K: opt.K, dT: opt.dT });
  let st = null;
  try { st = tile.stats(); } catch (e) { st = { err: String(e) }; }
  const t = tile.texture;
  t.repeat.set(2 / (R.tile || 4), 2 / (R.tile || 4));   // materials.js classify: planar uv = world xz / 2 m
  t.matrixAutoUpdate = true; t.updateMatrix();
  for (const p of ponds) {
    p.normalMap = t; p.normalScale.set(1 / opt.K, 1 / opt.K);
    if (opt.optics) {
      p.transmission = 1; p.color.setRGB(1, 1, 1);
      p.attenuationColor.setRGB(...O.attenuationColor); p.attenuationDistance = O.attenuationDistance;
      p.roughness = Math.max(0.02, O.surfaceRoughness ?? 0.03);
    }
    // in-scatter: albedo x E x (1 - F) x (1 - Tr) with pond means (1 - F) ~ .95, (1 - Tr) ~ .85 (the floor shows only at the margins)
    if (opt.scat > 0 && O.scatterAlbedo) {
      const U = ctx.env.uniforms, h = U.uSkyHorizon?.value, z = U.uSkyZenith?.value;
      if (h && z) {
        const E = [h.r + (z.r - h.r) * 0.55, h.g + (z.g - h.g) * 0.55, h.b + (z.b - h.b) * 0.55];
        const k = 0.95 * 0.85 * opt.scat;
        p.emissive.setRGB(O.scatterAlbedo[0] * E[0] * k, O.scatterAlbedo[1] * E[1] * k, O.scatterAlbedo[2] * E[2] * k);
        p.emissiveIntensity = 1;
      }
    }
    p.needsUpdate = true;
  }
  const em = ponds[0]?.emissive;
  return { tile, stats: { on: true, rainK: +rainK.toFixed(3), windK: +windK.toFixed(4), scat: em ? [em.r, em.g, em.b].map((v) => +v.toFixed(5)) : null, gust: +gust.toFixed(3), means: { wind: +M.wind.toFixed(3), rain: +M.rain.toFixed(3), slick: +M.slick.toFixed(3), n: M.n, src: M.src }, K: opt.K, optics: opt.optics, slope: st, ponds: ponds.length } };
}

// ------------------------------------------------------------------------------------------------ W2 water denoise bypass
const BYPASS_FS = /* glsl */`
uniform sampler2D tRaw, tDn, tAux, tMask; uniform mat4 uInvVP; uniform vec3 uCam; uniform float uWY, uMode; uniform vec2 uInv;
varying vec2 vUv;
float wmask( vec2 uv ) {
  vec4 p = uInvVP * vec4( uv * 2.0 - 1.0, 1.0, 1.0 );
  vec3 d = normalize( p.xyz / p.w - uCam );
  if ( d.y > - 1e-4 ) return 0.0;
  float dP = ( uWY - uCam.y ) / d.y;
  if ( dP <= 0.0 ) return 0.0;
  float z = texture2D( tAux, uv ).x;
  float rel = abs( z - dP ) / dP;
  return texture2D( tMask, uv ).r * ( 1.0 - smoothstep( 0.004, 0.012, rel ) );
}
void main() {
  vec4 dn = texture2D( tDn, vUv );
  float m = wmask( vUv );
  if ( m <= 0.0 ) { gl_FragColor = dn; return; }
  vec4 c = texture2D( tRaw, vUv );
  if ( uMode > 1.5 ) {
    // light 3 x 3 water-only bilateral on the accumulated radiance (keeps the mirrored edges, takes the MC grain)
    float L0 = dot( c.rgb, vec3( 0.2126, 0.7152, 0.0722 ) );
    vec3 acc = c.rgb; float ws = 1.0;
    for ( int j = - 1; j <= 1; j ++ ) for ( int i = - 1; i <= 1; i ++ ) {
      if ( i == 0 && j == 0 ) continue;
      vec2 uv = vUv + vec2( float( i ), float( j ) ) * uInv;
      float mm = wmask( uv );
      vec3 q = texture2D( tRaw, uv ).rgb;
      float L = dot( q, vec3( 0.2126, 0.7152, 0.0722 ) );
      float w = mm * ( abs( i ) + abs( j ) == 2 ? 0.25 : 0.5 ) * exp( - abs( L - L0 ) / ( 0.25 * max( L0, 1e-3 ) + 1e-3 ) );
      acc += w * q; ws += w;
    }
    c.rgb = acc / ws;
  }
  gl_FragColor = vec4( mix( dn.rgb, c.rgb, m ), dn.a );
}`;

export class WaterBypass {
  constructor(renderer) {
    this.renderer = renderer;
    this.quad = new FullScreenQuad(new THREE.ShaderMaterial({
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }',
      fragmentShader: BYPASS_FS,
      uniforms: { tRaw: { value: null }, tDn: { value: null }, tAux: { value: null }, tMask: { value: null }, uInvVP: { value: new THREE.Matrix4() }, uCam: { value: new THREE.Vector3() },
        uWY: { value: 0 }, uMode: { value: 1 }, uInv: { value: new THREE.Vector2() } },
      depthTest: false, depthWrite: false, blending: THREE.NoBlending,
    }));
    this.out = null; this.mask = null; this.maskKey = '';
    this.maskScene = new THREE.Scene();
    this.maskMat = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, depthTest: false, depthWrite: false });
    this.maskMesh = new THREE.Mesh(undefined, this.maskMat); this.maskMesh.frustumCulled = false; this.maskMesh.matrixAutoUpdate = false;
    this.maskScene.add(this.maskMesh);
    this.coverage = null;
  }

  _size(w, h) {
    if (!this.out || this.out.width !== w || this.out.height !== h) {
      this.out?.dispose(); this.mask?.dispose();
      this.out = new THREE.WebGLRenderTarget(w, h, { type: THREE.FloatType, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
      this.mask = new THREE.WebGLRenderTarget(w, h, { type: THREE.UnsignedByteType, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
      this.maskKey = '';
    }
  }

  /** raster of the pond surface polygon from the photo camera (no depth: the AOV distance test does the occlusion) */
  _raster(cam, pond) {
    const key = cam.matrixWorld.elements.join(',') + cam.projectionMatrix.elements.join(',') + pond.geometry.uuid;
    if (key === this.maskKey) return;
    const r = this.renderer, prev = r.getRenderTarget(), prevC = r.getClearColor(new THREE.Color()), prevA = r.getClearAlpha(), prevTM = r.toneMapping, prevAuto = r.autoClear;
    this.maskMesh.geometry = pond.geometry; this.maskMesh.matrix.copy(pond.matrixWorld); this.maskMesh.matrixWorld.copy(pond.matrixWorld);
    r.toneMapping = THREE.NoToneMapping; r.autoClear = true;
    r.setRenderTarget(this.mask); r.setClearColor(0x000000, 0); r.clear(true, false, false);
    r.render(this.maskScene, cam);
    r.setRenderTarget(prev); r.setClearColor(prevC, prevA); r.toneMapping = prevTM; r.autoClear = prevAuto;
    this.maskKey = key;
    this.maskMesh.geometry = undefined;
  }

  /** returns the composited texture (water pixels = accumulated radiance [3 x 3 bilateral]), or dn when there is no pond */
  run({ raw, dn, aux, cam, w, h, pond, waterY, mode }) {
    if (!pond || !dn) return dn;
    this._size(w, h);
    cam.updateMatrixWorld();
    this._raster(cam, pond);
    const U = this.quad.material.uniforms;
    U.tRaw.value = raw; U.tDn.value = dn; U.tAux.value = aux; U.tMask.value = this.mask.texture;
    U.uInvVP.value.multiplyMatrices(cam.matrixWorld, cam.projectionMatrixInverse);
    U.uCam.value.setFromMatrixPosition(cam.matrixWorld); U.uWY.value = waterY; U.uMode.value = mode; U.uInv.value.set(1 / w, 1 / h);
    const r = this.renderer, prev = r.getRenderTarget(), prevTM = r.toneMapping;
    r.toneMapping = THREE.NoToneMapping;
    r.setRenderTarget(this.out); this.quad.render(r);
    r.setRenderTarget(prev); r.toneMapping = prevTM;
    U.tRaw.value = U.tDn.value = U.tAux.value = null;
    return this.out.texture;
  }

  dispose() { this.out?.dispose(); this.mask?.dispose(); this.quad.dispose(); this.quad.material.dispose(); this.maskMat.dispose(); }
}

/** the live pond surface mesh (water.js 'pond-water-body') */
export function findPond(scene) {
  let pond = null;
  scene.traverse((o) => { if (!pond && o.isMesh && o.material && o.material.name === 'pond-water-body') pond = o; });
  return pond;
}

/**
 * W5 / W6a (photomode/puddles.js planes): the puddle stand-ins share the POND's normal map (the wave + ring tile, mostly rings: the
 * wind beyond the calm baseline lives in the pond twin; or the stage-2 ring map when ?pmwater=0): the 1024² array is full on some
 * poses (hallFront 237 + shelter), a puddle map of its own would push a texture out. normalScale = the pond's x ?pmpuddlen (0.6),
 * roughness ?pmpuddler, transmission 1 / white / no absorption over a few millimetres (the baked wet ground under the plane is the
 * bottom). Returns { stats }.
 */
export function applyPtPuddles(ctx, mats, popt, pondMat) {
  mats = mats.filter(Boolean);
  if (!mats.length) return { stats: { on: false, why: 'no puddle material' } };
  for (const p of mats) {
    p.name = 'pm:puddle';
    p.normalMap = pondMat?.normalMap || null;
    if (pondMat) p.normalScale.copy(pondMat.normalScale).multiplyScalar(popt.nrm);
    p.transmission = 1; p.color.setRGB(1, 1, 1);
    p.attenuationColor.setRGB(1, 1, 1); p.attenuationDistance = Infinity;
    p.roughness = popt.rough; p.ior = ctx.water?.optics?.ior ?? 1.333;
    p.needsUpdate = true;
  }
  return { stats: { on: true, rough: popt.rough, map: p0name(mats[0]), nScale: +mats[0].normalScale.x.toFixed(4), mats: mats.length } };
}
const p0name = (m) => m?.normalMap?.name || null;

// ------------------------------------------------------------------------------------------------ W11 shore band (per hit)
// The live shore band (water/shoreband.js) is a screen-space MULTIPLY decal the capture never sees. bake.js carries it on the
// baked bank terrain (BO.shore); rocks, piers, revetment blocks and stems need it PER HIT (their low-poly faces would band
// per vertex). This chunk is meant for ptshader.js (M1-owned: hook request on NOTES), inserted where the SurfaceRecord 'surf'
// of the current hit is complete and before its BSDF is sampled / lit, under #ifdef PM_SHORE. Inputs (session.js):
//   uniform vec4 pmShore  = ( on, waterY, unused, strength )
//   uniform vec4 pmShoreB = pond field bounds ( minX, minZ, sizeX, sizeZ )
// Zone = 1 inside the pond bounds (checked offline: every terrain / stone surface 0-25 cm above the water lies within 1.5 m of the
// pond outline); no texture layer (the 1024² array is full on some poses). Skipped: baked terrain tiles (class bit 32, session.js
// _shoreSetup: bake.js already carries the band), alpha-tested cards (lily pads / duckweed floating flat on open water, which the
// live decal excludes too) and transmissive surfaces (water, glass).
export const SHORE_HIT_GLSL = /* glsl */`
#ifdef PM_SHORE
// baked terrain tiles carry the band already (bake.js): session.js marks them with class bit 32 (MaterialsTexture texel 14 .b >> 3)
uint pmShMi = uTexelFetch1D( materialIndexAttribute, surfaceHit.faceIndices.x ).r;
int pmShCl = int( texelFetch1D( materials, pmShMi * uint( MATERIAL_PIXELS ) + 14u ).b ) >> 3;
if ( pmShore.x > 0.5 && surf.transmission < 0.5 && ( pmShCl & 32 ) == 0 && float( pmShMi ) < pmAlphaStart - 0.5 ) {
  vec3 pmSh = ray.origin + ray.direction * surfaceHit.dist;
  float pmH = pmSh.y - pmShore.y;
  vec2 pmFuv = ( pmSh.xz - pmShoreB.xy ) / pmShoreB.zw;
  if ( pmH > - 0.04 && pmH < 0.3 && all( greaterThan( pmFuv, vec2( 0.0 ) ) ) && all( lessThan( pmFuv, vec2( 1.0 ) ) ) ) {
    float pmSt = 1.0 - smoothstep( 0.55, 0.85, abs( surf.faceNormal.y ) );
    float pmZone = 1.0;
    // value noise in place of the live tNoise taps (same scales: ~2 m and ~0.5 m along the shore)
    vec2 pmQ1 = pmSh.xz * 0.55 * 8.0 + pmSh.y * 2.0, pmQ2 = pmSh.xz * 2.1 * 8.0 + vec2( pmSh.y * 15.0, 2.4 );
    vec2 pmI1 = floor( pmQ1 ), pmF1 = fract( pmQ1 ), pmI2 = floor( pmQ2 ), pmF2 = fract( pmQ2 );
    pmF1 = pmF1 * pmF1 * ( 3.0 - 2.0 * pmF1 ); pmF2 = pmF2 * pmF2 * ( 3.0 - 2.0 * pmF2 );
    #define PM_H21( p ) fract( sin( dot( p, vec2( 127.1, 311.7 ) ) ) * 43758.5453 )
    float pmN1 = mix( mix( PM_H21( pmI1 ), PM_H21( pmI1 + vec2( 1.0, 0.0 ) ), pmF1.x ), mix( PM_H21( pmI1 + vec2( 0.0, 1.0 ) ), PM_H21( pmI1 + vec2( 1.0 ) ), pmF1.x ), pmF1.y );
    float pmN2 = mix( mix( PM_H21( pmI2 ), PM_H21( pmI2 + vec2( 1.0, 0.0 ) ), pmF2.x ), mix( PM_H21( pmI2 + vec2( 0.0, 1.0 ) ), PM_H21( pmI2 + vec2( 1.0 ) ), pmF2.x ), pmF2.y );
    #undef PM_H21
    float pmTop = ( 0.08 + 0.12 * pmN1 ) * ( 0.8 + 0.4 * pmN2 );
    float pmW = ( 1.0 - smoothstep( pmTop * 0.55, pmTop, pmH ) ) * ( 0.8 + 0.2 * ( 1.0 - smoothstep( 0.0, pmTop * 0.5, pmH ) ) );
    float pmWet = clamp( pmW * pmZone * mix( 0.45, 1.0, pmSt ) * pmShore.w, 0.0, 1.0 );
    float pmFoot = clamp( ( 1.0 - smoothstep( 0.0, 0.025 + 0.02 * pmN2, pmH ) ) * pmZone * pmSt * pmShore.w, 0.0, 1.0 );
    // colour only, like the live MULTIPLY decal (wet stone at the waterline darker, not glossier)
    surf.color *= mix( vec3( 1.0 ), vec3( 0.52, 0.55, 0.50 ), pmWet ) * mix( vec3( 1.0 ), vec3( 0.80, 0.86, 0.76 ), pmFoot );
  }
}
#endif
`;

// ------------------------------------------------------------------------------------------------ W1 world-space wind (pond twin)
// The live water modulates the WIND part of its ripple field in world space (water.js WATER_FS windK): cat's paws (noise patches
// drifting with the wind, x 0.08 .. 1.53), shore calm (x 0.3 within ~2 m of the outline), slicks (long wind-aligned films and the
// lee of the banks, x 0.3 .. 1) and the open sky (x 0.35 under decks). Most of the live pond near the banks is a near mirror with
// rain rings (the hall lattice / window / lantern read in it), the chop lives in the paws. The traced material has ONE normal map
// (and the 1024² array has no room for a map per zone on the full poses), so the tile carries the rings + only the CALM baseline
// of the wind (paw 0), and a TWIN of the pond surface carries the rest of the wind as interpolated VERTEX NORMALS: the live wave
// set (both taps of the live shader: the second rotated 35 deg, x 1.25 longer, x 0.8) evaluated per vertex at the live time, times
// (windK(x, z) - baseline). The twin is a flat grid (y = waterY) whose cell follows the distance to the shot camera(s)
// (~0.35 % of the distance, 1.2 cm .. 25 cm; coarse outside the frusta); each wave fades out where the local cell can no longer
// carry it (lambda < ~3 cells), so nothing aliases. Flat: T-junctions between cells of different size cannot crack. The twin
// replaces the live pond mesh for the build only (session.js; the live mesh gets userData.pmSkip), with the SAME material, so the
// stand-in and everything keyed on it stay; its vertices come out of the diet budget. ?pmwatertwin=0 = flat single-segment pond.
const C2 = 0.81965, S2 = 0.57287, K2 = 0.8, KB = 0.8;
export function windAt(R, x, z, f, noise, occ, base) {
  const sm = (a, b, v) => { const q = Math.min(1, Math.max(0, (v - a) / (b - a))); return q * q * (3 - 2 * q); };
  const w = R.wind, t = R.time;
  const n1 = noise(x * 0.021 - w.x * t * 0.010, z * 0.021 - w.y * t * 0.010, 0);
  const n2 = noise(x * 0.047 + w.y * t * 0.004 - w.x * t * 0.016, z * 0.047 - w.x * t * 0.004 - w.y * t * 0.016, 1);
  const paw = sm(0.40, 0.80, n1 * 0.62 + n2 * 0.5);
  const sd = f.sdAt ? f.sdAt(x, z) : -1, sc = sm(0, 2, -sd);
  const wl = Math.hypot(w.x, w.y) || 1, wdx = w.x / wl, wdz = w.y / wl;
  const ns = noise((x * wdx + z * wdz) * 0.018 - t * 0.0015 + 0.21, (-x * wdz + z * wdx) * 0.075 + 0.21, 1);
  const cw = Math.max(0, f.waterlineAt ? f.waterlineAt(x, z) : 1);
  const slick = (R.slick ?? 1) * (sm(0.52, 0.72, ns) * 0.55 + 0.45 * (1 - sm(0.1, 1.4, cw)) * (1 - sc * 0.5));
  let open = 1;
  if (occ && occ.heightAt) {
    let o = 0; const y0 = (base ?? -0.55) + 0.05;
    for (const [dx, dz] of [[0, 0], [0.06, 0.025], [-0.025, 0.06], [-0.06, -0.025], [0.025, -0.06]]) o += occ.heightAt(x + dx, z + dz) > y0 ? 0 : 0.2;
    open = o;
  }
  return { k: (0.08 + 1.45 * paw) * (0.3 + 0.7 * sc) * (0.35 + 0.65 * open) * (1 - 0.7 * slick), paw, open };
}

function noiseSampler(tex) {
  const img = tex?.image, data = img?.data;
  if (!data || !img.width) return () => 0.5;
  const W = img.width, H = img.height, ch = data.length / (W * H), u8 = data instanceof Uint8Array;
  return (u, v, c) => {
    const x = (u - Math.floor(u)) * W - 0.5, y = (v - Math.floor(v)) * H - 0.5;
    const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
    const at = (i, j) => { const ii = ((i % W) + W) % W, jj = ((j % H) + H) % H; const val = data[(jj * W + ii) * ch + c]; return u8 ? val / 255 : val; };
    return (at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx) * (1 - fy) + (at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx) * fy;
  };
}

/**
 * Build the pond twin for the shot camera(s). Returns { mesh, attach(), remove(), dispose(), stats } or { mesh: null, stats }.
 * opt: water opts (wind, twinK = distance -> cell factor, twinMax = vertex cap); tileW = the wind factor already in the tile.
 */
/** the live wind factor (uWindAmp x wind.z x gust x ?pmwaterwind) and the share of it kept in the tile (calm baseline) */
export function windBase(R, opt) {
  const w = R.wind, gust = 0.55 + 0.45 * (w?.w ?? 0.5);
  const kWind = (R.windAmpBase ?? 0.42) * (w?.z ?? 0.3) * gust * opt.wind;
  return { kWind, tileW: kWind * opt.tileWk };
}

export function buildPondTwin(ctx, cams, opt, pond, tileW) {
  const t0 = performance.now();
  const O = ctx.water?.optics, R = O?.ripple, f = R?.field;
  if (!pond || !R || !f || !R.waves) return { mesh: null, stats: { on: false, why: 'no pond / optics' } };
  const WY = O.waterY, noise = noiseSampler(R.noise), occ = ctx.rainOcc || null;
  const w = R.wind, gust = 0.55 + 0.45 * (w.w ?? 0.5);
  const kWind = (R.windAmpBase ?? 0.42) * (w.z ?? 0.3) * gust * opt.wind;   // windK = kWind x local mask
  const tile = R.tile || 4;
  const waves = R.waves.filter((v) => v.z > 0).map((v, i) => ({ kx: v.x, kz: v.y, a: v.z, om: v.w, ph: i * 2.39996, lam: 2 * Math.PI / Math.hypot(v.x, v.y), kl: 1 / Math.hypot(v.x, v.y) }));
  const camP = cams.map((c) => { c.updateMatrixWorld(); return new THREE.Vector3().setFromMatrixPosition(c.matrixWorld); });
  const fr = cams.map((c) => new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse)));
  const box = new THREE.Box3(), P3 = new THREE.Vector3();
  const C = 0.25, x0 = f.minX, z0 = f.minZ, nx = Math.ceil((f.maxX - f.minX) / C), nz = Math.ceil((f.maxZ - f.minZ) / C);
  const inside = (x, z) => f.sdAt(x, z) < 0.3;
  const dist = (x, z) => { let d = 1e9; for (const p of camP) d = Math.min(d, Math.hypot(x - p.x, WY - p.y, z - p.z)); return d; };
  const cellOf = (d, k) => Math.min(0.25, Math.max(0.012, k * d));
  // plan: subdivision per coarse cell; the distance factor grows until the vertex estimate fits the cap
  let k = opt.twinK, plan = null, est = 0;
  for (let it = 0; it < 8; it++) {
    plan = []; est = 0;
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      const cx = x0 + (i + 0.5) * C, cz = z0 + (j + 0.5) * C;
      if (f.sdAt(cx, cz) > 0.3 + C * 0.75) continue;
      box.min.set(cx - C / 2, WY - 0.01, cz - C / 2); box.max.set(cx + C / 2, WY + 0.01, cz + C / 2);
      const vis = fr.some((q) => q.intersectsBox(box));
      let dmin = 1e9;
      for (const p of camP) { P3.set(Math.max(box.min.x, Math.min(p.x, box.max.x)), WY, Math.max(box.min.z, Math.min(p.z, box.max.z))); dmin = Math.min(dmin, P3.distanceTo(p)); }
      const n = vis ? Math.min(21, Math.max(1, Math.ceil(C / cellOf(dmin, k)))) : 1;
      plan.push([i, j, n]); est += (n + 1) * (n + 1);
    }
    if (est <= opt.twinMax) break;
    k *= Math.sqrt(est / opt.twinMax) * 1.05;
  }
  const wave = (x, z, cell) => {
    let sx = 0, sz = 0, bx = 0, bz = 0;
    // tap A (world = tile coordinates) and tap B (rotated 35 deg, x 0.8, offset; slope rotated back x 0.8)
    const qx2 = (C2 * x - S2 * z) * K2 + 0.37 * tile, qz2 = (S2 * x + C2 * z) * K2 + 0.71 * tile;
    for (const v of waves) {
      const fa = Math.min(1, Math.max(0, (v.lam / cell - 2.5) / 2.5)), fb = Math.min(1, Math.max(0, (v.lam / K2 / cell - 2.5) / 2.5));
      if (fa > 0) { const c = Math.cos(v.kx * x + v.kz * z - v.om * R.time + v.ph) * v.a * fa * v.kl; sx += c * v.kx; sz += c * v.kz; }
      if (fb > 0) { const c = Math.cos(v.kx * qx2 + v.kz * qz2 - v.om * R.time + v.ph) * v.a * fb * v.kl; bx += c * v.kx; bz += c * v.kz; }
    }
    return [sx + (C2 * bx + S2 * bz) * KB, sz + (-S2 * bx + C2 * bz) * KB];
  };
  const pos = [], nrm = [], idx = [];
  let sMax = 0, sSum = 0, nW = 0, nPaw = 0;
  for (const [i, j, n] of plan) {
    const cx0 = x0 + i * C, cz0 = z0 + j * C, h = C / n;
    const used = new Int32Array((n + 1) * (n + 1)).fill(-1);
    const vid = (a, b) => {
      const q = b * (n + 1) + a;
      if (used[q] >= 0) return used[q];
      const x = cx0 + a * h, z = cz0 + b * h;
      const W = windAt(R, x, z, f, noise, occ, WY);
      const amp = Math.max(0, kWind * W.k - tileW);
      let sx = 0, sz = 0;
      if (amp > 1e-5) { const s = wave(x, z, cellOf(dist(x, z), k)); sx = s[0] * amp; sz = s[1] * amp; }
      const l = Math.hypot(sx, 1, sz);
      used[q] = pos.length / 3; pos.push(x, WY, z); nrm.push(-sx / l, 1 / l, -sz / l);
      const m = Math.hypot(sx, sz); sMax = Math.max(sMax, m); sSum += m * m; nW++; if (W.paw > 0.5) nPaw++;
      return used[q];
    };
    for (let b = 0; b < n; b++) for (let a = 0; a < n; a++) {
      if (!inside(cx0 + (a + 0.5) * h, cz0 + (b + 0.5) * h)) continue;
      const v00 = vid(a, b), v10 = vid(a + 1, b), v11 = vid(a + 1, b + 1), v01 = vid(a, b + 1);
      idx.push(v00, v11, v10, v00, v01, v11);   // up-facing
    }
  }
  const nV = pos.length / 3;
  const stats = { on: true, verts: nV, tris: idx.length / 3, k: +k.toFixed(5), cells: plan.length, est, kWind: +kWind.toFixed(4), tileW: +tileW.toFixed(4),
    slopeRms: nV ? +Math.sqrt(sSum / nV).toFixed(4) : 0, slopeMax: +sMax.toFixed(3), pawShare: nV ? +(nPaw / nV).toFixed(3) : 0, ms: 0 };
  if (!idx.length) return { mesh: null, stats: { ...stats, why: 'empty' } };
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(nrm), 3));
  g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(nV * 2), 2));
  g.setIndex(nV > 65535 ? new THREE.Uint32BufferAttribute(idx, 1) : new THREE.Uint16BufferAttribute(idx, 1));
  g.computeBoundingBox(); g.computeBoundingSphere();
  const mesh = new THREE.Mesh(g, pond.material);
  mesh.name = 'pm-pond-twin'; mesh.frustumCulled = false;
  const root = new THREE.Group(); root.name = 'pm_pondtwin'; root.add(mesh);
  stats.ms = Math.round(performance.now() - t0);
  let skip0, attached = false;
  return {
    mesh, stats,
    attach() { skip0 = pond.userData.pmSkip; pond.userData.pmSkip = true; ctx.scene.add(root); root.updateMatrixWorld(true); attached = true; },
    remove() { if (!attached) return; attached = false; ctx.scene.remove(root); if (skip0 === undefined) delete pond.userData.pmSkip; else pond.userData.pmSkip = skip0; },
    dispose() { this.remove(); g.dispose(); },
  };
}

// ------------------------------------------------------------------------------------------------ W3c koi twin (photos)
// The live koi (water/koi.js) are skipped by the converter (material 'koi': the swim, tail wave and apparent depth live in the
// vertex shader). For a PHOTO the fish are frozen anyway: a twin InstancedMesh shares the live geometry + instance attributes
// (pattern type / seed per fish) and the live instance matrices (true position and depth below the water: the tracer refracts
// physically, no apparent-depth lift needed), with a CLONE of the live material named 'koi_pt' (classify -> 'std'): the capture
// renders the procedural patterns (kohaku / tancho / ...) and the metal / roughness per vertex. Straight bodies (no tail bend).
// Films keep no koi (they swim: stage-4 composite). ?pmkoi=0 off.
export function buildKoiTwin(ctx, opt = {}) {
  let koi = null;
  ctx.scene.traverse((o) => { if (!koi && o.isInstancedMesh && o.name === 'koi' && o.material?.name === 'koi') koi = o; });
  if (!koi || !koi.count) return null;
  const src = koi.material;
  const m = src.clone();
  koi.updateMatrixWorld(true);
  // r7 s3 parity 11-09 ?pmpondpin=1 (opt.pinT = the pinned uTime): the fish at T as a deterministic function of T (water/koi.js pinned)
  const PIN = Number.isFinite(opt.pinT) && koi.userData.koiPinned ? koi.userData.koiPinned(opt.pinT) : null;
  const IM = PIN ? PIN.matrices : koi.instanceMatrix.array;
  const O = ctx.water?.optics, kd = opt.koiDim ?? 1.25;
  let tint = [1, 1, 1], depth = 0;
  if (O && kd > 0) {
    const e = koi.matrixWorld.elements, a = IM;
    for (let i = 0; i < koi.count; i++) { const y = e[1] * a[i * 16 + 12] + e[5] * a[i * 16 + 13] + e[9] * a[i * 16 + 14] + e[13]; depth += Math.max(0, O.waterY - y); }
    depth /= koi.count; tint = O.sigma.map((s) => Math.exp(-s * depth * kd));
  }
  const tg = tint.map((v) => v.toFixed(4)).join(', ');
  m.name = 'koi_pt'; m.customProgramCacheKey = () => 'koi-v4-pt-' + tg;
  m.onBeforeCompile = (sh, r) => {
    src.onBeforeCompile(sh, r);
    sh.fragmentShader = sh.fragmentShader.replace('diffuseColor.a = kAlpha;', `diffuseColor.a = kAlpha; diffuseColor.rgb *= vec3( ${tg} );`);
  };
  m.blending = THREE.NormalBlending; m.transparent = false; m.userData = { ...src.userData };
  let geo = koi.geometry;
  if (PIN && geo.attributes.aI0) { geo = koi.geometry.clone(); geo.attributes.aI0.array.set(PIN.aI0.subarray(0, geo.attributes.aI0.array.length)); geo.attributes.aI0.needsUpdate = true; }
  const mesh = new THREE.InstancedMesh(geo, m, koi.count);
  mesh.instanceMatrix.array.set(IM.subarray(0, koi.count * 16));
  mesh.matrixAutoUpdate = false; mesh.matrix.copy(koi.matrixWorld); mesh.frustumCulled = false; mesh.name = 'pm-koi';
  const root = new THREE.Group(); root.name = 'pm_koi'; root.add(mesh);
  let on = false;
  return {
    mesh, stats: { fish: koi.count, depth: +depth.toFixed(3), tint: tint.map((v) => +v.toFixed(3)), pinned: PIN ? { T: PIN.T, steps: PIN.steps, ms: PIN.ms } : null },
    attach() { ctx.scene.add(root); root.updateMatrixWorld(true); on = true; },
    remove() { if (on) { ctx.scene.remove(root); on = false; } },
    dispose() { this.remove(); m.dispose(); if (geo !== koi.geometry) geo.dispose(); },
  };
}
