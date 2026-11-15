// Film & lens passes:
//   ExposureHalationPass (preGrade, linear HDR): applies the adapted exposure (1x1 GPU state) and adds film
//     halation — red-layer re-exposure glow around very bright (mostly warm) light: soft-thresholded red
//     channel at half res, tight + wide gaussian, tinted red-orange.
//   FilmFinishPass (ldr, display-referred): faint lateral chromatic aberration toward the frame edges, then
//     the procedural print-film 3D LUT (day / dusk / night variants blended by weights).
import * as THREE from 'three';
import { Pass } from 'three/addons/postprocessing/Pass.js';
import { fsMaterial, makeRT, Blitter } from './common.js';

const EXTRACT_FS = /* glsl */`
uniform sampler2D tSrc; uniform sampler2D tExp; uniform float uExposure, uThresh, uKnee; varying vec2 vUv;
void main() {
  float ex = uExposure * exp2( texelFetch( tExp, ivec2( 0 ), 0 ).r );
  vec3 c = max( texture2D( tSrc, vUv ).rgb, 0.0 ) * ex;            // as the film sees it (base x adapted exposure)
  if ( any( isnan( c ) ) || any( isinf( c ) ) ) c = vec3( 0.0 );
  // the red-sensitive layer is re-exposed by light bouncing off the film base: drive by red, favour warm light
  float r = c.r;
  float warm = clamp( ( c.r - c.b ) / max( c.r, 1e-4 ), 0.0, 1.0 );
  float x = r - uThresh;
  float e = x > uKnee ? x : ( x > - uKnee ? ( x + uKnee ) * ( x + uKnee ) / ( 4.0 * uKnee ) : 0.0 );
  e *= 0.35 + 0.65 * warm;
  gl_FragColor = vec4( min( e, 40.0 ), 0.0, 0.0, 1.0 );
}`;
const BLUR_FS = /* glsl */`
uniform sampler2D tSrc; uniform vec2 uDir; uniform float uSigma; varying vec2 vUv;
void main() {
  float acc = 0.0, ws = 0.0;
  for ( int i = - 8; i <= 8; i ++ ) {
    float x = float( i ); float w = exp( - x * x / ( 2.0 * uSigma * uSigma ) );
    acc += texture2D( tSrc, vUv + uDir * x ).r * w; ws += w;
  }
  gl_FragColor = vec4( acc / ws, 0.0, 0.0, 1.0 );
}`;
const HAL_COMPOSE_FS = /* glsl */`
uniform sampler2D tSrc; uniform sampler2D tA; uniform sampler2D tB; uniform sampler2D tExp; uniform vec3 uTint;
uniform float uStrength, uInvExposure, uMixB, uHal;
varying vec2 vUv;
void main() {
  vec4 c = texture2D( tSrc, vUv );
  float ev = exp2( texelFetch( tExp, ivec2( 0 ), 0 ).r );
  c.rgb *= ev;                                              // eye adaptation (after bloom: glare scales with the light)
  if ( uHal > 0.5 ) {
    float h = mix( texture2D( tA, vUv ).r, texture2D( tB, vUv ).r, uMixB );
    c.rgb += uTint * h * uStrength * uInvExposure;          // halo was extracted in exposed units -> back to scene units
  }
  gl_FragColor = c;
}`;

export class ExposureHalationPass extends Pass {
  constructor() {
    super();
    this.blit = new Blitter();
    this.extract = fsMaterial(EXTRACT_FS, { tSrc: { value: null }, tExp: { value: null }, uExposure: { value: 1 }, uThresh: { value: 1.6 }, uKnee: { value: 0.6 } });
    this.blur = fsMaterial(BLUR_FS, { tSrc: { value: null }, uDir: { value: new THREE.Vector2() }, uSigma: { value: 2.5 } });
    this.compose = fsMaterial(HAL_COMPOSE_FS, {
      tSrc: { value: null }, tA: { value: null }, tB: { value: null }, tExp: { value: null }, uTint: { value: new THREE.Vector3(1.0, 0.30, 0.10) },
      uStrength: { value: 0.12 }, uInvExposure: { value: 1 }, uMixB: { value: 0.4 }, uHal: { value: 1 },
    });
    this.params = { exposure: 1, thresh: 1.6, knee: 0.6, strength: 0.12, halation: true };
    this.expTexture = null;   // 1x1 adapted-exposure state (r = EV offset)
    this.rts = null;
  }
  setSize(w, h) {
    if (this.rts) for (const r of this.rts) r.dispose();
    const hw = Math.max(1, Math.ceil(w / 2)), hh = Math.max(1, Math.ceil(h / 2));
    const qw = Math.max(1, Math.ceil(w / 4)), qh = Math.max(1, Math.ceil(h / 4));
    const o = { format: THREE.RedFormat };
    this.rts = [makeRT(hw, hh, o), makeRT(hw, hh, o), makeRT(qw, qh, o), makeRT(qw, qh, o)];
  }
  render(renderer, writeBuffer, readBuffer) {
    if (!this.rts) this.setSize(readBuffer.width, readBuffer.height);
    const [h0, h1, q0, q1] = this.rts, P = this.params, b = this.blit;
    const c = this.compose.uniforms;
    c.tSrc.value = readBuffer.texture; c.tExp.value = this.expTexture; c.uHal.value = P.halation ? 1 : 0;
    if (!P.halation) { b.draw(renderer, this.compose, this.renderToScreen ? null : writeBuffer); return; }
    const e = this.extract.uniforms;
    e.tSrc.value = readBuffer.texture; e.tExp.value = this.expTexture; e.uExposure.value = P.exposure; e.uThresh.value = P.thresh; e.uKnee.value = P.knee;
    b.draw(renderer, this.extract, h0);
    const bl = this.blur.uniforms;
    // tight core (sigma ~2.2 half-res px ~ 4.5 px at 1440p) ...
    bl.uSigma.value = 2.2;
    bl.tSrc.value = h0.texture; bl.uDir.value.set(1 / h0.width, 0); b.draw(renderer, this.blur, h1);
    bl.tSrc.value = h1.texture; bl.uDir.value.set(0, 1 / h0.height); b.draw(renderer, this.blur, h0);
    // ... and a wider faint skirt at quarter res (sigma ~3.5 quarter px ~ 14 px)
    bl.uSigma.value = 3.5;
    bl.tSrc.value = h0.texture; bl.uDir.value.set(1 / q0.width, 0); b.draw(renderer, this.blur, q1);
    bl.tSrc.value = q1.texture; bl.uDir.value.set(0, 1 / q0.height); b.draw(renderer, this.blur, q0);
    c.tA.value = h0.texture; c.tB.value = q0.texture;
    c.uStrength.value = P.strength; c.uInvExposure.value = 1 / Math.max(1e-3, P.exposure);
    b.draw(renderer, this.compose, this.renderToScreen ? null : writeBuffer);
  }
  dispose() { if (this.rts) for (const r of this.rts) r.dispose(); this.blit.dispose(); this.extract.dispose(); this.blur.dispose(); this.compose.dispose(); }
}

const FINISH_FS = /* glsl */`
uniform sampler2D tDiffuse; uniform sampler3D tLut0; uniform sampler3D tLut1; uniform sampler3D tLut2;
uniform vec3 uW; uniform float uLutSize, uLutAmt, uCA, uAspect;
varying vec2 vUv;
vec3 lut( sampler3D t, vec3 c ) { return texture( t, c * ( ( uLutSize - 1.0 ) / uLutSize ) + 0.5 / uLutSize ).rgb; }
void main() {
  vec2 d = vUv - 0.5;
  vec2 q = d * vec2( uAspect, 1.0 );
  vec2 off = d * dot( q, q ) * uCA;                  // lateral CA grows ~r^3 toward the edges, zero at centre
  vec4 g = texture2D( tDiffuse, vUv );
  vec3 c = vec3( texture2D( tDiffuse, vUv + off ).r, g.g, texture2D( tDiffuse, vUv - off * 0.85 ).b );
  c = clamp( c, 0.0, 1.0 );
  vec3 o = lut( tLut0, c ) * uW.x + lut( tLut1, c ) * uW.y + lut( tLut2, c ) * uW.z;
  gl_FragColor = vec4( mix( c, o, uLutAmt ), g.a );
}`;

export class FilmFinishPass extends Pass {
  constructor(luts, size) {
    super();
    this.blit = new Blitter();
    this.mat = fsMaterial(FINISH_FS, {
      tDiffuse: { value: null }, tLut0: { value: luts[0] }, tLut1: { value: luts[1] }, tLut2: { value: luts[2] },
      uW: { value: new THREE.Vector3(1, 0, 0) }, uLutSize: { value: size }, uLutAmt: { value: 1 }, uCA: { value: 0 }, uAspect: { value: 1 },
    });
    this.caPx = 0.9;           // lateral CA at the frame corners, in px at 1440p (scaled with resolution)
  }
  setSize(w, h) { this.w = w; this.h = h; this.mat.uniforms.uAspect.value = w / h; }
  render(renderer, writeBuffer, readBuffer) {
    const u = this.mat.uniforms, w = this.w || readBuffer.width, h = this.h || readBuffer.height;
    // off(uv) = d * |q|^2 * uCA ; at the corner |d.x| = 0.5, |q|^2 = (aspect^2 + 1) / 4
    u.uCA.value = (this.caPx * (h / 1440)) / (w * 0.5 * ((w / h) ** 2 + 1) / 4);
    u.tDiffuse.value = readBuffer.texture;
    this.blit.draw(renderer, this.mat, this.renderToScreen ? null : writeBuffer);
  }
  dispose() { this.blit.dispose(); this.mat.dispose(); }
}
