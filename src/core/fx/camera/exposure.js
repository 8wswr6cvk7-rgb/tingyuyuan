// GPU eye adaptation: centre-weighted log-luminance metering with highlight rejection, reduced on the
// GPU to a 1x1 state texture that integrates the exposure offset over time (asymmetric speed).
// Nothing is read back for rendering: the apply pass samples the 1x1 state directly (texelFetch).
// A non-blocking PBO readback (fenced, a few times per second) only feeds stats().
import * as THREE from 'three';
import { fsMaterial, makeRT, LUMA_GLSL } from './common.js';

// level 0: full-res HDR -> 1/4 res, (w * log2 L, w) with centre weighting & highlight rejection
const METER0_FS = /* glsl */`
uniform sampler2D tSrc; uniform sampler2D tState; uniform vec2 uSrcTexel; uniform float uAspect;
varying vec2 vUv;
${LUMA_GLSL}
void main() {
  vec4 st = texelFetch( tState, ivec2( 0 ), 0 );
  float ref = st.a > 0.5 ? st.g : -2.0;                 // smoothed measured log2 average (previous frames)
  vec2 o = uSrcTexel;
  vec2 offs[4]; offs[0] = vec2( -o.x, -o.y ); offs[1] = vec2( o.x, -o.y ); offs[2] = vec2( -o.x, o.y ); offs[3] = vec2( o.x, o.y );
  float sl = 0.0, sw = 0.0;
  for ( int i = 0; i < 4; i ++ ) {                       // 4 bilinear taps = the full 4x4 source block
    float L = camLuma( max( texture2D( tSrc, vUv + offs[i] ).rgb, 0.0 ) );
    if ( isnan( L ) || isinf( L ) ) L = 0.0;               // never let a bad pixel poison the meter
    float l = log2( max( L, 1e-7 ) );
    l = max( l, ref - 6.5 );                              // deep blacks count as 6.5 EV under the average
    float w = 1.0 - smoothstep( ref + 3.5, ref + 5.5, l ); // ignore extreme highlights (flames, sun glints, sky holes)
    sl += l * w; sw += w;
  }
  vec2 d = ( vUv - vec2( 0.5, 0.55 ) ) * vec2( uAspect, 1.0 );
  float cw = mix( 0.2, 1.0, exp( - dot( d, d ) * 3.2 ) ); // centre-weighted average metering
  gl_FragColor = vec4( sl * cw, sw * cw, 0.0, 1.0 ) * 0.25;
}`;

// level n -> n+1: 4x4 box (4 bilinear taps)
const REDUCE_FS = /* glsl */`
uniform sampler2D tSrc; uniform vec2 uSrcTexel; varying vec2 vUv;
void main() {
  vec2 o = uSrcTexel;
  vec2 s = texture2D( tSrc, vUv + vec2( -o.x, -o.y ) ).rg + texture2D( tSrc, vUv + vec2( o.x, -o.y ) ).rg
         + texture2D( tSrc, vUv + vec2( -o.x, o.y ) ).rg + texture2D( tSrc, vUv + vec2( o.x, o.y ) ).rg;
  gl_FragColor = vec4( s * 0.25, 0.0, 1.0 );
}`;

// 1x1 temporal integration. state: r = exposure offset (EV), g = smoothed measured log2 L, b = instant measure, a = valid
const ADAPT_FS = /* glsl */`
uniform sampler2D tSmall; uniform ivec2 uSmallSize; uniform sampler2D tPrev;
uniform float uDt, uTauFast, uTauSlow, uSnap, uKey, uBaseEV, uCompUp, uCompDown, uEVMin, uEVMax, uEnabled, uBias;
varying vec2 vUv;
float softLimit( float x, float lo, float hi ) {
  // linear in the middle, smooth knee into the limits (no hard plateau when the clamp is reached)
  float lim = x >= 0.0 ? hi : lo;                         // magnitude of the limit on this side
  float a = 0.55 * lim;
  float ax = abs( x );
  if ( ax <= a ) return x;
  return sign( x ) * ( a + ( lim - a ) * tanh( ( ax - a ) / max( lim - a, 1e-4 ) ) );
}
void main() {
  vec2 acc = vec2( 0.0 );
  for ( int y = 0; y < 8; y ++ ) for ( int x = 0; x < 8; x ++ ) {
    if ( x < uSmallSize.x && y < uSmallSize.y ) acc += texelFetch( tSmall, ivec2( x, y ), 0 ).rg;
  }
  vec4 prev = texelFetch( tPrev, ivec2( 0 ), 0 );
  bool valid = prev.a > 0.5 && prev.r == prev.r;
  float meas = acc.y > 1e-5 ? acc.x / acc.y : ( valid ? prev.b : -2.0 );
  if ( isnan( meas ) || isinf( meas ) ) meas = valid ? prev.b : -2.0;
  // exposure that would bring the exposed log-average to the time-of-day key, partially compensated
  // (separately for darker-than-key -> open up, and brighter-than-key -> stop down)
  float diff = uKey - ( meas + uBaseEV );
  float target = diff * ( diff > 0.0 ? uCompUp : uCompDown ) + uBias;
  target = softLimit( target, uEVMin, uEVMax ) * uEnabled;
  float ev = valid ? prev.r : target;
  if ( uSnap > 0.5 ) ev = target;
  else {
    // dark -> bright (exposure must drop) adapts fast, bright -> dark slowly (log space = perceptual)
    float tau = target < ev ? uTauFast : uTauSlow;
    ev += ( target - ev ) * ( 1.0 - exp( - uDt / tau ) );
  }
  if ( isnan( ev ) ) ev = 0.0;
  float mref = valid && uSnap < 0.5 ? mix( prev.g, meas, 1.0 - exp( - uDt / 0.3 ) ) : meas;
  gl_FragColor = vec4( ev, mref, meas, 1.0 );
}`;

export class AutoExposure {
  constructor() {
    this.levels = [];
    this.meter0 = fsMaterial(METER0_FS, {
      tSrc: { value: null }, tState: { value: null }, uSrcTexel: { value: new THREE.Vector2() }, uAspect: { value: 1 },
    });
    this.reduce = fsMaterial(REDUCE_FS, { tSrc: { value: null }, uSrcTexel: { value: new THREE.Vector2() } });
    this.adapt = fsMaterial(ADAPT_FS, {
      tSmall: { value: null }, uSmallSize: { value: new THREE.Vector2(1, 1) }, tPrev: { value: null },
      uDt: { value: 1 / 60 }, uTauFast: { value: 0.55 }, uTauSlow: { value: 1.35 }, uSnap: { value: 1 },
      uKey: { value: -3 }, uBaseEV: { value: 0 }, uCompUp: { value: 0.75 }, uCompDown: { value: 0.55 }, uEVMin: { value: 1.5 }, uEVMax: { value: 1.5 },
      uEnabled: { value: 1 }, uBias: { value: 0 },
    });
    // ivec2 uniform: three uploads Vector2 as ivec2 if the GLSL type is ivec2
    this.state = [makeRT(1, 1, { type: THREE.FloatType, filter: THREE.NearestFilter }), makeRT(1, 1, { type: THREE.FloatType, filter: THREE.NearestFilter })];
    this.cur = 0;
    this.readBuf = new Float32Array(4);
    this.readPending = false;
    this.last = { ev: 0, meas: 0, ref: 0 };
    this.frame = 0;
  }
  get texture() { return this.state[this.cur].texture; }

  setSize(w, h) {
    for (const l of this.levels) l.dispose();
    this.levels = [];
    let lw = Math.ceil(w / 4), lh = Math.ceil(h / 4);
    this.levels.push(makeRT(lw, lh));
    while (lw > 8 || lh > 8) {
      lw = Math.max(1, Math.ceil(lw / 4)); lh = Math.max(1, Math.ceil(lh / 4));
      this.levels.push(makeRT(lw, lh));
    }
    this.srcW = w; this.srcH = h;
  }

  /** Meter `src` (linear HDR, full res) and integrate. p: {dt, snap, key, baseEV, compUp, compDown, evMin, evMax, enabled, bias, tauFast, tauSlow} */
  update(renderer, blit, src, p) {
    if (!this.levels.length) return;
    const prev = this.state[this.cur], next = this.state[1 - this.cur];
    const m0 = this.meter0.uniforms;
    m0.tSrc.value = src; m0.tState.value = prev.texture;
    m0.uSrcTexel.value.set(1 / this.srcW, 1 / this.srcH); m0.uAspect.value = this.srcW / this.srcH;
    blit.draw(renderer, this.meter0, this.levels[0]);
    for (let i = 1; i < this.levels.length; i++) {
      const s = this.levels[i - 1];
      this.reduce.uniforms.tSrc.value = s.texture;
      this.reduce.uniforms.uSrcTexel.value.set(1 / s.width, 1 / s.height);
      blit.draw(renderer, this.reduce, this.levels[i]);
    }
    const small = this.levels[this.levels.length - 1];
    const a = this.adapt.uniforms;
    a.tSmall.value = small.texture; a.uSmallSize.value.set(small.width, small.height); a.tPrev.value = prev.texture;
    a.uDt.value = Math.max(1e-4, p.dt); a.uSnap.value = p.snap ? 1 : 0; a.uKey.value = p.key; a.uBaseEV.value = p.baseEV;
    a.uCompUp.value = p.compUp; a.uCompDown.value = p.compDown; a.uEVMin.value = p.evMin; a.uEVMax.value = p.evMax; a.uEnabled.value = p.enabled ? 1 : 0;
    a.uBias.value = p.bias || 0; a.uTauFast.value = p.tauFast; a.uTauSlow.value = p.tauSlow;
    blit.draw(renderer, this.adapt, next);
    this.cur = 1 - this.cur;
    // stats only: fenced async readback, never awaited by the renderer
    if (++this.frame % 6 === 0 && !this.readPending && renderer.readRenderTargetPixelsAsync) {
      this.readPending = true;
      renderer.readRenderTargetPixelsAsync(next, 0, 0, 1, 1, this.readBuf)
        .then((b) => { this.last = { ev: b[0], ref: b[1], meas: b[2] }; })
        .catch(() => {})
        .finally(() => { this.readPending = false; });
    }
  }

  dispose() {
    for (const l of this.levels) l.dispose();
    for (const s of this.state) s.dispose();
    this.meter0.dispose(); this.reduce.dispose(); this.adapt.dispose();
  }
}
