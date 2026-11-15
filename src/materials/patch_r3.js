// Round-3 shader features of the material library (wired into patch.js makePatch; all ALU, no extra sampler units).
//
//   DETAIL  shared micro-detail layer: world-space 3D gradient value noise (2 octaves) perturbs the normal and varies
//           albedo / roughness below ~2-3 m, faded by distance AND by the pixel footprint (never aliases), so close-ups
//           never show texel blur. Anisotropic option stretches the features along the UV U tangent (wood fibres).
//           Optional sparse pores (darker, rougher pits).
//   POM     parallax occlusion mapping from the baked height (ORM.a = roughnessMap.a). The tangent frame comes from
//           screen derivatives of the view position and of vRoughnessMapUv, so it works with any UV scale (no tangents
//           needed). Linear search (6-32 layers by view angle) + linear refinement; off at extreme grazing angles
//           (silhouette-safe, shift clamped), faded out with distance (default 9 m). Self-shadowing toward every
//           direct light (sun / moon / lamps) through the RE_Direct wrapper. map / normalMap / roughnessMap must share
//           one UV transform (true for every library material). Wetness, puddles and mlHeight read the shifted UV.
//   SSS     MLIB_SSS 1 = thin sheet (leaves, window paper, lantern silk): light arriving from the BACK side is
//           transmitted diffusely (+ a forward-scatter lobe toward the viewer), both for direct lights and for the
//           sky behind the sheet (getIBLIrradiance(-N) in the aomap block, i.e. AFTER fx gi's late block, so gi probes
//           feed it automatically; without gi the library sky-visibility of the back direction is applied).
//           MLIB_SSS 2 = volume (wax, jade, nephrite): wrapped diffuse tinted by the scattering colour (soft, coloured
//           terminator) + Frostbite-style back-light through thin parts (thinness x view-angle thickness proxy).
//   WEAR    furniture / floor use: curvature edge mask from screen derivatives (arrises lighter + polished), darker
//           rougher band just above the floor (userData.groundY), fine hairline scratches in the roughness (< 2.5 m),
//           and up to 6 WEAR PATHS (world XZ segments: polished traffic lanes k > 0, dusty zones k < 0).
//
// Program cost: each feature is a #define (structural) -> part of cfgKey; values are uniforms (per material).
import * as THREE from 'three';

export const R3_PARS = /* glsl */`
#ifdef MLIB_DETAIL
uniform vec4 mlDet;    // x height amplitude (m), y albedo amount, z roughness amount, w feature size (m)
uniform vec4 mlDet2;   // x stretch along U (1 = isotropic), y pores, z unused, w fade distance (m)
float mlH31( vec3 p ) { p = fract( p * 0.1031 ); p += dot( p, p.zyx + 31.32 ); return fract( ( p.x + p.y ) * p.z ); }
// 3D value noise with analytic gradient (value, d/dx, d/dy, d/dz); lattice period 4096 cells
vec4 mlNd3( vec3 x ) {
  vec3 i = floor( x ), f = x - i;
  vec3 u = f * f * ( 3.0 - 2.0 * f ), du = 6.0 * f * ( 1.0 - f );
  vec3 j = mod( i + 1.0, 4096.0 ); i = mod( i, 4096.0 );
  float a = mlH31( i ), b = mlH31( vec3( j.x, i.y, i.z ) ), c = mlH31( vec3( i.x, j.y, i.z ) ), d = mlH31( vec3( j.x, j.y, i.z ) );
  float e = mlH31( vec3( i.x, i.y, j.z ) ), f1 = mlH31( vec3( j.x, i.y, j.z ) ), g = mlH31( vec3( i.x, j.y, j.z ) ), h = mlH31( j );
  float k1 = b - a, k2 = c - a, k3 = e - a, k4 = a - b - c + d, k5 = a - c - e + g, k6 = a - b - e + f1, k7 = - a + b + c - d + e - f1 - g + h;
  return vec4( a + k1 * u.x + k2 * u.y + k3 * u.z + k4 * u.x * u.y + k5 * u.y * u.z + k6 * u.z * u.x + k7 * u.x * u.y * u.z,
               du * vec3( k1 + k4 * u.y + k6 * u.z + k7 * u.y * u.z, k2 + k5 * u.z + k4 * u.x + k7 * u.z * u.x, k3 + k6 * u.x + k5 * u.y + k7 * u.x * u.y ) );
}
#endif
#ifdef MLIB_WEAR
uniform vec4 mlWear;      // x curvature (1/m) of a fully worn arris, y foot band height (m), z albedo change on polished paths (+ lighter / - darker wax), w number of wear paths
uniform vec4 mlWearK;     // x edge amount, y foot amount, z scratches amount, w path polish gain
uniform vec3 mlWearTint;  // albedo multiplier on worn arrises / handled zones (e.g. 1.25 lighter)
uniform vec4 mlWearC;     // x cavity amount (concave recesses: tarnish / dirt / wax build-up), y cavity albedo multiplier, z cavity roughness add, w unused
uniform vec4 mlWearSeg[ 6 ];  // world XZ segments (x0, z0, x1, z1)
uniform vec4 mlWearPar[ 6 ];  // x half width (m), y k (+ polish / - dust), z y-min, w y-max (world height window)
#endif
#ifdef MLIB_SSS
uniform vec4 mlSss;    // rgb transmission / scattering colour (linear), w strength
uniform vec4 mlSss2;   // x wrap (volume), y thinness 0..1 (volume) / ORM.a translucency weight (sheet), z forward lobe (sheet) | distortion (volume), w lobe power
uniform vec4 mlSss3;   // r3b: x back-side indirect scale (closed shells: lantern interior is dim), y soft hue-preserving cap of the direct transmission
#endif
`;

// global variables + functions that need roughnessMap: inserted right before main()
export const R3_PRE_MAIN = /* glsl */`
#ifdef MLIB_POM
uniform vec4 mlPom;    // x depth (m), y max layers, z fade distance (m), w self-shadow strength
vec2 mlPUv0; vec2 mlPOff; vec2 mlPGX; vec2 mlPGY; vec3 mlPdu; vec3 mlPdv; vec3 mlPN; float mlPK; float mlPHD;
vec2 mlPomSolve( vec3 d ) {   // lateral view-space vector (m) -> map-uv delta (least squares on the derivative frame)
  float e11 = dot( mlPdu, mlPdu ), e12 = dot( mlPdu, mlPdv ), e22 = dot( mlPdv, mlPdv );
  float r1 = dot( d, mlPdu ), r2 = dot( d, mlPdv );
  float dd = max( e11 * e22 - e12 * e12, 1e-20 );
  return vec2( r1 * e22 - r2 * e12, r2 * e11 - r1 * e12 ) / dd;
}
float mlPomD( vec2 uv ) { return 1.0 - textureGrad( roughnessMap, uv, mlPGX, mlPGY ).a; }   // depth fraction 0 top .. 1 bottom
float mlPomShadow( vec3 L ) {
  if ( mlPK <= 0.0 || mlPom.w <= 0.0 || mlPHD < 0.01 ) return 1.0;
  float nl = dot( mlPN, L );
  if ( nl <= 0.02 ) return 1.0;
  vec2 luv = mlPomSolve( L - mlPN * nl ) / max( nl, 0.2 ) * mlPK;
  float occ = 0.0;
  for ( int i = 1; i <= 6; i ++ ) {
    float t = mlPHD * float( i ) / 6.0;
    occ = max( occ, ( mlPHD - t ) - mlPomD( mlPUv0 + mlPOff + luv * t ) );
  }
  return 1.0 - mlPom.w * smoothstep( 0.0, 0.15, occ );
}
#endif
#ifdef MLIB_SSS
float mlSssT = 1.0;   // per-fragment transmission weight (sheet: ORM.a translucency; volume: thinness x view proxy)
float mlBackVis = 1.0;
// transmittance = diffuse albedo x scattering colour x strength (so a dark leaf transmits about what it reflects)
void mlSssDirect( const in IncidentLight dl, const in vec3 N, const in vec3 V, const in vec3 alb, inout ReflectedLight rl ) {
#if MLIB_SSS == 1
  float back = saturate( - dot( N, dl.direction ) );
  float fwd = pow( saturate( dot( V, - dl.direction ) ), mlSss2.w ) * mlSss2.z;
  vec3 tr = dl.color * alb * mlSss.rgb * ( mlSss.w * mlSssT * back ) * ( RECIPROCAL_PI + fwd );
  float mx = max( tr.r, max( tr.g, tr.b ) );
  tr *= mlSss3.y * ( 1.0 - exp( - mx / mlSss3.y ) ) / max( mx, 1e-6 );            // r3b: a lamp 15 cm behind silk keeps its hue
  rl.directDiffuse += tr;
#else
  float w = mlSss2.x;
  float ndl = dot( N, dl.direction );
  float wrapD = max( saturate( ( ndl + w ) / ( 1.0 + w ) ) / ( 1.0 + w ) - saturate( ndl ), 0.0 );
  float lt = pow( saturate( dot( V, - ( dl.direction + N * mlSss2.z ) ) ), mlSss2.w ) * mlSssT;
  rl.directDiffuse += dl.color * alb * mlSss.rgb * mlSss.w * ( wrapD * RECIPROCAL_PI + lt * 0.5 );
#endif
}
#endif
#if defined( MLIB_SSS ) || defined( MLIB_POM ) || defined( MLIB_WET )
void mlRE_Direct( const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in PhysicalMaterial material, inout ReflectedLight reflectedLight ) {
  IncidentLight mlDL = directLight;
#ifdef MLIB_POM
  if ( mlPK > 0.0 && dot( mlDL.color, vec3( 1.0 ) ) > 1e-5 ) mlDL.color *= mlPomShadow( mlDL.direction );
#endif
#if NUM_DIR_LIGHTS > 0
  // r6 (a5-reqs#0): the engine's sun / moon key stands in for a BROAD luminous patch of cloud (always overcast; in
  // steady rain there is no disc at all), not a point source. Its GGX lobe is widened by the source size (alpha
  // added in quadrature, normalised D at the wider alpha = energy kept): a point-source lobe on the r5 rain film
  // (roughness 0.05-0.25) drew a hot 1.5 m blue-white blob with filament sparkles on the hill stair at night (the
  // moon) and silvery glints by day. The env / SSR / planar mirror keep the sharp film; lamps keep their own lobe.
  if ( dot( mlDL.direction, directionalLights[ 0 ].direction ) > 0.9999 ) {
    PhysicalMaterial mlDM = material;
    float mlA = pow2( mlDM.roughness ), mlAS = mix( 0.06, 0.25, smoothstep( 0.05, 0.5, mlRain ) );
    mlDM.roughness = sqrt( sqrt( mlA * mlA + mlAS * mlAS ) );
    RE_Direct_Physical( mlDL, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, mlDM, reflectedLight );
  } else
#endif
  RE_Direct_Physical( mlDL, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
#ifdef MLIB_SSS
  mlSssDirect( mlDL, geometryNormal, geometryViewDir, material.diffuseColor, reflectedLight );
#endif
}
#undef RE_Direct
#define RE_Direct mlRE_Direct
#endif
`;

// inside main(), right after the WORLD block (before map_fragment)
export const POM_MAIN = /* glsl */`
#ifdef MLIB_POM
mlPUv0 = vRoughnessMapUv; mlPOff = vec2( 0.0 ); mlPK = 0.0; mlPHD = 0.0; mlPN = mlGN;
mlPGX = dFdx( vRoughnessMapUv ); mlPGY = dFdy( vRoughnessMapUv );
{
  float pd = length( vViewPosition );
  float k = mlPom.x * ( 1.0 - smoothstep( mlPom.z * 0.6, mlPom.z, pd ) );
  vec3 V = normalize( vViewPosition );
  float nv = dot( mlPN, V );
  k *= smoothstep( 0.05, 0.22, nv );                                    // silhouette-safe: off at extreme grazing
  vec3 q0 = dFdx( - vViewPosition ), q1 = dFdy( - vViewPosition );
  float det = mlPGX.x * mlPGY.y - mlPGY.x * mlPGX.y;
  if ( k > 1e-6 && abs( det ) > 1e-16 ) {
    mlPdu = ( q0 * mlPGY.y - q1 * mlPGX.y ) / det;
    mlPdv = ( q1 * mlPGX.x - q0 * mlPGY.x ) / det;
    mlPK = k;
    vec2 vuv = - mlPomSolve( V - mlPN * nv ) / max( nv, 0.2 ) * k;      // map-uv shift at full depth
    float ns = clamp( mix( mlPom.y, 6.0, nv * nv ), 4.0, 32.0 );
    float st = 1.0 / ns;
    float cd = 0.0, hd = mlPomD( mlPUv0 ), pd0 = 0.0, phd = hd;
    for ( int i = 0; i < 32; i ++ ) {
      if ( float( i ) >= ns || cd >= hd ) break;
      pd0 = cd; phd = hd; cd += st;
      hd = mlPomD( mlPUv0 + vuv * cd );
    }
    float a = hd - cd, b = phd - pd0;
    float t = clamp( b / max( b - a, 1e-5 ), 0.0, 1.0 );
    mlPHD = cd >= hd ? clamp( mix( pd0, cd, t ), 0.0, 1.0 ) : clamp( cd, 0.0, 1.0 );
    mlPOff = vuv * mlPHD;
  }
}
#define vMapUv ( vMapUv + mlPOff )
#define vRoughnessMapUv ( vRoughnessMapUv + mlPOff )
#endif
`;
// after normal_fragment_begin (the derivative tangent frame keeps the unshifted UV)
export const POM_NORMAL = '#ifdef MLIB_POM\n#define vNormalMapUv ( vNormalMapUv + mlPOff )\n#endif';

// micro detail (after the normal maps, before wetness)
export const DETAIL = /* glsl */`
#ifdef MLIB_DETAIL
{
  float dDist = length( vViewPosition );
  float dFade = 1.0 - smoothstep( mlDet2.w * 0.5, mlDet2.w, dDist );
  if ( dFade > 0.002 ) {
    vec3 dp = mlWP / mlDet.w;
    vec3 tW = vec3( 0.0 ); float sk = 0.0;
#if defined( USE_NORMALMAP_TANGENTSPACE )
    if ( mlDet2.x > 1.0 ) {
      tW = normalize( ( vec4( tbn[ 0 ], 0.0 ) * viewMatrix ).xyz + vec3( 1e-6 ) );
      sk = 1.0 / mlDet2.x - 1.0;
      dp += tW * dot( dp, tW ) * sk;                                    // features elongated along U (fibres)
    }
#endif
    float pix = length( fwidth( mlWP ) ) / mlDet.w;                    // pixel footprint in feature units
    float a1 = dFade * ( 1.0 - smoothstep( 0.25, 0.7, pix ) );
    float a2 = dFade * ( 1.0 - smoothstep( 0.25, 0.7, pix * 2.7 ) );
    if ( a1 > 0.002 ) {
      vec4 n1 = mlNd3( dp );
      vec4 n2 = mlNd3( dp * 2.7 + vec3( 17.1, 3.3, 9.7 ) );
      vec3 g = n1.yzw * a1 + n2.yzw * ( 2.7 * 0.45 ) * a2;
      g = ( g + tW * dot( tW, g ) * sk ) * ( mlDet.x / mlDet.w );          // world slope of the micro relief
      vec3 gv = mat3( viewMatrix ) * g;
      normal = normalize( normal - ( gv - normal * dot( gv, normal ) ) );
      float v = ( n1.x - 0.5 ) * a1 + ( n2.x - 0.5 ) * 0.6 * a2;
      float pore = smoothstep( 0.8, 0.93, n2.x ) * a2 * mlDet2.y;
      diffuseColor.rgb *= ( 1.0 + mlDet.y * 2.0 * v ) * ( 1.0 - 0.45 * pore );
      roughnessFactor = clamp( roughnessFactor * ( 1.0 + mlDet.z * 2.0 * v ) + 0.1 * pore, 0.02, 1.0 );
    }
  }
}
#endif
`;

export const WEAR = /* glsl */`
#ifdef MLIB_WEAR
{
  float nE = mlN( mlWP.xz * 6.0 + mlWP.y * 4.3, 64.0 ) * 0.6 + mlN( mlWP.zy * 17.0 + mlWP.x * 3.1, 64.0 ) * 0.4;
  // arrises / recesses: SIGNED mean curvature from screen derivatives of the world normal vs position (+ convex
  // rounded or bevelled edges and turned members -> lighter, polished; - concave recesses, joints, inner corners of
  // turnings -> tarnish / dirt / wax build-up). Needs smooth normals (bevels / rounded geometry).
  float dpp = max( length( fwidth( mlWP ) ), 1e-5 );
  vec3 dPx = dFdx( mlWP ), dPy = dFdy( mlWP );
  float cs = 0.5 * ( dot( dFdx( mlWN ), dPx ) / max( dot( dPx, dPx ), 1e-12 ) + dot( dFdy( mlWN ), dPy ) / max( dot( dPy, dPy ), 1e-12 ) );
  float edge = smoothstep( mlWear.x * 0.3, mlWear.x, cs ) * smoothstep( 0.2, 0.6, nE ) * mlWearK.x;
  diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * mlWearTint, edge );
  roughnessFactor = mix( roughnessFactor, roughnessFactor * 0.7, edge );
  float cav = smoothstep( mlWear.x * 0.15, mlWear.x * 0.7, - cs ) * ( 0.6 + 0.4 * nE ) * mlWearC.x;
  diffuseColor.rgb *= mix( 1.0, mlWearC.y, cav );
  roughnessFactor = min( 1.0, roughnessFactor + mlWearC.z * cav );
  // feet: darker, rougher band just above the floor
  float fy = mlWP.y - mlGroundY;
  float foot = ( 1.0 - smoothstep( mlWear.y * 0.35, mlWear.y * ( 0.8 + 0.4 * nE ), fy ) ) * step( - 0.03, fy ) * mlWearK.y;
  diffuseColor.rgb *= 1.0 - 0.32 * foot;
  roughnessFactor = mix( roughnessFactor, min( 1.0, roughnessFactor * 1.25 + 0.06 ), foot );
  // hairline scratches (roughness only), < 2.5 m
  float sd = length( vViewPosition );
  float sf = ( 1.0 - smoothstep( 1.2, 2.5, sd ) ) * mlWearK.z;
  if ( sf > 0.001 ) {
    vec3 aw = abs( mlWN );
    vec2 q = aw.y > max( aw.x, aw.z ) ? mlWP.xz : ( aw.x > aw.z ? mlWP.zy : mlWP.xy );
    vec2 cid = floor( q / 0.05 );
    float hs = mlH( cid + 7.31 );
    float ang = hs * 6.2832;
    vec2 dir = vec2( cos( ang ), sin( ang ) );
    float lc = dot( q, vec2( - dir.y, dir.x ) ) / 0.0011;
    float ln = abs( fract( lc ) - 0.5 );
    float wpx = max( 0.06, dpp / 0.0011 );
    float along = mlVN( vec2( dot( q, dir ) * 55.0, floor( lc ) * 1.37 ) );
    float scr = ( 1.0 - smoothstep( 0.0, wpx, ln ) ) * ( 0.06 / wpx ) * step( 0.9, mlH( vec2( floor( lc ), hs * 97.0 ) ) ) * smoothstep( 0.45, 0.8, along );
    roughnessFactor = mix( roughnessFactor, min( 1.0, roughnessFactor + 0.22 ), clamp( scr, 0.0, 1.0 ) * sf );
  }
  // wear paths: polished traffic lanes (k > 0) and dust (k < 0) on up-facing surfaces
  float upF = smoothstep( 0.6, 0.9, mlWN.y );
  for ( int i = 0; i < 6; i ++ ) {
    if ( float( i ) >= mlWear.w ) break;
    vec4 sg = mlWearSeg[ i ], pr = mlWearPar[ i ];
    if ( mlWP.y < pr.z || mlWP.y > pr.w ) continue;
    vec2 pa = mlWP.xz - sg.xy, ba = sg.zw - sg.xy;
    float hh = clamp( dot( pa, ba ) / max( dot( ba, ba ), 1e-6 ), 0.0, 1.0 );
    float d = length( pa - ba * hh ) + ( nE - 0.5 ) * pr.x * 0.5;
    float w = ( 1.0 - smoothstep( pr.x * 0.25, pr.x, d ) ) * upF;
    if ( pr.y > 0.0 ) {
      float k = w * pr.y * mlWearK.w;
      roughnessFactor = mix( roughnessFactor, roughnessFactor * 0.6, clamp( k, 0.0, 1.0 ) );
      diffuseColor.rgb *= 1.0 + mlWear.z * clamp( k, 0.0, 1.5 );
    } else {
      float k = w * ( - pr.y );
      vec3 dust = vec3( dot( diffuseColor.rgb, vec3( 0.3333 ) ) ) * 0.6 + vec3( 0.07, 0.065, 0.058 );
      diffuseColor.rgb = mix( diffuseColor.rgb, dust, clamp( k * 0.45 * ( 0.7 + 0.6 * nE ), 0.0, 1.0 ) );
      roughnessFactor = mix( roughnessFactor, 0.85, clamp( k * 0.6, 0.0, 1.0 ) );
    }
  }
}
#endif
`;

// sheet translucency weight from the texture (paper / silk ORM.a) and volume thickness proxy: after roughnessmap_fragment
export const SSS_T = /* glsl */`
#ifdef MLIB_SSS
#if MLIB_SSS == 1
#ifdef USE_ROUGHNESSMAP
mlSssT = mix( 1.0, texelRoughness.a * 1.4, mlSss2.y );
#endif
#else
{
  float nvT = abs( dot( normalize( vNormal ), normalize( vViewPosition ) ) );
  mlSssT = mlSss2.y * mix( 1.0, 0.35, nvT );                            // thin toward the silhouette
}
#endif
#endif
`;

// indirect part: sky / gi light from behind the sheet, soft scattered fill for volumes (inserted before aomap_fragment,
// i.e. after fx gi's late block, whose getIBLIrradiance macro then routes it through the gi probes)
export const SSS_INDIRECT = /* glsl */`
#if defined( MLIB_SSS ) && defined( USE_ENVMAP ) && defined( ENVMAP_TYPE_CUBE_UV )
{
#if MLIB_SSS == 1
  vec3 mlBE = getIBLIrradiance( - geometryNormal );
#if ! defined( getIBLIrradiance )
  mlBE *= mlBackVis;
#endif
  reflectedLight.indirectDiffuse += mlBE * material.diffuseColor * mlSss.rgb * ( mlSss.w * mlSssT * mlSss3.x * RECIPROCAL_PI );
#else
  vec3 mlBE = getIBLIrradiance( - geometryNormal ) * 0.5 + getIBLIrradiance( geometryNormal ) * 0.5;
#if ! defined( getIBLIrradiance )
  mlBE *= mlBackVis;
#endif
  reflectedLight.indirectDiffuse += mlBE * material.diffuseColor * mlSss.rgb * ( mlSss.w * mlSssT * 0.25 * RECIPROCAL_PI );
#endif
}
#endif
`;

const v4 = (a, d) => new THREE.Vector4(...[0, 1, 2, 3].map((i) => (a && a[i] !== undefined ? a[i] : d[i])));

/** Detail presets: [height amp m, albedo amt, rough amt, feature m, stretch, pores, -, fade m] */
export const DETAIL_PRESETS = {
  // r3 tune (2026-10-14): feature sizes ~2x (the footprint fade hid the layer beyond ~0.7 m at 1080p), slopes kept
  stone:   [0.00034, 0.07, 0.12, 0.0030, 1, 0.5, 0, 3.0],
  granite: [0.00030, 0.10, 0.14, 0.0026, 1, 0.7, 0, 3.0],
  tile:    [0.00008, 0.035, 0.22, 0.0022, 1, 0.15, 0, 2.6],
  plaster: [0.00040, 0.045, 0.06, 0.0034, 1, 0.25, 0, 3.0],
  brick:   [0.00045, 0.08, 0.1, 0.0028, 1, 0.8, 0, 3.0],
  wood:    [0.00006, 0.05, 0.1, 0.0011, 7, 0.35, 0, 2.2],
  roof:    [0.00050, 0.06, 0.08, 0.0035, 1, 0.5, 0, 4.0],
  metal:   [0.00004, 0.05, 0.25, 0.0012, 1, 0.3, 0, 1.8],
  fabric:  [0.00004, 0.04, 0.05, 0.0009, 1, 0.0, 0, 1.6],
};
export function detailParams(d) {
  const a = typeof d === 'string' ? DETAIL_PRESETS[d] : Array.isArray(d) ? d : (DETAIL_PRESETS[d?.preset] || DETAIL_PRESETS.stone);
  const amp = (typeof d === 'object' && !Array.isArray(d) && d?.scale) || 1;
  return { mlDet: v4([a[0] * amp, a[1] * amp, a[2] * amp, a[3]], [0, 0, 0, 0.0015]), mlDet2: v4([a[4], a[5], a[6], a[7]], [1, 0, 0, 3]) };
}
export function pomParams(p) {
  return { mlPom: new THREE.Vector4(p.depth ?? 0.003, p.layers ?? 24, p.fade ?? 9, p.shadow ?? 0.75) };
}
export function sssParams(s) {
  const c = new THREE.Color(s.color ?? 0xffd9a0);
  const vol = s.mode === 'volume';
  return {
    mlSss: new THREE.Vector4(c.r, c.g, c.b, s.strength ?? (vol ? 0.6 : 0.5)),
    mlSss2: new THREE.Vector4(s.wrap ?? 0.5, s.thin ?? (vol ? 0.5 : 0.0), s.forward ?? (vol ? 0.3 : 0.6), s.power ?? (vol ? 4 : 6)),
    // r3b: back = indirect light behind the sheet (closed lantern shells: { shell: true } -> 0.35), cap = soft knee of the direct part
    mlSss3: new THREE.Vector4(s.back ?? (s.shell ? 0.35 : 1), s.cap ?? 2.0, 0, 0),
  };
}
export function wearParams(w = {}, paths = null) {
  const segs = Array.from({ length: 6 }, () => new THREE.Vector4());
  const pars = Array.from({ length: 6 }, () => new THREE.Vector4(0.5, 1, -1e4, 1e4));
  const list = (paths || w.paths || []).slice(0, 6);
  list.forEach((p, i) => {
    segs[i].set(p.a[0], p.a[1], p.b[0], p.b[1]);
    pars[i].set(p.w ?? 0.5, p.k ?? 1, p.y?.[0] ?? -1e4, p.y?.[1] ?? 1e4);
  });
  const t = Array.isArray(w.tint) ? new THREE.Color().setRGB(w.tint[0], w.tint[1], w.tint[2]) : new THREE.Color(w.tint ?? 0xffffff);
  if (w.tint === undefined) t.setRGB(1.22, 1.17, 1.1);
  return {
    mlWear: new THREE.Vector4(w.curv ?? 160, w.foot ?? 0.045, w.pathTone ?? 0.1, list.length),
    mlWearK: new THREE.Vector4(w.edge ?? 0.8, w.footAmt ?? (w.foot === 0 ? 0 : 1), w.scratch ?? 0.6, w.polish ?? 1),
    mlWearTint: t, mlWearSeg: segs, mlWearPar: pars,
    mlWearC: new THREE.Vector4(w.cavity ?? 0, w.cavTone ?? 0.6, w.cavRough ?? 0.15, 0),
  };
}
