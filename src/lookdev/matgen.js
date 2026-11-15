// lookdev/matgen.js — GPU procedural material generator (r7 stage-3 prototype, height first).
// A recipe (see recipes.js) is a list of steps run on N x N float render targets:
//   base     -> state = (height m, class, tone, extra)
//   scatter  -> one layer of discrete elements resting on the current field (biggest first, smaller fill the gaps)
//   fines    -> deposit loose fines + a few hundred thermal-erosion passes (fines settle into the lows) + fold
//   field    -> a recipe full-screen pass that rewrites the state from the previous state (bark ridges, cracks ...)
// then the derived maps: AO (micro + macro horizon AO, curvature) and LOOK (linear albedo + roughness).
// Output (all RepeatWrapping, one tile = uv 0..1):  state (RGBA32F), ao (RGBA16F), look (RGBA16F: rgb albedo, a rough)
import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { VS, LIB, SCATTER, BASE, DEPOSIT, ERODE, FOLD, AO, LOOK } from './glsl.js';

function makeRT(N, { type = THREE.FloatType, format = THREE.RGBAFormat, filter = THREE.LinearFilter } = {}) {   // all reads in the generator use texelFetch; linear filtering is for the sphere bake
  const rt = new THREE.WebGLRenderTarget(N, N, { type, format, depthBuffer: false, stencilBuffer: false, generateMipmaps: false,
    minFilter: filter, magFilter: filter, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping });
  rt.texture.colorSpace = THREE.NoColorSpace;
  return rt;
}

export class MatGen {
  constructor(renderer, { N = 4096 } = {}) {
    this.renderer = renderer; this.N = N;
    this.quad = new FullScreenQuad(null);
    this.programs = new Map();
    this.px = new Float32Array(4);
  }
  mat(key, fs, uniforms) {
    let m = this.programs.get(key);
    if (!m) {
      m = new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: VS, fragmentShader: fs, uniforms: {}, depthTest: false, depthWrite: false });
      this.programs.set(key, m);
    }
    for (const [k, v] of Object.entries(uniforms)) { if (!m.uniforms[k]) m.uniforms[k] = { value: v }; else m.uniforms[k].value = v; }
    return m;
  }
  /**
   * Single-file r1 (load time): compile every program run(recipe) will use, plus `extra` materials, in PARALLEL
   * (KHR_parallel_shader_compile) and without blocking the main thread; then run() finds them linked. Before
   * this, each pass linked its program synchronously on first use (cold cache: terrain 37 s + bark 9 s of
   * main-thread tasks up to 10 s). Same materials / keys / sources as run(): the output is unchanged; a program
   * missed here still compiles on first use as before. ?mtprep=0 skips it (A/B).
   */
  async prepare(recipes, extra = []) {
    const r = this.renderer;
    if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('mtprep') === '0') return 0;
    const mats = new Set(extra.filter(Boolean));
    for (const recipe of recipes) {
      if (!recipe) continue;
      const add = (key, fs) => mats.add(this.mat(key, fs, {}));
      add(recipe.name + ':base', LIB + (recipe.lib || '') + BASE + recipe.base);
      let si = 0;
      for (const step of recipe.steps) {
        si++;
        if (step.scatter) {
          const sc = step.scatter;
          add(`${recipe.name}:sc${si}`, `#define CELLS ${sc.cells}\n#define PER ${sc.per ?? 1}\n#define REACH ${sc.reach ?? 1}\n` + LIB + (recipe.lib || '') + SCATTER + (recipe.scLib || '') + sc.glsl);
        } else if (step.field) add(`${recipe.name}:fd${si}`, LIB + (recipe.lib || '') + 'uniform sampler2D tS;\n' + step.field);
        else if (step.fines) { add('deposit', LIB + DEPOSIT); add('erode', LIB + ERODE); add('fold', LIB + FOLD); }
      }
      add(recipe.name + ':ao', LIB + AO);
      add(recipe.name + ':look', LIB + (recipe.lib || '') + LOOK + recipe.look);
    }
    const before = new Set(r.info.programs || []);
    const rt = makeRT(4), prev = r.getRenderTarget(), cam = new THREE.Camera();
    const group = new THREE.Group();
    for (const m of mats) { const q = new THREE.Mesh(this.quad._mesh?.geometry || new THREE.PlaneGeometry(2, 2), m); q.frustumCulled = false; group.add(q); }
    r.setRenderTarget(rt);
    try { r.compile(group, cam); } catch (e) { console.warn('[matgen] prepare compile', e); }
    finally { r.setRenderTarget(prev); }
    rt.dispose();
    const fresh = (r.info.programs || []).filter((p) => !before.has(p));
    const alive = (p) => !!p && p.program !== undefined && typeof p.isReady === 'function';
    for (const p of fresh) { while (alive(p) && !p.isReady()) await new Promise((res) => setTimeout(res, 16)); }
    let t = performance.now();
    for (const p of fresh) {
      if (!alive(p)) continue;
      try { p.getUniforms(); p.getAttributes(); } catch (e) { /* link error: three logs it */ }
      if (performance.now() - t > 40) { await new Promise((res) => setTimeout(res, 0)); t = performance.now(); }
    }
    return fresh.length;
  }
  /** full-screen pass into target; strips > 1 splits it with the scissor (long passes stay short per draw) */
  pass(material, target, strips = 1) {
    const r = this.renderer, N = target.width;
    this.quad.material = material;
    r.setRenderTarget(target);
    if (strips <= 1) { this.quad.render(r); return; }
    const hh = Math.ceil(target.height / strips);
    target.scissorTest = true;
    for (let i = 0; i < strips; i++) { target.scissor.set(0, i * hh, N, hh); r.setRenderTarget(target); this.quad.render(r); }
    target.scissorTest = false; target.scissor.set(0, 0, N, target.height);
  }
  sync(rt) {   // wait for the GPU (a 1-pixel readback of the target)
    if (rt.texture.type === THREE.HalfFloatType) this.renderer.readRenderTargetPixels(rt, 0, 0, 1, 1, this.px16 || (this.px16 = new Uint16Array(4)));
    else this.renderer.readRenderTargetPixels(rt, 0, 0, 1, 1, this.px);
  }

  /** run a recipe; returns { state, ao, look, tile, ms, steps } (render targets owned by the caller: dispose()) */
  run(recipe, { N = this.N, log = null } = {}) {
    const r = this.renderer, prevRT = r.getRenderTarget();
    const t0 = performance.now();
    const common = { uSeed: recipe.seed ?? 1, uTile: recipe.tile, uN: N };
    let S = makeRT(N), S2 = makeRT(N);
    const swap = () => { const t = S; S = S2; S2 = t; };
    const times = [];
    let last = null;   // the target the last pass wrote (synced for the timings)
    const tick = (name, ts) => { if (log) { this.sync(last || S); times.push(`${name} ${(performance.now() - ts).toFixed(0)}`); } };
    const big = N >= 4096 ? 8 : N >= 2048 ? 2 : 1;
    let ts = performance.now();
    this.pass(this.mat(recipe.name + ':base', LIB + (recipe.lib || '') + BASE + recipe.base, common), S, recipe.baseStrips ?? 1);   // baseStrips: heavy base passes (bark2) split under the GPU watchdog
    tick('base', ts);
    let si = 0;
    for (const step of recipe.steps) {
      ts = performance.now(); si++;
      if (step.scatter) {
        const sc = step.scatter;
        const fs = `#define CELLS ${sc.cells}\n#define PER ${sc.per ?? 1}\n#define REACH ${sc.reach ?? 1}\n` + LIB + (recipe.lib || '') + SCATTER + (recipe.scLib || '') + sc.glsl;
        this.pass(this.mat(`${recipe.name}:sc${si}`, fs, { ...common, tS: S.texture }), S2, big);
        swap();
        tick(step.name || 'scatter' + si, ts);
      } else if (step.field) {
        const fs = LIB + (recipe.lib || '') + 'uniform sampler2D tS;\n' + step.field;
        for (let rep = 0; rep < (step.repeat ?? 1); rep++) {   // repeat: iterated field passes (bark2 crust sharpening)
          this.pass(this.mat(`${recipe.name}:fd${si}`, fs, { ...common, tS: S.texture, uPass: rep, ...(step.uniforms || {}) }), S2, step.strips ?? big);
          swap();
        }
        tick(step.name || 'field' + si, ts);
      } else if (step.fines) {
        const f = step.fines;
        let F = makeRT(N, { format: THREE.RedFormat }), F2 = makeRT(N, { format: THREE.RedFormat });
        this.pass(this.mat('deposit', LIB + DEPOSIT, { ...common, tS: S.texture, uF0: f.f0, uConcave: f.concave ?? 0 }), F);
        const er = this.mat('erode', LIB + ERODE, { ...common, tS: S.texture, tF: F.texture, uStride: 1, uTalus: f.talus, uRate: f.rate ?? 0.1 });
        let n = 0;
        for (const [stride, count] of f.passes) {
          for (let i = 0; i < count; i++) {
            er.uniforms.tF.value = F.texture; er.uniforms.uStride.value = stride;
            this.pass(er, F2); const t = F; F = F2; F2 = t; n++;
          }
        }
        this.pass(this.mat('fold', LIB + FOLD, { ...common, tS: S.texture, tF: F.texture, uFinesCls: f.cls, uCover: f.cover ?? 0.0002 }), S2);
        swap(); F.dispose(); F2.dispose();
        tick((step.name || 'fines') + `(${n} passes)`, ts);
      }
    }
    // derived maps
    ts = performance.now();
    const ao = makeRT(N, { type: THREE.HalfFloatType });
    this.pass(this.mat(recipe.name + ':ao', LIB + AO, { ...common, tS: S.texture, uRmicro: recipe.ao?.rMicro ?? 0.002, uRmax: recipe.ao?.rMax ?? 0.02 }), ao, big * 2);
    last = ao; tick('ao', ts); ts = performance.now();
    const look = makeRT(N, { type: THREE.HalfFloatType, filter: THREE.LinearFilter });
    this.pass(this.mat(recipe.name + ':look', LIB + (recipe.lib || '') + LOOK + recipe.look, { ...common, tS: S.texture, tAO: ao.texture }), look, big);
    last = look; tick('look', ts);
    this.sync(look);
    S2.dispose();
    r.setRenderTarget(prevRT);
    const ms = performance.now() - t0;
    if (log) log(`[matgen] ${recipe.name} N=${N} ${ms.toFixed(0)} ms (${times.join(', ')})`);
    return { state: S, ao, look, tile: recipe.tile, N, ms, times, dispose() { S.dispose(); ao.dispose(); look.dispose(); } };
  }

  /** read a tile output back as 8-bit RGBA for inspection: which = 'albedo' | 'height' | 'ao' | 'normal' | 'rough' | 'class' */
  dump(res, which, size = 1024, crop = null) {   // crop = [x0, y0, scale] in tile uv: a 1:1 window when scale = size / N
    const r = this.renderer, N = res.N;
    const out = makeRT(size, { type: THREE.UnsignedByteType, filter: THREE.LinearFilter });
    const fs = LIB + /* glsl */`
uniform sampler2D tS, tAO, tL; uniform int uWhich; uniform vec2 uHr; uniform vec3 uCrop;
vec3 enc( vec3 c ) { return pow( clamp( c, 0.0, 1.0 ), vec3( 1.0 / 2.2 ) ); }
void main() {
  vec2 uv = uCrop.xy + vUv * uCrop.z; ivec2 px = wrapPx( ivec2( floor( uv * float( uN ) ) ) );
  vec4 s = texelFetch( tS, px, 0 ), a = texelFetch( tAO, px, 0 ), l = texelFetch( tL, px, 0 );
  vec3 c;
  if ( uWhich == 0 ) c = enc( l.rgb );
  else if ( uWhich == 1 ) c = vec3( ( s.r - uHr.x ) / ( uHr.y - uHr.x ) );
  else if ( uWhich == 2 ) c = vec3( a.r, a.g, a.r * a.g );
  else if ( uWhich == 3 ) {
    float hl = texelFetch( tS, wrapPx( px - ivec2( 1, 0 ) ), 0 ).r, hr = texelFetch( tS, wrapPx( px + ivec2( 1, 0 ) ), 0 ).r;
    float hd = texelFetch( tS, wrapPx( px - ivec2( 0, 1 ) ), 0 ).r, hu = texelFetch( tS, wrapPx( px + ivec2( 0, 1 ) ), 0 ).r;
    c = normalize( vec3( - ( hr - hl ), - ( hu - hd ), 2.0 * texM() ) ) * 0.5 + 0.5;
  } else if ( uWhich == 4 ) c = vec3( l.a );
  else c = vec3( fract( s.g * 0.137 ), fract( s.g * 0.371 + 0.3 ), s.b );
  gl_FragColor = vec4( c, 1.0 );
}`;
    const idx = { albedo: 0, height: 1, ao: 2, normal: 3, rough: 4, class: 5 }[which] ?? 0;
    // height range for display
    let hr = [0, 0.02];
    if (idx === 1) hr = this.heightRange(res);
    const m = new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: VS, fragmentShader: fs, depthTest: false, depthWrite: false,
      uniforms: { uSeed: { value: 1 }, uTile: { value: res.tile }, uN: { value: N }, tS: { value: res.state.texture }, tAO: { value: res.ao.texture }, tL: { value: res.look.texture }, uWhich: { value: idx }, uHr: { value: new THREE.Vector2(...hr) }, uCrop: { value: new THREE.Vector3(...(crop || [0, 0, 1])) } } });
    this.pass(m, out);
    const buf = new Uint8Array(size * size * 4);
    r.readRenderTargetPixels(out, 0, 0, size, size, buf);
    out.dispose(); m.dispose(); r.setRenderTarget(null);
    return { w: size, h: size, data: buf };
  }
  /** min / max height (m) of a result (on a 256^2 subsample) */
  heightRange(res) {
    const n = 256, out = makeRT(n);
    const m = new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: VS, depthTest: false, depthWrite: false,
      fragmentShader: LIB + 'uniform sampler2D tS; void main(){ ivec2 p = ivec2( floor( gl_FragCoord.xy ) * float( uN ) / 256.0 ); gl_FragColor = texelFetch( tS, p, 0 ); }',
      uniforms: { uSeed: { value: 1 }, uTile: { value: res.tile }, uN: { value: res.N }, tS: { value: res.state.texture } } });
    this.pass(m, out);
    const buf = new Float32Array(n * n * 4); this.renderer.readRenderTargetPixels(out, 0, 0, n, n, buf);
    out.dispose(); m.dispose();
    let lo = 1e9, hi = -1e9; for (let i = 0; i < n * n; i++) { lo = Math.min(lo, buf[i * 4]); hi = Math.max(hi, buf[i * 4]); }
    return [lo, hi];
  }
}
