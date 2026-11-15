// photomode/denoise.js — AOV-guided, variance-driven edge-avoiding à-trous filter (SVGF spatial part) for the
// progressive path-traced frame. The tracer writes, averaged over all samples (MRT, see ptshader.js):
//   aov0 = first-hit albedo, aov1 = first-hit shading normal, aov2 = (view distance, mean L, mean L²).
// Radiance is demodulated by albedo (texture detail never gets blurred), filtered in 5 passes (steps 1..16 px)
// with normal / depth / luminance-variance stopping functions, then re-modulated. Per-pixel variance of the
// mean (E[L²]-E[L]²)/n drives the luminance weight, so the filter fades out by itself as the frame converges.
import * as THREE from 'three';
import { waxParam } from './ptshader.js';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

const VS = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }';

const LUM = 'float lum( vec3 c ) { return dot( c, vec3( 0.2126, 0.7152, 0.0722 ) ); }';

// r7 s3 M2 (client "white wax": the dark latewood lines of the chestnut lacquer turned grey-teal and smeared). The demodulation
// floor max( albedo, 0.03 ) is PER CHANNEL: lacquer (0.075, 0.030, 0.015) / latewood (0.04, 0.015, 0.008) sit below it in G and B,
// so a pixel the filter mixed was remodulated with ~(0.04, 0.03, 0.03) instead of its own albedo (r/g 2.7 -> 1.3: grey, brighter
// lines). ?pmdnfloor=chroma: a CHROMA-KEEPING floor, one scalar per pixel a x max( 1, 0.03 / lum( a ) ) in both passes (black
// albedo: the old 0.03 grey). Photo path only (session.js run() without 'moments'); ?pmdnfloor=chroma,film also in films (M8 A/B,
// the approved desk film otherwise unchanged). ?pmdnpass=<n> (photo, default 5): number of a-trous passes.
const DNQ = new URLSearchParams(globalThis.location?.search || '');
// read per run from the live params (window.__ctx.params: in-page A/B), else the page URL
const dnFloor = () => { const f = (waxParam(globalThis.__ctx?.params || DNQ, 'pmdnfloor') || '').split(','); return { photo: f[0] === 'chroma', film: f[0] === 'chroma' && f.includes('film') }; };
// r7 s3 parity 11-09 (EAVE BLUE LINE, verification T6: ?pmdnfloor=chroma alone turns the hill-pavilion drip tiles blue, 1581 -> 1 px
// with it off): the chroma floor lifts every albedo below lum 0.03 to lum 0.03. A pixel the filter mixes with brighter neighbours is
// then remodulated x that lift (up to ~2x for dark blue-grey tiles) in its own hue -> a bright blue seam. ?pmdnlum=<l0> (read per run,
// DEFAULT OFF = 0.03 = unchanged): lift only below lum l0, so dark albedo above l0 keeps its own value (no brightening when mixed); the
// latewood (lum ~.02) / lacquer (.039) chroma fix of M2 is kept (same formula, still one scalar per pixel). Photo and film alike.
const dnLum = () => { const v = parseFloat((globalThis.__ctx?.params || DNQ).get?.('pmdnlum') ?? ''); return Number.isFinite(v) && v > 0 ? Math.max(0.002, Math.min(0.05, v)) : 0.03; };
// r7 s3 parity 11-09 v2 (t18: ?pmdnlum .015 / .008 left 1065 / 1028 bluish px vs RT 146; grey floor 59, denoiser off 45): what is
// left is the tiles' OWN slight blue (roof_tile 0x3c3d3e, linear sat ~.06) x the filter's mixing lift. ?pmdnsat=<s0>[,<s1>] (read per
// run, DEFAULT OFF): fade the chroma floor to the grey per-channel floor for LOW-saturation albedo (sat = (max - min) / max; grey below
// s0, chroma above s1, smooth between; s1 default s0 + .2). The M2 targets (lacquer / latewood, sat ~.8) stay on the chroma floor.
const dnSat = () => { const q = String((globalThis.__ctx?.params || DNQ).get?.('pmdnsat') ?? '').split(',').map(parseFloat); return q[0] >= 0 && q[0] < 1 ? [q[0], Number.isFinite(q[1]) && q[1] > q[0] ? Math.min(1, q[1]) : Math.min(1, q[0] + 0.2)] : [-1, -1]; };
// The sat code is compiled ONLY when the page URL has pmdnsat (any value; -1 = compiled, off): the default program stays byte-identical.
const DN_SATC = DNQ.has('pmdnsat');
// r7 s3 parity 11-09 GROUND step 1: ?pmdnkeep=<k> (PHOTOS, DEFAULT OFF): fine specular survives the filter - where the raw pixel is
// brighter than the denoised one by more than k x the std of its mean (aux moments), the excess beyond k sigma is put back, so a
// converged glint (grain, wet top) stays crisp while low-spp noise (excess within k sigma) is still filtered. Compiled only on pages
// whose URL has pmdnkeep (default program byte-identical); the value is read per run.
const DN_KEEPC = DNQ.has('pmdnkeep');
const dnKeep = () => { const v = parseFloat((globalThis.__ctx?.params || DNQ).get?.('pmdnkeep') ?? ''); return Number.isFinite(v) && v > 0 ? Math.min(20, v) : 0; };
const DN_PASS = Math.max(1, Math.min(6, parseInt(DNQ.get('pmdnpass') || '', 10) || 5));
const FLOOR = /* glsl */`
uniform float uFloor, uFloorL;
vec3 dnAlb( vec3 a ) {
  if ( uFloor < 0.5 ) return max( a, vec3( 0.03 ) );
  float l = dot( a, vec3( 0.2126, 0.7152, 0.0722 ) );
  return l < 1e-4 ? vec3( 0.03 ) : max( a * max( 1.0, uFloorL / l ), vec3( 1e-3 ) );
}`;
const FLOOR_S = /* glsl */`
uniform float uFloor, uFloorL; uniform vec2 uFloorS;
vec3 dnAlb( vec3 a ) {
  if ( uFloor < 0.5 ) return max( a, vec3( 0.03 ) );
  float l = dot( a, vec3( 0.2126, 0.7152, 0.0722 ) );
  vec3 c = l < 1e-4 ? vec3( 0.03 ) : max( a * max( 1.0, uFloorL / l ), vec3( 1e-3 ) );
  if ( uFloorS.x >= 0.0 ) {
    float mx = max( a.r, max( a.g, a.b ) ), mn = min( a.r, min( a.g, a.b ) );
    c = mix( max( a, vec3( 0.03 ) ), c, smoothstep( uFloorS.x, uFloorS.y, mx > 1e-4 ? ( mx - mn ) / mx : 0.0 ) );
  }
  return c;
}`;

// demodulate + variance estimate (3x3 prefiltered)
// r6 video: uHist = 1 -> colour is the temporally ACCUMULATED mean (video/ptaccum.js) and tMom holds its moments
// (mean L, mean L^2, -, n frames): the variance of the mean is (E[L^2] - E[L]^2) / (n x spp per frame), per pixel
const PREP_FS = /* glsl */`
uniform sampler2D tColor, tAlbedo, tAux, tMom; uniform vec2 uInv; uniform float uN, uHist, uSpp;
varying vec2 vUv;
${LUM}
${DN_SATC ? FLOOR_S : FLOOR}
void main() {
  vec3 c = texture2D( tColor, vUv ).rgb;
  vec3 a = dnAlb( texture2D( tAlbedo, vUv ).rgb );
  float v = 0.0, wsum = 0.0;
  for ( int y = - 1; y <= 1; y ++ ) for ( int x = - 1; x <= 1; x ++ ) {
    float w = ( x == 0 && y == 0 ) ? 4.0 : ( x == 0 || y == 0 ) ? 2.0 : 1.0;
    if ( uHist > 0.5 ) {
      vec4 m = texture2D( tMom, vUv + vec2( x, y ) * uInv );
      v += w * max( m.y - m.x * m.x, 0.0 ) / max( m.w * uSpp, 1.0 );
    } else {
      vec3 aux = texture2D( tAux, vUv + vec2( x, y ) * uInv ).xyz;
      v += w * max( aux.z - aux.y * aux.y, 0.0 ) / max( uN, 1.0 );
    }
    wsum += w;
  }
  v = v / wsum;
  float la = lum( a );
  gl_FragColor = vec4( c / a, v / ( la * la ) );
}`;

const ATROUS_FS = /* glsl */`
uniform sampler2D tIn, tNormal, tAux; uniform vec2 uInv; uniform float uStep, uSigL, uSigZ, uSigN;
varying vec2 vUv;
${LUM}
void main() {
  vec4 cp = texture2D( tIn, vUv );
  vec3 np = texture2D( tNormal, vUv ).xyz; float nl = length( np ); np = nl > 1e-4 ? np / nl : vec3( 0.0, 0.0, 1.0 );
  float zp = texture2D( tAux, vUv ).x;
  float lp = lum( cp.rgb );
  float sl = uSigL * sqrt( max( cp.a, 0.0 ) ) + 1e-4;
  const float K[3] = float[3]( 0.375, 0.25, 0.0625 );
  vec3 sum = vec3( 0.0 ); float wsum = 0.0, vsum = 0.0;
  for ( int y = - 2; y <= 2; y ++ ) for ( int x = - 2; x <= 2; x ++ ) {
    vec2 uv = vUv + vec2( x, y ) * uInv * uStep;
    if ( any( lessThan( uv, vec2( 0.0 ) ) ) || any( greaterThan( uv, vec2( 1.0 ) ) ) ) continue;
    vec4 cq = texture2D( tIn, uv );
    vec3 nq = texture2D( tNormal, uv ).xyz; float nql = length( nq ); nq = nql > 1e-4 ? nq / nql : vec3( 0.0, 0.0, 1.0 );
    float zq = texture2D( tAux, uv ).x;
    float h = K[ abs( x ) ] * K[ abs( y ) ];
    float wn = pow( max( dot( np, nq ), 0.0 ), uSigN );
    float wz = exp( - abs( zp - zq ) / ( uSigZ * max( zp, 0.05 ) * uStep + 1e-4 ) );
    float wl = exp( - abs( lp - lum( cq.rgb ) ) / sl );
    float w = h * wn * wz * wl;
    sum += cq.rgb * w; vsum += cq.a * w * w; wsum += w;
  }
  gl_FragColor = vec4( sum / max( wsum, 1e-6 ), vsum / max( wsum * wsum, 1e-12 ) );
}`;

const REMOD_KEEP = /* glsl */`
uniform sampler2D tAux; uniform float uN, uKeep;
${LUM}
`;
const REMOD_KEEP_MAIN = /* glsl */`
  vec3 o = mix( raw, d, uMix );
  if ( uKeep > 0.0 ) {
    vec3 aux = texture2D( tAux, vUv ).xyz;
    float sig = sqrt( max( aux.z - aux.y * aux.y, 0.0 ) / max( uN, 1.0 ) );
    float lr = lum( raw ), lo = lum( o ), ex = lr - lo - uKeep * sig;
    if ( ex > 0.0 && lr > lo ) o += ( raw - o ) * ( ex / ( lr - lo ) );
  }
  gl_FragColor = vec4( o, 1.0 );
`;
const REMOD_MAIN0 = `  gl_FragColor = vec4( mix( raw, d, uMix ), 1.0 );
`;
const REMOD_FS = /* glsl */`
uniform sampler2D tIn, tAlbedo, tColor; uniform float uMix;
${DN_KEEPC ? REMOD_KEEP : ''}varying vec2 vUv;
${DN_SATC ? FLOOR_S : FLOOR}
void main() {
  vec3 a = dnAlb( texture2D( tAlbedo, vUv ).rgb );
  vec3 d = texture2D( tIn, vUv ).rgb * a;
  vec3 raw = texture2D( tColor, vUv ).rgb;
${DN_KEEPC ? REMOD_KEEP_MAIN : REMOD_MAIN0}}`;

export class Denoiser {
  constructor(renderer) {
    this.r = renderer;
    const mk = (fs, uniforms) => new THREE.ShaderMaterial({ vertexShader: VS, fragmentShader: fs, uniforms, depthTest: false, depthWrite: false, blending: THREE.NoBlending });
    this.prep = mk(PREP_FS, { tColor: { value: null }, tAlbedo: { value: null }, tAux: { value: null }, tMom: { value: null }, uInv: { value: new THREE.Vector2() }, uN: { value: 1 }, uHist: { value: 0 }, uSpp: { value: 1 }, uFloor: { value: 0 }, uFloorL: { value: 0.03 }, uFloorS: { value: new THREE.Vector2(-1, -1) } });
    this.atrous = mk(ATROUS_FS, { tIn: { value: null }, tNormal: { value: null }, tAux: { value: null }, uInv: { value: new THREE.Vector2() }, uStep: { value: 1 }, uSigL: { value: 4 }, uSigZ: { value: 0.02 }, uSigN: { value: 64 } });
    this.remod = mk(REMOD_FS, { tIn: { value: null }, tAlbedo: { value: null }, tColor: { value: null }, uMix: { value: 1 }, uFloor: { value: 0 }, uFloorL: { value: 0.03 }, uFloorS: { value: new THREE.Vector2(-1, -1) }, tAux: { value: null }, uN: { value: 1 }, uKeep: { value: 0 } });
    this.quad = new FullScreenQuad(this.prep);
    this.rts = [];
    this.out = null;
    this.w = 0; this.h = 0;
  }
  setSize(w, h) {
    if (w === this.w && h === this.h) return;
    this.w = w; this.h = h;
    for (const rt of this.rts) rt.dispose();
    this.out?.dispose();
    const o = { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter };
    this.rts = [new THREE.WebGLRenderTarget(w, h, o), new THREE.WebGLRenderTarget(w, h, o)];
    this.out = new THREE.WebGLRenderTarget(w, h, o);
  }
  /** textures: { color, albedo, normal, aux [, moments] }, n = samples (per frame when tex.moments is given:
   *  r6 video, accumulated colour + moments, see PREP_FS). Returns the denoised texture. */
  run(tex, n, { passes, sigL = 4, mix = 1 } = {}) {
    const r = this.r;
    // r7 s3 M2: the photo path (session.js) passes no 'moments' key, the film path (video/pt.js) always does
    const photo = !('moments' in tex);
    const F = dnFloor(), fl = (photo ? F.photo : F.film) ? 1 : 0;
    this.prep.uniforms.uFloor.value = fl; this.remod.uniforms.uFloor.value = fl;
    const fL = dnLum(); this.prep.uniforms.uFloorL.value = fL; this.remod.uniforms.uFloorL.value = fL; this._floorL = fL;
    const fS = dnSat(); this.prep.uniforms.uFloorS.value.set(fS[0], fS[1]); this.remod.uniforms.uFloorS.value.set(fS[0], fS[1]); this._floorS = fS;
    if (passes === undefined) passes = photo ? DN_PASS : 5;
    const prevRT = r.getRenderTarget(), prevTM = r.toneMapping;
    r.toneMapping = THREE.NoToneMapping;
    const inv = new THREE.Vector2(1 / this.w, 1 / this.h);
    let [a, b] = this.rts;
    // prep
    Object.assign(this.prep.uniforms, {});
    this.prep.uniforms.tColor.value = tex.color; this.prep.uniforms.tAlbedo.value = tex.albedo; this.prep.uniforms.tAux.value = tex.aux;
    this.prep.uniforms.uInv.value.copy(inv); this.prep.uniforms.uN.value = n;
    this.prep.uniforms.tMom.value = tex.moments || tex.aux; this.prep.uniforms.uHist.value = tex.moments ? 1 : 0; this.prep.uniforms.uSpp.value = n;
    this.quad.material = this.prep; r.setRenderTarget(a); this.quad.render(r);
    // à-trous
    const U = this.atrous.uniforms;
    U.tNormal.value = tex.normal; U.tAux.value = tex.aux; U.uInv.value.copy(inv); U.uSigL.value = sigL;
    this.quad.material = this.atrous;
    for (let i = 0; i < passes; i++) {
      U.tIn.value = a.texture; U.uStep.value = 1 << i;
      r.setRenderTarget(b); this.quad.render(r);
      [a, b] = [b, a];
    }
    // remodulate
    const R = this.remod.uniforms;
    R.tIn.value = a.texture; R.tAlbedo.value = tex.albedo; R.tColor.value = tex.color; R.uMix.value = mix;
    R.tAux.value = tex.aux; R.uN.value = n; R.uKeep.value = photo ? dnKeep() : 0; this._keep = R.uKeep.value;   // ?pmdnkeep (photos)
    this.quad.material = this.remod; r.setRenderTarget(this.out); this.quad.render(r);
    r.setRenderTarget(prevRT); r.toneMapping = prevTM;
    return this.out.texture;
  }
  dispose() { for (const rt of this.rts) rt.dispose(); this.out?.dispose(); this.prep.dispose(); this.atrous.dispose(); this.remod.dispose(); this.quad.dispose(); }
}
