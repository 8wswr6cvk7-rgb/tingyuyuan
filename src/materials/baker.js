// GPU procedural texture baker.
// Pass A (per recipe, MRT, half-float): albedo(linear).rgb + height(m) | rough, ao, metal, alpha(+aux)
// Pass B (shared finalize program, three draws): sRGB albedo (with cavity grime/edge wear),
//   tangent-space normal from the height field (Sobel, physically scaled by metres/texel),
//   ORM (R = AO incl. height-field horizon AO, G = roughness, B = metalness, A = normalised height
//   or translucency). Final targets are RGBA8, RepeatWrapping, mipmapped, max anisotropy.
// Optional extra targets: 'alphaMap' (entry.alphaTex: RGB = coverage, for alphaMap/alphaHash users) and
// 'anisoMap' (entry.aniso: RG = anisotropy direction across the fibres, tilted by s.aux = fibre angle,
// B = strength) for MeshPhysical anisotropyMap (chatoyant furniture woods).
import * as THREE from 'three';
import { BAKE_LIB, BAKE_VERT, WOOD_LIB } from './glsl.js';

const FINAL_FRAG = /* glsl */`
precision highp float;
precision highp int;
uniform highp usampler2D tA;    // packed gbuffer (see makeRecipeFrag)
uniform vec2 uRes;            // texels
uniform vec2 uTexel;          // metres per texel
uniform int uMode;            // 0 albedo, 1 normal, 2 orm, 3 alpha mask, 4 anisotropy
uniform float uNrm;           // normal strength multiplier
uniform float uAOR, uAOS;     // horizon AO radius (m) and strength
uniform float uCavR, uCavD, uCavL;  // cavity radius (m), concave darken, convex lighten
uniform vec2 uHR;             // height range for ORM.a normalisation (m)
uniform float uAuxA;          // 1 => ORM.a = aux channel (translucency) instead of height
layout(location = 0) out vec4 outC;
ivec2 wrapI( ivec2 p ) { ivec2 r = ivec2( uRes ); return ( p % r + r ) % r; }
float gAux = 0.0;
void unpackG( uvec4 v, out vec4 a, out vec4 b ) {
  vec2 rg = unpackHalf2x16( v.x ), br = unpackHalf2x16( v.y );
  a = vec4( rg, br.x, uintBitsToFloat( v.z ) );
  b = vec4( br.y, float( v.w & 255u ) / 255.0, float( ( v.w >> 8 ) & 255u ) / 255.0, float( ( v.w >> 16 ) & 255u ) / 255.0 );
  gAux = float( ( v.w >> 24 ) & 255u ) / 255.0;
}
float H( ivec2 p ) { return uintBitsToFloat( texelFetch( tA, wrapI( p ), 0 ).z ); }
float Hf( vec2 p ) { // bilinear height at fractional texel position
  vec2 f = fract( p ); ivec2 i = ivec2( floor( p ) );
  return mix( mix( H( i ), H( i + ivec2( 1, 0 ) ), f.x ), mix( H( i + ivec2( 0, 1 ) ), H( i + ivec2( 1, 1 ) ), f.x ), f.y );
}
const vec2 DIRS[8] = vec2[8]( vec2( 1, 0 ), vec2( 0.7071, 0.7071 ), vec2( 0, 1 ), vec2( - 0.7071, 0.7071 ),
                               vec2( - 1, 0 ), vec2( - 0.7071, - 0.7071 ), vec2( 0, - 1 ), vec2( 0.7071, - 0.7071 ) );
void main() {
  ivec2 p = ivec2( gl_FragCoord.xy );
  vec2 pc = gl_FragCoord.xy - 0.5;
  vec4 a, b; unpackG( texelFetch( tA, wrapI( p ), 0 ), a, b );
  float h0 = a.a;
  if ( uMode == 3 ) { outC = vec4( vec3( clamp( b.a, 0.0, 1.0 ) ), 1.0 ); return; }
  if ( uMode == 4 ) {
    float th = ( gAux - 0.5 ) * 1.5707963;                  // fibre tilt +-45 deg
    outC = vec4( vec2( - sin( th ), cos( th ) ) * 0.5 + 0.5, 1.0, 1.0 );
    return;
  }
  if ( uMode == 1 ) {
    float tl = H( p + ivec2( - 1, 1 ) ), t = H( p + ivec2( 0, 1 ) ), tr = H( p + ivec2( 1, 1 ) );
    float l = H( p + ivec2( - 1, 0 ) ), r = H( p + ivec2( 1, 0 ) );
    float bl = H( p + ivec2( - 1, - 1 ) ), bo = H( p + ivec2( 0, - 1 ) ), br = H( p + ivec2( 1, - 1 ) );
    float dx = ( ( tr + 2.0 * r + br ) - ( tl + 2.0 * l + bl ) ) / ( 8.0 * uTexel.x );
    float dy = ( ( tl + 2.0 * t + tr ) - ( bl + 2.0 * bo + br ) ) / ( 8.0 * uTexel.y );
    vec3 n = normalize( vec3( - dx * uNrm, - dy * uNrm, 1.0 ) );
    outC = vec4( n * 0.5 + 0.5, 1.0 );
    return;
  }
  // horizon AO + cavity from a ring of height samples (two radii)
  float occ = 0.0, mean = 0.0;
  vec2 rT = vec2( uAOR ) / uTexel;
  vec2 cT = vec2( uCavR ) / uTexel;
  for ( int i = 0; i < 8; i ++ ) {
    vec2 d = DIRS[ i ];
    float h1 = Hf( pc + d * rT * 0.45 ), h2 = Hf( pc + d * rT );
    float s1 = ( h1 - h0 ) / ( uAOR * 0.45 ), s2 = ( h2 - h0 ) / uAOR;
    float sl = max( s1, s2 );
    occ += sl > 0.0 ? sl / sqrt( 1.0 + sl * sl ) : 0.0;
    mean += Hf( pc + d * cT );
  }
  occ /= 8.0; mean /= 8.0;
  float cav = ( h0 - mean ) / max( uCavR, 1e-5 );        // >0 convex ridge, <0 concave pit (slope-like units)
  if ( uMode == 0 ) {
    vec3 c = a.rgb;
    c *= 1.0 - uCavD * clamp( - cav * 4.0, 0.0, 1.0 );
    c *= 1.0 + uCavL * clamp( cav * 4.0, 0.0, 1.0 );
    outC = vec4( clamp( c, 0.0, 1.0 ), uAuxA > 0.5 ? 1.0 : clamp( b.a, 0.0, 1.0 ) );
  } else {
    float ao = b.g * ( 1.0 - uAOS * occ );
    float hn = clamp( ( h0 - uHR.x ) / max( uHR.y - uHR.x, 1e-6 ), 0.0, 1.0 );
    float aOut = uAuxA > 0.5 ? clamp( b.a, 0.0, 1.0 ) : hn;
    outC = vec4( clamp( ao, 0.0, 1.0 ), clamp( b.r, 0.02, 1.0 ), clamp( b.b, 0.0, 1.0 ), aOut );
  }
}
`;

function makeRecipeFrag(body, wood) {
  return BAKE_LIB + (wood ? WOOD_LIB : '') + `
layout(location = 0) out uvec4 o0;   // single integer target (MRT would force a serial ANGLE recompile at draw)
${body}
void main() {
  vec2 uv = gl_FragCoord.xy / uRes;
  Surf s; s.albedo = vec3( 0.5 ); s.height = 0.0; s.rough = 0.8; s.ao = 1.0; s.metal = 0.0; s.alpha = 1.0; s.aux = 1.0;
  recipe( uv, s );
  float a4 = s.alpha;
  #ifdef AUX_ALPHA
  a4 = s.aux;
  #endif
  vec3 al = max( s.albedo, 0.0 );
  uvec4 q = uvec4( clamp( vec4( s.ao, s.metal, a4, s.aux ), 0.0, 1.0 ) * 255.0 + 0.5 );
  o0 = uvec4( packHalf2x16( al.rg ), packHalf2x16( vec2( al.b, s.rough ) ), floatBitsToUint( s.height ), q.x | ( q.y << 8u ) | ( q.z << 16u ) | ( q.w << 24u ) );
}
`;
}

export class Baker {
  constructor(renderer) {
    this.renderer = renderer;
    this.scene = new THREE.Scene();
    this.cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    this.geo = g;
    this.quad = new THREE.Mesh(g, null);
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
    this.maxAniso = renderer.capabilities.getMaxAnisotropy();
    this.gbuf = new Map(); // "WxH" -> MRT
    this.finalMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: BAKE_VERT, fragmentShader: FINAL_FRAG,
      uniforms: {
        tA: { value: null }, uRes: { value: new THREE.Vector2() }, uTexel: { value: new THREE.Vector2() },
        uMode: { value: 0 }, uNrm: { value: 1 }, uAOR: { value: 0.004 }, uAOS: { value: 0.6 },
        uCavR: { value: 0.003 }, uCavD: { value: 0.2 }, uCavL: { value: 0.1 }, uHR: { value: new THREE.Vector2(-0.01, 0.01) },
        uAuxA: { value: 0 },
      },
      depthTest: false, depthWrite: false,
    });
  }

  /** Create the (not yet compiled) pass-A material for a recipe entry. */
  recipeMaterial(e) {
    const m = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: BAKE_VERT,
      fragmentShader: makeRecipeFrag(e.glsl, e.wood),
      defines: e.auxAlpha ? { AUX_ALPHA: 1 } : {},
      uniforms: {
        uRes: { value: new THREE.Vector2(e.res[0], e.res[1]) },
        uScale: { value: new THREE.Vector2(e.scale[0], e.scale[1]) },
        uTexel: { value: new THREE.Vector2(e.scale[0] / e.res[0], e.scale[1] / e.res[1]) },
        uSeed: { value: e.seed ?? 1 },
        uK: { value: 1 },
      },
      depthTest: false, depthWrite: false,
    });
    m.name = 'bake:' + e.name;
    return m;
  }

  /** Compile all recipe programs in parallel (KHR_parallel_shader_compile when available). */
  async compileAll(mats) {
    const scene = new THREE.Scene();
    for (const m of [...mats, this.finalMat]) { const q = new THREE.Mesh(this.geo, m); q.frustumCulled = false; scene.add(q); }
    await this.renderer.compileAsync(scene, this.cam);
  }

  /** Debug: force program link with a 1x1 draw, return ms. */
  warm(mat) {
    const r = this.renderer; const t0 = performance.now();
    if (!this._tiny) this._tiny = new THREE.WebGLRenderTarget(1, 1, { type: THREE.UnsignedByteType, depthBuffer: false });
    this.quad.material = mat; r.setRenderTarget(this._tiny); r.render(this.scene, this.cam);
    const b = new Uint8Array(4); r.readRenderTargetPixels(this._tiny, 0, 0, 1, 1, b);
    return performance.now() - t0;
  }

  _gbuf(w, h) {
    const k = w + 'x' + h;
    let rt = this.gbuf.get(k);
    if (!rt) {
      rt = new THREE.WebGLRenderTarget(w, h, { type: THREE.UnsignedIntType, format: THREE.RGBAIntegerFormat, internalFormat: 'RGBA32UI', depthBuffer: false, stencilBuffer: false, generateMipmaps: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
      this.gbuf.set(k, rt);
    }
    return rt;
  }

  _finalRT(w, h, srgb) {
    const rt = new THREE.WebGLRenderTarget(w, h, {
      type: THREE.UnsignedByteType, format: THREE.RGBAFormat, depthBuffer: false, stencilBuffer: false,
      generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter,
      wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, anisotropy: this.maxAniso,
      colorSpace: srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace,
    });
    const t = rt.texture;
    t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = this.maxAniso;
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    return rt;
  }

  /** Bake one entry. Returns { map, normalMap, orm, rts:[...] }. */
  bake(e, recipeMat) {
    const r = this.renderer;
    const [w, h] = e.res;
    const g = this._gbuf(w, h);
    this.quad.material = recipeMat;
    const ac = r.autoClear; r.autoClear = false;
    r.setRenderTarget(g); r.render(this.scene, this.cam);
    r.autoClear = ac;

    const fin = this.finalMat.uniforms, f = e.fin || {};
    fin.tA.value = g.texture;
    fin.uRes.value.set(w, h); fin.uTexel.value.set(e.scale[0] / w, e.scale[1] / h);
    fin.uNrm.value = f.nrm ?? 1; fin.uAOR.value = f.aoR ?? 0.004; fin.uAOS.value = f.aoS ?? 0.6;
    fin.uCavR.value = f.cavR ?? (f.aoR ?? 0.004) * 0.6; fin.uCavD.value = f.cavD ?? 0.15; fin.uCavL.value = f.cavL ?? 0.06;
    fin.uHR.value.set(...(f.hr || [-0.005, 0.005])); fin.uAuxA.value = e.auxAlpha ? 1 : 0;
    this.quad.material = this.finalMat;
    const out = {};
    const targets = [['map', true, 0], ['normalMap', false, 1], ['orm', false, 2]];
    if (e.alphaTex) targets.push(['alphaMap', false, 3]);
    if (e.aniso) targets.push(['anisoMap', false, 4]);
    for (const [key, srgb, mode] of targets) {
      const rt = this._finalRT(w, h, srgb);
      fin.uMode.value = mode;
      r.setRenderTarget(rt); r.render(this.scene, this.cam);
      rt.texture.name = e.name + ':' + key;
      out[key] = rt.texture;
      (out.rts ||= []).push(rt);
    }
    out.orm.userData.mlibHeight = !e.auxAlpha;
    return out;
  }

  /** Free scratch g-buffers (they are re-created on demand). The finalize program stays alive for lazy bakes. */
  dispose() {
    for (const rt of this.gbuf.values()) rt.dispose();
    this.gbuf.clear();
    if (this._tiny) { this._tiny.dispose(); this._tiny = null; }
  }
}
