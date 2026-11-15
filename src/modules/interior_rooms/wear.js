// Shader patches layered on top of the material library (chained onBeforeCompile, constant cache keys so every
// material sharing a patch shares one program):
//  * woodWear: grime packed into joints and around feet, hand-polished wax where hands rest (Ming furniture in use).
//    Reads the member attributes the Batch writes into the colour attribute (see kit.js memberAttr).
//  * gauzePatch: woven gauze opacity rises at grazing view angles (threads overlap), so the folds of a 纱帐
//    read as denser bands and a gathered bunch turns opaque, as real silk gauze does.
import * as THREE from 'three';

const NOISE = /* glsl */`
float irHash( vec3 p ) { p = fract( p * 0.3183099 + 0.1 ); p *= 17.0; return fract( p.x * p.y * p.z * ( p.x + p.y + p.z ) ); }
float irNoise( vec3 x ) {
  vec3 i = floor( x ), f = fract( x ); f = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( mix( irHash( i ), irHash( i + vec3( 1, 0, 0 ) ), f.x ), mix( irHash( i + vec3( 0, 1, 0 ) ), irHash( i + vec3( 1, 1, 0 ) ), f.x ), f.y ),
              mix( mix( irHash( i + vec3( 0, 0, 1 ) ), irHash( i + vec3( 1, 0, 1 ) ), f.x ), mix( irHash( i + vec3( 0, 1, 1 ) ), irHash( i + vec3( 1, 1, 1 ) ), f.x ), f.y ), f.z );
}
`;

const WEAR_COLOR = /* glsl */`
float irGrime = 0.0, irWear = 0.0, irEdge = 0.0, irPat = 0.0, irZone = 0.0, irWpY = 0.0, irDust = 0.0, irEndG = 0.0;
#ifdef USE_COLOR
{
  vec3 wp = transpose( mat3( viewMatrix ) ) * ( - vViewPosition - viewMatrix[ 3 ].xyz );
  irWpY = wp.y;
  // G carries the member length (/4 m, 1 mm steps) + a per-member hash in its sub-millimetre digits (kit.js)
  float L = floor( vColor.g * 1000.0 ) * 0.004;
  float mh = clamp( ( fract( vColor.g * 1000.0 ) - 0.1 ) * 1.25, 0.0, 1.0 ) - 0.5;   // -0.5..0.5 per member
  float e = min( vColor.r, 1.0 - vColor.r ) * L;                 // metres from the nearer end of the member (= its joint)
  float n1 = irNoise( wp * 41.0 ), n2 = irNoise( wp * 137.0 + 3.1 );
  float nz = n1 * 0.62 + n2 * 0.38;
  float joint = ( 1.0 - smoothstep( 0.0, 0.02 + 0.035 * nz, e ) ) * step( 0.07, L );
  float floorG = 1.0 - smoothstep( 0.0, 0.035 + 0.02 * nz, wp.y - IR_FLOOR_Y );
  irGrime = clamp( max( joint * 0.85, floorG * 0.9 ) * ( 0.45 + 0.75 * nz ), 0.0, 1.0 );
  irWear = vColor.b * smoothstep( 0.25, 0.75, irNoise( wp * 11.0 + 7.0 ) * 0.7 + 0.3 );
  #ifdef USE_MAP
  // albedo normalisation: the texture's own mean (top mip) is replaced by a target albedo; uIrAlb.w = figure contrast
  if ( uIrAlb.w != 0.0 ) {
    vec3 avg = max( textureLod( map, vMapUv, 16.0 ).rgb, vec3( 1e-4 ) );
    vec3 sdc = sampledDiffuseColor.rgb;
    vec2 irGx = dFdx( vMapUv ), irGy = dFdy( vMapUv );
    float knotK = 0.0, knotHalo = 0.0, pore = 0.0;
    // r5 (audit arch#3 / detail#18): 鬼脸 'ghost-face' eyes. A sparse lattice of knot sites in texture space (cells
    // 3 x 1 knot sizes, long along the grain U), a different draw per member (member hash) so no two boards share
    // them. Around an eye the grain lines part (the texture is re-read with V pulled toward the eye's centre line),
    // inside it dark concentric rings and a darker core, a faint golden halo outside.
    if ( uIrKnot.x > 0.0 ) {
      vec2 cs = vec2( 3.0, 1.0 ) * uIrKnot.y;
      vec2 cid = floor( vMapUv / cs );
      float hm = mh * 13.7;
      float h0 = irHash( vec3( cid, hm + 2.0 ) );
      if ( h0 < uIrKnot.x ) {
        float h1 = irHash( vec3( cid, hm + 5.0 ) ), h2 = irHash( vec3( cid, hm + 9.0 ) );
        vec2 kc = ( cid + vec2( 0.25 + 0.5 * h1, 0.32 + 0.36 * h2 ) ) * cs;
        vec2 ab = uIrKnot.y * vec2( 0.5 + 0.45 * h1, 0.2 + 0.1 * h2 );
        vec2 dk = ( vMapUv - kc ) / ab;
        float e2 = dot( dk, dk );
        if ( e2 < 9.0 ) {
          float e = sqrt( e2 );
          vec2 uvk = vec2( vMapUv.x, kc.y + ( vMapUv.y - kc.y ) * ( 1.0 - 0.8 * exp( - e2 * 0.55 ) ) );
          sdc = textureGrad( map, uvk, irGx, irGy ).rgb;
          float ang = atan( dk.y, dk.x );
          float rings = 0.5 + 0.5 * cos( e * 13.0 + 1.2 * sin( ang * 2.0 + h1 * 6.0 ) + h2 * 6.28 );
          float inner = 1.0 - smoothstep( 0.85, 1.6, e );
          float eye = 1.0 - smoothstep( 0.0, 0.55, e * ( 1.0 + 0.3 * sin( ang * 3.0 + h2 * 5.0 ) ) );
          knotK = uIrKnot.z * clamp( inner * ( 0.2 + 0.8 * rings * rings ) * 0.75 + eye * 0.55, 0.0, 1.0 );
          knotHalo = exp( - pow( ( e - 1.75 ) / 0.5, 2.0 ) );
        }
      }
    }
    // r5: open pores (fine dark flecks drawn out along the grain), faded out before they would alias
    if ( uIrKnot.w > 0.0 ) {
      float fw = max( length( irGx ), length( irGy ) );
      float pf = 1.0 - smoothstep( 0.0012, 0.003, fw );
      if ( pf > 0.0 ) {
        float pn = irNoise( vec3( vMapUv.x * 14.0, vMapUv.y * 330.0, mh * 7.0 ) ) * 0.7 + irNoise( vec3( vMapUv.x * 37.0, vMapUv.y * 700.0, 3.0 + mh ) ) * 0.3;
        pore = uIrKnot.w * pf * smoothstep( 0.6, 0.86, pn );
      }
    }
    diffuseColor.rgb = uIrAlb.rgb * max( mix( vec3( 1.0 ), sdc / avg, uIrAlb.w ), vec3( 0.0 ) );
    diffuseColor.rgb *= mix( vec3( 1.0 ), vec3( 0.42, 0.32, 0.26 ), knotK ) * ( 1.0 + 0.08 * knotHalo * uIrKnot.z * vec3( 1.0, 0.9, 0.6 ) );
    diffuseColor.rgb *= 1.0 - pore * vec3( 0.42, 0.48, 0.52 );
    if ( uIrAlb.w < 0.0 ) diffuseColor.rgb = uIrAlb.w < -1.5 ? sampledDiffuseColor.rgb : avg;   // debug (?irdbgavg)
  }
  #endif
  // r5: end grain (faces across the member's long axis, where the member coordinate R does not change on screen)
  // soaks up oil and dirt: darker, duller (straight members only; turned / swept parts carry no member axis)
  vec3 dpx = dFdx( wp ), dpy = dFdy( wp );   // derivatives in uniform control flow
  float rRate = ( abs( dFdx( vColor.r ) ) + abs( dFdy( vColor.r ) ) ) * L / max( length( dpx ) + length( dpy ), 1e-6 );
  if ( uIrKnot.x > 0.0 && L > 0.07 ) {
    irEndG = 1.0 - smoothstep( 0.03, 0.14, rRate );
    diffuseColor.rgb *= mix( vec3( 1.0 ), vec3( 0.66, 0.6, 0.56 ), irEndG );
  }
  // per-member tint (different boards of one piece never match exactly): +-uIrPat.y brightness, a little warmth
  float mh2 = fract( mh * 37.13 + 0.31 ) - 0.5;
  diffuseColor.rgb *= ( 1.0 + 2.0 * uIrPat.y * mh ) * ( 1.0 + uIrPat.y * mh2 * vec3( 0.6, 0.0, -0.9 ) );
  // arrises: curvature from the interpolated normal (rounded edges, turned beads) -> handled, lighter, polished
  #ifndef FLAT_SHADED
  float curv = length( fwidth( vNormal ) ) / max( length( fwidth( vViewPosition ) ), 1e-5 );
  irEdge = smoothstep( 70.0, 260.0, curv ) * uIrPat.z * ( 0.55 + 0.45 * n1 );
  #endif
  // writing / handling zone (world xz centre, radius): darker, polished patina where the forearms rest
  if ( uIrZone.w > 0.0 ) {
    vec2 dz = ( wp.xz - uIrZone.xy ) / vec2( uIrZone.z, uIrZone.z * 0.55 );
    irZone = uIrZone.w * ( 1.0 - smoothstep( 0.35, 1.0, length( dz ) ) ) * ( 0.75 + 0.25 * n1 ) * ( 1.0 - smoothstep( 0.012, 0.03, abs( wp.y - uIrPat.x ) ) );
    diffuseColor.rgb *= 1.0 - 0.16 * irZone;
  }
  // r3b: ring stains where a wet cup / washer stood (darker band, slightly darker inside, broken by the grain);
  // amount < 0 = a pale water bloom in the wax instead (dark woods)
  if ( uIrRing[ 0 ].z > 0.0 && abs( wp.y - uIrDust.w ) < 0.012 ) {
    for ( int i = 0; i < 4; i ++ ) {
      vec4 rg = uIrRing[ i ];
      if ( rg.z <= 0.0 ) continue;
      float d = length( wp.xz - rg.xy );
      float dr = d - rg.z * ( 1.0 + 0.06 * ( irNoise( vec3( wp.xz * 30.0, float( i ) ) ) - 0.5 ) );   // not a perfect circle
      float band = exp( - pow( dr / 0.0024, 2.0 ) ) * smoothstep( 0.3, 0.7, irNoise( vec3( wp.xz * 70.0, float( i ) * 3.1 ) ) * 0.7 + n1 * 0.3 );
      float inner = ( 1.0 - smoothstep( rg.z * 0.7, rg.z, d ) ) * 0.1 * irNoise( vec3( wp.xz * 120.0, 7.0 ) );
      float k = clamp( ( band + inner ) * abs( rg.w ), 0.0, 1.0 );
      diffuseColor.rgb = rg.w > 0.0 ? diffuseColor.rgb * ( 1.0 - 0.45 * k ) : mix( diffuseColor.rgb, vec3( 0.2, 0.19, 0.175 ), 0.35 * k );
    }
  }
  diffuseColor.rgb *= 1.0 + 0.09 * ( irNoise( wp * 2.7 + 1.3 ) - 0.5 ) + 0.05 * ( n1 - 0.5 );   // macro tone variation
  diffuseColor.rgb *= mix( vec3( 1.0 ), vec3( 0.40, 0.36, 0.33 ), irGrime );
  diffuseColor.rgb *= 1.0 + vec3( -0.03, -0.09, -0.17 ) * irWear * ( 1.0 + min( uIrKnot.x * 6.0, 0.8 ) );   // r3b: handled 包浆: deeper amber, glossier (not paler); r5 deeper on the figured woods
  // arrises: metals are rubbed bright on handled edges; on wood the waxed edges and arms darken into an amber 包浆 (r5)
  diffuseColor.rgb *= 1.0 + ( uIrKnot.x > 0.0 ? vec3( -0.05, -0.13, -0.22 ) : vec3( 0.16, 0.12, 0.06 ) ) * irEdge * ( 1.0 - irGrime );
  // metal tarnish: brown-black patina speckle and clouds, kept off the bright handled edges
  if ( uIrPat.w > 0.0 ) {
    // r5 (audit detail#18: the brass plates read speckled / camouflage): soft tarnish clouds at a few cm, plus sparse
    // fine pits, instead of a high-contrast blotch field
    float pn = irNoise( wp * 22.0 + 2.0 ) * 0.6 + irNoise( wp * 61.0 + 5.0 ) * 0.25 + n1 * 0.15;
    float pits = smoothstep( 0.9, 0.99, irNoise( wp * 420.0 + 9.0 ) ) * 0.3;
    irPat = uIrPat.w * max( smoothstep( 0.3, 0.9, pn ) * 0.85, pits ) * ( 1.0 - 0.8 * irEdge / max( uIrPat.z, 1e-3 ) );
    irPat = max( irPat, uIrPat.w * 0.8 * irGrime );
    // general tarnish film: old brass / bronze is dull and brown except where hands keep the edges bright
    diffuseColor.rgb *= 1.0 - 0.5 * uIrPat.w * ( 1.0 - min( 1.0, irEdge * 1.5 ) ) * ( 0.6 + 0.4 * n1 );
    diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.045, 0.036, 0.024 ) + 0.02 * n2, clamp( irPat, 0.0, 1.0 ) );
  }
  // r3b lived-in: the lower parts of a piece are darker and duller (floor dirt, kicks, never waxed), and dust lies
  // on up-facing surfaces nobody wipes: tops above ~1.2 m (upper shelf boards, rails, wardrobe and canopy tops) and low stretchers
  float hh = wp.y - IR_FLOOR_Y;
  float low = 1.0 - smoothstep( 0.03, 0.42, hh );
  diffuseColor.rgb *= 1.0 - uIrDust.z * low * ( 1.0 - irWear ) * ( 0.75 + 0.25 * n1 );
  if ( uIrDust.x + uIrDust.y > 0.0 ) {
    vec3 nW = normalize( ( vec4( vNormal, 0.0 ) * viewMatrix ).xyz );
    float up = smoothstep( 0.72, 0.96, nW.y );
    float zoneD = uIrDust.x * smoothstep( 0.98, 1.3, hh ) + uIrDust.y * ( 1.0 - smoothstep( 0.18, 0.34, hh ) ) * step( 0.025, hh );
    float patchy = smoothstep( 0.15, 0.85, irNoise( wp * 9.0 + 4.0 ) * 0.6 + irNoise( wp * 37.0 ) * 0.4 );
    irDust = clamp( up * zoneD * ( 0.6 + 0.4 * patchy ) * ( 1.0 - 0.5 * irWear ), 0.0, 1.0 );
    diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.25, 0.235, 0.215 ) * ( 0.85 + 0.3 * n2 ), irDust * 0.72 );
  }
}
#endif
`;
const WEAR_ROUGH = /* glsl */`
roughnessFactor = mix( roughnessFactor, max( roughnessFactor, 0.82 ), irGrime );
roughnessFactor *= ( 1.0 - 0.5 * irWear ) * ( 1.0 - 0.35 * irEdge ) * ( 1.0 - 0.3 * irZone );
roughnessFactor = mix( roughnessFactor, 0.7, clamp( irPat, 0.0, 1.0 ) );
roughnessFactor = mix( roughnessFactor, 0.93, irDust * 0.85 );
roughnessFactor = mix( roughnessFactor, max( roughnessFactor, 0.72 ), irEndG );
`;
// wax lit from inside by its own flame (subsurface glow): strongest at the melt pool, fading over a few cm
const WEAR_GLOW = /* glsl */`
if ( uIrGlow.z > 0.0 ) {
  float dy = max( uIrGlow.x - irWpY, 0.0 );
  // bright translucent collar under the melt pool, then light scattered down the column (wax is a weak diffuser)
  totalEmissiveRadiance += vec3( 1.0, 0.3, 0.1 ) * uIrGlow.z * ( exp( - dy / uIrGlow.y ) + 0.06 * exp( - dy / 0.08 ) ) * step( irWpY, uIrGlow.x + 0.006 );
}
`;
const WEAR_METAL = /* glsl */`
metalnessFactor *= 1.0 - 0.85 * clamp( irPat, 0.0, 1.0 );
`;
// specular anti-aliasing from the mip-shortened normal (Toksvig), as the material library does
const TOKSVIG = /* glsl */`
#if defined( USE_NORMALMAP_TANGENTSPACE )
{
  vec3 rn = vec3( mapN.xy / max( abs( normalScale ), vec2( 1e-4 ) ), mapN.z );
  float nl = length( rn );
  float v = max( ( 1.0 - nl ) / max( nl, 0.05 ) - 0.004, 0.0 );
  roughnessFactor = sqrt( clamp( roughnessFactor * roughnessFactor + 1.6 * v, 0.0, 1.0 ) );
}
#endif
`;
// ambient occlusion from the R channel of the library ORM texture (bound as roughnessMap: no extra sampler)
const ORM_AO = /* glsl */`
#ifdef USE_ROUGHNESSMAP
{
  float ao = texelRoughness.r;
  reflectedLight.indirectDiffuse *= ao;
  float nv = saturate( dot( geometryNormal, geometryViewDir ) );
  reflectedLight.indirectSpecular *= saturate( pow( nv + ao, exp2( - 16.0 * material.roughness - 1.0 ) ) - 1.0 + ao );
}
#endif
`;

/** Add joint grime + hand wear (+ albedo normalisation, per-member tint, arris polish, metal tarnish, a polished
 *  handling zone) to a physical material. Mutates and returns it. Per-material values live in uniforms (same
 *  program for every material): m.userData.irU.{uIrAlb, uIrPat, uIrZone} — see setWear(). */
export function woodWear(m, floorY = 0.45, own = false) {
  const prev = m.onBeforeCompile, prevKey = m.customProgramCacheKey;
  m.vertexColors = true;
  m.userData.irWood = true;
  const U = m.userData.irU = { uIrAlb: { value: new THREE.Vector4(0, 0, 0, 0) }, uIrPat: { value: new THREE.Vector4(0, 0, 0, 0) }, uIrZone: { value: new THREE.Vector4(0, 0, 0, 0) }, uIrGlow: { value: new THREE.Vector4(0, 0.02, 0, 0) }, uIrDust: { value: new THREE.Vector4(0, 0, 0, 0) }, uIrKnot: { value: new THREE.Vector4(0, 0, 0, 0) }, uIrRing: { value: [0, 1, 2, 3].map(() => new THREE.Vector4(0, 0, 0, 0)) } };
  m.onBeforeCompile = function (shader, r) {
    if (prev) prev.call(this, shader, r);
    Object.assign(shader.uniforms, U);
    let fs = shader.fragmentShader;
    fs = fs.replace('#include <common>', `#include <common>\n#define IR_FLOOR_Y ${floorY.toFixed(3)}\nuniform vec4 uIrAlb, uIrPat, uIrZone, uIrGlow, uIrDust, uIrKnot;
uniform vec4 uIrRing[ 4 ];\n${NOISE}`);
    fs = fs.replace('#include <color_fragment>', WEAR_COLOR);
    fs = fs.replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n' + WEAR_ROUGH);
    fs = fs.replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\n' + (own ? '#ifdef USE_ROUGHNESSMAP\nmetalnessFactor *= texelRoughness.b;\n#endif\n' : '') + WEAR_METAL);
    fs = fs.replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n' + WEAR_GLOW);
    // r5: handled 包浆 is a polished wax film: more coat, smoother, on worn / handled parts of the figured woods
    fs = fs.replace('#include <lights_physical_fragment>', '#include <lights_physical_fragment>\n#ifdef USE_CLEARCOAT\nmaterial.clearcoat *= 1.0 - irDust;\nif ( uIrKnot.x > 0.0 ) { float hw = clamp( irWear + 0.6 * irEdge, 0.0, 1.0 ) * ( 1.0 - irDust ); material.clearcoat = mix( material.clearcoat, 0.32, hw ); material.clearcoatRoughness = mix( material.clearcoatRoughness, 0.2, hw ); }\n#endif');
    if (own) {
      fs = fs.replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\n' + TOKSVIG);
      fs = fs.replace('#include <aomap_fragment>', ORM_AO + '#include <aomap_fragment>');
    }
    shader.fragmentShader = fs;
  };
  m.customProgramCacheKey = function () { return (prevKey ? prevKey.call(this) : '') + (own ? '|irPhys8' : '|irWear6'); };
  m.needsUpdate = true;
  return m;
}
/** Per-material wear settings. alb: [r,g,b] LINEAR target albedo (mean of the texture is mapped onto it) or null;
 *  fig: figure contrast (1 = texture as is); tint: per-member variation (0.06 = +-6 %); edge: arris polish;
 *  patina: metal tarnish amount; zone: [x, y, z, radius, amount] world-space polished handling zone (+-2 cm in y). */
export function setWear(m, o = {}) {
  const U = m.userData.irU; if (!U) return m;
  if (o.alb) U.uIrAlb.value.set(o.alb[0], o.alb[1], o.alb[2], o.fig ?? 1);
  U.uIrPat.value.set(o.zone ? o.zone[1] : U.uIrPat.value.x, o.tint ?? U.uIrPat.value.y, o.edge ?? U.uIrPat.value.z, o.patina ?? U.uIrPat.value.w);
  if (o.zone) U.uIrZone.value.set(o.zone[0], o.zone[2], o.zone[3], o.zone[4]);
  if (o.avgRoughness !== undefined) m.userData.avgRoughness = o.avgRoughness;
  if (o.dust) U.uIrDust.value.set(o.dust[0], o.dust[1] ?? 0, o.dust[2] ?? 0, U.uIrDust.value.w);
  if (o.knots) U.uIrKnot.value.set(o.knots[0], o.knots[1], o.knots[2], o.knots[3] ?? 0);   // r5: [density 0..1 per cell, size (tex units), darkness, pores]
  if (o.rings) { U.uIrDust.value.w = o.rings.y; o.rings.list.slice(0, 4).forEach((r, i) => U.uIrRing.value[i].set(r[0], r[1], r[2], r[3])); }   // world x, z, radius, amount   // r3b: [high tops, low stretchers, lower-part darkening]
  return m;
}
/** sRGB hex -> linear [r,g,b] */
export const lin = (hex) => { const c = new THREE.Color(hex); return [c.r, c.g, c.b]; };

const GAUZE = /* glsl */`
{
  // optical depth of the weave grows with 1/cos(view angle): thread layers overlap at grazing angles
  float c = clamp( abs( dot( normalize( normal ), normalize( vViewPosition ) ) ), 0.06, 1.0 );
  float a = clamp( diffuseColor.a, 0.0, 0.995 );
  diffuseColor.a = 1.0 - pow( 1.0 - a, 1.0 / mix( c, 1.0, 0.42 ) );   // softened (r3): folds read as gentle density bands, not stripes
}
`;
/** View-angle dependent gauze opacity for an alphaToCoverage material. */
export function gauzePatch(m) {
  m.onBeforeCompile = function (shader) {
    shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\n' + GAUZE);
  };
  m.customProgramCacheKey = () => 'irGauze2';
  return m;
}

/** Tiny solid-colour texture (placeholder map / flat normal) so many materials share one program. */
export function solidTex(r, g, b, srgb = true) {
  const t = new THREE.DataTexture(new Uint8Array([r, g, b, 255, r, g, b, 255, r, g, b, 255, r, g, b, 255]), 2, 2);
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.needsUpdate = true;
  return t;
}
