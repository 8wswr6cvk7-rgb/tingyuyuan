// Physically based depth of field (thin lens) + GPU autofocus with a critically damped focus pull.
//   focus   : 1x1 state (diopters + velocity), centre-weighted depth samples (near-biased), no readback
//   down    : half-res colour + signed CoC radius (half-res px) from the current-frame prepass depth
//   gather  : half-res scatter-as-gather on a golden-angle spiral (circular bokeh, mild cat's eye at the
//             frame edges, farther samples clamped so background never bleeds over a sharper foreground)
//   compose : full-res mix of sharp / defocused by the full-res CoC (+ near-field spill), times exposure
// CoC (diameter, px) = A * f_px * |1/Sf - 1/S|  with A = aperture diameter (m), f_px = focal length in px.
import * as THREE from 'three';
import { fsMaterial, makeRT, LINZ_GLSL } from './common.js';

const FOCUS_FS = /* glsl */`
uniform sampler2D tDepth; uniform sampler2D tPrev; uniform vec2 uNF; uniform float uAspect;
uniform float uDt, uSnap, uManual, uOmega;
varying vec2 vUv;
${LINZ_GLSL}
float sampleD( vec2 uv ) {
  float d = texture2D( tDepth, uv ).x;
  float z = d >= 0.99999 ? 2000.0 : camLinZ( d, uNF );
  return 1.0 / clamp( z, 0.12, 2000.0 );            // diopters
}
void main() {
  float D;
  if ( uManual > 0.0 ) D = 1.0 / uManual;
  else {
    // centre + 2 rings, weighted to the centre and slightly to nearer surfaces (what an operator would pull to)
    float acc = 0.0, wsum = 0.0;
    float dc = sampleD( vec2( 0.5 ) );
    acc += dc * 3.0 * ( 1.0 + dc ); wsum += 3.0 * ( 1.0 + dc );
    for ( int i = 0; i < 6; i ++ ) {
      float a = float( i ) * 1.0472 + 0.3;
      float di = sampleD( vec2( 0.5 ) + vec2( cos( a ) / uAspect, sin( a ) ) * 0.014 );
      float w = 1.4 * ( 1.0 + di ) * exp( - abs( di - dc ) * 0.6 );
      acc += di * w; wsum += w;
    }
    for ( int i = 0; i < 10; i ++ ) {
      float a = float( i ) * 0.6283;
      float di = sampleD( vec2( 0.5 ) + vec2( cos( a ) / uAspect, sin( a ) ) * 0.034 );
      float w = 0.7 * ( 1.0 + di ) * exp( - abs( di - dc ) * 0.6 );
      acc += di * w; wsum += w;
    }
    D = acc / wsum;
  }
  vec4 prev = texelFetch( tPrev, ivec2( 0 ), 0 );
  bool valid = prev.a > 0.5 && prev.r == prev.r;
  float x = valid ? prev.r : D, v = valid ? prev.g : 0.0;
  if ( uSnap > 0.5 ) { x = D; v = 0.0; }
  else {
    // exact critically damped spring step (smooth start + smooth landing, no overshoot)
    float w = uOmega, t = uDt, e = exp( - w * t );
    float y = x - D;
    float ny = ( y + ( v + w * y ) * t ) * e;
    float nv = ( v - w * ( v + w * y ) * t ) * e;
    x = D + ny; v = nv;
  }
  if ( isnan( x ) || isnan( v ) ) { x = D; v = 0.0; }
  gl_FragColor = vec4( max( x, 0.0005 ), v, 1.0 / D, 1.0 );
}`;

const COC_GLSL = /* glsl */`
// signed CoC radius in px (scale already in the target resolution): <0 near field, >0 far field
float camCoc( float d, float Df, vec2 nf, float scale, float maxC ) {
  float S = d >= 0.99999 ? 2000.0 : camLinZ( d, nf );
  return clamp( scale * ( Df - 1.0 / S ), - maxC, maxC );
}`;

const DOWN_FS = /* glsl */`
uniform sampler2D tSrc; uniform sampler2D tDepth; uniform sampler2D tFocus; uniform vec2 uSrcTexel, uDepthJit;
uniform vec2 uNF; uniform float uCocScale, uMaxCoc;
varying vec2 vUv;
${LINZ_GLSL}
${COC_GLSL}
void main() {
  float Df = texelFetch( tFocus, ivec2( 0 ), 0 ).r;
  vec3 c = texture2D( tSrc, vUv ).rgb;                  // bilinear at the 2x2 block centre = box average
  if ( any( isnan( c ) ) || any( isinf( c ) ) ) c = vec3( 0.0 );   // a bad pixel must not become a bokeh disc
  vec2 o = uSrcTexel * 0.5, du = vUv + uDepthJit;          // depth is in the (possibly) jittered frame
  float c0 = camCoc( texture2D( tDepth, du + vec2( -o.x, -o.y ) ).x, Df, uNF, uCocScale, uMaxCoc );
  float c1 = camCoc( texture2D( tDepth, du + vec2( o.x, -o.y ) ).x, Df, uNF, uCocScale, uMaxCoc );
  float c2 = camCoc( texture2D( tDepth, du + vec2( -o.x, o.y ) ).x, Df, uNF, uCocScale, uMaxCoc );
  float c3 = camCoc( texture2D( tDepth, du + vec2( o.x, o.y ) ).x, Df, uNF, uCocScale, uMaxCoc );
  // nearest CoC wins inside the block (foreground silhouettes stay defined), else the average
  float cn = min( min( c0, c1 ), min( c2, c3 ) );
  float ca = 0.25 * ( c0 + c1 + c2 + c3 );
  float coc = cn < -1.0 ? cn : ca;
  gl_FragColor = vec4( max( c, 0.0 ), coc );
}`;

const GATHER_FS = /* glsl */`
uniform sampler2D tHalf; uniform vec2 uTexel; uniform float uMaxCoc, uRadScale, uAspect, uCatEye;
varying vec2 vUv;
const float GA = 2.39996323;
void main() {
  vec4 c0 = texture2D( tHalf, vUv );
  float cs = c0.a, s0 = abs( cs );
  vec3 col = c0.rgb; float tot = 1.0; float nearN = 0.0;
  vec2 radial = ( vUv - 0.5 ) * vec2( uAspect, 1.0 ) * uCatEye;   // optical vignetting -> cat's-eye bokeh
  float r = uRadScale, ang = 0.0;
  for ( int i = 0; i < 160; i ++ ) {
    if ( r >= uMaxCoc ) break;
    vec2 dir = vec2( cos( ang ), sin( ang ) );
    vec4 s = texture2D( tHalf, vUv + dir * uTexel * r );
    float ss = abs( s.a );
    if ( s.a > cs ) ss = min( ss, s0 * 2.0 );            // farther samples cannot bleed over a sharper foreground
    float m = smoothstep( r - 0.5, r + 0.5, ss );
    // second aperture disc offset radially: the bokeh of this sample must also cover us
    vec2 rel = - dir * r;
    m *= smoothstep( - 0.6, 0.6, ss - length( rel - radial * ss ) );
    col += mix( col / tot, s.rgb, m );
    nearN += s.a < - 0.75 ? m : 0.0;
    tot += 1.0;
    r += uRadScale / r;
    ang += GA;
  }
  gl_FragColor = vec4( col / tot, nearN );
}`;

const COMPOSE_FS = /* glsl */`
uniform sampler2D tSrc; uniform sampler2D tDof; uniform sampler2D tDepth; uniform sampler2D tFocus; uniform sampler2D tExp;
uniform vec2 uNF, uDepthJit; uniform float uCocScaleFull, uMaxCocFull, uAmount, uDofOn, uUseExp;
varying vec2 vUv;
${LINZ_GLSL}
${COC_GLSL}
void main() {
  vec3 col = texture2D( tSrc, vUv ).rgb;
  if ( uDofOn > 0.5 ) {
    float Df = texelFetch( tFocus, ivec2( 0 ), 0 ).r;
    float coc = abs( camCoc( texture2D( tDepth, vUv + uDepthJit ).x, Df, uNF, uCocScaleFull, uMaxCocFull ) );
    vec4 dof = texture2D( tDof, vUv );
    float t = max( smoothstep( 0.55, 1.6, coc ), smoothstep( 0.5, 4.0, dof.a ) ) * uAmount;
    col = mix( col, dof.rgb, t );
  }
  if ( uUseExp > 0.5 ) col *= exp2( texelFetch( tExp, ivec2( 0 ), 0 ).r );
  gl_FragColor = vec4( col, 1.0 );
}`;

export class DepthOfField {
  constructor() {
    this.focusMat = fsMaterial(FOCUS_FS, {
      tDepth: { value: null }, tPrev: { value: null }, uNF: { value: new THREE.Vector2(0.05, 4000) }, uAspect: { value: 1 },
      uDt: { value: 1 / 60 }, uSnap: { value: 1 }, uManual: { value: -1 }, uOmega: { value: 4.5 },
    });
    this.downMat = fsMaterial(DOWN_FS, {
      tSrc: { value: null }, tDepth: { value: null }, tFocus: { value: null }, uSrcTexel: { value: new THREE.Vector2() },
      uNF: { value: new THREE.Vector2() }, uCocScale: { value: 1 }, uMaxCoc: { value: 7 }, uDepthJit: { value: new THREE.Vector2() },
    });
    this.gatherMat = fsMaterial(GATHER_FS, {
      tHalf: { value: null }, uTexel: { value: new THREE.Vector2() }, uMaxCoc: { value: 7 }, uRadScale: { value: 0.5 },
      uAspect: { value: 1 }, uCatEye: { value: 0.45 },
    });
    this.composeMat = fsMaterial(COMPOSE_FS, {
      tSrc: { value: null }, tDof: { value: null }, tDepth: { value: null }, tFocus: { value: null }, tExp: { value: null },
      uNF: { value: new THREE.Vector2() }, uCocScaleFull: { value: 1 }, uMaxCocFull: { value: 14 }, uAmount: { value: 1 }, uDofOn: { value: 0 }, uUseExp: { value: 0 },
      uDepthJit: { value: new THREE.Vector2() },
    });
    this.focus = [makeRT(1, 1, { type: THREE.FloatType, filter: THREE.NearestFilter }), makeRT(1, 1, { type: THREE.FloatType, filter: THREE.NearestFilter })];
    this.fcur = 0;
    this.half = null; this.blur = null;
    this.readBuf = new Float32Array(4); this.readPending = false; this.frame = 0;
    this.last = { focus: 0, target: 0 };
  }
  get focusTexture() { return this.focus[this.fcur].texture; }

  setSize(w, h) {
    this.half?.dispose(); this.blur?.dispose();
    const hw = Math.max(1, Math.ceil(w / 2)), hh = Math.max(1, Math.ceil(h / 2));
    this.half = makeRT(hw, hh); this.blur = makeRT(hw, hh);
    this.w = w; this.h = h;
  }

  /** Advance the autofocus state (cheap; always runs while DOF may be visible so pulls stay continuous). */
  updateFocus(renderer, blit, depth, p) {
    const prev = this.focus[this.fcur], next = this.focus[1 - this.fcur];
    const u = this.focusMat.uniforms;
    u.tDepth.value = depth; u.tPrev.value = prev.texture; u.uNF.value.copy(p.nf); u.uAspect.value = this.w / this.h;
    u.uDt.value = Math.max(1e-4, p.dt); u.uSnap.value = p.snap ? 1 : 0; u.uManual.value = p.manual ?? -1; u.uOmega.value = p.omega;
    blit.draw(renderer, this.focusMat, next);
    this.fcur = 1 - this.fcur;
    if (++this.frame % 6 === 0 && !this.readPending && renderer.readRenderTargetPixelsAsync) {
      this.readPending = true;
      renderer.readRenderTargetPixelsAsync(next, 0, 0, 1, 1, this.readBuf)
        .then((b) => { this.last = { focus: 1 / b[0], target: b[2] }; })
        .catch(() => {}).finally(() => { this.readPending = false; });
    }
  }

  /**
   * p: {nf, aperture (m), fpx (full-res focal length in px), maxCocFull (radius px), amount, dofOn, catEye, jitter (px | null)}
   * Writes src -> out (x exposure from expTex when given).
   */
  render(renderer, blit, src, depth, expTex, out, p) {
    const dofOn = p.dofOn && depth && p.amount > 0.001;
    const cu = this.composeMat.uniforms;
    if (dofOn) {
      const half = this.half, blur = this.blur;
      const scaleFull = 0.5 * p.aperture * p.fpx;          // CoC radius (full-res px) per diopter of defocus
      const d = this.downMat.uniforms;
      d.tSrc.value = src; d.tDepth.value = depth; d.tFocus.value = this.focusTexture;
      d.uSrcTexel.value.set(1 / this.w, 1 / this.h); d.uNF.value.copy(p.nf);
      d.uCocScale.value = scaleFull * 0.5; d.uMaxCoc.value = p.maxCocFull * 0.5;
      // TAA (fx temporal) resolves to the unjittered pixel centre before us while the prepass depth is jittered:
      // the scene point at pixel q sits at q + jitter in the depth buffer
      const jx = p.jitter ? p.jitter.x / this.w : 0, jy = p.jitter ? p.jitter.y / this.h : 0;
      d.uDepthJit.value.set(jx, jy); cu.uDepthJit.value.set(jx, jy);
      blit.draw(renderer, this.downMat, half);
      const g = this.gatherMat.uniforms;
      g.tHalf.value = half.texture; g.uTexel.value.set(1 / half.width, 1 / half.height);
      g.uMaxCoc.value = p.maxCocFull * 0.5 + 0.5; g.uAspect.value = this.w / this.h; g.uCatEye.value = p.catEye ?? 0.45;
      blit.draw(renderer, this.gatherMat, blur);
      cu.tDof.value = blur.texture; cu.tDepth.value = depth; cu.tFocus.value = this.focusTexture;
      cu.uNF.value.copy(p.nf); cu.uCocScaleFull.value = scaleFull; cu.uMaxCocFull.value = p.maxCocFull;
      cu.uAmount.value = p.amount;
    }
    cu.uDofOn.value = dofOn ? 1 : 0;
    cu.tSrc.value = src; cu.tExp.value = expTex; cu.uUseExp.value = expTex ? 1 : 0;
    blit.draw(renderer, this.composeMat, out);
  }

  dispose() {
    this.half?.dispose(); this.blur?.dispose(); for (const f of this.focus) f.dispose();
    this.focusMat.dispose(); this.downMat.dispose(); this.gatherMat.dispose(); this.composeMat.dispose();
  }
}
