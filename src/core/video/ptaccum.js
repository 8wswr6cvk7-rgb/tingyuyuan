// =============================================================================
//  video/ptaccum.js — temporal accumulation of the 「路径追踪」 film (r6): every output frame's traced radiance is
//  blended with the REPROJECTED history of the previous frames, so the Monte-Carlo noise (and the denoiser's
//  blotches) no longer "boil" with a new random pattern every frame while the camera moves.
// =============================================================================
//  Within a shot the traced scene is static (one BVH per shot, video/pt.js), so the radiance leaving a surface point
//  towards the camera changes only through view-dependent shading. Per pixel:
//    1. world point = mid-shutter camera ray through the pixel x the traced first-hit distance (aux.x, averaged over
//       the frame's samples; >= 5000 = sky -> a direction, reprojected at infinity);
//    2. previous pixel = that point through the previous frame's mid-shutter view-projection;
//    3. the 2x2 history texels around it are each validated by DEPTH (their stored distance from the previous
//       camera vs. the expected one): occluded / disoccluded texels drop out, partially valid footprints fall back
//       to the renormalised bilinear weights of the valid texels, a fully valid one uses Catmull-Rom (no softening
//       from repeated bilinear resampling);
//    4. the history colour is clipped to the current frame's 3x3 neighbourhood box (mean +- gamma x sigma, YCoCg):
//       view-dependent highlights (wet stone, water) and motion-blur changes cannot ghost;
//    5. blend: n = min(history frames, maxN); out = (hist x n + cur) / (n + 1) — every frame weighs the same up to
//       maxN frames, then an exponential window of ~maxN frames. Luminance moments (L, L^2) are accumulated the same
//       way so the denoiser's variance estimate is the variance of the ACCUMULATED mean (n x spp samples).
//  Output (MRT, RGBA16F, linear-filtered history): tex[0] = (rgb radiance, n frames), tex[1] = (mean L, mean L^2,
//  distance, n), tex[3] / tex[4] = albedo / shading normal (denoiser guides, same weights),
//  tex[2] = the sky-lit mist AOV (tracer T4) accumulated with the same weights: session._display
//  subtracts (1 - fogK) x mist from the radiance, and the raw per-frame AOV toggles at every silhouette against the
//  sky (mist 0 on sky pixels) -> it must be as stable as the radiance it is subtracted from.
//  Radiance is pre-exposure: the exposure plan of the shot is applied later (session._display).
import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

const VS = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }';

const FS = /* glsl */`
layout( location = 1 ) out highp vec4 oMom;
layout( location = 2 ) out highp vec4 oFog;
layout( location = 3 ) out highp vec4 oAlb;
layout( location = 4 ) out highp vec4 oNrm;
uniform sampler2D tCur, tAux, tFog, tHist, tHistM, tHistF, tAlb, tNrm, tHistA, tHistN;
uniform mat4 uInvProj, uCamWorld, uPrevViewProj;
uniform vec3 uPrevCamPos;
uniform vec2 uRes;
uniform float uMaxN, uGamma, uHasHist, uTolRel, uTolAbs, uSeedN, uSpp, uFfK;
varying vec2 vUv;

float lumc( vec3 c ) { return dot( c, vec3( 0.2126, 0.7152, 0.0722 ) ); }
vec3 toYCoCg( vec3 c ) { return vec3( 0.25 * c.r + 0.5 * c.g + 0.25 * c.b, 0.5 * c.r - 0.5 * c.b, - 0.25 * c.r + 0.5 * c.g - 0.25 * c.b ); }
vec3 fromYCoCg( vec3 c ) { return vec3( c.x + c.y - c.z, c.x + c.z, c.x - c.y - c.z ); }

// Catmull-Rom (9 bilinear taps)
vec4 sampleCR( sampler2D tex, vec2 uv ) {
  vec2 sp = uv * uRes;
  vec2 t1 = floor( sp - 0.5 ) + 0.5;
  vec2 f = sp - t1;
  vec2 w0 = f * ( - 0.5 + f * ( 1.0 - 0.5 * f ) );
  vec2 w1 = 1.0 + f * f * ( - 2.5 + 1.5 * f );
  vec2 w2 = f * ( 0.5 + f * ( 2.0 - 1.5 * f ) );
  vec2 w3 = f * f * ( - 0.5 + 0.5 * f );
  vec2 w12 = w1 + w2;
  vec2 t0 = ( t1 - 1.0 ) / uRes, t3 = ( t1 + 2.0 ) / uRes, t12 = ( t1 + w2 / w12 ) / uRes;
  vec4 r = vec4( 0.0 );
  r += texture2D( tex, vec2( t0.x, t0.y ) ) * w0.x * w0.y;
  r += texture2D( tex, vec2( t12.x, t0.y ) ) * w12.x * w0.y;
  r += texture2D( tex, vec2( t3.x, t0.y ) ) * w3.x * w0.y;
  r += texture2D( tex, vec2( t0.x, t12.y ) ) * w0.x * w12.y;
  r += texture2D( tex, vec2( t12.x, t12.y ) ) * w12.x * w12.y;
  r += texture2D( tex, vec2( t3.x, t12.y ) ) * w3.x * w12.y;
  r += texture2D( tex, vec2( t0.x, t3.y ) ) * w0.x * w3.y;
  r += texture2D( tex, vec2( t12.x, t3.y ) ) * w12.x * w3.y;
  r += texture2D( tex, vec2( t3.x, t3.y ) ) * w3.x * w3.y;
  return r;
}

void main() {
  ivec2 px = ivec2( gl_FragCoord.xy );
  vec3 cur = max( texelFetch( tCur, px, 0 ).rgb, 0.0 );
  vec4 aux = texelFetch( tAux, px, 0 );
  float d = aux.x;
  // current 3x3 neighbourhood (YCoCg moments) for the history clip
  vec3 m1 = vec3( 0.0 ), m2 = vec3( 0.0 );
  for ( int y = - 1; y <= 1; y ++ ) for ( int x = - 1; x <= 1; x ++ ) {
    ivec2 q = clamp( px + ivec2( x, y ), ivec2( 0 ), ivec2( uRes ) - 1 );
    vec3 c = toYCoCg( max( texelFetch( tCur, q, 0 ).rgb, 0.0 ) );
    m1 += c; m2 += c * c;
  }
  m1 /= 9.0; m2 /= 9.0;
  vec3 sig = sqrt( max( m2 - m1 * m1, 0.0 ) );
  float n = 0.0;
  vec3 curF = max( texelFetch( tFog, px, 0 ).rgb, 0.0 );
  vec4 curA = texelFetch( tAlb, px, 0 ), curN = texelFetch( tNrm, px, 0 );
  vec3 hist = cur, histF = curF; vec2 hmom = aux.yz; vec4 histA = curA, histN = curN;
  if ( uHasHist > 0.5 ) {
    // world point of this pixel (pixel-centre ray of the mid-shutter camera x traced distance)
    vec4 v = uInvProj * vec4( vUv * 2.0 - 1.0, 1.0, 1.0 );
    vec3 dirW = normalize( ( uCamWorld * vec4( normalize( v.xyz / v.w ), 0.0 ) ).xyz );
    vec3 camW = uCamWorld[ 3 ].xyz;
    bool sky = d >= 5000.0;
    vec4 cp = sky ? uPrevViewProj * vec4( dirW, 0.0 ) : uPrevViewProj * vec4( camW + dirW * d, 1.0 );
    if ( cp.w > 1e-5 ) {
      vec2 puv = cp.xy / cp.w * 0.5 + 0.5;
      if ( all( greaterThanEqual( puv, vec2( 0.0 ) ) ) && all( lessThanEqual( puv, vec2( 1.0 ) ) ) ) {
        float expd = sky ? 1e4 : distance( camW + dirW * d, uPrevCamPos );
        vec2 sp = puv * uRes - 0.5;
        ivec2 b = ivec2( floor( sp ) );
        vec2 f = sp - vec2( b );
        float wsum = 0.0, nsum = 0.0; vec3 csum = vec3( 0.0 ), fsum = vec3( 0.0 ); vec2 msum = vec2( 0.0 ); vec4 asum = vec4( 0.0 ), nrsum = vec4( 0.0 );
        int nvalid = 0;
        for ( int j = 0; j < 2; j ++ ) for ( int i = 0; i < 2; i ++ ) {
          ivec2 q = clamp( b + ivec2( i, j ), ivec2( 0 ), ivec2( uRes ) - 1 );
          vec4 hm = texelFetch( tHistM, q, 0 );
          bool ok = sky ? hm.z >= 5000.0 : ( hm.z < 5000.0 && abs( hm.z - expd ) <= uTolRel * expd + uTolAbs );
          if ( ! ok ) continue;
          float w = ( i == 0 ? 1.0 - f.x : f.x ) * ( j == 0 ? 1.0 - f.y : f.y );
          vec4 hc = texelFetch( tHist, q, 0 );
          csum += hc.rgb * w; nsum += hc.a * w; msum += hm.xy * w; fsum += texelFetch( tHistF, q, 0 ).rgb * w; wsum += w; nvalid ++;
          asum += texelFetch( tHistA, q, 0 ) * w; nrsum += texelFetch( tHistN, q, 0 ) * w;
        }
        if ( wsum > 1e-3 ) {
          n = nsum / wsum; hmom = msum / wsum; histF = fsum / wsum; histA = asum / wsum; histN = nrsum / wsum;
          hist = nvalid == 4 ? max( sampleCR( tHist, puv ).rgb, 0.0 ) : csum / wsum;
          // footprint partly invalid: trust the history less
          n *= nvalid == 4 ? 1.0 : 0.5 * wsum + 0.25;
        }
      }
    }
    // clip the history colour to the current neighbourhood box (towards its centre)
    if ( n > 0.0 ) {
      vec3 hy = toYCoCg( hist );
      vec3 ext = uGamma * sig + vec3( 1e-4 );
      vec3 o = hy - m1;
      vec3 a = abs( o / ext );
      float mx = max( a.x, max( a.y, a.z ) );
      if ( mx > 1.0 ) { hist = max( fromYCoCg( m1 + o / mx ), 0.0 ); n = min( n, 2.0 ); }
    }
  }
  // optional firefly guard: with a mature history, this frame's mean may not exceed the history mean by more than
  // uFfK standard errors of a frame mean (per-sample sigma from the accumulated moments / sqrt(spp))
  if ( uFfK > 0.0 && n >= 2.0 ) {
    float sd = sqrt( max( hmom.y - hmom.x * hmom.x, 0.0 ) / max( uSpp, 1.0 ) );
    float lc = lumc( cur ), lim = hmom.x * 1.02 + uFfK * sd + 1e-4;
    if ( lc > lim ) cur *= lim / lc;
  }
  n = min( n, uMaxN );
  float nOut = n + uSeedN;
  float wc = uSeedN / nOut;
  vec3 col = mix( hist, cur, wc );
  vec2 mom = mix( hmom, aux.yz, wc );
  gl_FragColor = vec4( col, nOut );
  oMom = vec4( mom, d, nOut );
  oFog = vec4( mix( histF, curF, wc ), 1.0 );
  // denoiser guides (tracer T1 albedo, T2 shading normal) accumulated with the same weights: the denoiser divides the
  // radiance by the albedo and multiplies it back, so a per-frame (32 spp) albedo would re-inject its own noise at
  // every sub-pixel edge (foliage, lattice, motion-blurred / defocused borders) into the accumulated result
  oAlb = mix( histA, curA, wc );
  oNrm = mix( histN, curN, wc );
}`;

export class PTAccum {
  constructor(renderer) {
    this.r = renderer;
    this.w = 0; this.h = 0; this.rts = []; this.cur = 0; this.has = false;
    this.prevVP = new THREE.Matrix4(); this.prevPos = new THREE.Vector3();
    this.mat = new THREE.ShaderMaterial({
      vertexShader: VS, fragmentShader: FS, depthTest: false, depthWrite: false, blending: THREE.NoBlending,
      uniforms: {
        tCur: { value: null }, tAux: { value: null }, tFog: { value: null }, tHist: { value: null }, tHistM: { value: null }, tHistF: { value: null },
        tAlb: { value: null }, tNrm: { value: null }, tHistA: { value: null }, tHistN: { value: null },
        uInvProj: { value: new THREE.Matrix4() }, uCamWorld: { value: new THREE.Matrix4() }, uPrevViewProj: { value: new THREE.Matrix4() },
        uPrevCamPos: { value: new THREE.Vector3() }, uRes: { value: new THREE.Vector2(1, 1) },
        uMaxN: { value: 8 }, uGamma: { value: 1.5 }, uHasHist: { value: 0 }, uTolRel: { value: 0.05 }, uTolAbs: { value: 0.05 }, uSeedN: { value: 1 }, uSpp: { value: 32 }, uFfK: { value: 0 },
      },
    });
    this.quad = new FullScreenQuad(this.mat);
  }
  setSize(w, h) {
    if (w === this.w && h === this.h) return;
    this.w = w; this.h = h;
    for (const rt of this.rts) rt.dispose();
    const o = { count: 5, type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false };
    this.rts = [new THREE.WebGLRenderTarget(w, h, o), new THREE.WebGLRenderTarget(w, h, o)];
    this.has = false;
  }
  /** forget the history (new shot / cut) */
  reset() { this.has = false; }
  /**
   * blend this frame's traced mean into the reprojected history.
   * cur: { color, aux } textures of the tracer (aux.x = distance, aux.yz = L, L^2 moments); cam: the mid-shutter camera
   * opts: { maxN, gamma, tolRel, tolAbs, seedN (weight of this frame in frames: > 1 when it carries extra samples),
   *         spp (samples per frame), ffK (firefly guard in standard errors, 0 = off) }
   * returns { color, moments } (textures valid until the next accumulate)
   */
  accumulate(cur, cam, opts = {}) {
    const r = this.r, U = this.mat.uniforms;
    const src = this.rts[this.cur], dst = this.rts[1 - this.cur];
    U.tCur.value = cur.color; U.tAux.value = cur.aux; U.tFog.value = cur.fog || cur.color;
    U.tHist.value = src.textures[0]; U.tHistM.value = src.textures[1]; U.tHistF.value = src.textures[2];
    U.tAlb.value = cur.albedo || cur.color; U.tNrm.value = cur.normal || cur.color; U.tHistA.value = src.textures[3]; U.tHistN.value = src.textures[4];
    cam.updateMatrixWorld();
    U.uInvProj.value.copy(cam.projectionMatrixInverse); U.uCamWorld.value.copy(cam.matrixWorld);
    U.uPrevViewProj.value.copy(this.prevVP); U.uPrevCamPos.value.copy(this.prevPos);
    U.uRes.value.set(this.w, this.h);
    U.uMaxN.value = opts.maxN ?? 8; U.uGamma.value = opts.gamma ?? 1.5; U.uTolRel.value = opts.tolRel ?? 0.05; U.uTolAbs.value = opts.tolAbs ?? 0.05;
    U.uSeedN.value = opts.seedN ?? 1; U.uSpp.value = opts.spp ?? 32; U.uFfK.value = opts.ffK ?? 0;
    U.uHasHist.value = this.has && !opts.noHistory ? 1 : 0;
    const prevRT = r.getRenderTarget(), prevTM = r.toneMapping;
    r.toneMapping = THREE.NoToneMapping;
    r.setRenderTarget(dst); this.quad.render(r);
    r.setRenderTarget(prevRT); r.toneMapping = prevTM;
    this.cur = 1 - this.cur; this.has = true;
    this.prevVP.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    cam.getWorldPosition(this.prevPos);
    return { color: dst.textures[0], moments: dst.textures[1], fog: dst.textures[2], albedo: dst.textures[3], normal: dst.textures[4] };
  }
  dispose() { for (const rt of this.rts) rt.dispose(); this.rts = []; this.w = this.h = 0; this.mat.dispose(); this.quad.dispose(); }
}
