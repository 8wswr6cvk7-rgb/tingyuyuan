// =============================================================================
//  video/gpu.js — GPU side of the 视频 mode (r4): sub-frame accumulation, dissolve tails, resolve, readback.
// =============================================================================
//  Every real-time sub-frame ends on the canvas (display-referred sRGB, after AgX + the camera FX film finish).
//  grab() copies it into a texture, add(w) adds it, DECODED TO LINEAR, into a float accumulation target (box
//  shutter: w = 1 / N), so motion blur and the sub-pixel jitter average in light, not in gamma. resolve() writes
//  the output frame (W x H, RGBA8, top row first for VideoFrame): the accumulated band (re-encoded sRGB), mixed
//  with a stored dissolve tail, faded, plus the film grain the live grain pass would have added ONCE (it is
//  switched off while sub-frames are averaged), inside black 2.39:1 bars when the band is shorter than the frame.
import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

const VS = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }';
const SRGB = /* glsl */`
  vec3 toLin( vec3 c ){ return mix( c / 12.92, pow( ( c + 0.055 ) / 1.055, vec3( 2.4 ) ), step( vec3( 0.04045 ), c ) ); }
  vec3 toSrgb( vec3 c ){ c = max( c, 0.0 ); return mix( c * 12.92, 1.055 * pow( c, vec3( 1.0 / 2.4 ) ) - 0.055, step( vec3( 0.0031308 ), c ) ); }`;
const mat = (fs, uniforms, extra = {}) => new THREE.ShaderMaterial({ vertexShader: VS, fragmentShader: fs, uniforms, depthTest: false, depthWrite: false, blending: THREE.NoBlending, toneMapped: false, ...extra });

export function createGPU(ctx, { W, H, bandH, grain = 0.018 }) {
  const r = ctx.renderer;
  const floatBlend = r.extensions.has('EXT_float_blend');
  const accum = new THREE.WebGLRenderTarget(W, bandH, { type: floatBlend ? THREE.FloatType : THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
  const fb = new THREE.FramebufferTexture(W, bandH);
  fb.minFilter = fb.magFilter = THREE.NearestFilter;
  const out = new THREE.WebGLRenderTarget(W, H, { type: THREE.UnsignedByteType, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
  const quad = new FullScreenQuad();
  const black = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1); black.needsUpdate = true;

  const mAdd = mat(`${SRGB} uniform sampler2D tSrc; uniform float uW; varying vec2 vUv;
    void main(){ gl_FragColor = vec4( toLin( texture2D( tSrc, vUv ).rgb ) * uW, uW ); }`,
  { tSrc: { value: fb }, uW: { value: 1 } }, { blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendEquation: THREE.AddEquation, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneFactor, transparent: true });
  // linear source (path tracer display RT already encoded? no: the canvas) — same decode path is used for both presets
  const mStore = mat(`${SRGB} uniform sampler2D tAcc; varying vec2 vUv;
    void main(){ vec4 a = texture2D( tAcc, vUv ); gl_FragColor = vec4( toSrgb( a.rgb / max( a.a, 1e-6 ) ), 1.0 ); }`, { tAcc: { value: accum.texture } });
  const mResolve = mat(`${SRGB} uniform sampler2D tAcc, tTail; uniform float uTailW, uFade, uGrain, uSeed, uBand0, uBand1, uFlip, uHasTail; varying vec2 vUv;
    float h( vec2 p ){ return fract( sin( dot( p, vec2( 12.9898, 78.233 ) ) ) * 43758.5453 ); }
    void main(){
      float y = mix( vUv.y, 1.0 - vUv.y, uFlip );
      if ( y < uBand0 || y > uBand1 ) { gl_FragColor = vec4( 0.0, 0.0, 0.0, 1.0 ); return; }
      vec2 uv = vec2( vUv.x, ( y - uBand0 ) / ( uBand1 - uBand0 ) );
      vec4 a = texture2D( tAcc, uv );
      vec3 c = a.rgb / max( a.a, 1e-6 );
      if ( uHasTail > 0.5 ) c = mix( c, toLin( texture2D( tTail, uv ).rgb ), uTailW );
      c *= uFade;
      c = clamp( toSrgb( c ), 0.0, 1.0 );
      // the live grain pass (core/post.js GrainShader), once per output frame
      float n = h( uv * 1000.0 + fract( uSeed ) * 91.7 ) - 0.5;
      c += n * uGrain * ( 1.0 - c * 0.6 );
      gl_FragColor = vec4( c, 1.0 );
    }`, {
    tAcc: { value: accum.texture }, tTail: { value: black }, uTailW: { value: 0 }, uHasTail: { value: 0 }, uFade: { value: 1 }, uGrain: { value: grain }, uSeed: { value: 0 },
    uBand0: { value: (H - bandH) / 2 / H }, uBand1: { value: (H + bandH) / 2 / H }, uFlip: { value: 1 },
  });

  const saved = { color: new THREE.Color(), alpha: 1, autoClear: true, target: null };
  const push = () => { r.getClearColor(saved.color); saved.alpha = r.getClearAlpha(); saved.autoClear = r.autoClear; saved.target = r.getRenderTarget(); };
  const pop = () => { r.setClearColor(saved.color, saved.alpha); r.autoClear = saved.autoClear; r.setRenderTarget(saved.target); };
  const draw = (m, target) => { quad.material = m; r.setRenderTarget(target); quad.render(r); };
  const tails = new Set();
  let samples = 0;

  return {
    accum, out, floatBlend,
    get samples() { return samples; },
    clear() { push(); r.setRenderTarget(accum); r.setClearColor(0x000000, 0); r.clear(true, false, false); pop(); samples = 0; },
    /** copy the canvas (default framebuffer, W x bandH) into the grab texture */
    grab() { const prev = r.getRenderTarget(); r.setRenderTarget(null); r.copyFramebufferToTexture(fb); r.setRenderTarget(prev); },
    /** accumulate the grabbed frame with weight w (linear light) */
    add(w = 1) { push(); r.autoClear = false; mAdd.uniforms.uW.value = w; draw(mAdd, accum); pop(); samples++; },
    /** store the current accumulation (sRGB8) as one dissolve-tail frame */
    makeTail() {
      const t = new THREE.WebGLRenderTarget(W, bandH, { type: THREE.UnsignedByteType, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
      push(); r.autoClear = false; draw(mStore, t); pop();
      tails.add(t); return t;
    },
    freeTail(t) { if (t && tails.delete(t)) t.dispose(); },
    /** r7 film checkpoint (tools/film): a dissolve tail <-> CPU pixels (W x bandH RGBA8, the target's own row order) */
    async readTail(t, buf) { return r.readRenderTargetPixelsAsync(t, 0, 0, W, bandH, buf); },
    loadTail(px) {
      const tex = new THREE.DataTexture(px, W, bandH, THREE.RGBAFormat, THREE.UnsignedByteType);
      tex.minFilter = tex.magFilter = THREE.NearestFilter; tex.needsUpdate = true;
      const t = { texture: tex, dispose() { tex.dispose(); } };
      tails.add(t); return t;
    },
    /** output frame -> `out`; o: { tail, tailW, fade, seed } */
    resolve(o = {}) {
      const u = mResolve.uniforms;
      u.tTail.value = o.tail ? o.tail.texture : black; u.uHasTail.value = o.tail ? 1 : 0; u.uTailW.value = o.tail ? o.tailW : 0;
      u.uFade.value = o.fade ?? 1; u.uSeed.value = o.seed ?? 0; u.uFlip.value = 1;
      push(); r.autoClear = false; draw(mResolve, out); pop();
    },
    /** the resolved frame on the canvas (preview while rendering; the canvas buffer is the band) */
    preview(o = {}) {
      const u = mResolve.uniforms, b0 = u.uBand0.value, b1 = u.uBand1.value;
      u.uFlip.value = 0; u.uBand0.value = 0; u.uBand1.value = 1;
      u.tTail.value = o.tail ? o.tail.texture : black; u.uHasTail.value = o.tail ? 1 : 0; u.uTailW.value = o.tail ? o.tailW : 0;
      u.uFade.value = o.fade ?? 1;
      push(); r.autoClear = false; draw(mResolve, null); pop();
      u.uFlip.value = 1; u.uBand0.value = b0; u.uBand1.value = b1;
    },
    /** async GPU -> CPU copy of `out` (top row first) */
    async read(buf) { return r.readRenderTargetPixelsAsync(out, 0, 0, W, H, buf); },
    dispose() {
      for (const t of tails) t.dispose(); tails.clear();
      accum.dispose(); fb.dispose(); out.dispose(); quad.dispose(); black.dispose();
      for (const m of [mAdd, mStore, mResolve]) m.dispose();
    },
  };
}
