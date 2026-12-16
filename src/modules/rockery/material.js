// 叠石 — rock surface shading, layered on top of the material library's stone entries.
// Chains the library's own onBeforeCompile (triplanar maps, wetness, puddles) and adds:
//   * own albedo for lake rock: pale grey limestone (~0.45 linear), the library texture only supplies fine grain
//     (its cup pits read as golf-ball dimples on sculpted forms, so its normal map is blended toward the geometry)
//   * baked cavity AO (aRock.x): darker, browner hollows; convexity (aRock.y): worn pale crests
//   * baked water-stain potential (aRock.w) x vertical streak noise: dark streaks running down below hollows and lips
//   * kind per vertex (aRock.z = kind + tint): 0 太湖石, 2 石笋, 4 黄石, 6 pebble — ONE shader program for every rock
//   * restrained moss (up-facing hollows), pale crustose lichen, algae / wet band at the pond water line,
//     dark slimy skin below it; procedural micro-relief bump that fades with distance (no shimmer)
import * as THREE from 'three';
import { CONTACT } from '../contact/field.js';
import { JUNCTION_ON, JUNCTION_GLSL, JUNCTION_UNIFORMS } from '../contact/junction.js';

// r7 s3 contact (M5): designed ROCK / GROUND transition, compiled in ONLY when the page URL carries ?ctrock (any value; 0 = built
// but off). Default pages: the shader text is byte-identical to r7 (every CT_* splice below is ''). In-page strength:
// window.__contact.set({ rock: k }) -> CT_ROCK.uCtRk.x. Physics, bottom up: the stone is bedded in humus (soil skin, heaped
// higher on faces that look UPHILL, climbing into concave pockets), a capillary damp band above it (darker, a little glossier,
// never a milky film), a mud-splash zone, moss on the shaded lower part and on soil-catching ledges; every edge broken by 2-30 cm
// noise (no line). Wet fines between the crumbs are glossier than the crumb tops (per-component roughness).
const CT_PARAMS = typeof location !== 'undefined' ? new URLSearchParams(location.search) : new URLSearchParams('');
// 11-05 CLIENT DECISION ('都按建议来'): DEFAULT ON; '=0' restores the old default (all off: ?ctfield=0&ctrock=0&ctrubble=0&ctapron=0&ctpavgy=0&ctpocket=0)
const _earlyQ = (() => {
  try {
    const raw = (CT_PARAMS.get('q') || localStorage.getItem('tingyu.quality.v4') || localStorage.getItem('tingyu.quality.v3') || '').toLowerCase();
    return raw === 'med' ? 'medium' : raw === 'ultra' ? 'xhigh' : (raw || 'medium');
  } catch { return 'medium'; }
})();
export const CT_ON = CT_PARAMS.has('ctrock') ? CT_PARAMS.get('ctrock') !== '0' : (_earlyQ === 'high' || _earlyQ === 'xhigh');
// single-file r1 (load time, 11-13): the 4-octave fbm loops run to a UNIFORM bound (uRkOct = 4), so the D3D compiler (FXC,
// behind ANGLE) keeps ONE loop body per call site instead of unrolling 4 copies of the noise at each of the ~45 rkFbm /
// rkFbmD sites. Same maths, same octaves: the picture is unchanged. The rock program's cold link went 55 s -> ~30 s (fxc
// alone; every load paid it, the GPU program cache does not keep it). ?rkfbmloop=0 restores the constant (unrolled) loop.
const RK_OCT_U = (() => { try { return new URLSearchParams(location.search).get('rkfbmloop') !== '0'; } catch (e) { return true; } })();
const RK_OCT = RK_OCT_U ? 'uRkOct' : '4';
const RK_OCT_DECL = RK_OCT_U ? 'uniform int uRkOct;     // fbm octaves (4): uniform loop bound, see RK_OCT\n' : '';
const ctDef = (k) => CT_PARAMS.get(k) !== '0';   // default-on switch
// contact PIECES (rubble chips / grit / clods ?ctrubble, trench pebbles ?ctapron) carry their colour in their own per-instance
// attribute aCtCol (x rkMul, exactly where instanceColor acted): three's instanceColor never reaches the fragment stage of the
// photomode vertex capture (no USE_COLOR there), so in the path tracer they came out at the white base colour (c2 c_pavW)
export const CT_PC = CT_ON || ctDef('ctrubble') || ctDef('ctapron') || ctDef('ctpocket');   // + p1 pocket debris
const CT_PC_VS_DECL = CT_PC ? 'attribute vec3 aCtCol;\nvarying vec3 vCtCol;\n' : '';
const CT_PC_VS = CT_PC ? '  vCtCol = aCtCol;\n' : '';
const CT_PC_FS_DECL = CT_PC ? 'varying vec3 vCtCol;\n' : '';
const CT_PC_FS = CT_PC ? '  if ( vCtCol.r + vCtCol.g + vCtCol.b > 0.001 ) rkMul *= vCtCol;   // contact piece colour (absent = 0 / 1: none)\n' : '';
// GROUND step 3 (r7 s3, ?ctjunction, DEFAULT OFF): the RVT-style junction - near the ground the stone takes on the GROUND's material
// (albedo, roughness, normal) with the shared weight ctJunction() of contact/junction.js (parity's PT includes the same text). STUB
// ground for now: the ground's own albedo 8 cm out (vRkGc) + the ground normal from the vertex height taps; matint's mtGroundAt
// replaces it (+2 fragment samplers: one layer array + one W/T capture; the guard in rockery.js keeps every program <= 16).
// Compiled only with the per-material define CT_JN (the guard drops it per material); every string is '' on other pages.
export const JN = CT_ON && JUNCTION_ON;
// aRkSz (per instance, rockery.js: the stone's bounding radius m; 0 = unknown -> 1 m): the band scales with the stone, 8-25 cm
const JN_VS_DECL = JN ? 'varying vec3 vJnGN;\nattribute float aRkSz;\nvarying float vJnSz;\n' : '';
const JN_FS_DECL = JN ? '#ifdef CT_JN\n' + JUNCTION_GLSL + 'varying vec3 vJnGN;\nvarying float vJnSz;\nfloat jnA = 0.0, jnR = 0.9, jnD = 0.0, jnW = 0.0;\nvec3 jnGN = vec3( 0.0, 1.0, 0.0 );\n#endif\n' : '';
// ?ctjndbg=1 (review only): the junction alpha red, its damp line yellow, the crevice blue, over a dimmed stone
const JN_DBG = JN && CT_PARAMS.get('ctjndbg') === '1';
// level 2 (?ctjunction=2 only, while matint's capture is being verified): matint's mtGroundAt (ctx.registry.mtGroundAt) replaces the
// stub - +3 fragment samplers (tGA, tGB, tGWT); enabled per material by the guard only when it fits (rockery.js)
export const JN_L2 = JN;   // 11-10: matint confirmed mtGroundAt on the GPU (normal incl.): level 2 is THE junction; the guard falls back to the stub per material
const JN_FS = JN ? `
#ifdef CT_JN
  // the WET-UP band at the pond line (junction.js ctWetUp, shared with parity's PT): soaked stone 3-10 cm above the water
  jnW = ctWetUp( vRkW, vRkN.y, uRkWaterY ) * ( rkKind < 9.5 ? 1.0 : 0.0 ) * ( 1.0 - rkSub );
  rkCol *= 1.0 - 0.45 * jnW;
  {
    // jnH: the height over the GROUND this junction blends toward. ROCK JOINS (CT_JOIN): an up-facing crevice holds a soil fill
    // (contact/joins.js wedge), the ground raised in the gap - its height (vRkJ.z) enters here, so the stone meets the fill exactly
    // as it meets the soil at its foot (same ctJunction, same ground material)
    float jnH = rkHg;
#ifdef CT_JOIN
    if ( vRkJ.z > 0.002 ) jnH = min( jnH, ( 1.0 - vRkJ.z ) * 0.25 );
#endif
    float jnK = clamp( uCtRk.x * uCtMat, 0.0, 1.0 ) * ( 1.0 - rkSub ) * smoothstep( uRkWaterY + 0.04, uRkWaterY + 0.2, vRkW.y - jnH );
    // only where real, VISIBLE ground lies just outside this face (vRkGc.a: the ground albedo 8 cm out is valid). A worm-hole rim or
    // a top face over a buried bank has the terrain height close by but no ground in front of it (G6: orange soil on a hole rim)
    jnK *= smoothstep( 0.15, 0.7, vRkGc.a );
    // the band scales with the stone (8-25 cm): the height enters ctJunction divided by the size factor (band and hardness scale)
    float jnSzK = vJnSz > 0.01 ? clamp( ( 0.06 + 0.13 * vJnSz ) / 0.16, 0.5, 1.56 ) : 1.0;
    jnK *= ( rkKind < 5.5 || ( rkKind > 7.5 && rkKind < 9.5 ) ) ? 1.0 : 0.0;   // natural stone + dressed granite; never loose pieces / soil
    if ( jnK > 0.001 ) {
      int jnCls = rkKind < 3.0 ? 0 : ( rkKind < 5.5 ? 1 : 2 );                 // 太湖石 / 石笋, 黄石, dressed granite
      float jnCav = clamp( ( 0.47 - rkCv ) * 4.0, 0.0, 1.0 ) * smoothstep( 0.05, 0.3, rkAO );   // hollows hold soil higher
      jnGN = vJnGN;
#ifdef CT_JN_GA
      // matint's ground at this xz (only inside a generous band: up to 20 array lookups)
      vec3 jnGa; vec3 jnGn; float jnGr, jnGh, jnGo;
      if ( jnH < 0.4 ) {
        float jnNl = length( vRkN.xz );
        vec3 jnUw = vRkW + ( jnNl > 0.2 ? vec3( vRkN.x / jnNl, 0.0, vRkN.z / jnNl ) * max( jnH, 0.0 ) * ( 1.0 - smoothstep( 0.55, 0.9, vRkN.y ) ) : vec3( 0.0 ) );
        vec3 jnNf = normalize( mix( vRkN, vJnGN, 1.0 - smoothstep( 0.0, 0.06, jnH ) ) );
        mtGroundAt( jnUw, jnNf, jnGa, jnGn, jnGr, jnGh, jnGo );
        jnA = ctJunction( ( jnH - jnGh ) / jnSzK, vRkN.y, vRkW, jnCls, jnCav ) * jnK;     // the ground layer's own height moves the edge
        jnD = clamp( ctJunction( ( jnH - jnGh ) / jnSzK * 0.8, vRkN.y, vRkW, jnCls, jnCav ) * jnK - jnA, 0.0, 1.0 );
        rkCol = mix( rkCol, jnGa * mix( 1.0, jnGo, 0.6 ), jnA );
        jnR = jnGr; jnGN = jnGn;
      }
#else
      jnA = ctJunction( jnH / jnSzK, vRkN.y, vRkW, jnCls, jnCav ) * jnK;
      jnD = clamp( ctJunction( jnH / jnSzK * 0.8, vRkN.y, vRkW, jnCls, jnCav ) * jnK - jnA, 0.0, 1.0 );
      // STUB ground material: the ground's albedo 8 cm out, lumpy like its humus; matte crumbs
      float jnB2 = rkN( vRkW * 16.0 + 2.3 ), jnB3 = mix( 0.5, rkN( vRkW * 52.0 + 9.7 ), rkLodA );
      vec3 jnG = vRkGc.a > 0.5 ? vRkGc.rgb : uCtSoil.rgb;
      rkCol = mix( rkCol, jnG * mix( 0.86, 1.08, jnB2 ) * mix( 0.9, 1.07, jnB3 ), jnA );
      jnR = mix( 0.82, 0.95, jnB3 );
#endif
      rkPorK *= 1.0 - 0.9 * jnA; rkSoilMoss = max( rkSoilMoss, jnA );
      rkCol *= 1.0 - 0.3 * jnD;   // the damp line just above the soil (wicked-up moisture, splash)
    }
  }
#endif
` : '';
// ROCK-TO-ROCK JOINS (r7 s3, ?ctjoin; design shots/r7/s3/ground/step3/rockjoin_design.md): per vertex vRkJ = x seam (1 at the
// neighbouring stone, 0 at 20 cm), y open (.5 + .5 x the crevice bisector . up), z fill (1 = at / under the crevice's soil fill, 0 at
// 25 cm above it or none), w neighbour above (1) / below (.5) / none (0). Compounds: attribute aJoin (shapes.js exact seam + the
// fill); instanced library stones: the data texture uRkJoin read in the VERTEX stage at (1 + base) + gl_VertexID (+0 fragment
// samplers). 0 everywhere = no seam, so meshes without the data (and the default attribute value) are untouched. Compiled with the
// junction only (one mechanism): a. contact occlusion (rkMAO), b. damp, wider on the lower stone, c. vertical / under-cut seams take
// the crevice material through ctJunction( rock-rock distance ) class 5 (the fill is the junction's jnH above).
export const CJ = JN && CT_PARAMS.has('ctjoin') && CT_PARAMS.get('ctjoin') !== '0';
const cjTex0 = new THREE.DataTexture(new Uint8Array(4), 1, 1); cjTex0.needsUpdate = true;
/** the shared data texture uniform (rockery.js swaps in the baked one: a uniform change, no recompile) */
export const CJ_UNIFORMS = { uRkJoin: { value: cjTex0 } };
const CJ_VS_DECL = CJ ? '#ifdef CT_JOIN\nattribute vec4 aJoin;\nattribute float aJoinBase;\nuniform highp sampler2D uRkJoin;\nvarying vec4 vRkJ;\n#endif\n' : '';
const CJ_VS = CJ ? `
#ifdef CT_JOIN
  vRkJ = aJoin;
  #ifdef USE_INSTANCING
  if ( aJoinBase > 0.5 ) { int cjI = int( aJoinBase + 0.5 ) - 1 + gl_VertexID; vRkJ = texelFetch( uRkJoin, ivec2( cjI & 2047, cjI >> 11 ), 0 ); }
  #endif
#endif
` : '';
const CJ_FS_DECL = CJ ? '#ifdef CT_JOIN\nvarying vec4 vRkJ;\nfloat cjA = 0.0, cjR = 0.0, cjU = 0.0;\n#endif\n' : '';
const CJ_FS = CJ ? `
#if defined( CT_JN ) && defined( CT_JOIN )
  if ( vRkJ.x > 0.002 && rkKind < 5.5 ) {
    float cjK = clamp( uCtRk.x * uCtMat, 0.0, 1.0 ) * ( 1.0 - rkSub );
    float cjS = vRkJ.x, cjGap = ( 1.0 - cjS ) * 0.2, cjAb = step( 0.75, vRkJ.w );
    float cjCav = clamp( ( 0.47 - rkCv ) * 4.0, 0.0, 1.0 );
    float cjOcc = pow( cjS, 12.0 );                                              // a. the last 1-3 cm of a joint (G7: was ~10 cm wide)
    rkMAO *= 1.0 - 0.5 * cjK * cjOcc;
    float cjDamp = cjK * smoothstep( 0.75, 1.0, cjS ) * mix( 0.55, 1.0, cjAb );  // b. the lower stone stays wet longer (last 5 cm)
    rkCol *= 1.0 - 0.18 * cjDamp - 0.12 * cjK * cjOcc;
    cjR = cjDamp;
    // c. where nothing holds soil: the crevice material (dark grit, the stone's own tone, moss) with the gap as the height
    float cjFill = smoothstep( 0.0, 0.3, vRkJ.z );
    cjA = ctJunction( cjGap, 0.0, vRkW, 5, cjCav ) * cjK * ( 1.0 - cjFill ) * ( 1.0 - jnA );
    cjA *= 1.0 - smoothstep( 0.5, 0.85, vRkN.y );   // G7: a crevice is a VERTICAL seam; an up-facing face over a buried neighbour is open sky
    vec3 cjG = vRkGc.a > 0.5 ? vRkGc.rgb : uCtSoil.rgb;
    rkCol = mix( rkCol, mix( rkCol * 0.55, cjG * 0.7, 0.3 ), cjA );
    rkSoilMoss = max( rkSoilMoss, cjA * 0.6 );
    // d. the UP-FACING lip of a seam holds soil and moss (planner G7): within ~4 cm of the joint, broken by noise
    float cjMn = rkN( vRkW * 22.0 + 1.7 );
    cjU = smoothstep( 0.45, 0.8, vRkN.y ) * smoothstep( 0.8, 1.0, cjS ) * smoothstep( 0.25, 0.55, rkN( vRkW * 9.0 - 3.1 ) ) * cjK * ( 1.0 - jnA );
    rkCol = mix( rkCol, mix( cjG * 0.85, vec3( 0.11, 0.15, 0.055 ), smoothstep( 0.4, 0.7, cjMn ) ), cjU * 0.85 );
    rkSoilMoss = max( rkSoilMoss, cjU );
    rkCol = max( rkCol, vec3( 0.03 ) );   // never paint-black: a seam is shadowed by the light, not by its albedo
  }
#endif
` : '';
const CJ_FS_ROUGH = CJ ? '#ifdef CT_JOIN\n  roughnessFactor = mix( roughnessFactor, max( roughnessFactor * 0.75, 0.45 ), cjR );\n  roughnessFactor = mix( roughnessFactor, 0.6, cjA );\n  roughnessFactor = mix( roughnessFactor, 0.88, cjU );\n#endif\n' : '';
const JN_FS_ROUGH = JN ? '#ifdef CT_JN\n  roughnessFactor = mix( roughnessFactor, jnR, jnA );\n  roughnessFactor = mix( roughnessFactor, max( roughnessFactor * 0.75, 0.45 ), jnD );\n  roughnessFactor = mix( roughnessFactor, max( 0.35, roughnessFactor * 0.5 ), jnW );\n#endif\n' : '';
const JN_FS_DBG = JN_DBG ? '\n#ifdef CT_JN\n  diffuseColor.rgb = mix( diffuseColor.rgb * 0.25, vec3( 1.0, 0.12, 0.05 ), jnA ) + vec3( 0.6, 0.5, 0.0 ) * jnD + vec3( 0.0, 0.55, 0.55 ) * jnW' + (CJ ? ' + vec3( 0.0, 0.2, 1.0 ) * cjA + vec3( 0.1, 0.7, 0.1 ) * cjU' : '') + ';\n#endif' : '';
const JN_FS_N = JN ? '#ifdef CT_JN\n    normal = normalize( mix( normal, normalize( ( viewMatrix * vec4( jnGN, 0.0 ) ).xyz ), jnA ) );   // the ground normal\n#endif\n' : '';
const ctQ = (k, def) => { const a = (CT_PARAMS.get(k) || '').split(',').filter((t) => t !== '').map(Number); return def.map((d, i) => (Number.isFinite(a[i]) ? a[i] : d)); };
/** shared uniform objects of the contact block (one set for every rock material) */
export const CT_ROCK = {
  // x strength (0 = off), y soil-heap scale, z moss scale, w damp-band scale
  uCtRk: { value: new THREE.Vector4(...ctQ('ctrock', [CT_ON && CT_PARAMS.get('ctrock') !== '0' ? 1 : 0, 1, 1, 1])) },
  // humus colour (linear) of the soil skin: x0.75-1.25 lumps / crumbs on top; w = splash strength
  uCtSoil: { value: new THREE.Vector4(...ctQ('ctsoil', [0.048, 0.037, 0.027, 1])) },
};
const CT_VS_DECL = CT_ON ? `
varying float vRkSide;         // r7 s3 contact: +1 face looks uphill (soil piles against it), -1 downhill (washed), 0 flat
varying vec4 vRkGc;            // the ground's own albedo just outside this face (contact field albedo map, a = valid)
uniform sampler2D uCtAlb;
uniform vec4 uCtB;
uniform float uCtOn;
` : '';
const CT_VS = CT_ON ? `
  {
    // ground gradient over an 18 cm baseline (the terrain grid is 16 cm): uphill direction and steepness at this vertex
    vec2 ctUv = ( vRkW.xz - uRkGB.xy ) * uRkGB.zw, ctE = 0.18 * uRkGB.zw;
    float ctGx = texture2D( uRkGround, ctUv + vec2( ctE.x, 0.0 ) ).r - texture2D( uRkGround, ctUv - vec2( ctE.x, 0.0 ) ).r;
    float ctGz = texture2D( uRkGround, ctUv + vec2( 0.0, ctE.y ) ).r - texture2D( uRkGround, ctUv - vec2( 0.0, ctE.y ) ).r;
    vec2 ctG = vec2( ctGx, ctGz ) / 0.36;
    float ctSl = length( ctG ), ctNl = length( vRkN.xz );
    vRkSide = ( ctSl > 1e-3 && ctNl > 0.05 ) ? dot( vRkN.xz / ctNl, ctG / ctSl ) * smoothstep( 0.03, 0.3, ctSl ) * smoothstep( 0.05, 0.5, ctNl ) : 0.0;${JN ? '\n    vJnSz = aRkSz;\n    vJnGN = normalize( vec3( - ctG.x, 1.0, - ctG.y ) );   // GROUND step 3: the ground normal here' : ''}
    // ground colour 8 cm out from the face (inside the footprint the map has no terrain: a = 0 there)
    vRkGc = texture2D( uCtAlb, ( vRkW.xz + ( ctNl > 0.05 ? vRkN.xz / ctNl : vec2( 0.0 ) ) * 0.08 - uCtB.xy ) * uCtB.zw );
    vRkGc.a *= uCtOn;
  }
` : '';
const CT_FS_DECL = CT_ON ? `
varying float vRkSide;
varying vec4 vRkGc;
uniform vec4 uCtRk;     // x strength, y heap scale, z moss scale, w damp scale
uniform vec4 uCtSoil;   // humus albedo (linear), w splash strength
uniform float uCtMat;   // per material: 1 natural rock, 0 = no ground contact (冠云 on its plinth)
float ctSoilV = 0.0, ctDampV = 0.0, ctMossV = 0.0, ctCrumb = 0.5;
` : '';
// the old near-black soil film / splash give way to the designed foot
const CT_FS_SOILZ = CT_ON ? `
  { float ctK0 = clamp( uCtRk.x * uCtMat, 0.0, 1.0 ) * step( rkKind, 5.5 ); rkSoilZ *= 1.0 - ctK0; rkSplash *= 1.0 - 0.6 * ctK0; }
` : '';
const CT_FS_FOOT = CT_ON ? `
  {
    float ctK = clamp( uCtRk.x * uCtMat, 0.0, 1.0 ) * step( rkKind, 5.5 ) * ( 1.0 - rkSub );
    // shore stones: the water module owns the waterline band; the soil foot fades out within 15 cm of the water
    ctK *= smoothstep( uRkWaterY + 0.04, uRkWaterY + 0.2, vRkW.y - rkHg );
    if ( ctK > 0.001 ) {
      float ctL0 = dot( rkCol, vec3( 0.2126, 0.7152, 0.0722 ) );   // the stone's own value before any contact layer
      float ctUpS = max( vRkSide, 0.0 ), ctDnS = max( - vRkSide, 0.0 );
      float ctW1 = rkFbm( vRkW * vec3( 3.1, 1.2, 3.1 ) + 7.1 );                  // ~30 cm undulation of the soil line
      float ctW2 = rkN( vRkW * 16.0 + 2.3 );                                      // ~6 cm lumps
      float ctW3 = mix( 0.5, rkN( vRkW * 52.0 + 9.7 ) * 0.7 + rkN( vRkW * 130.0 + 1.1 ) * 0.3, rkLodA );   // 1-2 cm crumbs
      // concave pockets / lower holes collect fine soil (baked AO low + concave), never deep caves
      float ctPock = clamp( ( 0.47 - rkCv ) * 5.0, 0.0, 1.0 ) * smoothstep( 0.05, 0.3, rkAO ) * smoothstep( -0.5, 0.2, rkUp );
      // 1) soil skin: bedded in humus up to hS (heaped on the uphill faces, climbing into pockets)
      float hS = ( 0.004 + 0.05 * ctW1 * ctW1 + 0.02 * ( ctW2 - 0.3 ) + ( 0.04 * ctUpS + 0.045 * ctPock ) * uCtRk.y ) * ( 1.0 - 0.6 * ctDnS );
      ctSoilV = 1.0 - smoothstep( hS - 0.006, hS + 0.01 + 0.012 * ctW3, rkHg + 0.012 * ( ctW3 - 0.5 ) );
      // loose crumbs / grains stuck above the soil line (thinning out over 6-10 cm), never a clean edge
      ctSoilV = max( ctSoilV, smoothstep( 0.7, 0.84, ctW3 ) * ( 1.0 - smoothstep( hS, hS + 0.06 + 0.04 * ctW2, rkHg ) ) * 0.85 );
      // soil washed into crevices above the skin: thinner, patchy, only up to ~35 cm
      ctSoilV = max( ctSoilV, ctPock * smoothstep( 0.6, 0.82, ctW2 * 0.6 + ctW1 * 0.4 ) * ( 1.0 - smoothstep( 0.08, 0.24, rkHg ) ) * 0.6 );
      // 2) capillary damp band above the soil (4-13 cm), darker, glossier; deeper on north / uphill faces
      float hD = hS + ( 0.03 + 0.04 * rkM2 + 0.02 * rkNorth + 0.02 * ctUpS ) * uCtRk.w;
      ctDampV = ( 1.0 - smoothstep( hD * 0.55, hD + 0.015, rkHg + 0.01 * ( ctW2 - 0.5 ) ) ) * ( 1.0 - ctSoilV );
      // 3) mud splash: rain throws soil 15-35 cm up the stone, speckled, less where the heap covers it
      float hSp = 0.1 + 0.12 * rkM1;
      float ctSpl = ( 1.0 - smoothstep( hSp * 0.35, hSp, rkHg ) ) * smoothstep( 0.42, 0.78, rkN( vRkW * 38.0 + 4.0 ) * 0.55 + ctW2 * 0.45 ) * ( 1.0 - ctSoilV ) * uCtSoil.w;
      // 4) moss: the shaded lower part (north / low sky) and soil-catching ledges, in cushions (never a decal ring)
      float ctShade = max( rkNorth, 1.0 - smoothstep( 0.3, 0.75, rkAO ) );
      float ctMl = ( 1.0 - smoothstep( 0.04, 0.14 + 0.14 * rkMb, rkHg - hS ) ) * mix( 0.25, 1.0, ctShade ) * smoothstep( -0.65, -0.1, rkUp );
      float ctLedge = smoothstep( 0.6, 0.9, rkUp ) * smoothstep( 0.5, 0.38, rkCv ) * smoothstep( 0.2, 0.5, rkAO ) * ( 1.0 - smoothstep( 0.25, 0.7, rkHg ) );
      float ctMc = rkMb * 0.45 + rkMf * 0.3 + rkMmid * 0.25 + 0.12 * rkNorth;
      ctMossV = clamp( max( ctMl * smoothstep( 0.5, 0.72, ctMc ), ctLedge * smoothstep( 0.48, 0.7, ctMc ) ) * uCtRk.z, 0.0, 1.0 ) * ( 1.0 - 0.85 * ctSoilV ) * rkClean;
      ctSoilV *= ctK; ctDampV *= ctK; ctSpl *= ctK; ctMossV *= ctK;
      ctCrumb = ctW3;
      // apply: damp darkening (porous limestone ~x0.6), splash (brown, speckled), moss cushions, then the humus skin on top
      // the skin is the GROUND's own colour (albedo map 8 cm out), a little darker (damp, finer); humus where unknown
      vec3 ctGc = vRkGc.a > 0.5 ? mix( uCtSoil.rgb, vRkGc.rgb * 0.82, 0.85 ) : uCtSoil.rgb;
      // damp fines are darker than the stone they cling to: a pale grit ground must not paint a pale skin (c2: low stones whitened)
      ctGc *= min( 1.0, 0.82 * ctL0 / max( dot( ctGc, vec3( 0.2126, 0.7152, 0.0722 ) ), 1e-3 ) );
      rkCol = mix( rkCol, rkCol * vec3( 0.6, 0.6, 0.57 ), ctDampV * 0.85 );
      rkCol = mix( rkCol, mix( rkCol, ctGc, 0.6 ), ctSpl * 0.3 );
      rkCol = mix( rkCol, rkMossCol * mix( 0.7, 1.0, 1.0 - ctShade * 0.6 ), smoothstep( 0.0, 0.4, ctMossV ) );
      vec3 ctHum = ctGc * mix( 0.62, 1.12, ctW2 ) * mix( 0.8, 1.12, ctW3 );   // lumpy, never one flat tone (c2: smooth khaki lip)
      ctHum = mix( ctHum, ctHum * vec3( 1.3, 1.25, 1.12 ), smoothstep( 0.74, 0.9, ctW3 ) * 0.35 );   // sparse mineral grit specks
      rkCol = mix( rkCol, ctHum, smoothstep( 0.0, 0.65, ctSoilV ) );
      // soil and moss do not take the limestone's soak darkening / water film (they are matte aggregates, see FS_B / FS_C)
      rkPorK *= 1.0 - 0.85 * max( ctSoilV, ctMossV );
      rkSoilMoss = max( rkSoilMoss, max( ctSoilV, ctMossV ) );
    }
    // contact soil (pavilion berm / trench bed, rubble clods: kind 10 with aRock.y < .3): continue the ground's own colour
    if ( rkKind > 9.0 && vRock.y < 0.3 && uCtRk.x > 0.0 ) {
      float ctB2 = rkN( vRkW * 16.0 + 2.3 ), ctB3 = mix( 0.5, rkN( vRkW * 52.0 + 9.7 ), rkLodA );
      vec3 ctGs = vRkGc.a > 0.5 ? vRkGc.rgb * mix( 0.84, 1.06, ctB2 ) * mix( 0.88, 1.08, ctB3 ) : rkCol;
      rkCol = mix( rkCol, mix( ctGs, rkCol, 0.12 ), clamp( uCtRk.x, 0.0, 1.0 ) * ( 1.0 - 0.8 * rkSoilMoss ) );
      // the ground albedo already carries the ground's own wetness: no second (limestone) soak on this soil
      rkPorK = mix( rkPorK, 0.0, clamp( uCtRk.x, 0.0, 1.0 ) * step( 0.5, vRkGc.a ) );
    }
  }
` : '';
// roughness: soil = crumb tops matte (.92), wet fines between them ~.66; damp band a little glossier (never < .45: no milky film)
const CT_FS_ROUGH = CT_ON ? `
  roughnessFactor = mix( roughnessFactor, max( roughnessFactor - 0.16, 0.48 ), ctDampV );
  roughnessFactor = mix( roughnessFactor, mix( 0.66, 0.93, smoothstep( 0.35, 0.7, ctCrumb ) ), ctSoilV );
  roughnessFactor = mix( roughnessFactor, 0.9, ctMossV * ( 1.0 - ctSoilV ) );
` : '';
const CT_FS_WETR = CT_ON ? `
    roughnessFactor = mix( roughnessFactor, max( roughnessFactor, 0.62 ), max( ctSoilV, ctMossV ) );   // r7 s3 contact: no film on soil / moss
    normal = normalize( mix( normal, normalize( ( viewMatrix * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz ), ctSoilV * 0.55 ) );   // the skin lies like ground
    // contact pebbles / chips / grit (kind 6, tint >= .7): a damp grit coating, matte - small up-facing wet domes mirrored the
    // bright overcast as near-white beads (the client's white sheen)
    roughnessFactor = mix( roughnessFactor, max( roughnessFactor, 0.62 ), step( 5.5, rkKind ) * step( rkKind, 6.95 ) * step( 0.7, rkTint ) * step( 0.001, uCtRk.x ) );
` : '';

const VS_DECL = /* glsl */`
attribute vec4 aRock;
uniform sampler2D uRkGround;   // terrain height (r, metres): sampled HERE, not in the fragment shader (the full scene's
uniform vec4 uRkGB;            // lamp shadow maps already use all 16 fragment texture units)
varying float vRkHg;
varying float vRkTr;           // r3b: foot / hand traffic (paths) from the ground texture's G channel
varying vec4 vRock;
varying vec3 vRkW;
varying vec3 vRkO;
varying vec3 vRkN;
${CT_VS_DECL}${CT_PC_VS_DECL}${JN_VS_DECL}${CJ_VS_DECL}`;
const VS_MAIN = /* glsl */`
  vRock = aRock;
  {
    vec4 rkP = vec4( transformed, 1.0 );
    vec3 rkNo = objectNormal;
    vec3 rkOff = vec3( 0.0 );
    #ifdef USE_INSTANCING
      rkP = instanceMatrix * rkP;
      rkNo = mat3( instanceMatrix ) * rkNo;
      rkOff = instanceMatrix[ 3 ].xyz;
    #endif
    vRkW = ( modelMatrix * rkP ).xyz;
    vec2 rkGr = texture2D( uRkGround, ( vRkW.xz - uRkGB.xy ) * uRkGB.zw ).rg;
    vRkHg = vRkW.y - rkGr.r;
    vRkTr = rkGr.g;
    vRkN = normalize( mat3( modelMatrix ) * rkNo );
    vRkO = transformed + rkOff * 1.37;
  }
${CT_VS}${CT_PC_VS}${CJ_VS}`;

const FS_DECL = /* glsl */`
varying vec4 vRock;
varying vec3 vRkW;
varying vec3 vRkO;
varying vec3 vRkN;
uniform float uRkWaterY;
uniform vec4 uRkP;      // x moss amount, y stain amount, z bump strength, w lichen amount
${RK_OCT_DECL}uniform vec4 uRkQ;      // x library texture softening (yellow), y library normal -> geometry blend, z albedo scale, w library grain off
uniform vec3 uRkMoss;   // moss albedo (linear)
uniform vec4 uRkR;      // x weathering-crust (patina) strength, y near-water biofilm strength
uniform float uRkNight; // r5: core env night factor (shared uniform object)
uniform vec4 uRkWind;   // r5: core env wind (dirX, dirZ, strength, gust): windward faces get wetter
uniform vec4 uRkFillP[ 4 ];   // r6 (a5-arch#1): porch lamps near 冠云 (world xyz, w unused); faint bounce / wrap fill at night
uniform vec3 uRkFillC[ 4 ];   //   lamp colour x current intensity (0 by day: follows the lamps' own ignition)
uniform float uRkFillK;
uniform float uRkDbg;   // r6 s5: debug bitmask (bump terms off), 0 = normal
float rkDb( int b ) { return ( int( uRkDbg + 0.5 ) & b ) != 0 ? 0.0 : 1.0; }
float rkWetX = 0.0;     // r5: the library WET block's wetness, exported (see patchRock)
float rkPorK = 1.0;     // r6 fix1: scale of the library's porous wet darkening (set in FS_A: drained vertical / overhang faces less)
uniform vec4 uRkGr;     // r7 fix3 (R3c featClose 'cloud mottling, no grain'): DIFFUSE-ONLY grain relief: x strength (0 = r6), y fine-term share, z side-face gate (|n.y| where it starts to fade), w brighten share
uniform vec4 uRkGrS;   // r7 fix3: x share of the grain's micro-shadowing applied to the specular too (darken-only), y mean compensation (x strength x side weight), z grain masking of the specular (x side weight)
vec2 rkGrM = vec2( 1.0 ), rkGrS = vec2( 1.0 );   // r7 fix3: grain shading factors (x direct diffuse, y indirect diffuse), set in FS_C, applied after the lights
uniform vec4 uRkWk;     // r7 fix2: w = patina / top-crust edge crispness (0 = r6 soft smoke edges; R3b test). (R3c pale hillSW block): x share of the walked-wear CLEANING / relief flattening removed above tread height, y / z rkHg fade (m)
uniform vec4 uRkAoK;   // r7 (R3b wisps): x / y = how far the baked-AO response of the sky / direct light reaches up (0 = r6 curves); z soft fbm bump scale, w crease relief scale (1 = r6)
uniform vec4 uRkW2;     // r6 fix1: x porosity scale vertical, y overhang, z anti-sun sky fill; w (fix2) damp-floor share for sheltered rock
uniform float uRkFloor; // r6 fix1: per-material share of the sky-fill floor (冠云 1, other rock 0)
varying float vRkHg;           // height above the terrain (vertex shader: soil line / moss collar at every rock base)
varying float vRkTr;           // r3b: traffic next to the paths (0..1)
${CT_FS_DECL}${CT_PC_FS_DECL}${JN_FS_DECL}${CJ_FS_DECL}float rkH( vec3 p ) { p = fract( p * 0.1031 ); p += dot( p, p.zyx + 31.32 ); return fract( ( p.x + p.y ) * p.z ); }
float rkN( vec3 x ) {
  vec3 i = floor( x ); vec3 f = fract( x ); f = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( mix( rkH( i ), rkH( i + vec3( 1, 0, 0 ) ), f.x ), mix( rkH( i + vec3( 0, 1, 0 ) ), rkH( i + vec3( 1, 1, 0 ) ), f.x ), f.y ),
              mix( mix( rkH( i + vec3( 0, 0, 1 ) ), rkH( i + vec3( 1, 0, 1 ) ), f.x ), mix( rkH( i + vec3( 0, 1, 1 ) ), rkH( i + vec3( 1, 1, 1 ) ), f.x ), f.y ), f.z );
}
// r6 s6: the same value noise WITH its exact gradient (x = value, yzw = d/dx): relief terms feed per-pixel analytic gradients
// to the bump (dFdx / dFdy of a height are evaluated once per 2x2 pixel quad = blocky 'crosshatch / stepped cells', d08 / d09)
vec4 rkNd( vec3 x ) {
  vec3 i = floor( x ), f = fract( x );
  vec3 u = f * f * ( 3.0 - 2.0 * f ), du = 6.0 * f * ( 1.0 - f );
  float a = rkH( i ), b = rkH( i + vec3( 1, 0, 0 ) ), c = rkH( i + vec3( 0, 1, 0 ) ), d = rkH( i + vec3( 1, 1, 0 ) );
  float e = rkH( i + vec3( 0, 0, 1 ) ), g = rkH( i + vec3( 1, 0, 1 ) ), m = rkH( i + vec3( 0, 1, 1 ) ), n = rkH( i + vec3( 1, 1, 1 ) );
  float k1 = b - a, k2 = c - a, k3 = e - a, k4 = a - b - c + d, k5 = a - c - e + m, k6 = a - b - e + g, k7 = - a + b + c - d + e - g - m + n;
  return vec4( a + k1 * u.x + k2 * u.y + k3 * u.z + k4 * u.x * u.y + k5 * u.y * u.z + k6 * u.z * u.x + k7 * u.x * u.y * u.z,
               du * vec3( k1 + k4 * u.y + k6 * u.z + k7 * u.y * u.z, k2 + k5 * u.z + k4 * u.x + k7 * u.z * u.x, k3 + k6 * u.x + k5 * u.y + k7 * u.x * u.y ) );
}
const mat3 rkM = mat3( 0.00, 0.80, 0.60, -0.80, 0.36, -0.48, -0.60, -0.48, 0.64 );
// d/dp of a noise read at rkM * p * F: F * ( grad * rkM )  (GLSL v * M = transpose( M ) * v)
// cellular F1/F2 (solution scallops 弹子窝: cupped hollows separated by sharp ridges)
vec2 rkWor( vec3 p ) {
  vec3 i = floor( p ), f = fract( p );
  float d1 = 8.0, d2 = 8.0;
  for ( int z = -1; z <= 1; z ++ ) for ( int y = -1; y <= 1; y ++ ) for ( int x = -1; x <= 1; x ++ ) {
    vec3 g = vec3( float( x ), float( y ), float( z ) );
    vec3 c = i + g;
    vec3 o = g + vec3( rkH( c ), rkH( c + 17.31 ), rkH( c + 41.73 ) ) * 0.8 + 0.1 - f;
    float d = dot( o, o );
    if ( d < d1 ) { d2 = d1; d1 = d; } else if ( d < d2 ) d2 = d;
  }
  return sqrt( vec2( d1, d2 ) );
}
// r3b: sparse spots - nearest of the cells whose hash < share: x = distance / radius (ragged), y = that cell's hash
vec2 rkSpots( vec3 p, float share ) {
  vec3 i = floor( p ), f = fract( p );
  vec2 best = vec2( 9.0, 0.0 );
  for ( int z = -1; z <= 1; z ++ ) for ( int y = -1; y <= 1; y ++ ) for ( int x = -1; x <= 1; x ++ ) {
    vec3 g = vec3( float( x ), float( y ), float( z ) );
    vec3 c = i + g;
    float hc = rkH( c + 5.7 );
    if ( hc > share ) continue;
    vec3 o = g + vec3( rkH( c ), rkH( c + 17.31 ), rkH( c + 41.73 ) ) * 0.8 + 0.1 - f;
    float d = length( o ) / mix( 0.3, 0.62, rkH( c + 9.1 ) );
    if ( d < best.x ) best = vec2( d, rkH( c + 3.3 ) );
  }
  return best;
}
// r6 s4 (a5-detail#0 'break the regular pit pattern with clustered, size-varied cups'): the F1 Worley scallops tessellated
// EVERY face into equal cells (a turtle-shell / hammered-metal honeycomb, s3c). Now isolated cups: only cells whose hash
// < share carry one, radius 0.3-0.74 cell (no clipping: offsets stay in 0.1-0.9), vertically elongated, parabolic bowl
// with a crisp rim; overlapping neighbours meet in a knife ridge (max). x = depth 0..1, y = rim band
// r6 s6: gd = exact gradient of the depth (x) w.r.t. p (for the analytic bump)
vec2 rkCups( vec3 p, float share, out vec3 gd ) {
  vec3 i = floor( p ), f = fract( p );
  float dep = 0.0, rim = 0.0;
  gd = vec3( 0.0 );
  for ( int z = -1; z <= 1; z ++ ) for ( int y = -1; y <= 1; y ++ ) for ( int x = -1; x <= 1; x ++ ) {
    vec3 g = vec3( float( x ), float( y ), float( z ) );
    vec3 c = i + g;
    if ( rkH( c + 5.7 ) > share ) continue;
    vec3 o = g + vec3( rkH( c ), rkH( c + 17.31 ), rkH( c + 41.73 ) ) * 0.8 + 0.1 - f;
    float ey = mix( 0.7, 0.92, rkH( c + 6.6 ) );
    o.y *= ey;
    float r = mix( 0.3, 0.74, rkH( c + 9.1 ) );
    // r6 fix2 (client: 'the last round is worse than no change, the middle one was better'; verifier 2: fix1's steep ragged
    // 1.7x deeper cups + crown gloss = 'glossy wax-drip scales' on 冠云 / 'raised glossy blisters' on the cliff): back to the
    // round-1 parabolic dish
    float d = length( o ) / r;
    float w = mix( 0.55, 1.0, rkH( c + 8.8 ) );
    float dv = ( 1.0 - d * d ) * w;
    if ( dv > dep ) { dep = dv; gd = 2.0 * w * vec3( o.x, o.y * ey, o.z ) / ( r * r ); }
    rim = max( rim, smoothstep( 0.8, 1.0, d ) * ( 1.0 - smoothstep( 1.0, 1.14, d ) ) );
  }
  return vec2( dep, rim );
}
float rkFbm( vec3 p ) { float s = 0.0, a = 0.5; for ( int i = 0; i < ${RK_OCT}; i ++ ) { s += a * rkN( p ); p = rkM * p * 2.03; a *= 0.5; } return s * 1.0667; }
// r6 s6: rkFbm with its exact gradient (x value, yzw d/dp)
vec4 rkFbmD( vec3 p ) {
  float s = 0.0, a = 0.5; vec3 gs = vec3( 0.0 ); mat3 J = mat3( 1.0 );
  for ( int i = 0; i < ${RK_OCT}; i ++ ) { vec4 n = rkNd( p ); s += a * n.x; gs += a * ( n.yzw * J ); p = rkM * p * 2.03; J = rkM * J * 2.03; a *= 0.5; }
  return vec4( s, gs ) * 1.0667;
}
// r6 s6: bump from screen-space height derivatives (dhx, dhy): the caller adds dFdx / dFdy of its smooth height terms and the
// analytic object-space gradient of the fine relief projected with dFdx / dFdy( rkPo ) (exact per pixel, not per quad)
vec3 rkPerturb( vec3 surfPos, vec3 surfNorm, float dhx, float dhy, float faceDir ) {
  vec3 dpdx = dFdx( surfPos ), dpdy = dFdy( surfPos );
  // r6 s4 (a5-detail#0 d08 / d09 'diagonal crosshatch / stepped cells'): the surface gradient is taken in the FACET frame.
  // With the interpolated normal in the cross products (Mikkelsen) the result carries an extra term along the facet normal
  // ~ |grad h| x tan(angle between vertex and facet normal): on the 2-3 cm surface-nets lattice (vertex normals 5-15 deg
  // off the facets) every triangle tilted differently = a crosshatch of the mesh in the shading (gone with ?rkmat=b)
  vec3 Nf = normalize( cross( dpdx, dpdy ) );
  Nf *= sign( dot( Nf, surfNorm ) ) + step( 0.0, - abs( dot( Nf, surfNorm ) ) );
  vec3 R1 = cross( dpdy, Nf ), R2 = cross( Nf, dpdx );
  float det = dot( dpdx, R1 );
  if ( abs( det ) < 1e-14 ) return surfNorm;
  vec3 grad = ( dhx * R1 + dhy * R2 ) / det;
  return normalize( surfNorm - grad );
}
`;

// masks + albedo (inserted before <metalnessmap_fragment>, i.e. after map/colour/roughness map)
const FS_A = /* glsl */`
  vec3 rkNw = normalize( vRkN );
  vec3 rkPo = vRkO;
  float rkFw = length( fwidth( rkPo ) ) + 1e-5;
  // r6 fix1 (verifier I2 'no pitting / grain at 1.2 m'): the pixel footprint itself (largest screen axis), ~0.6-0.7 x rkFw
  // (fwidth sums |dx| + |dy| per component): the sub-cm terms below fade on THIS, i.e. only when they really go sub-pixel
  float rkFp = max( length( dFdx( rkPo ) ), length( dFdy( rkPo ) ) ) + 1e-5;
  float rkAO = vRock.x, rkCv = vRock.y;
  float rkKind = floor( vRock.z + 0.002 );
  float rkTint = clamp( vRock.z - rkKind, 0.0, 1.0 );
  float rkDrip = vRock.w;
  float rkUp = rkNw.y;
  // height above the terrain (rocks are set 10-30 cm into the soil): soil line, splash zone, moss collar
  float rkHg = vRkHg;
  // r3b: north (-Z) faces stay shaded and damp (algae film, lichen, moss in the cracks); stones by the paths are worn
  // smooth and clean on their tops / crests up to ~1.2 m (feet, hands, people sitting)
  float rkNorth = smoothstep( 0.05, 0.8, - rkNw.z ) * ( 1.0 - smoothstep( 0.6, 0.95, abs( rkUp ) ) ) * uRkR.w;
  float rkWalk = vRkTr * ( 1.0 - smoothstep( 0.7, 1.35, rkHg ) ) * max( smoothstep( 0.4, 0.85, rkUp ), clamp( ( vRock.y - 0.55 ) * 4.0, 0.0, 1.0 ) * 0.5 * smoothstep( -0.2, 0.3, rkUp ) ) * step( floor( vRock.z + 0.002 ), 5.0 );
  // r5 (reqs#2): walked / handled wear only half-cleans the skin (the hillSW block beside the hillDown stair lay entirely in the
  // traffic band, so crust, lichen, pits and moss were all wiped off -> a uniform chalky grey)
  // r7 fix2 (R3c): the hillSW block BESIDE the hillDown stair (top 0.5-0.75 m over the soil) lies in the traffic band, so its whole
  // top lost crust / lichen / moss and 60 % of its relief -> pale smooth plaster. Feet only reach tread-height tops: above
  // uRkWk.y-.z metres the cleaning and the relief flattening fade out (roughness polish / greasy tone keep rkWalk: no gloss change)
  float rkWalkC = rkWalk * ( 1.0 - uRkWk.x * smoothstep( uRkWk.y, uRkWk.z, rkHg ) );
  float rkClean = 1.0 - 0.25 * rkWalkC;   // r6 fix1: .45 -> .25 (the hillSW block by the stair still read as pale lumpy plaster, 96 sRGB)
  float rkPit = 0.0, rkPitR = 0.0, rkMicroP = 0.0;
  float rkMAO = 1.0;   // r6 s3: procedural cavity occlusion of the shader-only cups / pits / crease hollows (aomap block)
  float rkK1 = 0.0, rkK2 = 0.0, rkKp = 0.0;   // r6 s2: 太湖石 皱 creases (relief in FS_C, grime / pale crests here)
  // r6 s6: exact object-space gradients of the relief masks (analytic bump in FS_C)
  vec3 rkK1G = vec3( 0.0 ), rkK2G = vec3( 0.0 ), rkScG = vec3( 0.0 ), rkPitG = vec3( 0.0 ), rkPitRG = vec3( 0.0 ), rkMicroPG = vec3( 0.0 );
  float rkM1 = rkFbm( rkPo * 1.15 );
  float rkM2 = rkFbm( rkPo * 4.7 + 3.1 );
  float rkLodA = 1.0 - smoothstep( 0.2, 0.55, rkFw * 30.0 );
  // r5 (reqs#1): the library triplanar maps are NOT sampled any more (patchRock strips mlTriMap / mlTriNrm / mlTriOrm:
  // 3 texture units; the rock program needed 17 with every FX). Every rock kind is fully procedural; mlTA = 1.
  vec3 rkMul = diffuseColor.rgb;                                 // material colour x instance tint x library macro
${CT_PC_FS}  // fine crystalline grain (replaces the library texture's grain): 1-5 mm, only where a pixel resolves it
  float rkGr1 = 1.0 - smoothstep( 0.2, 0.55, rkFw * 160.0 ), rkGr2 = 1.0 - smoothstep( 0.2, 0.55, rkFw * 480.0 );
  float rkDet = 1.0 + ( rkN( rkM * rkPo * 160.0 + 2.0 ) - 0.5 ) * 0.24 * rkGr1 + ( rkN( rkM * rkPo * 480.0 + 9.0 ) - 0.5 ) * 0.2 * rkGr2;
  // r5: windward faces take the driven drizzle (wetter, earlier); used by the library WET block via rkWindW
  vec2 rkWd = uRkWind.xy / max( length( uRkWind.xy ), 1e-3 );
  float rkWindW = 0.82 + 0.36 * smoothstep( -0.2, 0.7, - dot( rkNw.xz, rkWd ) ) * ( 1.0 - smoothstep( 0.6, 0.95, abs( rkNw.y ) ) ) + 0.18 * smoothstep( 0.5, 0.9, rkNw.y );
  vec3 rkCol;
  // 黄石 bedding (shared with FS_C): irregular beds 8-30 cm with a slight dip, per-bed tone, recessed partings
  float rkYbf = 0.5, rkYid = 0.0, rkYpart = 0.0;
  float rkIsT = 1.0 - step( 0.5, rkKind );
  float rkIsY = step( 3.0, rkKind ) * step( rkKind, 5.0 );
  float rkSc = 0.0, rkScL = 0.0, rkScR = 0.0;
  float rkCrest0 = clamp( ( rkCv - 0.53 ) * 3.0, 0.0, 1.0 );
  float rkIsRock = 1.0 - step( 7.0, rkKind );   // natural stone (not dressed granite / soil)
  float rkSoilMoss = 0.0;
  if ( rkKind > 3.0 && rkKind < 5.0 ) {
    // 黄石 (r5, art#25): Suzhou yellowstone as at 耦园 - ochre-grey to rust / grey-brown, ~0.25-0.3 linear dry, NOT a
    // saturated tan. Irregular beds 8-30 cm (slight dip, warped), each bed its own tone; recessed dark partings (only some
    // bed boundaries part: thick beds); grey weathering rind on exposed tops / arrises; iron staining down the fall line.
    float yd = rkPo.y + 0.05 * rkPo.x - 0.03 * rkPo.z + ( rkFbm( rkPo * vec3( 0.7, 0.2, 0.7 ) ) - 0.5 ) * 0.16;
    float yc = yd / 0.14;
    float yi = floor( yc ), yp = floor( yc + 0.5 );
    rkYbf = fract( yc ); rkYid = yi;
    rkYpart = ( 1.0 - smoothstep( 0.0, 0.055 + 0.05 * rkN( rkM * rkPo * 9.0 ), abs( yc - yp ) ) ) * step( 0.42, rkH( vec3( yp, 8.1, 2.3 ) ) );
    float yTone = mix( 0.84, 1.12, rkH( vec3( yi, 1.3, 5.5 ) ) );
    vec3 yOch = mix( vec3( 0.345, 0.272, 0.178 ), vec3( 0.305, 0.262, 0.2 ), rkH( vec3( yi, 4.4, 9.2 ) ) );
    rkCol = rkMul * yOch * yTone * uRkQ.z;
    float yRind = clamp( 0.3 + 0.4 * smoothstep( 0.2, 0.9, rkUp ) + 0.45 * rkCrest0 - 0.35 * ( 1.0 - smoothstep( 0.2, 0.7, rkAO ) ), 0.0, 1.0 )
                * smoothstep( 0.25, 0.7, rkFbm( rkPo * 1.3 + 5.0 ) * 0.6 + 0.35 );
    rkCol = mix( rkCol, vec3( dot( rkCol, vec3( 0.3333 ) ) ) * vec3( 1.02, 0.98, 0.9 ), yRind * 0.4 );    // grey-brown rind
    float yIron = smoothstep( 0.58, 0.86, rkFbm( rkM * rkPo * vec3( 2.4, 0.7, 2.4 ) + 9.0 ) );
    rkCol = mix( rkCol, rkCol * vec3( 1.13, 0.8, 0.56 ), yIron * 0.42 );                                    // iron staining
    rkCol *= mix( 0.9, 1.07, rkM2 ) * rkDet * ( 1.0 - 0.5 * rkYpart );
    rkCol *= 1.0 - 0.3 * smoothstep( 0.7, 0.8, rkN( rkM * rkPo * 19.0 + 3.0 ) ) * smoothstep( 0.4, 0.7, rkN( rkPo * 3.0 ) ) * uRkP.w * ( 1.0 - smoothstep( 0.3, 0.6, rkFw * 19.0 ) );
  } else if ( rkKind > 1.0 && rkKind < 3.0 ) {
    // 石笋: dark slate-grey with pale pebble inclusions (白果笋)
    // r5 (detail#1): banded by bed (each drum its own tone), small embedded pebbles (白果笋) that read as grit, not pale
    // decal spots; grey-green lichen from the shared code
    rkCol = rkMul * vec3( 0.17, 0.172, 0.165 ) * pow( rkDet, 0.6 ) * mix( 0.85, 1.15, rkH( vec3( floor( rkPo.y * 5.0 + rkFbm( rkPo * 3.0 ) ), 2.0, 7.0 ) ) );
    float rkInc = smoothstep( 0.74, 0.8, rkN( rkM * rkPo * 120.0 ) ) * smoothstep( 0.35, 0.65, rkN( rkPo * 7.0 ) ) * ( 1.0 - smoothstep( 0.3, 0.6, rkFw * 120.0 ) );
    rkCol = mix( rkCol, rkCol * vec3( 1.6, 1.55, 1.42 ), rkInc * 0.55 );
  } else if ( rkKind > 9.0 ) {
    // planter soil: dark humus with crumbs and leaf litter, cushion moss drifting in from the rim (vRock.w = rim)
    float c1 = rkN( vRkW * 46.0 ), c2 = rkFbm( vRkW * 5.0 + 2.0 ), c3 = rkN( vRkW * 120.0 + 7.0 );
    float sLod = 1.0 - smoothstep( 0.25, 0.6, rkFw * 120.0 );
    rkCol = vec3( 0.046, 0.037, 0.028 ) * mix( 0.65, 1.35, c1 * 0.5 + c2 * 0.5 ) * mix( 1.0, mix( 0.7, 1.4, c3 ), sLod );
    rkCol = mix( rkCol, vec3( 0.085, 0.058, 0.034 ), smoothstep( 0.7, 0.8, rkN( vRkW * 26.0 + 3.0 ) ) * smoothstep( 0.4, 0.7, rkN( vRkW * 4.0 ) ) * 0.6 );   // fallen leaf litter
    float sm = smoothstep( 0.42, 0.62, rkFbm( vRkW * 3.1 ) * 0.55 + rkN( vRkW * 7.7 + 3.0 ) * 0.3 + rkDrip * 0.45 );
    vec3 smc = uRkMoss * mix( 0.5, 1.5, mix( 0.5, rkN( vRkW * 55.0 ), sLod ) ) * mix( vec3( 1.0 ), vec3( 1.4, 1.25, 0.6 ), smoothstep( 0.6, 0.9, rkN( vRkW * 2.0 + 9.0 ) ) * 0.6 );
    rkCol = mix( rkCol, smc, sm );
    rkSoilMoss = sm;
  } else if ( rkKind > 7.0 ) {
    // dressed 金山石 granite (plinth, curb, table): quartz / feldspar / biotite speckle, tooled, softly worn
    float g1 = rkN( rkPo * 330.0 ), g2 = rkN( rkPo * 170.0 + 5.0 ), g3 = rkN( rkPo * 60.0 + 1.0 );
    float gLod = 1.0 - smoothstep( 0.25, 0.6, rkFw * 330.0 );
    vec3 gc = vec3( 0.36, 0.355, 0.345 ) * mix( 0.9, 1.08, g3 );
    gc = mix( gc, vec3( 0.52, 0.5, 0.47 ), smoothstep( 0.6, 0.68, g2 ) * 0.8 );
    gc = mix( gc, vec3( 0.07, 0.07, 0.075 ), smoothstep( 0.8, 0.85, g1 ) * gLod );
    gc = mix( vec3( 0.37, 0.362, 0.35 ), gc, max( gLod, 0.35 ) );
    rkCol = rkMul * gc * mix( 0.9, 1.06, rkM2 );
    rkCol = mix( rkCol, rkCol * vec3( 0.78, 0.8, 0.74 ), smoothstep( 0.55, 0.85, rkM1 ) * 0.4 );   // grime
  } else if ( rkKind > 5.0 ) {
    // pebbles: colour from the instance. r3b: river-cobble skin (unit-sphere object space: 1 unit ~ 3 cm) - fine speckle,
    // soft mottling, thin pale quartz veins on some
    float rkPh = 0.5;
    #if defined( USE_INSTANCING_COLOR )
      rkPh = fract( dot( vColor, vec3( 13.1, 7.7, 3.3 ) ) * 3.7 );   // per pebble (instance colour)
    #endif
    float rkPl = 1.0 - smoothstep( 0.25, 0.6, rkFw * 22.0 );
    rkCol = rkMul * mix( 0.88, 1.12, rkN( rkPo * 3.0 ) ) * mix( 1.0, mix( 0.72, 1.22, rkN( rkPo * 22.0 + 5.0 ) ), 0.55 * rkPl * step( 0.35, rkPh ) );
    float rkPv = rkN( rkM * rkPo * 1.6 + rkPh * 9.0 );
    float rkPvw = fwidth( rkPv ) * 1.2 + 0.012;
    rkCol = mix( rkCol, vec3( 0.46, 0.45, 0.42 ), ( 1.0 - smoothstep( 0.0, rkPvw, abs( rkPv - 0.5 ) ) ) * step( 0.7, rkPh ) * 0.75 );
  } else {
    // 太湖石 (r5, art#1 / reqs#2): blue-grey limestone, dry ~0.26 linear x albedo scale (taihu 1.0, 冠云 1.12), soaked
    // ~0.15 (library WET x0.58). Same path for library stones, compounds (hill bands, cliff) and 冠云 (kind 0).
    rkCol = rkMul * vec3( 0.252, 0.265, 0.288 ) * uRkQ.z;
    float rkV1 = rkFbm( rkPo * 0.55 + 7.0 ), rkV2 = rkFbm( rkM * rkPo * 2.2 + 1.7 );
    // r6 (a5-art#0): wider value structure (r5 sd 25 sRGB on 冠云 = grey plastic): fresh grey vs weathered dark grey patches
    // r6 s3: the 2 m cloud mottling (0.6-1.2) read as a smeared, camouflaged skin at 1-3 m (hillRockClose): value now comes
    // mostly from the form (pale crests, dark cups / creases, run-off), the clouds only +-12 %
    rkCol *= mix( 1.0, mix( 0.76, 1.1, smoothstep( 0.16, 0.84, rkV1 ) ) * mix( 0.9, 1.06, rkV2 ), rkDb( 128 ) );
    rkCol = mix( rkCol, rkCol * vec3( 1.1, 1.02, 0.88 ), smoothstep( 0.52, 0.84, rkFbm( rkM * rkPo * 0.9 + 2.0 ) ) * 0.5 );   // ochre iron-grey cast
    rkCol = mix( rkCol, rkCol * vec3( 0.92, 0.98, 1.08 ), smoothstep( 0.55, 0.85, rkFbm( rkPo * 1.4 + 9.0 ) ) * 0.55 );      // cold blue-grey cast
    // weathering crust on exposed faces: streaky down the fall line (fine, broken), never cow-hide blotches
    float rkPat = smoothstep( mix( 0.46, 0.585, uRkWk.w ), mix( 0.76, 0.635, uRkWk.w ), rkFbm( rkPo * vec3( 2.2, 0.55, 2.2 ) + 4.0 ) * 0.5 + rkFbm( rkM * rkPo * vec3( 9.0, 2.2, 9.0 ) + 1.3 ) * 0.5 );
    rkCol = mix( rkCol, rkCol * vec3( 0.64, 0.66, 0.69 ), rkPat * uRkR.x * 0.75 * smoothstep( -0.3, 0.4, rkUp ) * rkDb( 256 ) );   // r5: darker grey-black patina
    rkCol *= mix( 0.88, 1.0, smoothstep( 0.2, 0.8, rkUp * 0.5 + 0.5 ) );                                       // undersides darker
    // r5 (reqs#2 / art#1): exposed up-facing limestone carries a dark grey-green biofilm crust (cyanobacteria / lichen
    // 'black crust') in broad patches - the big flat-topped compound blocks read chalky without it
    float rkTopC = smoothstep( 0.3, 0.8, rkUp ) * smoothstep( mix( 0.22, 0.345, uRkWk.w ), mix( 0.52, 0.395, uRkWk.w ), rkFbm( rkPo * 0.8 + 23.0 ) * 0.65 + rkN( rkM * rkPo * 6.0 ) * 0.35 ) * rkClean;
    rkCol = mix( rkCol, rkCol * vec3( 0.5, 0.54, 0.48 ), rkTopC * 0.85 );
    // 1 m detail: calcite grain (2-6 mm, + rkDet 1-5 mm) and sparse thin white calcite / quartz veins
    float rkGL1 = 1.0 - smoothstep( 0.25, 0.6, rkFw * 90.0 ), rkGL2 = 1.0 - smoothstep( 0.25, 0.6, rkFw * 260.0 );
    rkCol *= ( 1.0 + ( rkFbm( rkM * rkPo * 45.0 ) - 0.5 ) * 0.08 * rkGL1 ) * rkDet;   // r6 fix1: .2 -> .08 (soft cm clouds = 'blurry mottling' at 1.2 m)
    // (r3b) no dark pepper specks: an even sprinkle of dark dots read as pumice / styrofoam at 1 m. Faint pale calcite
    // glints only, and only in patches
    float rkSpk = rkN( rkPo * 260.0 + 7.0 );
    rkCol *= 1.0 + smoothstep( 0.8, 0.86, rkSpk ) * 0.07 * rkGL2 * smoothstep( 0.45, 0.7, rkN( rkPo * 3.7 + 2.0 ) );
    // r6 s2 (a5-reqs#3): 皱 creases 4-8 cm apart (relief in FS_C): grime in the rounded hollows, worn paler knife crests
    float rkKL = 1.0 - smoothstep( 0.18, 0.5, rkFw * 9.0 );
    if ( rkKL > 0.001 ) {
      vec3 rkCw = rkPo + vec3( rkFbm( rkPo * 3.3 + 1.1 ), rkFbm( rkPo * 3.3 + 3.7 ) * 0.5, rkFbm( rkPo * 3.3 + 6.3 ) ) * 0.11;
      vec4 rkK1n = rkNd( rkM * vec3( rkCw.x * 15.0, rkCw.y * 7.0, rkCw.z * 15.0 ) );
      vec4 rkK2n = rkNd( vec3( rkCw.x * 34.0 + 3.0, rkCw.y * 15.0, rkCw.z * 34.0 ) );
      rkK1 = 1.0 - abs( 2.0 * rkK1n.x - 1.0 );
      rkK2 = 1.0 - abs( 2.0 * rkK2n.x - 1.0 );
      // (gradients ignore the slow domain warp's Jacobian: the crest lines sit exactly where the value says)
      rkK1G = - 2.0 * sign( 2.0 * rkK1n.x - 1.0 ) * ( rkK1n.yzw * rkM ) * vec3( 15.0, 7.0, 15.0 );
      rkK2G = - 2.0 * sign( 2.0 * rkK2n.x - 1.0 ) * rkK2n.yzw * vec3( 34.0, 15.0, 34.0 );
      rkKp = ( 0.45 + 0.55 * smoothstep( 0.3, 0.7, rkN( rkPo * 2.1 + 19.0 ) ) ) * rkKL;
      rkKp *= mix( 0.3, 1.0, 1.0 - smoothstep( 0.3, 0.62, abs( rkUp ) ) );   // r6 fix2: crease lines on tilted / up-facing faces closed into ripple loops (cliff lower right block)
      float rkKv = rkK1 * rkK1 * rkK1 * 0.7 + rkK2 * rkK2 * rkK2 * 0.3;
      // r6 fix2 (verifier 2 'milky swirls' on the cliff blocks; albedo bit isolation a2: this term): the crease lines are built to
      // run down the fall line on STEEP faces; on tilted / up-facing faces the same warped |noise| ridges close into loops and
      // cells (a leopard honeycomb on the cliff's lower right block) and their thin pale crests read as smoke filaments ->
      // faded out above ~40 deg tilt, pale crest side 1.12 -> 1.04 (grime in the hollows kept)
      rkCol *= mix( 1.0, mix( 0.82, 1.04, smoothstep( 0.08, 0.6, rkKv ) ), rkKp * ( 1.0 - smoothstep( 0.3, 0.62, abs( rkUp ) ) ) * rkDb( 512 ) );
    }
    // r6 (a5-art#0 / detail#0): sub-cm solution pitting (2-6 mm) in clusters, grit settled in them (relief in FS_C);
    // only where a pixel resolves it (< ~1.5 m), never an even sprinkle
    // r6 fix2 (client: 'the middle version was better'; verifier 2: fix1's 4-8 mm pits as albedo x(1-.3) / MAO -.3 = flat
    // dark 'leopard / camouflage' blotches, hillup 0.1 -> 7.7 % dark px): back to the round-1 1.5-3 mm pits that live in the
    // RELIEF (analytic bump, FS_C) with only a faint grit tint; the relief term fades on the true pixel footprint (rkFp), the
    // albedo tint on the old rkFw reach
    float rkMpL = 1.0 - smoothstep( 0.2, 0.55, rkFp * 300.0 );
    if ( rkMpL > 0.001 ) {
      float rkMpm = smoothstep( 0.42, 0.72, rkN( rkPo * 5.0 + 12.0 ) ) * ( 1.0 - 0.6 * rkCrest0 );
      vec4 rkMpn = rkNd( rkM * rkPo * 300.0 + 1.3 );
      float rkMpt = clamp( ( rkMpn.x - 0.6 ) / 0.2, 0.0, 1.0 );
      rkMicroP = rkMpt * rkMpt * ( 3.0 - 2.0 * rkMpt ) * rkMpm * rkMpL;
      rkMicroPG = 30.0 * rkMpt * ( 1.0 - rkMpt ) * 300.0 * ( rkMpn.yzw * rkM ) * rkMpm * rkMpL;
      rkCol *= 1.0 - 0.12 * rkMicroP * ( 1.0 - smoothstep( 0.2, 0.55, rkFw * 300.0 ) ) * rkDb( 64 );   // s6: .22 -> .12 (the analytic relief carries them now)
    }
    // solution scallops: 3-6 cm cups with sharp rims, in patches (hollows / undersides more, polished crests less)
    // r6 s4: sparse isolated cups at two scales (rkCups): 2-6 cm in clusters (hollows / undersides more, crests less),
    // a few 6-16 cm bowls; smooth water-worn skin between them (s3c: a full Worley tessellation = turtle-shell honeycomb)
    rkScL = 1.0 - smoothstep( 0.2, 0.55, rkFw * 24.0 );
    float rkScB = 1.0 - smoothstep( 0.2, 0.55, rkFw * 9.0 );
    if ( rkScB > 0.001 ) {
      vec3 rkQw = vec3( rkFbm( rkPo * 3.0 ), rkFbm( rkPo * 3.0 + 5.2 ), rkFbm( rkPo * 3.0 + 9.4 ) );
      float rkCl = smoothstep( 0.5, 0.78, rkFbm( rkPo * 1.1 + 13.0 ) + 0.28 * ( 1.0 - smoothstep( 0.2, 0.8, rkAO ) ) + 0.15 * smoothstep( 0.0, -0.6, rkUp ) ) * ( 1.0 - 0.75 * rkCrest0 );
      vec3 rkCbG, rkCsG = vec3( 0.0 );
      vec2 rkCb = rkCups( rkPo * 9.0 + rkQw * 0.7, 0.16 + 0.2 * rkCl, rkCbG );
      vec2 rkCs = vec2( 0.0 );
      if ( rkScL > 0.001 ) rkCs = rkCups( rkPo * 24.0 + rkQw * 1.6 + 7.0, 0.7 * rkCl, rkCsG );
      rkSc = max( rkCb.x * rkScB * 0.8, rkCs.x * rkScL );      // 0 outside / on the rims .. 1 in the cups
      rkScG = rkCb.x * rkScB * 0.8 >= rkCs.x * rkScL ? rkCbG * ( 9.0 * rkScB * 0.8 ) : rkCsG * ( 24.0 * rkScL );
      rkScR = max( rkCb.y * rkScB, rkCs.y * rkScL );
      rkCol *= ( 1.0 - 0.07 * rkSc ) * ( 1.0 + 0.05 * rkScR );   // grit in the bottoms, a worn paler lip (s4a: .15 = dark polka dots)   // r6 fix2: fix1's .16 / .04 reverted (round-1 look)
    }
    // r3b: crisp solution pits 弹窝 (0.6-2 cm, steep walls, sharp edge) - isolated, a random third of the cells, in
    // patches: the hard-stone skin at 0.6-2 m (relief in FS_C; here the damp grit that settles in their bottoms)
    float rkL5 = 1.0 - smoothstep( 0.07, 0.17, rkFw * 55.0 );   // 0.6-2 m detail: gone by ~4 m (no speckle on distant crowns)
    if ( rkL5 > 0.001 ) {
      float rkPm = smoothstep( 0.56, 0.8, rkFbm( rkPo * 2.3 + 31.0 ) + 0.2 * ( 1.0 - smoothstep( 0.25, 0.75, rkAO ) ) + 0.1 * rkNorth ) * ( 1.0 - 0.7 * rkCrest0 ) * rkClean;
      if ( rkPm > 0.001 ) {
        vec3 rkQp = rkPo * 55.0 + vec3( rkFbm( rkPo * 6.0 ), rkFbm( rkPo * 6.0 + 3.3 ), 0.0 ) * 0.9;
        vec3 rkPi = floor( rkQp ), rkPf = fract( rkQp );
        float rkPd = 0.55 * smoothstep( 0.35, 0.75, rkFbm( rkPo * 7.0 + 17.0 ) );   // pit-cell share, in clusters
        for ( int z = -1; z <= 1; z ++ ) for ( int y = -1; y <= 1; y ++ ) for ( int x = -1; x <= 1; x ++ ) {
          vec3 g = vec3( float( x ), float( y ), float( z ) );
          vec3 c = rkPi + g;
          float hc = rkH( c + 5.7 );
          if ( hc > rkPd ) continue;                                     // clustered: dense groups, bare stretches
          vec3 o = g + vec3( rkH( c ), rkH( c + 17.31 ), rkH( c + 41.73 ) ) * 0.8 + 0.1 - rkPf;
          float rr = mix( 0.22, 0.55, rkH( c + 9.1 ) * rkH( c + 3.9 ) );
          vec3 ax = normalize( vec3( rkH( c + 1.3 ), rkH( c + 2.2 ), rkH( c + 4.4 ) ) - 0.5 + vec3( 0.0, 0.35, 0.0 ) );   // elongated, mostly down the fall line
          float along = dot( o, ax );
          float pk = mix( 0.35, 0.75, rkH( c + 6.6 ) );
          vec3 pv3 = o - ax * along * pk;
          float plv = max( length( pv3 ), 1e-5 );
          vec4 prn = rkNd( rkQp * 2.7 + c );
          float d = plv / rr + ( prn.x - 0.5 ) * 0.55;                     // ragged outline
          // r6 s6: d(d)/d(rkQp) for the analytic bump (o = ... - fract( rkQp ))
          vec3 pdd = - ( pv3 - pk * ax * dot( ax, pv3 ) ) / ( plv * rr ) + 1.485 * prn.yzw;
          float pw = mix( 0.55, 1.0, rkH( c + 8.8 ) );
          float ptp = clamp( ( d - 0.45 ) / 0.6, 0.0, 1.0 );
          float ppv = ( 1.0 - ptp * ptp * ( 3.0 - 2.0 * ptp ) ) * pw;
          if ( ppv > rkPit ) { rkPit = ppv; rkPitG = - pw * 10.0 * ptp * ( 1.0 - ptp ) * pdd; }
          float pt1 = clamp( ( d - 0.8 ) / 0.2, 0.0, 1.0 ), pt2 = clamp( ( d - 1.0 ) / 0.25, 0.0, 1.0 );
          float ps1 = pt1 * pt1 * ( 3.0 - 2.0 * pt1 ), ps2 = pt2 * pt2 * ( 3.0 - 2.0 * pt2 );
          if ( ps1 * ( 1.0 - ps2 ) > rkPitR ) { rkPitR = ps1 * ( 1.0 - ps2 ); rkPitRG = ( 30.0 * pt1 * ( 1.0 - pt1 ) * ( 1.0 - ps2 ) - ps1 * 24.0 * pt2 * ( 1.0 - pt2 ) ) * pdd; }
        }
        rkPit *= rkPm * rkL5; rkPitR *= rkPm * rkL5;
        rkPitG *= rkPm * rkL5 * 55.0; rkPitRG *= rkPm * rkL5 * 55.0;
      }
      rkCol *= 1.0 - 0.12 * rkPit;   // s6: .26 -> .12 (dark polka dots at 1-3 m, hillRockClose / d09; the relief carries them)
    }
    // r6 s3 (a5-art#0 'cavities in deep shadow' / detail#0): the shader-only cups, pits and crease hollows are too small for
    // the baked AO (2-3 cm lattice) - occlude their sky / IBL light here, so under the flat overcast the skin reads as
    // cupped stone with lit rims instead of an evenly lit satin putty
    rkMAO = 1.0 - 0.14 * rkSc - 0.22 * rkPit - 0.14 * rkMicroP * ( 1.0 - smoothstep( 0.2, 0.55, rkFw * 300.0 ) ) - 0.12 * ( 1.0 - rkK1 ) * ( 1.0 - rkK1 ) * rkKp;   // r6 fix2: fix1's cups .24 x d^2 / micro .3 reverted (camouflage blotches)   // s4: cups .42 -> .3, creases .16 -> .12; s6: cups .2 -> .14, pits .38 -> .22, micro .22 -> .14
    float rkVn = rkN( rkM * rkPo * 2.6 + 4.0 ) + 0.06 * rkN( rkPo * 30.0 );
    float rkVw = fwidth( rkVn ) * 0.8 + 0.004;
    float rkVein = ( 1.0 - smoothstep( 0.0, rkVw, abs( rkVn - 0.5 ) ) ) * smoothstep( 0.62, 0.8, rkN( rkPo * 0.8 + 11.0 ) ) * ( 1.0 - smoothstep( 0.3, 0.7, rkFw * 60.0 ) );
    rkCol = mix( rkCol, rkCol * vec3( 1.45, 1.45, 1.4 ), rkVein * 0.32 );   // r3b: fainter (read as contour lines)
  }
  // large & medium mottling, per-stone tint
  rkCol *= mix( 1.0, mix( 0.88, 1.08, rkM1 ) * mix( 0.95, 1.04, rkM2 ), rkDb( 128 ) );
  rkCol *= mix( vec3( 0.94, 0.96, 0.99 ), vec3( 1.05, 1.02, 0.96 ), rkTint );
  // hollows: darker and browner where water lingers; crests worn paler and smoother
  float rkCav = ( 1.0 - smoothstep( 0.05, 0.45, rkAO ) ) * step( rkKind, 9.0 );
  // r5 (detail#1): NO albedo blackening by AO any more (x0.4 in every bowl made the round near-black camouflage blotches;
  // the baked AO already attenuates the light below, GTAO / GI add theirs). Only the deepest blind pockets darken a
  // little (damp grit), with a brown cast; water stains run DOWN from the lips instead (rkStain below).
  rkCol *= mix( 1.0, mix( 0.32, 1.0, smoothstep( 0.03, 0.34, rkAO ) ), rkIsRock * ( 1.0 - step( 5.0, rkKind ) * 0.5 ) * rkDb( 16384 ) );   // s6: .5 / .24 -> .32 / .34 (holes and blind pockets in deep shadow: the full scene's GI lifted them to the skin's grey)
  rkCol *= mix( 1.0, 0.82, rkCav * uRkP.y * ( 1.0 - rkIsRock ) );
  rkCol = mix( rkCol, rkCol * vec3( 0.9, 0.86, 0.78 ), rkCav * 0.35 * uRkP.y );
  float rkCrest = clamp( ( rkCv - 0.55 ) * 3.2, 0.0, 1.0 );   // s4: .53 -> .55 (pale rims on every block edge)
  // r6 (a5-art#0): knife crests / lips worn paler (fresh limestone), the 皱 reads in value, not only in shading
  rkCol *= 1.0 + ( 0.22 * rkCrest * rkIsT + 0.05 * rkCrest ) * rkDb( 4096 );   // s6: .16 -> .22 (value contrast: 冠云 sd 20.5 in the full scene)   // r6 s4: .34 -> .16 (s4aA albedo: a pale web over every convex bulge = whitish smudges, d09)
  // r3: 皱 legibility under flat overcast light - grime settles in every concave cup / groove, crests stay clean
  float rkConc = clamp( ( 0.465 - rkCv ) * 4.0, 0.0, 1.0 ) * rkIsRock;
  rkCol = mix( rkCol, rkCol * mix( vec3( 0.82, 0.82, 0.8 ), vec3( 0.62, 0.62, 0.61 ), rkIsT ), rkConc * ( 0.55 + 0.45 * rkIsT ) * ( 0.5 + 0.5 * smoothstep( 0.3, 0.7, rkM1 ) ) * rkDb( 8192 ) );
  // soil line: dark damp soil film at the contact, earth-spattered splash zone above it (rain throws mud up)
  float rkSoilZ = ( 1.0 - smoothstep( 0.0, 0.06 + 0.07 * rkM2, rkHg ) ) * rkIsRock;
  float rkSplash = ( 1.0 - smoothstep( 0.0, 0.22 + 0.2 * rkM1, rkHg ) ) * rkIsRock * smoothstep( uRkWaterY + 0.05, uRkWaterY + 0.2, vRkW.y - rkHg );
${CT_FS_SOILZ}  rkCol = mix( rkCol, rkCol * vec3( 0.66, 0.58, 0.47 ), rkSplash * ( 0.35 + 0.3 * rkN( vRkW * 23.0 ) ) );
  rkCol = mix( rkCol, vec3( 0.045, 0.036, 0.026 ), rkSoilZ * 0.75 * smoothstep( uRkWaterY + 0.05, uRkWaterY + 0.2, vRkW.y - rkHg ) );
  // water stains: dark streaks running down from hollows and run-off edges (baked potential x streak noise)
  // streak noise stretched along Y in world space (independent of the normal, so no contour artefacts on curved faces)
  // r5: warped, axis-free and broken along their length (the r3 streaks were straight grid-aligned stripes on the cliff)
  vec3 rkSw = vRkW + vec3( rkFbm( vRkW * vec3( 2.0, 0.6, 2.0 ) ) - 0.5, 0.0, rkFbm( vRkW * vec3( 2.0, 0.6, 2.0 ) + 7.3 ) - 0.5 ) * 0.16;
  vec2 rkSq = vec2( rkSw.x * 0.92 + rkSw.z * 0.39, rkSw.z * 0.92 - rkSw.x * 0.39 );
  float rkS1 = rkN( vec3( rkSq.x * 12.0, vRkW.y * 1.3, rkSq.y * 12.0 ) );
  float rkS2 = mix( 0.5, rkN( vec3( rkSq.x * 22.0 + 3.1, vRkW.y * 4.0, rkSq.y * 22.0 ) ), 1.0 - smoothstep( 0.25, 0.6, rkFw * 22.0 ) );   // r6: 13x -> 5.5x stretch (read as stretched texels on the cliff, d09)
  float rkSeg = smoothstep( 0.3, 0.62, rkN( vec3( rkSq.x * 5.0, vRkW.y * 2.2, rkSq.y * 5.0 ) + 3.0 ) );   // streaks end, restart
  float rkStreak = mix( 0.45, smoothstep( 0.4, 0.78, rkS1 * 0.7 + rkS2 * 0.3 ) * mix( 0.35, 1.0, rkSeg ), 1.0 - smoothstep( 0.25, 0.6, rkFw * 12.0 ) );
  float rkStain = clamp( rkDrip * ( 0.3 + 1.6 * rkStreak ), 0.0, 1.0 ) * uRkP.y * ( 1.0 - 0.6 * step( 3.0, rkKind ) ) * rkIsRock;
  // general run-off: faint dark runs on steep faces, in patches (not only under lips)
  float rkRun = ( 1.0 - smoothstep( 0.25, 0.75, abs( rkUp ) ) ) * smoothstep( 0.52, 0.86, rkS1 * 0.65 + rkS2 * 0.35 ) * mix( 0.5, 1.0, rkStreak ) * rkSeg;
  rkStain = max( rkStain, rkRun * mix( 0.32, 0.5, rkIsT ) * uRkP.y * rkIsRock * ( 1.0 - 0.6 * step( 3.0, rkKind ) ) );   // r6: stronger run-off on taihu sides (reqs#3)
  // r5 (art#1): broad run-off washes (10-25 cm, broken): the dark grey vertical bands every rockery face carries in a
  // wet climate - they give the faces a believable weathering rhythm instead of an even foam-grey skin
  float rkWb = rkN( vec3( rkSq.x * 5.5 + 1.3, vRkW.y * 0.7, rkSq.y * 5.5 - 2.1 ) ) * 0.7 + rkN( vec3( rkSq.x * 13.0, vRkW.y * 1.6, rkSq.y * 13.0 ) + 5.0 ) * 0.3;
  // r6 fix2: fix1's 1-3 cm runnel breakup (albedo x .25-1.15 + glossy runnels in FS_C = the white vertical runnel streaks on
  // the hall side of 冠云) reverted to the round-1 soft wash band
  float rkWash = ( 1.0 - smoothstep( 0.3, 0.8, abs( rkUp ) ) ) * smoothstep( 0.55, 0.78, rkWb ) * smoothstep( 0.25, 0.55, rkN( vec3( rkSq.x * 2.0, vRkW.y * 0.9, rkSq.y * 2.0 ) + 9.0 ) );
  rkCol = mix( rkCol, rkCol * mix( vec3( 0.62, 0.64, 0.64 ), vec3( 0.5, 0.52, 0.53 ), rkIsT ), clamp( rkWash * mix( 0.55, 0.8, rkIsT ) * uRkP.y * rkIsRock * ( 1.0 - 0.5 * rkIsY ), 0.0, 1.0 ) * rkDb( 1024 ) );
  rkCol = mix( rkCol, rkCol * vec3( 0.36, 0.37, 0.35 ), rkStain * 0.88 * rkDb( 1024 ) );
  // crustose lichen: pale grey-white rosettes on open faces, a few dark dots
  // r3b: colonies spread wider on the shaded north faces (patch threshold drops), never on walked / handled tops
  float rkLich = smoothstep( 0.68 - 0.06 * rkNorth, 0.74 - 0.05 * rkNorth, rkN( rkPo * 13.0 + 11.0 ) ) * smoothstep( 0.5 - 0.22 * rkNorth, 0.78 - 0.18 * rkNorth, rkN( rkPo * 2.0 + 2.0 ) ) * smoothstep( 0.35, 0.85, rkAO ) * rkClean;
  rkLich *= 1.0 - smoothstep( 0.3, 0.6, rkFw * 13.0 );
  // r6 s6: relative tint (an absolute 0.2 on the ~0.09 wet stone = pale-green decal ellipses, hillRockClose), ragged edge
  rkLich *= smoothstep( 0.25, 0.6, rkN( rkPo * 60.0 + 3.0 ) * 0.6 + 0.4 * rkN( rkPo * 150.0 ) + 0.25 * ( 1.0 - smoothstep( 0.3, 0.7, rkFw * 60.0 ) ) );
  rkCol = mix( rkCol, rkCol * mix( vec3( 1.22, 1.3, 1.08 ), vec3( 1.3, 1.42, 1.1 ), rkNorth ) * mix( 0.9, 1.1, rkM2 ), rkLich * ( 0.5 + 0.3 * rkNorth ) * uRkP.w * rkIsT * rkDb( 2048 ) );   // grey-green crustose lichen
  // r3b: pale grey-green foliose lichen rosettes (Parmelia-like, 2-7 cm, lobed rims) colonising the shaded north faces,
  // in clusters (never an even polka-dot sprinkle)
  float rkRos = 0.0;
  if ( rkNorth > 0.01 && rkIsRock > 0.5 ) {
    float rkRL = 1.0 - smoothstep( 0.3, 0.6, rkFw * 16.0 );
    if ( rkRL > 0.001 ) {
      vec2 rkSp = rkSpots( rkPo * 16.0 + vec3( rkFbm( rkPo * 4.0 ), rkFbm( rkPo * 4.0 + 7.7 ), 0.0 ) * 0.7, 0.2 * smoothstep( 0.5, 0.75, rkFbm( rkPo * 1.7 + 41.0 ) ) );   // r5: sparser; r6: sparser still (pale polka dots on the cliff, hillRockClose)
      float rkLobe = rkSp.x + ( rkN( rkPo * 140.0 ) - 0.5 ) * 0.35;
      rkRos = ( 1.0 - smoothstep( 0.72, 0.95, rkLobe ) ) * rkNorth * smoothstep( 0.3, 0.7, rkAO ) * rkClean * smoothstep( 0.05, 0.25, vRkW.y - uRkWaterY ) * rkRL;
      vec3 rkRc = mix( vec3( 0.3, 0.335, 0.27 ), vec3( 0.36, 0.37, 0.3 ), rkSp.y ) * mix( 0.85, 1.12, rkN( rkPo * 45.0 ) ) * mix( 0.8, 1.0, smoothstep( 0.2, 0.75, rkLobe ) );   // older centres darker
      rkCol = mix( rkCol, rkRc * 0.4, rkRos * 0.16 * uRkP.w );   // s6: .5 x .22 -> .4 x .16   // s4: .72 x .4 -> .5 x .22 (pale-yellow polka dots, d09 / hillRockClose)   // r6: darker / fainter (the rock is ~0.16 now)
    }
  }
  // r3b: green algae film (Trentepohlia / Pleurococcus) on the damp north faces, patchy, thickest low down
  float rkNP = smoothstep( 0.32, 0.68, rkFbm( vRkW * 1.3 + 21.0 ) * 0.7 + rkN( vRkW * 9.0 ) * 0.3 + 0.25 * ( 1.0 - smoothstep( 0.2, 1.6, rkHg ) ) );
  rkCol = mix( rkCol, rkCol * vec3( 0.74, 0.83, 0.66 ), rkNorth * rkNP * 0.45 * rkIsRock * rkClean * rkDb( 65536 ) );   // (fix2 debug bit 65536)
  // black-green algae film in up-facing crevices and pockets (where water stands after the rain)
  // (r3: only the deeper pockets and in patches - in every up-facing cup it peppered the crowns with black spots)
  float rkAlgF = smoothstep( 0.1, 0.55, rkUp ) * smoothstep( 0.5, 0.36, rkCv ) * smoothstep( 0.7, 0.32, rkAO ) * smoothstep( 0.05, 0.2, rkAO )
               * smoothstep( 0.42, 0.7, rkFbm( vRkW * 3.0 + 1.0 ) * 0.7 + rkN( vRkW * 17.0 ) * 0.3 ) * rkIsRock * ( 1.0 - step( 3.0, rkKind ) * 0.5 ) * rkClean;
  rkCol = mix( rkCol, vec3( 0.05, 0.058, 0.036 ) * mix( 0.8, 1.3, rkM2 ), rkAlgF * 0.4 );   // r5: 0.65 -> 0.4 (no black spots)
  rkCol = mix( rkCol, rkCol * vec3( 1.25, 1.27, 1.12 ), rkLich * 0.45 * uRkP.w * ( 1.0 - rkIsT ) * step( rkKind, 9.0 ) );
  float rkDot = smoothstep( 0.86, 0.9, rkN( rkPo * 33.0 + 5.0 ) ) * smoothstep( 0.55, 0.8, rkN( rkPo * 3.1 + 8.0 ) ) * ( 1.0 - smoothstep( 0.3, 0.6, rkFw * 33.0 ) );
  rkCol *= 1.0 - 0.35 * rkDot * uRkP.w;
  // pond: damp zone, algae band above the water line, dark slimy skin below it
  float rkHw = vRkW.y - uRkWaterY;
  float rkSub = 1.0 - smoothstep( -0.03, 0.012, rkHw );
  float rkTop = 0.13 + 0.12 * rkM2 + 0.06 * rkM1;
  float rkBand = ( 1.0 - smoothstep( rkTop * 0.55, rkTop, rkHw ) ) * ( 1.0 - rkSub );
  float rkDampW = ( 1.0 - smoothstep( 0.0, rkTop * 2.6, rkHw ) ) * ( 1.0 - rkSub );
  float rkTide = ( 1.0 - smoothstep( 0.0, 0.018, abs( rkHw - rkTop - 0.03 ) ) ) * ( 1.0 - rkSub );
  vec3 rkAlg = mix( vec3( 0.03, 0.036, 0.022 ), vec3( 0.062, 0.078, 0.034 ), smoothstep( 0.3, 0.75, rkM2 ) ) * mix( 0.8, 1.2, rkM1 );
  rkCol *= 1.0 - 0.3 * rkDampW;
  float rkNearW = ( 1.0 - smoothstep( 0.0, 1.0 + 0.4 * rkM1, rkHw ) ) * ( 1.0 - rkSub ) * uRkR.y;   // biofilm & silt film low on shore stones
  rkCol = mix( rkCol, rkCol * vec3( 0.6, 0.65, 0.55 ), rkNearW * ( 0.55 + 0.45 * rkM2 ) );
  rkCol = mix( rkCol, rkAlg, rkBand * 0.88 );
  rkCol *= 1.0 + 0.1 * rkTide;
  rkCol = mix( rkCol, rkCol * vec3( 0.3, 0.35, 0.27 ) + vec3( 0.008, 0.012, 0.006 ), rkSub );
  // moss: up-facing hollows and ledges, never in pitch-dark holes or under water — restrained
  float rkMb = rkFbm( vRkW * 1.6 + 5.0 );
  float rkMf = rkN( vRkW * 14.0 );
  float rkMmid = rkFbm( vRkW * 5.5 + 1.7 );
  float rkMx = mix( 0.5, rkN( vRkW * 31.0 + 4.0 ), rkLodA );
  float rkCollar = ( 1.0 - smoothstep( 0.04, 0.16 + 0.14 * rkMb, rkHg ) ) * smoothstep( uRkWaterY + 0.05, uRkWaterY + 0.25, vRkW.y - rkHg ) * rkIsRock;
  // r5 (art#25): on 黄石 the moss lives in the partings / cracks and on north faces as cushions, not as decals on the tops
  float rkMm = rkCollar * 1.3 + rkUp * 0.85 + rkIsY * ( rkYpart * 1.4 + rkNorth * 0.5 - rkUp * 0.6 ) + ( rkMb - 0.5 ) * 1.1 + ( rkMmid - 0.5 ) * 0.6 + ( rkMf - 0.5 ) * 0.35 + ( rkMx - 0.5 ) * 0.25 + ( 0.5 - rkCv ) * 1.5 + smoothstep( 0.85, 0.35, rkAO ) * 0.35;
  float rkFilm = smoothstep( 0.6, 0.85, rkMm ) * smoothstep( 0.1, 0.4, rkAO ) * uRkP.x * ( 1.0 - rkSub ) * smoothstep( -0.2, 0.5, rkUp ) * rkClean;
  float rkMoss = smoothstep( 1.1, 1.35, rkMm ) * smoothstep( 0.12, 0.42, rkAO ) * max( smoothstep( 0.45, 0.85, rkUp ), rkCollar * smoothstep( -0.5, 0.0, rkUp ) ) * smoothstep( 0.62, 0.42, rkCv );
  rkMoss = clamp( rkMoss * uRkP.x * ( 1.0 - rkSub ) * ( 1.0 - 0.75 * rkBand ) * ( 1.0 - 0.7 * step( 7.0, rkKind ) ) * step( rkKind, 9.0 ), 0.0, 1.0 );
  float rkMlod = 1.0 - smoothstep( 0.2, 0.6, rkFw * 70.0 );
  float rkMt = mix( 0.5, rkN( rkPo * 70.0 ) * 0.65 + rkN( rkPo * 160.0 + 3.3 ) * 0.35, rkMlod );
  // r3b: moss and dirt packed into cracks and crevices (concave, half-shaded, not facing down), more on north faces
  float rkCrev = clamp( ( 0.41 - rkCv ) * 7.0, 0.0, 1.0 ) * smoothstep( 0.08, 0.22, rkAO ) * ( 1.0 - smoothstep( 0.42, 0.68, rkAO ) ) * smoothstep( -0.4, 0.05, rkUp ) * rkIsRock * step( rkKind, 5.0 );
  rkCol = mix( rkCol, rkCol * vec3( 0.66, 0.62, 0.54 ), rkCrev * 0.3 * ( 0.6 + 0.4 * rkMf ) * rkDb( 131072 ) );   // soil / humus washed into them (fix2 debug bit 131072)
  // broken into small cushions (fine clump noise), never a continuous blob
  float rkMossC = rkCrev * smoothstep( 0.5, 0.78, rkMb * 0.5 + rkMf * 0.3 + rkMmid * 0.2 + rkNorth * 0.15 ) * smoothstep( 0.4, 0.7, rkMt ) * ( 1.0 - rkSub ) * ( 1.0 - 0.75 * rkBand ) * uRkR.z;
  rkMoss = max( rkMoss, clamp( rkMossC, 0.0, 1.0 ) ) * rkClean;
  float rkClump = smoothstep( 0.25, 0.75, rkMt );
  vec3 rkMossCol = uRkMoss * mix( 0.35, 1.55, rkClump * 0.7 + rkMf * 0.3 ) * mix( vec3( 1.0 ), vec3( 1.45, 1.25, 0.5 ), smoothstep( 0.55, 0.95, rkMb ) * 0.6 );
  rkMossCol = mix( rkMossCol, rkMossCol * vec3( 0.55, 0.5, 0.6 ), ( 1.0 - rkClump ) * 0.6 * rkMlod );
  rkCol = mix( rkCol, rkCol * vec3( 0.7, 0.76, 0.6 ), rkFilm * 0.7 * rkDb( 32768 ) );     // green-grey algae film around cushions (fix2 debug bit 32768)
  rkMossCol = mix( rkCol * vec3( 0.7, 0.85, 0.5 ), rkMossCol, smoothstep( 0.05, 0.6, rkMoss ) );
  rkCol = mix( rkCol, rkMossCol, smoothstep( 0.0, 0.35, rkMoss ) );
  // r3b: worn by feet / hands: crust and mottling rubbed off toward an even, slightly darker greasy grey
  rkCol = mix( rkCol, mix( rkCol, vec3( dot( rkCol, vec3( 0.333 ) ) ), 0.4 ) * 0.78, rkWalk * 0.3 );   // r6 fix1: greasy worn skin .88 -> .78 (darker, not chalky)
  if ( uRkQ.w > 1.5 && uRkQ.w < 2.5 ) rkCol = vec3( rkWalk, vRkTr * 0.3, rkNorth * 0.3 );   // ?rkmat=t debug: R walked, G traffic, B north
  // r6 fix1 (verifier I2 'hall side = near-black obsidian'): steep faces drain and overhangs stay sheltered - the library's
  // porous wet darkening (x0.55 on EVERY face) is scaled there (uRkW2.x vertical, .y overhang); up-facing and windward
  // faces keep the full soak (dark, glossy crowns)
  rkPorK = mix( 1.0, mix( uRkW2.x, uRkW2.y, smoothstep( -0.15, -0.6, rkUp ) ), ( 1.0 - smoothstep( 0.35, 0.8, rkUp ) ) * rkIsRock );   // (t5: no windward exception - the north / hall side of 冠云 is windward and drains like any wall)
${CT_FS_FOOT}${JN_FS}${CJ_FS}  diffuseColor.rgb = rkCol;${JN_FS_DBG}
#ifdef MLIB_WET
  // r5: the library WET / puddle model reads mlHeight (no texture any more): water stands in pits, scallop cups and
  // up-facing pockets and in the 黄石 partings; crests drain and dry first
  mlHeight = clamp( 0.52 + 0.2 * rkCrest - 0.12 * rkSc - 0.16 * rkPit - 0.2 * ( 1.0 - smoothstep( 0.15, 0.6, rkAO ) ) * smoothstep( 0.3, 0.8, rkUp ) - 0.14 * rkYpart, 0.3, 1.0 );   // >= 0.3: no puddle glint in every pit
#endif
`;
// roughness tweaks (after the library's roughness)
const FS_B = /* glsl */`
  // 太湖石: water-polished crests (satin) vs rough, chalky hollows; slight per-area variation
  // r6: + 5-20 cm breakup (no uniform satin)
  float rkRn5 = rkN( rkM * rkPo * 6.0 + 4.4 ), rkRn20 = rkN( rkPo * 16.0 + 1.7 );
  roughnessFactor = mix( roughnessFactor, mix( 0.86, 0.6, rkCrest ) + 0.08 * rkCav + 0.08 * ( rkM2 - 0.5 ) + 0.1 * ( rkRn5 - 0.5 ), rkIsT );
  roughnessFactor = mix( roughnessFactor, roughnessFactor * 1.06, rkCav * ( 1.0 - rkIsT ) );
  // r5 黄石: matte sandstone, rough partings, slightly smoother weathered crests (no library ORM any more)
  roughnessFactor = mix( roughnessFactor, 0.82 + 0.08 * ( rkM2 - 0.5 ) + 0.08 * rkYpart - 0.08 * rkCrest, step( 3.0, rkKind ) * step( rkKind, 5.0 ) );
  roughnessFactor = mix( roughnessFactor, 0.5, rkAlgF * 0.6 );                                  // slimy algae film
  roughnessFactor = mix( roughnessFactor, 0.6, step( 7.0, rkKind ) * step( rkKind, 9.0 ) );   // dressed granite
  roughnessFactor = mix( roughnessFactor, 0.95, step( 9.0, rkKind ) );
  roughnessFactor = mix( roughnessFactor, 0.93, max( rkMoss, rkSoilMoss ) );
  roughnessFactor = mix( roughnessFactor, roughnessFactor * 0.72, rkWalk );                    // r3b: polished by feet / hands
  roughnessFactor = mix( roughnessFactor, min( 1.0, roughnessFactor + 0.06 ), rkPit );          // r3b: gritty pit bottoms
  roughnessFactor = mix( roughnessFactor, max( roughnessFactor * 0.8, 0.4 ), rkDampW );   // r5: damp near the water, not glossy
  roughnessFactor = mix( roughnessFactor, 0.3, rkBand * 0.8 );
  roughnessFactor = mix( roughnessFactor, 0.2, rkSub );
${CT_FS_ROUGH}${JN_FS_ROUGH}${CJ_FS_ROUGH}  roughnessFactor = clamp( roughnessFactor, 0.04, 1.0 );
`;
// micro relief (after the library normal & wetness)
const FS_C = /* glsl */`
  {
    // the library's triplanar normal carries cup pits: pull it toward the geometry, then add our own relief
    vec3 rkGeoN = normalize( vNormal );
    #ifdef DOUBLE_SIDED
      rkGeoN *= faceDirection;
    #endif
    // r3b: fallen leaves from the library GRIME litter (mlGrowth = leaf cover) keep their own normals, no rock relief on them
    float rkLeafC = 0.0;
    #ifdef MLIB_GRIME
      rkLeafC = clamp( mlGrowth * 1.25, 0.0, 1.0 );
    #endif
    normal = normalize( mix( normal, rkGeoN, max( uRkQ.y, step( 7.0, rkKind ) ) * ( 1.0 - rkLeafC ) ) );
    float rkL1 = 1.0 - smoothstep( 0.18, 0.5, rkFw * 9.0 );
    float rkL2 = 1.0 - smoothstep( 0.18, 0.5, rkFw * 28.0 );
    float rkL3 = 1.0 - smoothstep( 0.18, 0.5, rkFw * 70.0 );
    float rkL4 = 1.0 - smoothstep( 0.18, 0.5, rkFw * 120.0 );
    float h = 0.0;
    vec3 rkG = vec3( 0.0 );   // r6 s6: exact object-space gradient of the fine relief (see rkNd / rkPerturb)
    if ( rkKind > 9.0 ) {
      h += 0.0035 * ( rkFbm( vRkW * 14.0 ) - 0.5 ) * rkL2 + 0.003 * ( rkN( vRkW * 90.0 ) - 0.5 ) * rkL3 + rkSoilMoss * ( 0.003 + 0.004 * ( rkN( vRkW * 60.0 ) - 0.3 ) * rkL3 );
      roughnessFactor = max( roughnessFactor, 0.8 );   // soil & moss stay matte in the rain (no film, no puddles)
    } else if ( rkKind > 7.0 ) {
      // 剁斧 tooling: fine parallel ridges (world-horizontal) + feldspar relief, worn on edges
      h += 0.00035 * ( rkN( rkPo * 170.0 + 5.0 ) - 0.5 ) * rkL4;
      h -= 0.0004 * smoothstep( 0.3, 0.7, abs( fract( vRkW.y * 90.0 + 2.0 * rkN( rkPo * 9.0 ) ) - 0.5 ) * 2.0 ) * ( 1.0 - smoothstep( 0.12, 0.3, rkFw * 90.0 ) ) * ( 1.0 - rkCrest );
      h += 0.0015 * ( rkFbm( rkPo * 12.0 ) - 0.5 ) * rkL1;
    } else if ( rkKind > 3.0 && rkKind < 5.0 ) {
      // r5 黄石 (art#25): beds stand proud / recede bed by bed (differential weathering), recessed partings, fine laminae,
      // sandstone grain
      h += ( rkH( vec3( rkYid, 6.2, 0.7 ) ) - 0.5 ) * 0.01 * rkL1;
      h -= 0.007 * rkYpart * rkL1;
      // (r5: a per-cell tilted-plane facet bump was tried here: its cell borders read as a crackle / tile network; the
      // fracture facets are real geometry now, see shapes.js yellowSpec)
      // r6 s6: the fine terms as analytic gradients (rkG), see rkNd
      if ( rkL2 > 0.001 ) {
        vec4 yl = rkNd( vec3( rkPo.y * 34.0, rkPo.x * 3.0 + rkPo.z * 1.3, rkPo.z * 3.0 ) );
        float ylt = clamp( ( yl.x - 0.55 ) / 0.35, 0.0, 1.0 );
        rkG -= 0.0025 * 6.0 * ylt * ( 1.0 - ylt ) / 0.35 * vec3( 3.0 * yl.z, 34.0 * yl.y, 1.3 * yl.z + 3.0 * yl.w ) * rkL2;   // laminae
        rkG += 0.003 * 24.0 * rkFbmD( rkPo * 24.0 ).yzw * rkL2;
      }
      if ( rkL3 > 0.001 ) rkG += 0.0018 * 80.0 * ( rkNd( rkM * rkPo * 80.0 ).yzw * rkM ) * rkL3;
      if ( rkL4 > 0.001 ) rkG += 0.0006 * 260.0 * ( rkNd( rkM * rkPo * 260.0 ).yzw * rkM ) * rkL4;                    // grain
    } else {
      float rkSteep = 1.0 - smoothstep( 0.35, 0.85, abs( rkNw.y ) );
      float rkHol = 1.0 - smoothstep( 0.25, 0.75, rkAO );                    // pocks / cups only inside hollows
      // r6 s6 (a5-detail#0 'crosshatch / stepped cells'): every 太湖石 relief term is an exact per-pixel gradient (rkG,
      // object space; rkNd / rkFbmD / mask gradients from FS_A) instead of a height differentiated per 2x2 quad
      rkG += 0.064 * uRkAoK.z * rkFbmD( rkPo * 8.0 ).yzw * rkL1 * rkDb( 1 );   // r7: x uRkAoK.z (soft 12 cm cloud bumps = the 'smoke' / 'cloud mottling' under the overcast key)
      // vertical solution flutes (karren), 1-2 cm: rounded grooves between sharp ribs, on steep faces, in patches
      // r6 s2: fewer, fainter fine flutes (the 1.7-4 cm combed rows read as brushed metal on 冠云 at 1.5 m)
      float rkFlP = smoothstep( 0.5, 0.78, rkN( rkPo * 1.7 + 5.0 ) ) * rkSteep;
      if ( rkL2 > 0.001 ) {
        if ( rkFlP > 0.001 ) {
          vec4 f1 = rkNd( vec3( rkPo.x * 26.0, rkPo.y * 3.2, rkPo.z * 26.0 ) );
          rkG -= 0.0068 * sign( 2.0 * f1.x - 1.0 ) * f1.yzw * vec3( 26.0, 3.2, 26.0 ) * rkFlP * rkL2 * rkDb( 2 );
          if ( rkL3 > 0.001 ) {
            vec4 f2 = rkNd( vec3( rkPo.x * 58.0 + 2.0, rkPo.y * 6.0, rkPo.z * 58.0 ) );
            rkG -= 0.0024 * sign( 2.0 * f2.x - 1.0 ) * f2.yzw * vec3( 58.0, 6.0, 58.0 ) * rkFlP * rkL3 * rkDb( 2 );
          }
        }
        if ( rkFlP < 0.999 ) rkG += 0.003 * rkFbmD( vec3( rkPo.x * 16.0, rkPo.y * 4.5, rkPo.z * 16.0 ) ).yzw * vec3( 16.0, 4.5, 16.0 ) * rkL2 * ( 1.0 - rkFlP ) * rkDb( 2 );
      }
      // r6 s2 (a5-reqs#3 '皱 crease and fold detail at 5-20 cm with ridged noise'): wandering knife creases 4-8 cm apart -
      // sharp crests, rounded hollows - over every face, stronger in patches; the geometry carries the 15-30 cm folds
      // (rkK1 / rkK2 / rkKp: FS_A, 太湖石 kind only - shoots / pebbles get none)
      rkG += ( 0.0126 * rkK1 * rkK1 * rkK1G * rkL1 + 0.0048 * rkK2 * rkK2 * rkK2G * rkL2 ) * rkKp * ( 1.0 - 0.5 * rkFlP ) * uRkAoK.w * rkDb( 4 );   // r7: x uRkAoK.w (crisp 皱 creases)
      rkG -= 0.0045 * rkScG * rkDb( 8 );                                     // solution cups (r6 s4: sparse rkCups, crisp rims; fix2: fix1's .0075 steep bowls reverted = 'glossy blisters')
      if ( rkL2 * rkHol > 0.001 ) {                                          // solution cups, hollows only
        vec4 c15 = rkNd( rkM * rkPo * 15.0 + 7.0 ); float t15 = clamp( ( c15.x - 0.62 ) / 0.28, 0.0, 1.0 );
        rkG -= 0.0022 * 6.0 * t15 * ( 1.0 - t15 ) / 0.28 * 15.0 * ( c15.yzw * rkM ) * rkL2 * rkHol * rkDb( 8 );
      }
      if ( rkL3 > 0.001 ) {
        rkG += 0.0012 * 75.0 * ( rkNd( rkM * rkPo * 75.0 ).yzw * rkM ) * rkL3 * rkDb( 32 );
        if ( rkHol > 0.001 ) {                                               // tiny solution pocks, hollows only
          vec4 n48 = rkNd( rkM * rkPo * 48.0 + 2.0 ); float t48 = clamp( ( n48.x - 0.7 ) / 0.2, 0.0, 1.0 );
          rkG -= 0.002 * 30.0 * t48 * ( 1.0 - t48 ) * 48.0 * ( n48.yzw * rkM ) * rkL3 * rkHol * rkDb( 16 );
        }
      }
      if ( rkL4 > 0.001 ) rkG += 0.0006 * 190.0 * ( rkNd( rkM * rkPo * 190.0 ).yzw * rkM ) * rkL4 * rkDb( 32 );   // limestone grain
      // r3b: crisp 弹窝 pits with knife rims (masks from FS_A), sugary grain; worn smooth where walked / handled
      rkG += ( - 0.0024 * rkPitG + 0.00015 * rkPitRG ) * rkDb( 16 );
      float rkL420 = 1.0 - smoothstep( 0.18, 0.5, rkFw * 420.0 );
      if ( rkL420 > 0.001 ) rkG += 0.00035 * 420.0 * ( rkNd( rkM * rkPo * 420.0 ).yzw * rkM ) * rkL420 * rkDb( 32 );
      // r6 (a5-detail#0): 2-5 cm erosion ridging (sharp crests, stretched down the fall line, in patches) and the sub-cm
      // solution pitting (rkMicroP, FS_A)
      float rkErP = smoothstep( 0.45, 0.75, rkN( rkPo * 2.3 + 6.0 ) ) * rkL2;
      if ( rkErP > 0.001 ) {
        vec4 er = rkNd( vec3( rkPo.x * 34.0, rkPo.y * 13.0, rkPo.z * 34.0 ) + rkFbm( rkPo * 5.0 ) * 1.4 );
        float rkEr = 1.0 - abs( 2.0 * er.x - 1.0 );
        rkG -= 0.0052 * rkEr * sign( 2.0 * er.x - 1.0 ) * er.yzw * vec3( 34.0, 13.0, 34.0 ) * rkErP * rkDb( 64 );   // d( .0013 Er^2 )
      }
      rkG -= 0.0007 * rkMicroPG * rkDb( 64 );   // r6 fix2: round-1 1.5-3 mm pits (fix1's 4-8 mm camouflage pits reverted)
      rkG *= 1.0 - 0.6 * rkWalkC;
    }
    h += rkMoss * ( 0.004 + 0.004 * ( rkMt - 0.5 ) * rkMlod + 0.0015 * rkN( rkPo * 220.0 ) * rkL4 );
    // r6 s6: smooth terms (h) differentiated per quad + the fine relief's exact gradient through the per-triangle Jacobian
    float rkBs = uRkP.z * ( 1.0 - rkLeafC );
    vec3 rkDox = dFdx( rkPo ), rkDoy = dFdy( rkPo );
    normal = rkPerturb( - vViewPosition, normal, ( dFdx( h ) + dot( rkG, rkDox ) ) * rkBs, ( dFdy( h ) + dot( rkG, rkDoy ) ) * rkBs, faceDirection );
    // r7 fix3 (verifier r7v_rt_2 R3c: featClose at 1.2 m = blurry cloud mottling, no grain): a sugary limestone GRAIN (2.5-6 mm
    // sharp-crested grains) whose normal only shades the DIFFUSE light - the specular / sky reflection keeps the normal above, so
    // it cannot add a glint (every relief boost on the shared normal raised featStone glints: r6 fix1, r7 d3 / a9 / fix1 folds).
    // Side-facing skin only (crowns keep their soft look), fades on the true pixel footprint, darken-biased (bright side x w).
    if ( uRkGr.x > 0.0 && rkIsRock > 0.5 ) {
      float rkGs = 1.0 - smoothstep( uRkGr.z, uRkGr.z + 0.3, abs( rkNw.y ) );
      float rkGa = 1.0 - smoothstep( 0.18, 0.5, rkFp * 170.0 ), rkGb = 1.0 - smoothstep( 0.18, 0.5, rkFp * 400.0 );
      if ( rkGs * rkGa > 0.001 ) {
        vec4 g1 = rkNd( rkM * rkPo * 170.0 + 11.0 ), g2 = rkNd( rkM * rkPo * 400.0 + 5.0 );
        // ridged grains: d|2n - 1| = 2 sign(2n - 1) dn  (sharp crests, rounded pores)
        vec3 rkGG = 0.0009 * 170.0 * 2.0 * sign( 2.0 * g1.x - 1.0 ) * ( g1.yzw * rkM ) * rkGa
                  + 0.0004 * 400.0 * 2.0 * sign( 2.0 * g2.x - 1.0 ) * ( g2.yzw * rkM ) * rkGb * uRkGr.y;
        rkGG *= rkGs * uRkGr.x * ( 1.0 - rkLeafC ) * ( 1.0 - max( rkMoss, rkSoilMoss ) );
        vec3 rkNG = rkPerturb( - vViewPosition, normal, dot( rkGG, rkDox ), dot( rkGG, rkDoy ), faceDirection );
        // uRkGrS.w = 1: FIRST-ORDER shading change only (n - grad, not renormalised): zero-mean and symmetric, so the local
        // median of the surface is kept (the renormalised normal darkens every tilt by its cosine: median -3.5 levels round
        // the old relief's near-threshold px = glint share +.02-.03 pp)
        if ( uRkGrS.w > 0.5 ) {
          vec3 rkGv = vec3( 0.0 );   // degenerate frame: no grain
          vec3 rkDx = dFdx( - vViewPosition ), rkDy = dFdy( - vViewPosition );
          vec3 rkNf = normalize( cross( rkDx, rkDy ) ); rkNf *= sign( dot( rkNf, normal ) ) + step( 0.0, - abs( dot( rkNf, normal ) ) );
          vec3 rkR1 = cross( rkDy, rkNf ), rkR2 = cross( rkNf, rkDx ); float rkDt = dot( rkDx, rkR1 );
          if ( abs( rkDt ) > 1e-14 ) rkGv = ( dot( rkGG, rkDox ) * rkR1 + dot( rkGG, rkDoy ) * rkR2 ) / rkDt;
          rkNG = normal - rkGv;
        }
        vec3 rkUpV = normalize( ( viewMatrix * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz );
        float rkGi = 0.5 * ( dot( rkNG, rkUpV ) - dot( normal, rkUpV ) ) / max( 0.5 + 0.5 * dot( normal, rkUpV ), 0.3 );
        float rkGd = 0.0;
        #if NUM_DIR_LIGHTS > 0
        {
          vec3 rkLs = vec3( 0.0 );
          for ( int i = 0; i < NUM_DIR_LIGHTS; i ++ ) rkLs += directionalLights[ i ].direction * dot( directionalLights[ i ].color, vec3( 0.2126, 0.7152, 0.0722 ) );
          float rkLl = length( rkLs );
          if ( rkLl > 1e-6 ) { rkLs /= rkLl; float rkN0 = dot( normal, rkLs ); rkGd = ( dot( rkNG, rkLs ) - rkN0 ) / max( rkN0, 0.3 ); }
        }
        #endif
        rkGrM = 1.0 + vec2( rkGd, rkGi ) * mix( vec2( 1.0 ), vec2( uRkGr.w ), step( 0.0, vec2( rkGd, rkGi ) ) );
        rkGrM = clamp( rkGrM, 0.6, 1.0 + 0.1 * uRkGr.w );
        rkGrS = mix( vec2( 1.0 ), min( rkGrM, vec2( 1.0 ) ), uRkGrS.x ) * ( 1.0 - uRkGrS.z * uRkGr.x * rkGs );   // shadowing-masking of the specular by the grain relief (only ever darker)
        // the darken-biased grain lowered the mean (and the 31 px local median) by ~2 %: the existing sparkle pixels then stood
        // further above their surroundings (glint share +.01-.05 pp). A flat lift by the expected mean loss keeps the
        // surface's tone (no new white: the lit grain sides stay within +5 %)
        rkGrM += uRkGrS.y * uRkGr.x * rkGs * ( 1.0 - rkLeafC ) * ( 1.0 - max( rkMoss, rkSoilMoss ) );
      }
    }
    // r5 wet look (art#1 / detail#1): while it rains, a satin film on up-facing and windward faces (~0.4: the overcast sun's
    // highlight on 0.3 read as white plastic blobs), damp satin ~0.5-0.6 on the other faces; never a glossy white film outside real puddles / the water line (the library film,
    // runnels and hollows go to 0.14-0.2, which read as white plastic on sculpted rock)
    float rkUpF = smoothstep( 0.35, 0.85, rkNw.y );
    // r6 (a5-art#0 / detail#0): the r5 film (0.45 tops / 0.6 sides everywhere) read as uniform satin wax. Now only the crowns
    // (up-facing, flat-or-convex) and the drip lines below lips / run-off paths hold a film (0.34-0.45); the sides stay
    // matte-damp (~0.7), hollows / pits rough; 5-20 cm breakup everywhere
    float rkCrown = smoothstep( 0.62, 0.92, rkNw.y ) * smoothstep( 0.42, 0.6, rkCv );   // real crowns only (bulge tops on a column read as satin bands)
    float rkDripL = clamp( rkStain * 1.6, 0.0, 1.0 ) * ( 1.0 - rkUpF );
    // r6 fix2 (client: 'the strange white reflections are back'; verifier 2: glints > local median +35 featStone 0.46 -> 1.29 %,
    // cliff 0.07 -> 0.48 %): fix1's crown film on the perturbed normal + glossy runnels + .29 floor removed; round-1 film
    // strengths, and wet limestone never below ~0.45 (the bright overcast sky / horizon makes white rims below that)
    float rkFilmR = 0.72 - 0.3 * rkCrown - 0.22 * rkDripL - 0.06 * smoothstep( 1.0, 1.18, rkWindW )
                  + 0.16 * ( rkRn5 - 0.5 ) + 0.1 * ( rkRn20 - 0.5 ) * rkL1 + 0.1 * rkCav + 0.06 * rkPit + 0.05 * rkMicroP;
    rkFilmR = mix( clamp( rkFilmR, 0.46, 0.88 ), rkFilmR, 1.0 - rkIsT );   // r6 fix2: floor .46 (round 1 .32, fix1 .29 = white glints)
    rkFilmR = mix( rkFilmR, mix( 0.6, 0.45, max( rkUpF, smoothstep( 1.0, 1.18, rkWindW ) * 0.55 ) ) + 0.1 * ( rkM2 - 0.5 ) + 0.1 * rkCrest, 1.0 - rkIsT );   // other kinds: r5 film
    float rkWetOn = smoothstep( 0.1, 0.6, rkWetX ) * rkIsRock * ( 1.0 - max( rkMoss, rkSoilMoss ) );
    // r6 s3 (a5-reqs#3 'darken exposed rain-facing faces a further ~20 % under rain'): the soaked up-facing / windward
    // limestone (water film in the pores) - the hill tops read as the palest surfaces in the rain (hill_14)
    diffuseColor.rgb *= 1.0 - 0.31 * rkWetOn * rkIsT * max( rkUpF, 0.12 * smoothstep( 1.0, 1.18, rkWindW ) );   // r6 fix1: soaked tops -.22 -> -.31 (hillSW block by the stair read as pale plaster, 96 sRGB); windward sides -.13 -> -.04 (the north / hall side of 冠云 is windward: soaked + north film + no sun fill = black obsidian, t5)   // r6 fix1: windward sides .6 -> .35 (the north / hall side of 冠云 is windward: soaked + north film + no sun fill = black)
    #ifdef MLIB_WET
    // r6 fix1 (verifier I2 'milky smoke-like patches' on the cliff / hill blocks): faces the rain-occlusion map shelters stayed
    // DRY (albedo ~0.16 vs ~0.09 soaked) with a soft swirly wet / dry boundary = pale milky smoke on the dark wet rock. In a
    // garden in steady drizzle sheltered limestone is still damp (humidity, wicking, splash): the porous darkening gets a
    // floor (soak >= .6 of the garden wetness) - re-applied on top of the library's own soak (approximated from rkWetX)
    {
      float rkPw = 0.63 * pow( mlWet.y, 0.8 ) * rkPorK * rkIsRock;
      float rkSoakA = smoothstep( 0.0, 0.75, rkWetX ) * 0.93;
      float rkSoakF = max( rkSoakA, uRkW2.w * smoothstep( 0.1, 0.7, mlWetness * mlWetGlobal ) );   // r6 fix2: floor share now uRkW2.w
      diffuseColor.rgb *= ( 1.0 - rkPw * rkSoakF ) / max( 1.0 - rkPw * rkSoakA, 0.3 );
    }
    #endif
    // floor 0.3 on rock; low only in real standing water (puddle core), the slime band at the water line and under water
    float rkLowOK = max( smoothstep( 0.55, 0.9, mlPud ), max( rkSub, rkBand * 0.6 ) );
    // set, not min(): the library hollow film (0.2-0.3) read as white plastic; puddle cores / water line keep theirs
    roughnessFactor = mix( mix( roughnessFactor, rkFilmR, rkWetOn ), roughnessFactor, rkLowOK );
    roughnessFactor = max( roughnessFactor, mix( 0.45, 0.05, rkLowOK ) * rkIsRock );   // r6 fix2: .29 -> .45 (no white rims under the overcast)
${CT_FS_WETR}${JN_FS_N}  }
`;

// r6 (a5-arch#1): porch-lamp fill, shared by every rock material (rockery.js picks the lamps near 冠云 and updates them)
export const ROCK_FILL = {
  uRkFillP: { value: [0, 1, 2, 3].map(() => new THREE.Vector4(0, -100, 0, 0)) },
  uRkFillC: { value: [0, 1, 2, 3].map(() => new THREE.Color(0, 0, 0)) },
  uRkFillK: { value: 0 },
  uRkDbg: { value: 0 },   // r6 s5: debug bitmask (window.__rkDbg / ?rkdbg=n)
  uRkW2: { value: new THREE.Vector4(0.85, 0.65, 2.0, 0.6) },   // r6 fix1: porosity scale vertical / overhang, sky-fill floor (x up irradiance; t7: .5 never engaged, 2 = 71 sRGB on the hall side); w: fix2 = damp-floor share for rain-sheltered rock (fix1 .6; the crown film that used w is gone)
};

// terrain height field for the soil line (one shared half-float texture, ~12 cm texels over the garden)
let GROUND_T = null;
const GROUND_B = new THREE.Vector4();
/** r5: build the ground texture in ~100 ms slices (ctx.yield between rows) BEFORE the materials are made, so the
 *  module's synchronous build prefix stays < 200 ms (CONTRACT 11.9). groundTexture() then returns the cached one. */
export async function prepareGround(ctx) {
  if (GROUND_T) return GROUND_T;
  const y = ctx.yield ? () => ctx.yield() : () => new Promise((r) => setTimeout(r, 0));
  return groundTexture(ctx, y);
}
/** r7 s3 contact: CPU bilinear read of the soil-line ground grid (analytic groundHeight, 12 cm); null before prepareGround */
export function groundGridAt(x, z) {
  if (!GROUND_T) return null;
  const W = GROUND_T.image.width, H = GROUND_T.image.height, D = GROUND_T.image.data;
  const fx = (x - GROUND_B.x) * GROUND_B.z * W - 0.5, fz = (z - GROUND_B.y) * GROUND_B.w * H - 0.5;
  const i0 = Math.max(0, Math.min(W - 2, Math.floor(fx))), j0 = Math.max(0, Math.min(H - 2, Math.floor(fz)));
  const tx = Math.max(0, Math.min(1, fx - i0)), tz = Math.max(0, Math.min(1, fz - j0));
  const h = (i, j) => THREE.DataUtils.fromHalfFloat(D[(i + W * j) * 2]);
  return (h(i0, j0) * (1 - tx) + h(i0 + 1, j0) * tx) * (1 - tz) + (h(i0, j0 + 1) * (1 - tx) + h(i0 + 1, j0 + 1) * tx) * tz;
}
function groundTexture(ctx, yieldFn) {
  if (GROUND_T) return GROUND_T;
  if (yieldFn) return groundTextureAsync(ctx, yieldFn);
  return groundTextureSync(ctx);
}
function groundTextureSync(ctx) {
  const it = groundSteps(ctx);
  let r = it.next();
  while (!r.done) r = it.next();
  return r.value;
}
async function groundTextureAsync(ctx, yieldFn) {
  const it = groundSteps(ctx);
  let r = it.next(), t0 = performance.now();
  while (!r.done) {
    if (performance.now() - t0 > 90) { await yieldFn(); t0 = performance.now(); }
    r = it.next();
  }
  return r.value;
}
function* groundSteps(ctx) {
  const { GARDEN, groundHeight } = ctx.layout;
  const pad = 2, x0 = GARDEN.minX - pad, z0 = GARDEN.minZ - pad, ex = GARDEN.maxX - GARDEN.minX + 2 * pad, ez = GARDEN.maxZ - GARDEN.minZ + 2 * pad;
  const W = Math.ceil(ex / 0.12), H = Math.ceil(ez / 0.12);
  // r3b: G = foot / hand traffic: 1 at a path edge, fading 0.75 m beyond it (stones by the walks get worn tops)
  const traffic = new Float32Array(W * H);
  const reach = 0.75;
  for (const P of ctx.layout.PATHS || []) {
    const hw = (P.width ?? 1) / 2;
    for (let s = 0; s + 1 < P.pts.length; s++) {
      yield 0;
      const [ax, az] = P.pts[s], [bx, bz] = P.pts[s + 1];
      const dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz || 1;
      const m = hw + reach;
      const i0 = Math.max(0, Math.floor((Math.min(ax, bx) - m - x0) / ex * W)), i1 = Math.min(W - 1, Math.ceil((Math.max(ax, bx) + m - x0) / ex * W));
      const j0 = Math.max(0, Math.floor((Math.min(az, bz) - m - z0) / ez * H)), j1 = Math.min(H - 1, Math.ceil((Math.max(az, bz) + m - z0) / ez * H));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const px = x0 + (i + 0.5) * ex / W, pz = z0 + (j + 0.5) * ez / H;
        const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / L2));
        const d = Math.hypot(px - ax - dx * t, pz - az - dz * t) - hw;
        const v = 1 - THREE.MathUtils.smoothstep(d, 0, reach);
        if (v > traffic[i + W * j]) traffic[i + W * j] = v;
      }
    }
  }
  const data = new Uint16Array(W * H * 2);
  for (let j = 0; j < H; j++) {
    if ((j & 7) === 0) yield 0;
    for (let i = 0; i < W; i++) {
      data[(i + W * j) * 2] = THREE.DataUtils.toHalfFloat(groundHeight(x0 + (i + 0.5) * ex / W, z0 + (j + 0.5) * ez / H));
      data[(i + W * j) * 2 + 1] = THREE.DataUtils.toHalfFloat(traffic[i + W * j]);
    }
  }
  GROUND_T = new THREE.DataTexture(data, W, H, THREE.RGFormat, THREE.HalfFloatType);
  GROUND_T.magFilter = GROUND_T.minFilter = THREE.LinearFilter; GROUND_T.wrapS = GROUND_T.wrapT = THREE.ClampToEdgeWrapping;
  GROUND_T.generateMipmaps = false; GROUND_T.needsUpdate = true; GROUND_T.name = 'rockery_ground';
  GROUND_B.set(x0, z0, 1 / ex, 1 / ez);
  return GROUND_T;
}

function injectBefore(src, anchors, code) {
  for (const a of anchors) if (src.includes(a)) return src.replace(a, code + '\n' + a);
  return null;
}

/**
 * Patch a (cloned) library material with the rock shading. The generated code is identical for every rock material
 * (kind comes from the vertex attribute), so all rocks share one shader program per (instanced / not) variant.
 * opts: { moss, stain, bump, lichen, soften, libNormal, albedo, mossColor, porosity, wetRough, patina, biofilm, crevMoss, north }
 */
/**
 * GROUND step 3 for LIBRARY stone (?ctjunction, DEFAULT OFF): plinths / steps / kerbs of the hill pavilion (pavilions.js graniteHex)
 * on the soil. Chains the library's onBeforeCompile on THIS clone only (the library program text of every other clone is
 * untouched). Every ground read is in the VERTEX stage (terrain height + slope from the soil-line grid, the ground's albedo 8 cm out
 * from the contact field) -> +0 fragment samplers; the blend weight is contact/junction.js ctJunction (cls by name).
 */
const JNL_VS_DECL = `
uniform sampler2D uRkGround;
uniform vec4 uRkGB;
uniform sampler2D uCtAlb;
uniform vec4 uCtB;
uniform float uCtOn;
varying vec3 vJnW; varying vec3 vJnN; varying vec3 vJnGN; varying float vJnH; varying vec4 vJnGc;
`;
const JNL_VS = `
  {
    vec4 jnP = vec4( transformed, 1.0 ); vec3 jnNo = objectNormal;
    #ifdef USE_INSTANCING
      jnP = instanceMatrix * jnP; jnNo = mat3( instanceMatrix ) * jnNo;
    #endif
    vJnW = ( modelMatrix * jnP ).xyz; vJnN = normalize( mat3( modelMatrix ) * jnNo );
    vec2 jnUv = ( vJnW.xz - uRkGB.xy ) * uRkGB.zw, jnE = 0.18 * uRkGB.zw;
    vJnH = vJnW.y - texture2D( uRkGround, jnUv ).r;
    float jnGx = texture2D( uRkGround, jnUv + vec2( jnE.x, 0.0 ) ).r - texture2D( uRkGround, jnUv - vec2( jnE.x, 0.0 ) ).r;
    float jnGz = texture2D( uRkGround, jnUv + vec2( 0.0, jnE.y ) ).r - texture2D( uRkGround, jnUv - vec2( 0.0, jnE.y ) ).r;
    vJnGN = normalize( vec3( - jnGx / 0.36, 1.0, - jnGz / 0.36 ) );
    float jnNl = length( vJnN.xz );
    vJnGc = texture2D( uCtAlb, ( vJnW.xz + ( jnNl > 0.05 ? vJnN.xz / jnNl : vec2( 0.0 ) ) * 0.08 - uCtB.xy ) * uCtB.zw ); vJnGc.a *= uCtOn;
  }
`;
const JNL_FS_DECL = () => '#ifdef CT_JN\n' + JUNCTION_GLSL + `
varying vec3 vJnW; varying vec3 vJnN; varying vec3 vJnGN; varying float vJnH; varying vec4 vJnGc;
float jnA = 0.0;
#endif
`;
const JNL_FS_COL = `
#ifdef CT_JN
  jnA = ctJunction( vJnH, vJnN.y, vJnW, CT_JN_CLS, 0.0 ) * step( 0.5, vJnGc.a );
  diffuseColor.rgb = mix( diffuseColor.rgb, vJnGc.rgb * mix( 0.86, 1.08, ctJnNoise( vJnW * 16.0 + 2.3 ) ), jnA );
#endif
`;
const JNL_FS_R = `
#ifdef CT_JN
  roughnessFactor = mix( roughnessFactor, 0.9, jnA );
#endif
`;
const JNL_FS_N = `
#ifdef CT_JN
  normal = normalize( mix( normal, normalize( ( viewMatrix * vec4( vJnGN, 0.0 ) ).xyz ), jnA ) );
#endif
`;
export function applyJunctionLib(mat, ctx, clsName = 'granite') {
  if (!JN || !mat || mat.userData.ctJnLib) return mat;
  const cls = { taihu: 0, yellow: 1, granite: 2, plinth: 3, tree: 4 }[clsName] ?? 2;
  mat.userData.ctJnLib = clsName;
  mat.userData.pmJunction = { cls, name: clsName };   // PT side (parity groundpt.js) reads the same marker
  const prev = mat.onBeforeCompile, prevKey = mat.customProgramCacheKey;
  const U = { uRkGround: { value: groundTexture(ctx) }, uRkGB: { value: GROUND_B }, uCtAlb: CONTACT.albedo, uCtB: { value: CONTACT.bounds }, uCtOn: CONTACT.on, ...JUNCTION_UNIFORMS };
  mat.onBeforeCompile = function (shader, renderer) {
    if (prev && prev !== THREE.Material.prototype.onBeforeCompile) prev.call(this, shader, renderer);
    if (mat.userData.ctJnOff || (this !== mat && this?.userData?.ctJnOff)) return;   // a PT capture copy (this) can opt out: parity applies the junction per hit
    const vs = shader.vertexShader, fs = shader.fragmentShader;
    const iP = vs.indexOf('#include <project_vertex>'), iC = fs.indexOf('#include <color_fragment>'), iR = fs.indexOf('#include <roughnessmap_fragment>'), iN = fs.indexOf('#include <normal_fragment_maps>');
    if (iP < 0 || iC < 0 || iR < 0 || iN < 0) { console.warn('[contact] junction: library anchors missing on ' + mat.name); return; }
    Object.assign(shader.uniforms, U);
    shader.defines = shader.defines || {}; shader.defines.CT_JN = 1; shader.defines.CT_JN_CLS = cls;
    shader.vertexShader = JNL_VS_DECL + vs.replace('#include <project_vertex>', '#include <project_vertex>\n' + JNL_VS);
    shader.fragmentShader = JNL_FS_DECL() + fs
      .replace('#include <color_fragment>', '#include <color_fragment>\n' + JNL_FS_COL)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n' + JNL_FS_R)
      .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\n' + JNL_FS_N);
  };
  mat.customProgramCacheKey = function () {
    const base = prevKey && prevKey !== THREE.Material.prototype.customProgramCacheKey ? prevKey.call(this) : '';
    return base + '|jnlib' + cls + (mat.userData.ctJnOff ? 'off' : '');
  };
  mat.needsUpdate = true;
  return mat;
}

export function patchRock(mat, ctx, opts = {}) {
  const uniforms = {
    uRkWaterY: { value: ctx.layout.WATER_Y },
    uRkP: { value: new THREE.Vector4(opts.moss ?? 1, opts.stain ?? 1, opts.bump ?? 1, opts.lichen ?? 1) },
    uRkQ: { value: new THREE.Vector4(opts.soften ?? 0, opts.libNormal ?? 0.5, opts.albedo ?? 1, opts.grainOff ?? 0) },
    ...(RK_OCT_U ? { uRkOct: { value: ctx.quality?.rockOctaves ?? 2 } } : {}),
    uRkMoss: { value: new THREE.Color(...(opts.mossColor || [0.05, 0.075, 0.018])) },
    uRkR: { value: new THREE.Vector4(opts.patina ?? 0.8, opts.biofilm ?? 1, opts.crevMoss ?? 0.8, opts.north ?? 1) },   // r3b: z crevice moss, w north-face growth
    uRkGround: { value: groundTexture(ctx) },
    uRkGB: { value: GROUND_B },
    uRkNight: ctx.env?.uniforms?.uNight || { value: 0 },                  // shared objects: updated by the core every frame
    uRkWind: ctx.env?.uniforms?.uWind || { value: new THREE.Vector4(1, 0, 0, 0) },
    uRkWk: { value: new THREE.Vector4(opts.walkGate?.[0] ?? 0, opts.walkGate?.[1] ?? 0.35, opts.walkGate?.[2] ?? 0.55, 0) },
    uRkGr: { value: new THREE.Vector4(...(opts.grain || [0, 0.6, 0.55, 0.25])) },   // r7 fix3: diffuse-only grain, 冠云 only (?rkgr)
    uRkGrS: { value: new THREE.Vector4(...(opts.grainSpec || [0, 0, 0, 0])) },   // r7 fix3: grain micro-shadow on the specular (darken only), mean compensation; ?rkgrs   // r7 fix2: ?rkwk=0 = r6
    uRkAoK: { value: new THREE.Vector4(opts.aoK?.[0] ?? 0, opts.aoK?.[1] ?? 0, opts.fbm ?? 1, opts.crease ?? 1) },   // r7: z soft fbm bump scale, w crease relief scale (1, 1 = r6)   // r7 (R3b): baked-AO response reach for sky (x) / direct (y) light, 0 = the r6 curves
    uRkFloor: { value: opts.skyFloor ?? 0 },   // r6 fix1: final4 with the floor on every rock lifted the hill / cliff north faces to pale blue-grey (cliff 66 -> 91 sRGB)
    ...ROCK_FILL,
    ...(CT_ON ? { ...CT_ROCK, uCtMat: { value: opts.contact ?? 1 }, uCtAlb: CONTACT.albedo, uCtB: { value: CONTACT.bounds }, uCtOn: CONTACT.on } : {}),
    ...(JN ? JUNCTION_UNIFORMS : {}),
  };
  mat.userData.rkUniforms = uniforms;
  const prev = mat.onBeforeCompile;
  const prevKey = mat.customProgramCacheKey;
  let warned = false;
  mat.onBeforeCompile = function (shader, renderer) {
    if (prev && prev !== THREE.Material.prototype.onBeforeCompile) prev.call(this, shader, renderer);
    // a PT capture copy compiled through this hook (this !== mat) with userData.ctJnOff: no RT junction (parity applies it per hit)
    const jnOff = mat.userData.ctJnOff || (this !== mat && !!this?.userData?.ctJnOff);
    if (JN && !jnOff) {   // GROUND step 3 (guarded per material)
      shader.defines = shader.defines || {}; shader.defines.CT_JN = 1;
      const tg = this || mat; tg.defaultAttributeValues = Object.assign({}, tg.defaultAttributeValues, { aRkSz: [0] });   // meshes without the size: 1 m
    }
    if (CJ && !jnOff) {   // ROCK JOINS: from the first compile (the data arrive later as a uniform + attributes: no recompile)
      shader.defines.CT_JOIN = 1; Object.assign(shader.uniforms, CJ_UNIFORMS);
      // meshes without aJoin / aJoinBase (rubble, pebbles, far LOD) must read 0, never a stale generic attribute value
      const tgt = this || mat; tgt.defaultAttributeValues = Object.assign({}, tgt.defaultAttributeValues, { aJoin: [0, 0, 0, 0], aJoinBase: [0] });
    }
    const jnReg = JN_L2 && !jnOff && mat.userData.ctJnLvl === 2 ? ctx.registry?.mtGroundAt : null;
    if (jnReg && jnReg.glsl && shader.fragmentShader.includes('#include <common>')) {
      shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\n' + jnReg.glsl);
      Object.assign(shader.uniforms, jnReg.uniforms); shader.defines.CT_JN_GA = 1;
    }
    let fs = shader.fragmentShader;
    const a = injectBefore(fs, ['#include <metalnessmap_fragment>', '#include <normal_fragment_begin>'], FS_A + FS_B);
    if (!a) { if (!warned) { console.warn('[rockery] could not patch material', mat.name); warned = true; } return; }
    fs = a;
    fs = injectBefore(fs, ['#include <emissivemap_fragment>', '#include <lights_physical_fragment>'], FS_C) || fs;
    // baked occlusion: attenuates sky/IBL light, and direct light deep inside holes and caves (soft shadow maps leak there)
    // r5: softer (0.16 -> 0.3 floor; GTAO / GI add their own occlusion: the triple darkening made black blotches)
    // r6 (a5-art#0 'cavities in deep shadow'): the deep pockets / through-holes go dark (floor 0.3 -> 0.1 below AO ~0.15),
    // shallow cups (AO > 0.5) are untouched (no black blotches: the albedo is not blackened, see FS_A)
    fs = injectBefore(fs, ['#include <aomap_fragment>'], `{ float rkI = mix( 0.1, 1.0, smoothstep( 0.03, mix( 0.62, 1.0, uRkAoK.x * rkIsRock ), rkAO ) ); reflectedLight.indirectDiffuse *= rkI * rkMAO; reflectedLight.indirectSpecular *= mix( 0.15, 1.0, rkI ) * rkMAO * rkMAO;
      float rkD = mix( 0.18, 1.0, smoothstep( 0.03, mix( 0.42, 1.0, uRkAoK.y * rkIsRock ), rkAO ) ); reflectedLight.directDiffuse *= rkD; reflectedLight.directSpecular *= rkD;
      // r5 (art#1): at night the moon-blue sky turned the wet rock into cobalt wax: desaturate / cap the sky reflection and
      // part of the sky fill on natural stone (the moon key itself is untouched)
      float rkNn = uRkNight * rkIsRock;
      vec3 rkIs = reflectedLight.indirectSpecular, rkId = reflectedLight.indirectDiffuse;
      reflectedLight.indirectSpecular = mix( rkIs, vec3( dot( rkIs, vec3( 0.2126, 0.7152, 0.0722 ) ) ), 0.65 * rkNn ) * ( 1.0 - 0.45 * rkNn );
      reflectedLight.indirectDiffuse = mix( rkId, vec3( dot( rkId, vec3( 0.2126, 0.7152, 0.0722 ) ) ), 0.4 * rkNn );
      // r6 fix1 (verifier I2 'hall-facing side of 冠云 = near-black glossy obsidian, mean 54 / p10 17'): core lights the overcast
      // garden mostly through the sun with a partial shadow (GI patch giSunFill) - skylight in disguise that faces turned
      // away from the sun never get, so the north / hall side of every rock fell to the IBL / probe floor alone. A real
      // overcast is near-isotropic: add the missing share on the anti-sun side (wrap), occluded like the sky (baked AO,
      // shader cavities), off at night (the moon key stays hard)
      // (t3: an added sun-colour wrap barely moved it - under rain the key is weak; t5: a x(1 + k) lift of the anti-sun indirect
      // term only +12 %, few faces are fully turned away from a 63 deg sun): a sky-fill FLOOR - no rock face receives less than
      // uRkW2.z of the sky / probe irradiance arriving from straight above at its own position (GI probes when FX on: local
      // hall / eave occlusion included), occluded like the sky (baked AO, shader cavities). Lit faces are untouched (max).
      #if defined( USE_ENVMAP ) && defined( ENVMAP_TYPE_CUBE_UV )
      if ( rkIsRock > 0.5 && uRkW2.z * uRkFloor > 0.0 ) {
        vec3 rkUpV = normalize( ( viewMatrix * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz );
        // only on the hall / north side (world geometric normal -z, broad ramp): the overcast 'sun fill' comes from the south.
        // (final3: floor everywhere lifted the sun side, hallFront 冠云 75.6 -> 90.4; final5: a sun mask on the bump-perturbed
        // normal = frosty speckle; final6: on the geometric normal its narrow ramp drew soft pale-blue patches on the front)
        // Neutral grey-warm (the light it stands in for is bounce off the pale hall paving / plaster, not blue sky)
        float rkAwayF = smoothstep( -0.05, 0.65, - rkNw.z );
        vec3 rkSkyI = getIBLIrradiance( rkUpV );
        vec3 rkFloor = BRDF_Lambert( diffuseColor.rgb ) * vec3( dot( rkSkyI, vec3( 0.2126, 0.7152, 0.0722 ) ) ) * vec3( 1.0, 0.985, 0.96 ) * ( uRkW2.z * uRkFloor * rkAwayF * rkI * rkMAO * ( 1.0 - uRkNight ) );
        reflectedLight.indirectDiffuse = max( reflectedLight.indirectDiffuse, rkFloor );
      }
      #endif
      // r6 (a5-arch#1): faint warm fill from the porch lamps (bounce off the lit paving / facade, wrapped round the stone)
      // so 冠云 reads as a form at night instead of a black cut-out; strongest where the lamps' direct light does not reach
      if ( uRkFillK > 0.0 && rkIsRock > 0.5 ) {
        // the porch lanterns stand in for the lit facade (glowing paper + door): an area glow, so a wide wrap; the lamps'
        // own light (three's range window, uRkFillP.w = distance) is not doubled on the faces it already lights. A Fresnel
        // rim: wet stone at grazing angles mirrors the warm facade behind it (the PMREM sky does not contain it)
        vec3 rkWn = inverseTransformDirection( normal, viewMatrix );
        vec3 rkV = normalize( cameraPosition - vRkW );
        float rkFr = 0.04 + 0.96 * pow( 1.0 - clamp( dot( rkWn, rkV ), 0.0, 1.0 ), 5.0 );
        vec3 rkRv = reflect( - rkV, rkWn );
        vec3 rkF = vec3( 0.0 ), rkR = vec3( 0.0 );
        for ( int i = 0; i < 4; i ++ ) {
          vec3 L = uRkFillP[ i ].xyz - vRkW;
          float d2 = max( dot( L, L ), 0.25 );
          vec3 l = L * inversesqrt( d2 );
          float ndl = dot( rkWn, l );
          float wrap = clamp( ( ndl + 0.5 ) / 1.5, 0.0, 1.0 );
          float dn = sqrt( d2 ) / max( uRkFillP[ i ].w, 0.1 );
          float wReal = clamp( 1.0 - dn * dn * dn * dn, 0.0, 1.0 ); wReal *= wReal;
          float win = clamp( 1.0 - d2 * d2 / 6561.0, 0.0, 1.0 );
          vec3 E = uRkFillC[ i ] * ( win * win / d2 );
          rkF += E * ( 0.15 + 0.85 * wrap * wrap ) * ( 1.0 - wReal * clamp( ndl, 0.0, 1.0 ) );
          rkR += E * smoothstep( 0.2, 0.9, dot( rkRv, l ) );
        }
        reflectedLight.indirectDiffuse += diffuseColor.rgb * RECIPROCAL_PI * rkF * uRkFillK * mix( 0.35, 1.0, rkI );
        reflectedLight.indirectSpecular += rkR * rkFr * uRkFillK * 0.4 * ( 0.3 + 0.7 * rkWetX ) * mix( 0.2, 1.0, rkI );
      }
      reflectedLight.directDiffuse *= rkGrM.x; reflectedLight.indirectDiffuse *= rkGrM.y;   // r7 fix3: grain (uRkGr)
      // the grain's shadowed slopes also mask the specular (darken only: it can break a highlight up, never add one)
      reflectedLight.directSpecular *= rkGrS.x; reflectedLight.indirectSpecular *= rkGrS.y;
      if ( uRkQ.w > 7.5 ) { vec3 rkDbgC = uRkQ.w < 8.5 ? reflectedLight.indirectDiffuse : ( uRkQ.w < 9.5 ? reflectedLight.directDiffuse : reflectedLight.indirectSpecular + reflectedLight.directSpecular );   // r6 fix1 debug: 8 indirect diffuse, 9 direct diffuse, 10 specular
        reflectedLight.directDiffuse = vec3( 0.0 ); reflectedLight.indirectDiffuse = vec3( 0.0 ); reflectedLight.directSpecular = vec3( 0.0 ); reflectedLight.indirectSpecular = vec3( 0.0 ); totalEmissiveRadiance = rkDbgC; }
      else if ( uRkQ.w > 4.5 ) { reflectedLight.directDiffuse = vec3( 0.0 ); reflectedLight.indirectDiffuse = vec3( 0.0 ); reflectedLight.directSpecular = vec3( 0.0 ); reflectedLight.indirectSpecular = vec3( 0.0 );
        totalEmissiveRadiance = uRkQ.w < 5.5 ? vec3( rkAO, rkNorth, ( rkWindW - 0.82 ) * 1.8 ) * 0.4 : ( uRkQ.w < 6.5 ? vec3( rkStain, rkWash, rkPorK ) * 0.4 : rkCol ); }   // r6 fix1 debug: 5 = AO / north / windward, 6 = stain / wash / porosity scale, 7 = dry albedo
      else if ( uRkQ.w > 3.5 ) { reflectedLight.directDiffuse = vec3( 0.0 ); reflectedLight.indirectDiffuse = vec3( 0.0 ); reflectedLight.directSpecular = vec3( 0.0 ); reflectedLight.indirectSpecular = vec3( 0.0 ); totalEmissiveRadiance = diffuseColor.rgb; }   // ?rkmat=a: final albedo
      else if ( uRkQ.w > 2.5 ) { reflectedLight.directDiffuse = vec3( 0.0 ); reflectedLight.indirectDiffuse = vec3( 0.0 ); reflectedLight.directSpecular = vec3( 0.0 ); reflectedLight.indirectSpecular = vec3( 0.0 ); totalEmissiveRadiance = vec3( rkWetX, roughnessFactor * roughnessFactor, mlPud ) * 0.4; } }`) || fs;   // ?rkmat=r debug: R wet, G roughness^2, B puddle
    // r5 (reqs#1): drop the library triplanar maps (3 texture units). The rock program had 17 with every FX (three warns
    // 'Trying to use 17 texture units', ~4x per frame); every kind is procedural now. Unused samplers are not active
    // uniforms, so three allocates no unit for them.
    fs = fs.replace(/vec4 mlTA = texture2D\(\s*mlTriMap[^;]*;/, 'vec4 mlTA = vec4( 1.0 );')
      .replace(/vec4 mlTO = texture2D\(\s*mlTriOrm[^;]*;/, 'vec4 mlTO = vec4( 1.0, 1.0, 0.0, 0.5 );')
      .replace(/texture2D\(\s*mlTriNrm\s*,[^;]*?\)\.xyz/g, 'vec3( 0.5, 0.5, 1.0 )');
    // r5: export the library's wetness (for the satin film in FS_C) and let windward faces take more of the drizzle
    fs = fs.replace(/(float wet = clamp\( mlWetness \* mlWetGlobal, 0\.0, 1\.0 \) \* expo \* faceW)\s*;/, '$1 * rkWindW; rkWetX = wet;');
    // r6 fix1: drained vertical / sheltered overhang faces darken less when soaked (rkPorK, FS_A)
    fs = fs.replace('soak * pow( por, 0.8 ) * ( 1.0 - 0.6 * mlGrowth )', 'soak * pow( por, 0.8 ) * rkPorK * ( 1.0 - 0.6 * mlGrowth )');
    if (!warned && (/texture2D\(\s*mlTri(Map|Nrm|Orm)/.test(fs) || (fs.includes('MLIB_WET') && (!fs.includes('rkWetX = wet') || !fs.includes('* rkPorK *'))))) { console.warn('[rockery] library shader changed: triplanar strip / wet export not applied', mat.name); warned = true; }
    fs = fs.replace('void main() {', FS_DECL + '\nvoid main() {');
    shader.fragmentShader = fs;
    let vs = shader.vertexShader;
    vs = vs.replace('void main() {', VS_DECL + '\nvoid main() {');
    const end = vs.lastIndexOf('}');
    vs = vs.slice(0, end) + VS_MAIN + '\n}' + vs.slice(end + 1);
    shader.vertexShader = vs;
    Object.assign(shader.uniforms, uniforms);
    // library rock moss off (ours is cavity-aware); per-material wetness response (limestone is less porous)
    if (shader.uniforms.mlTri) shader.uniforms.mlTri = { value: shader.uniforms.mlTri.value.clone().setW(0) };
    if (shader.uniforms.mlWet && (opts.porosity != null || opts.wetRough != null || opts.puddles != null)) {
      const w = shader.uniforms.mlWet.value.clone();
      if (opts.porosity != null) w.y = opts.porosity;
      if (opts.wetRough != null) w.w = opts.wetRough;
      if (opts.puddles != null) w.z = opts.puddles;   // r5: standing water only in the deeper pockets (pits read as white glints)
      shader.uniforms.mlWet = { value: w };
    }
  };
  mat.customProgramCacheKey = function () {
    const base = prevKey && prevKey !== THREE.Material.prototype.customProgramCacheKey ? prevKey.call(this) : '';
    return base + '|rockery6k' + (CT_ON ? '|ct1' : '') + (CT_PC ? '|pc1' : '') + (JN ? (mat.userData.ctJnOff ? '|jn0' : mat.userData.ctJnLvl === 2 ? '|jn2' : '|jn1') : '') + (CJ && !mat.userData.ctJnOff ? '|cj1' : '');
  };
  mat.needsUpdate = true;
  return mat;
}

/** The module's materials (built on the library's stone entries). */
export function makeRockMaterials(ctx) {
  const M = ctx.mats;
  const dbg = ctx.params.get('rkmat') || '';
  // r3b: library GRIME with leaf litter only (fallen leaves on rock ledges, pebbles and planter soil, collected by the wind
  // against higher rock; our own shader does streaks / splash / moss), chained BEFORE the rock patch
  const LITTER = { preset: 'ground', streak: 0, splash: 0, cavity: 0, moss: 0, dust: 0, litter: 0.75, density: 0.75 };
  const clone = (name, props) => { const m = M.clone(name, props); m.name = name + '_rk'; if (M.upgrade && !ctx.params.has('rknolitter')) M.upgrade(m, { grime: LITTER }); return m; };
  // lake rock, stone shoots, pebbles: taihu texture set; colour white so the albedo is ours
  // r3: mid blue-grey (dry ~0.29 / 0.34 linear), porous enough to go dark-damp in the rain, satin-wet tops
  // r5: albedo scales on the new bases (taihu ~0.22 dry / ~0.13 soaked; 冠云 ~0.25 dry, arch#18 asked ~0.3, art#1 0.22-0.32), wetRough 0.3 (damp satin ~0.5,
  // film 0.3: no white plastic sheen), library triplanar maps stripped (procedural for every kind)
  // r7 (R3b wisps): lake-rock baked-AO response reach for sky (x) / direct (y) light, natural rock kinds only (rkIsRock); the
  // compound AO now carries sky visibility (shapes.js rksky). ?rkaok=0,0 = the r6 curves. 冠云 / yellow keep r6 (a3: k11 darkened 冠云)
  const aoK = (ctx.params.get('rkaok') || '0,0').split(',').map(Number);
  // r7 fix2 (R3c pale hillSW block): ?rkwk=<share>,<h0>,<h1> walked-wear cleaning / relief flattening fades above tread height (0 = r6)
  const walkGate = (ctx.params.get('rkwk') || '0,0.35,0.55').split(',').map(Number);
  // r7 fix3 (R3c featClose grain): ?rkgr=<strength>,<fine share>,<side gate |n.y|>,<brighten share> diffuse-only grain on 冠云 (0 = r6)
  // r7 fix3: DEFAULT OFF (strength 0). It reads as stone grain at 3x and cannot brighten a pixel in the darken-only form
  // (w 0, rkgrs .w 1), but any darker texture lowers the 31 px local median round the old relief's near-threshold px, so
  // the verifier's glint share rises +.02-.035 pp at rain 0 (shots/r7/s1/rocks/fx3/G): opt in with ?rkgr=1 (client decision)
  const qv = (k, def) => { const a = (ctx.params.get(k) || '').split(',').filter((t) => t !== '').map(Number); return def.map((d, i) => (Number.isFinite(a[i]) ? a[i] : d)); };
  const grain = qv('rkgr', [0, 0.6, 0.55, 0]), grainSpec = qv('rkgrs', [1, 0, 0.08, 1]);
  const taihu = patchRock(clone('stone_taihu', { color: 0xffffff }), ctx, { aoK, walkGate, moss: 0.3, stain: 1.0, bump: 1.35, lichen: 0.6, libNormal: 1.0, albedo: 0.62, porosity: 0.65, wetRough: 0.3, puddles: 0.12, mossColor: [0.035, 0.05, 0.016] });
  // r6 s7 (a5-reqs#3): 冠云 stain .95 -> 1.15, patina .55 -> .8 (stronger run-off / streaky crust on the vertical faces)
  // r6 fix1 (verifier I2 'hall side = black obsidian'): porosity .65 -> .52 (soaked x0.64 instead of x0.55), north film .8 -> .3
  const feature = patchRock(clone('stone_taihu', { color: 0xffffff }), ctx, { contact: 0, grain, grainSpec, moss: 0.15, stain: 1.15, bump: 1.3, lichen: 0.4, libNormal: 1.0, albedo: 0.66, porosity: 0.52, skyFloor: 1, wetRough: 0.3, puddles: 0.08, patina: 0.8, crevMoss: 0.55, north: 0.3, mossColor: [0.035, 0.05, 0.016] });
  const yellow = patchRock(clone('stone_yellow', { color: 0xffffff }), ctx, { walkGate, moss: 0.5, stain: 0.8, bump: 1.15, lichen: 0.6, libNormal: 1.0, albedo: 0.9, porosity: 0.62, wetRough: 0.32, puddles: 0.18, mossColor: [0.05, 0.07, 0.018] });
  // dressed granite (plinth, curb, table) and planter soil render with the lake-rock program (kind 8 / 10 per vertex):
  // one shader program fewer each (x2 output variants), see CONTRACT 10 program-count rule
  const granite = taihu;
  // r3b: hand-dressed granite (table, stools, curb, plinth) = the LIBRARY stone_granite (4K bake, parallax, granite micro-
  // detail, EDGE bevel / chips / worn arrises on the mlEdge geometry, GRIME splash / moss / leaf litter, algae band at the
  // foot), per-piece value / wetness variation (mlSlab). Plain meshes, so it shares the library program family.
  const dressed = M.clone('stone_granite', { userData: { slabVar: 0.14, groundY: 0, edge: { r: 0.009, chip: 0.7, wear: 0.4 } } });
  dressed.name = 'stone_granite_rk';
  // FX (CONTRACT 11.2): rocks keep the stock vertex path (no displacement) -> the automatic MeshNormalMaterial prepass
  // variant matches them, instanced or not. avgRoughness = the wet satin average SSR should see (not the dry library value).
  // r6: wet sides matte (~0.7), film only on crowns / drip lines -> average ~0.6
  taihu.userData.avgRoughness = 0.6; feature.userData.avgRoughness = 0.6; yellow.userData.avgRoughness = 0.6;
  // r5: hints for photo mode (path tracer): the rock colour is fully procedural now (no library triplanar texture is
  // sampled), mean DRY linear albedo + wet darkening factor, so the tracer need not use the pale library maps
  // r6 (a5-art#0): taihu dry ~0.16 linear (was ~0.22), 冠云 ~0.17 (was ~0.25); soaked x0.55 (porosity 0.65)
  taihu.userData.photoAlbedo = [0.155, 0.162, 0.175]; feature.userData.photoAlbedo = [0.16, 0.168, 0.18]; yellow.userData.photoAlbedo = [0.29, 0.236, 0.17];
  for (const m of [taihu, feature, yellow]) m.userData.photoWetDarken = 0.55;
  feature.userData.photoWetDarken = 0.64;   // r6 fix1: 冠云 porosity .52 (x0.64 soaked)
  if (dbg.includes('g')) for (const m of [taihu, feature, yellow]) m.userData.rkUniforms.uRkQ.value.w = 1;
  if (dbg.includes('n')) for (const m of [taihu, feature, yellow]) m.userData.rkUniforms.uRkQ.value.y = 1;
  if (dbg.includes('b')) for (const m of [taihu, feature, yellow]) m.userData.rkUniforms.uRkP.value.z = 0;
  if (dbg.includes('t')) for (const m of [taihu, feature, yellow]) m.userData.rkUniforms.uRkQ.value.w = 2;
  if (dbg.includes('a')) for (const m of [taihu, feature, yellow]) m.userData.rkUniforms.uRkQ.value.w = 4;   // r5: emissive = final albedo (after wet)
  if (dbg.includes('r')) for (const m of [taihu, feature, yellow]) m.userData.rkUniforms.uRkQ.value.w = 3;   // r5: emissive R wet, G roughness^2, B puddle
  return { taihu, feature, yellow, granite, dressed };
}
