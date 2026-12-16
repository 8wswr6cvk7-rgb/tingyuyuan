// ROUND-4 DE-PERFECTION helpers of the material library (shader features EDGE + GRIME and JS geometry helpers).
// Wired into patch.js (defines MLIB_EDGE / MLIB_GRIME, program-key letters B / J) and exposed as mats.edges(),
// mats.deperf.* and mats.upgrade(m, { edge, grime, handZones }). Full reference: docs/CONTRACT.md 11.8 (de-perfection).
//
//   EDGE   needs the geometry attribute 'mlEdge' written by mats.edges(geometry) (vec4: signed metre distances to up to
//          3 crease LINES of the triangle's face, convex vs concave, w = 2 valid flag). Without it the block is inert
//          (w = 1 from WebGL's default generic attribute), so a shared material can sit on any geometry.
//          * bevel: within r of a CONVEX arris the shading normal rolls over the edge (up to ~45 deg) -> every hard CG box
//            edge catches a thin highlight like a real rounded / eased arris. Radius jitters along the edge, faded by the
//            pixel footprint (never aliases at distance).
//          * worn arrises: lighter / polished (lacquer rubbed through, fresh stone) + irregular chips (rougher, slightly
//            lighter, normal broken).
//          * concave creases (inner corners, floor-wall, joints between members): dirt / wax / dust build-up (darker, rougher).
//          * handled height band (0.75-1.2 m above userData.groundY): convex edges polished and darker (hand grease);
//            step nosings: up-facing convex arrises get a wider, rounder, polished wear (nose factor).
//   GRIME  world-space weathering from the rain-occlusion height map (3 cm texels, roofs + terrain + walls):
//          * run-off streaks below the wall top / coping on EXPOSED vertical faces (the wall top is read inside the wall,
//            exposure 0.45 m in front: deep eaves shelter, a coping overhang does not), dirty lip right under the coping;
//          * soil splash band 0-0.35 m above the real ground in front of the face (not a fixed groundY);
//          * cavity dirt from the texture AO / height (library ORM: mortar joints, cracks, pits) and concave creases;
//          * moss in cracks / joints on damp outdoor surfaces (paving joints, wall foot, concave creases), sparse;
//          * dust on sheltered up-facing ledges more than 2 m above groundY (beam tops, lintels, high shelves);
//          * leaf litter: procedural fallen leaves (ovate + narrow bamboo-like, dry ochre / brown / wet dark) on up-facing
//            outdoor surfaces, collected by the wind against walls, risers and kerbs (height map) + sparse random;
//          * handled zones (userData.handZones: [{ c: [x, y, z], r, k }] <= 4): hand polish + grease darkening.
//
// JS helpers (mats.deperf.*): edges(geometry) [= mats.edges], jitter(geometry), sag(geometry), boxUV(geometry),
// chamferBox(w, h, d, r), jitterInstances(instancedMesh). All deterministic (seeded).
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

// ------------------------------------------------------------------------------------------------ GLSL
export const DEPERF_PARS = /* glsl */`
#if defined( MLIB_EDGE ) || defined( MLIB_GRIME )
float mlEdgeCav = 0.0;   // concave-crease dirt mask (EDGE) -> moss in creases (GRIME)
float mlEdgeDX = 100.0, mlEdgeDK = 100.0;   // r5: convex / concave crease distances (m) for the wet model (dished centres, joints)
vec2 mlDpH2( vec2 p ) { vec3 p3 = fract( vec3( p.xyx ) * vec3( 0.1031, 0.1030, 0.0973 ) ); p3 += dot( p3, p3.yzx + 33.33 ); return fract( ( p3.xx + p3.yz ) * p3.zy ); }
vec4 mlDpH4( vec2 p ) { vec4 p4 = fract( vec4( p.xyxy ) * vec4( 0.1031, 0.1030, 0.0973, 0.1099 ) ); p4 += dot( p4, p4.wzxy + 33.33 ); return fract( ( p4.xxyz + p4.yzzw ) * p4.zywx ); }
float mlDpN3( vec3 p, float c ) { return mlN( p.xy + p.z * 0.713, c ) * 0.5 + mlN( p.zx * 1.07 + p.y * 0.537 + 0.31, c ) * 0.5; }
#endif
#ifdef MLIB_EDGE
varying vec4 vMlEdge;
uniform vec4 mlEdgeK;    // x radius (m), y bevel normal strength, z worn-arris amount, w chip amount
uniform vec3 mlEdgeT;    // worn-arris albedo multiplier
uniform vec4 mlEdgeC;    // x concave dirt reach (m), y dirt albedo multiplier, z dirt amount, w worn-arris roughness delta
uniform vec4 mlEdgeH;    // x handled-band amount, y handled albedo multiplier, z step-nosing factor, w dirt roughness add
#endif
#ifdef MLIB_GRIME
uniform vec4 mlGrime;    // x streaks, y splash band, z cavity dirt, w moss in cracks
uniform vec4 mlGrime2;   // x dust on sheltered ledges, y leaf litter, z litter density, w leaf size (m)
uniform vec4 mlHandZ[ 4 ];  // handled zones: centre xyz, radius
uniform vec4 mlHandK[ 4 ];  // x k (+ polish & grease), y albedo multiplier, z,w unused; count in mlGrimeN
uniform float mlGrimeN;
#endif
`;

// after the normal maps (post block), before DETAIL / WEAR / WET
export const EDGE = /* glsl */`
#ifdef MLIB_EDGE
{
  vec3 ce = vMlEdge.xyz;
  float eOk = step( 1.5, vMlEdge.w );
  vec3 isNone = step( 5000.0, ce );
  vec3 isCav = step( 500.0, ce ) * ( 1.0 - isNone );
  vec3 dd = ce - isCav * 1000.0;
  vec3 far = max( isNone, step( dd, vec3( - 0.004 ) ) );
  dd = mix( max( dd, vec3( 0.0 ) ), vec3( 100.0 ), far );
  vec3 dv = mix( dd, vec3( 100.0 ), isCav );
  vec3 dk = mix( vec3( 100.0 ), dd, isCav );
  float dX = min( min( dv.x, dv.y ), dv.z );
  float dK = min( min( dk.x, dk.y ), dk.z );
  // world gradient of the convex distance (in the face plane) from screen derivatives; |g| ~ 1 inside a triangle
  vec3 ePx = dFdx( mlWP ), ePy = dFdy( mlWP );
  float gx = dFdx( dX ), gy = dFdy( dX );
  float e11 = dot( ePx, ePx ), e12 = dot( ePx, ePy ), e22 = dot( ePy, ePy );
  float eDet = max( e11 * e22 - e12 * e12, 1e-24 );
  vec3 eG = ( ( gx * e22 - gy * e12 ) * ePx + ( gy * e11 - gx * e12 ) * ePy ) / eDet;
  float eGL = length( eG );
  float gOk = step( 0.55, eGL ) * step( eGL, 1.6 );                // garbage across triangle borders -> no bend there
  float pix = max( sqrt( max( e11, e22 ) ), 1e-5 );
  float yy = mlWP.y - mlGroundY;
  float nA = mlDpN3( mlWP * 9.0, 32.0 ), nB = mlDpN3( mlWP * 37.0 + 3.1, 64.0 );
  float up = smoothstep( 0.6, 0.9, mlWN.y );
  float hand = smoothstep( 0.72, 0.86, yy ) * ( 1.0 - smoothstep( 1.12, 1.32, yy ) );
  float rr = mlEdgeK.x * ( 0.55 + 0.9 * nA ) * ( 1.0 + mlEdgeH.z * up ) * ( 1.0 + 0.6 * mlEdgeH.x * hand );
  // r5 (arch #1): narrow members (lattice bars, rafters, strips): the bevel never covers more than ~28 % of the face
  // width (w = 2 + distance between two opposite parallel creases, from mats.edges) -> no pillowed bars / centre seam
  rr = min( rr, 0.28 * max( vMlEdge.w - 2.0, 0.002 ) );
  float aa = smoothstep( 0.7, 2.4, rr / pix ) * eOk;
  // bevel: roll the shading normal over the convex arris
  float t = clamp( 1.0 - dX / max( rr, 1e-5 ), 0.0, 1.0 );
  float s = 0.72 * pow( t, 1.4 ) * mlEdgeK.y * aa * gOk;
  if ( s > 0.001 ) {
    vec3 eV = mat3( viewMatrix ) * ( - eG / max( eGL, 1e-5 ) );
    eV = normalize( eV - normal * dot( eV, normal ) + vec3( 1e-6 ) );
    normal = normalize( normal * sqrt( 1.0 - s * s ) + eV * s );
  }
  // worn arris + chips (convex), fading out by footprint so distant edges do not sparkle
  float wb = ( 1.0 - smoothstep( 0.0, rr * ( 1.1 + 1.4 * nB ), dX ) ) * eOk;
  float wa = wb * smoothstep( 0.25, 0.65, nA * 0.6 + nB * 0.4 ) * mlEdgeK.z * smoothstep( 0.3, 1.2, rr / pix );
  diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * mlEdgeT, clamp( wa, 0.0, 1.0 ) );
  roughnessFactor = clamp( roughnessFactor + mlEdgeC.w * wa, 0.03, 1.0 );
  float cn = mlDpN3( mlWP * 61.0 + 7.7, 64.0 );
  float chip = smoothstep( 0.66, 0.74, cn + ( 1.0 - clamp( dX / ( rr * 2.2 ), 0.0, 1.0 ) ) * 0.42 - 0.3 ) * step( dX, rr * 2.2 ) * mlEdgeK.w * aa;
  if ( chip > 0.001 ) {
    diffuseColor.rgb *= mix( 1.0, 1.08 - 0.22 * step( 0.5, nB ), chip );
    roughnessFactor = mix( roughnessFactor, min( 1.0, roughnessFactor + 0.18 ), chip );
    vec3 cj = vec3( cn, nB, fract( cn * 7.13 + nA * 3.7 ) ) - 0.5;                 // cheap: reuse the chip / edge noises
    normal = normalize( normal + ( mat3( viewMatrix ) * cj ) * 0.9 * chip );
  }
  // handled band: polished + darker (grease) convex edges at hand height
  float hb = hand * wb * mlEdgeH.x;
  roughnessFactor = mix( roughnessFactor, roughnessFactor * 0.62, clamp( hb, 0.0, 1.0 ) );
  diffuseColor.rgb *= mix( 1.0, mlEdgeH.y, clamp( hb, 0.0, 1.0 ) );
  // concave creases: dirt / wax / dust build-up
  float cr = mlEdgeC.x * ( 0.45 + 1.1 * nA );
  float cv = ( 1.0 - smoothstep( 0.0, cr, dK ) ) * eOk * ( 0.55 + 0.45 * smoothstep( 0.3, 0.7, nB ) );
  cv *= smoothstep( 0.2, 1.0, cr / pix );
  mlEdgeCav = cv;
  mlEdgeDX = mix( 100.0, dX, eOk ); mlEdgeDK = mix( 100.0, dK, eOk );
#ifdef MLIB_DEBUG
#if MLIB_DEBUG == 3
  mlDbg = vec3( clamp( 1.0 - dX / 0.03, 0.0, 1.0 ) * eOk, gOk * eOk * 0.5 + s, clamp( 1.0 - dK / 0.03, 0.0, 1.0 ) * eOk );
#endif
#endif
  diffuseColor.rgb *= mix( 1.0, mlEdgeC.y, clamp( cv * mlEdgeC.z, 0.0, 1.0 ) );
  roughnessFactor = min( 1.0, roughnessFactor + mlEdgeH.w * cv * mlEdgeC.z );
}
#endif
`;

// after EDGE (post block), before WET (so the wet darkening / gloss sits on top of dirt, moss and leaves)
export const GRIME = /* glsl */`
#ifdef MLIB_GRIME
{
  float gVert = 1.0 - smoothstep( 0.45, 0.85, abs( mlWN.y ) );
  float gUp = smoothstep( 0.6, 0.92, mlWN.y );
  vec2 gH = mlWN.xz / max( length( mlWN.xz ), 1e-4 );
  vec2 tgS = vec2( - gH.y, gH.x ) * gVert;
  float occOk = step( 0.5, uRainOccValid ) * ( 1.0 - mlSkyCfg.y );
  // in front of a vertical face: min of two samples (a texel straddling the wall top must not read as 'ground')
  float hOut = min( mlRainOccHeight( mlWP.xz + gH * 0.09 * gVert ), mlRainOccHeight( mlWP.xz + gH * 0.16 * gVert + tgS * 0.04 ) );
  float hOut2 = min( mlRainOccHeight( mlWP.xz + gH * 0.45 * gVert ), mlRainOccHeight( mlWP.xz + gH * 0.6 * gVert - tgS * 0.05 ) );
  float openF = ( 1.0 - smoothstep( 0.03, 0.35, hOut - mlWP.y ) ) * occOk;     // rain falls right in front / on it
  float openS = ( 1.0 - smoothstep( 0.03, 0.35, hOut2 - mlWP.y ) ) * occOk;    // not under a deep eave
  // height above the REAL ground in front of a vertical face (rain-occ height there), else userData.groundY
  float gYm = gVert > 0.01 ? ( openF > 0.5 ? hOut : ( openS > 0.5 ? hOut2 : mlGroundY ) ) : mlGroundY;
  float gyy = mlWP.y - gYm;
  vec2 tg = vec2( - gH.y, gH.x );
  float hc = dot( mlWP.xz, tg ) + ( 1.0 - gVert ) * dot( mlWP.xz, vec2( 0.37, 0.61 ) );
  float g1 = mlN( vec2( hc * 0.55, mlWP.y * 0.05 ), 32.0 ), g2 = mlN( vec2( hc * 2.1, mlWP.y * 0.11 ), 32.0 ), g3 = mlN( vec2( hc * 6.5, mlWP.y * 0.31 ), 64.0 );
  float gN = mlDpN3( mlWP * 2.3, 32.0 ), gF = mlDpN3( mlWP * 11.0 + 1.7, 64.0 );
  // (a) run-off streaks under the wall top / coping
  if ( mlGrime.x > 0.0 && gVert * openS > 0.01 ) {
    float hIn = mlRainOccHeight( mlWP.xz - gH * 0.06 );
    float dt = hIn - mlWP.y;
    float st = g1 * 0.6 + g2 * 0.28 + g3 * 0.12;
    float len = 0.4 + 2.4 * mlN( vec2( hc * 0.4, 7.3 ), 32.0 );
    float streak = ( 1.0 - smoothstep( 0.0, len, dt ) ) * smoothstep( 0.54, 0.8, st );
    streak += ( 1.0 - smoothstep( 0.0, 0.14 + 0.08 * g2, dt ) ) * 0.42;                 // dirty lip right under the coping
    streak *= step( 0.015, dt ) * ( 1.0 - smoothstep( 6.0, 8.0, dt ) ) * gVert * openS * mlGrime.x;
    streak = clamp( streak, 0.0, 1.0 );
    vec3 runC = diffuseColor.rgb * vec3( 0.76, 0.78, 0.74 );                             // grey-green run-off, not ink
    diffuseColor.rgb = mix( diffuseColor.rgb, runC, streak * ( 0.55 + 0.45 * g3 ) );
  }
  // (b) soil splash band above the real ground in front of an exposed face
  if ( mlGrime.y > 0.0 && gVert > 0.01 ) {
    float sp = ( 1.0 - smoothstep( 0.04, 0.22 + 0.18 * gN, gyy ) ) * step( - 0.05, gyy ) * gVert * max( openF, openS * 0.6 );
    sp *= 0.5 + 0.5 * smoothstep( 0.35, 0.75, gF * 0.7 + g3 * 0.3 );
    diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * vec3( 0.68, 0.64, 0.58 ), clamp( sp * mlGrime.y, 0.0, 1.0 ) );
    roughnessFactor = mix( roughnessFactor, min( 1.0, roughnessFactor + 0.08 ), sp * mlGrime.y );
  }
  // (c) cavity dirt from the texture AO / height (library ORM) + concave creases (EDGE)
  float cav = mlEdgeCav;
#if defined( USE_ROUGHNESSMAP ) && defined( MLIB_ORM )
  float tAO = texelRoughness.r;
  float tH = texelRoughness.a;
  float cav2 = smoothstep( 0.92, 0.45, tAO ) * 0.7 + smoothstep( 0.32, 0.08, tH ) * 0.5;
  diffuseColor.rgb *= 1.0 - 0.32 * clamp( cav2, 0.0, 1.0 ) * mlGrime.z * ( 0.6 + 0.4 * gF );
  cav = max( cav, cav2 * 0.8 );
#endif
  // (d) moss in cracks and joints: damp outdoor surfaces, more toward the foot of walls and on paving joints
  if ( mlGrime.w > 0.0 && cav > 0.01 ) {
    float damp = max( openS * max( gUp, 1.0 - smoothstep( 0.1, 0.7, gyy ) ), ( 1.0 - smoothstep( 0.0, 0.35, gyy ) ) * occOk );
    float mm = smoothstep( 0.35, 0.8, cav * ( 0.55 + 0.6 * gN ) ) * damp * smoothstep( 0.35, 0.65, gN * 0.7 + gF * 0.3 ) * mlGrime.w;
    vec3 mossC = mix( vec3( 0.026, 0.042, 0.012 ), vec3( 0.07, 0.1, 0.026 ), gF );
    diffuseColor.rgb = mix( diffuseColor.rgb, mossC, clamp( mm, 0.0, 0.9 ) );
    roughnessFactor = mix( roughnessFactor, 0.9, clamp( mm, 0.0, 1.0 ) );
    mlGrowth = max( mlGrowth, mm );
  }
  // (e) dust on sheltered up-facing ledges high above the floor / ground
  if ( mlGrime2.x > 0.0 && gUp > 0.01 ) {
    float hy = mlWP.y - mlGroundY;
    float du = gUp * ( 1.0 - openS ) * smoothstep( 1.9, 2.5, hy ) * ( 0.6 + 0.4 * gN ) * mlGrime2.x;
    vec3 dustC = vec3( dot( diffuseColor.rgb, vec3( 0.333 ) ) ) * 0.5 + vec3( 0.11, 0.105, 0.095 );
    diffuseColor.rgb = mix( diffuseColor.rgb, dustC, clamp( du * 0.55, 0.0, 1.0 ) );
    roughnessFactor = mix( roughnessFactor, 0.88, clamp( du * 0.7, 0.0, 1.0 ) );
  }
  // (f) handled zones: polish + grease (compiled only when the material has handZones: MLIB_HANDS)
#ifdef MLIB_HANDS
  for ( int i = 0; i < 4; i ++ ) {
    if ( float( i ) >= mlGrimeN ) break;
    vec4 hz = mlHandZ[ i ];
    float hd = length( mlWP - hz.xyz ) / max( hz.w, 1e-3 );
    float hk = ( 1.0 - smoothstep( 0.35 + 0.25 * gN, 1.0, hd ) ) * mlHandK[ i ].x;
    roughnessFactor = mix( roughnessFactor, roughnessFactor * 0.55, clamp( hk, 0.0, 1.0 ) );
    diffuseColor.rgb *= mix( 1.0, mlHandK[ i ].y, clamp( hk, 0.0, 1.0 ) );
  }
#endif
  // (g) leaf litter, collected by the wind against walls / risers / kerbs (height map) + sparse random leaves
  // (separate define MLIB_LITTER: only ground / paving / deck materials carry this code -> compile time)
#ifdef MLIB_LITTER
  if ( mlGrime2.y > 0.0 && gUp > 0.01 && occOk > 0.5 && !( mlLodDist > 0.5 && length( vViewPosition ) > mlLodDist * 0.9 ) ) {
    float nearO = 0.0;
    for ( int k = 0; k < 8; k ++ ) {
      float a = float( k ) * 0.7854 + 0.3;
      float rad = k < 4 ? 0.28 : 0.6;
      vec2 o = vec2( cos( a ), sin( a ) ) * rad;
      float hk = mlRainOccHeight( mlWP.xz + o ) - mlWP.y;
      nearO = max( nearO, smoothstep( 0.08, 0.35, hk ) * ( 1.0 - smoothstep( 1.8, 3.5, hk ) ) * ( k < 4 ? 1.0 : 0.6 ) );
    }
    float cl = mlN( mlWP.xz * 0.35, 16.0 ) * 0.6 + mlN( mlWP.xz * 1.3 + 0.5, 32.0 ) * 0.4;
    float dens = ( 0.05 + 0.42 * nearO * smoothstep( 0.25, 0.7, cl ) + 0.1 * smoothstep( 0.62, 0.85, cl ) ) * mix( 0.2, 1.0, openS ) * mlGrime2.z;
    dens *= gUp * mlGrime2.y * ( 1.0 - mlPud );
    if ( dens > 0.004 ) {
      float cs = mlGrime2.w * 1.333;                     // cell size (m): leaf 0.075 -> 0.1 m cells
      vec2 lp = mlWP.xz / cs;
      float aaW = max( length( fwidth( lp ) ), 1e-4 );
      vec2 base = floor( lp ) - 1.0;
      float cov = 0.0, lao = 0.0, lwet = 0.0; vec3 lcol = vec3( 0.0 ); vec3 lnrm = vec3( 0.0, 1.0, 0.0 );
      for ( int j = 0; j < 9; j ++ ) {
        vec2 cid = base + vec2( float( j - ( j / 3 ) * 3 ), float( j / 3 ) );
        vec4 h = mlDpH4( cid * 1.37 + 11.3 );
        if ( h.x > dens ) continue;
        vec4 h2 = mlDpH4( cid * 0.731 + 3.7 );
        vec2 c = cid + 0.2 + 0.6 * h.yz;
        float ang = h.w * 6.2832, ca = cos( ang ), sa = sin( ang );
        vec2 q = lp - c; q = vec2( q.x * ca + q.y * sa, - q.x * sa + q.y * ca );
        // kind 0: elliptic acuminate (osmanthus / camphor), 1: narrow lanceolate (bamboo), 2: crumbled fragment
        float kind = h2.x < 0.58 ? 0.0 : ( h2.x < 0.84 ? 1.0 : 2.0 );
        float L = kind < 0.5 ? mix( 0.3, 0.5, h2.y ) : ( kind < 1.5 ? mix( 0.5, 0.82, h2.y ) : mix( 0.1, 0.18, h2.y ) );
        float W = L * ( kind < 0.5 ? mix( 0.34, 0.48, h2.z ) : ( kind < 1.5 ? mix( 0.1, 0.15, h2.z ) : mix( 0.6, 0.9, h2.z ) ) );
        float xl = q.x / L;
        float yb = q.y - W * ( h2.w - 0.5 ) * 0.9 * ( xl * xl - 0.3 );                // curved midrib (asymmetric, curled)
        float prof = pow( max( 1.0 - xl * xl, 0.0 ), kind > 0.5 && kind < 1.5 ? 0.55 : 0.8 ) * ( 1.0 - 0.28 * xl * step( kind, 1.5 ) );
        if ( kind > 1.5 ) prof *= 0.65 + 0.7 * mlVN( q * 30.0 + h.yz * 50.0 );       // ragged fragment
        float f = abs( yb ) - W * prof;
        float fe = max( f, ( abs( xl ) - 1.0 ) * L );
        float inside = 1.0 - smoothstep( - aaW, aaW, fe );
        lao = max( lao, ( 1.0 - smoothstep( 0.0, 0.06 + aaW, fe ) ) * ( 1.0 - inside ) );   // contact shadow at the rim
        if ( inside <= 0.0 ) continue;
        float pc = fract( h2.z * 5.13 + h.y * 2.71 );
        vec3 lc;
        if ( kind > 0.5 && kind < 1.5 ) lc = pc < 0.55 ? vec3( 0.24, 0.19, 0.1 ) : vec3( 0.12, 0.1, 0.065 );                       // bamboo: straw / grey-brown
        else if ( kind > 1.5 ) lc = pc < 0.6 ? vec3( 0.085, 0.052, 0.026 ) : vec3( 0.11, 0.09, 0.06 );                               // fragments
        else lc = pc < 0.25 ? vec3( 0.095, 0.058, 0.028 ) : ( pc < 0.4 ? vec3( 0.15, 0.075, 0.035 ) : ( pc < 0.72 ? vec3( 0.22, 0.15, 0.06 ) : ( pc < 0.88 ? vec3( 0.26, 0.21, 0.08 ) : vec3( 0.13, 0.14, 0.05 ) ) ) );
        lc = mix( vec3( dot( lc, vec3( 0.3, 0.55, 0.15 ) ) ), lc, 0.72 );                 // weathered, less saturated
        float edgeD = clamp( - f / max( W * prof, 1e-3 ), 0.0, 1.0 );                   // 0 at the margin .. 1 on the midrib
        lc *= ( 0.72 + 0.56 * mlVN( q * 12.0 + h.zw * 40.0 ) ) * mix( 0.68, 1.0, smoothstep( 0.0, 0.35, edgeD ) );
        lc *= 1.0 - 0.2 * ( 1.0 - smoothstep( 0.0, 0.07, abs( yb ) / max( W, 1e-3 ) ) ) * step( kind, 1.5 );
        vec2 nl = vec2( ( h2.y - 0.5 ) * 0.25, sign( yb ) * ( 1.0 - edgeD ) * 0.5 + ( h.w - 0.5 ) * 0.25 );   // cupped blade
        vec2 nw = vec2( nl.x * ca - nl.y * sa, nl.x * sa + nl.y * ca );
        lcol = mix( lcol, lc, inside );
        lnrm = mix( lnrm, normalize( vec3( nw.x, 1.0, nw.y ) ), inside );
        lwet = mix( lwet, h2.w, inside );
        cov = max( cov, inside );
      }
      // far away: the leaves average into a faint tint instead of shimmering
      float lod = smoothstep( 0.06, 0.25, aaW );
      lcol = mix( lcol, vec3( 0.14, 0.095, 0.045 ), lod );
      cov = mix( cov, clamp( dens * 0.32, 0.0, 0.5 ), lod );
      diffuseColor.rgb *= 1.0 - 0.38 * lao * ( 1.0 - lod ) * ( 1.0 - cov );
      float wl = smoothstep( 0.05, 0.6, mlWetness * mlWetGlobal ) * mix( 0.6, 1.0, openS );
      lcol *= 1.0 - 0.34 * wl;
      diffuseColor.rgb = mix( diffuseColor.rgb, lcol, cov );
      roughnessFactor = mix( roughnessFactor, mix( 0.66, 0.36 + 0.14 * lwet, wl ), cov );
      normal = normalize( mix( normal, normalize( mat3( viewMatrix ) * lnrm ), cov * ( 1.0 - lod ) ) );
      mlGrowth = max( mlGrowth, cov * 0.8 );
    }
  }
#endif
}
#endif
`;

// ------------------------------------------------------------------------------------------------ parameters
const col3 = (c, d) => (Array.isArray(c) ? new THREE.Vector3(c[0], c[1], c[2]) : new THREE.Vector3(...(d || [1, 1, 1])));

/** Edge presets: radius m, bevel, wear, chip, tint, rough delta, dirt reach m, dirt tone, dirt amount, hand, hand tone, nose, dirt rough */
export const EDGE_PRESETS = {
  stone:     { r: 0.012, bevel: 0.9, wear: 0.35, chip: 0.55, tint: [1.12, 1.1, 1.06], rough: 0.05, dirtR: 0.035, dirtTone: 0.7, dirt: 0.8, hand: 0.35, handTone: 0.93, nose: 1.0, dirtRough: 0.12 },
  granite:   { r: 0.014, bevel: 0.9, wear: 0.3, chip: 0.6, tint: [1.1, 1.09, 1.06], rough: 0.04, dirtR: 0.03, dirtTone: 0.72, dirt: 0.8, hand: 0.3, handTone: 0.95, nose: 1.4, dirtRough: 0.12 },
  brick:     { r: 0.006, bevel: 0.8, wear: 0.25, chip: 0.75, tint: [1.08, 1.07, 1.05], rough: 0.04, dirtR: 0.03, dirtTone: 0.72, dirt: 0.8, hand: 0.2, handTone: 0.95, nose: 0.8, dirtRough: 0.1 },
  tile:      { r: 0.004, bevel: 0.8, wear: 0.25, chip: 0.25, tint: [1.08, 1.07, 1.05], rough: 0.06, dirtR: 0.02, dirtTone: 0.75, dirt: 0.8, hand: 0.1, handTone: 0.95, nose: 0.6, dirtRough: 0.12 },
  plaster:   { r: 0.016, bevel: 1.0, wear: 0.15, chip: 0.0, tint: [0.9, 0.88, 0.84], rough: 0.02, dirtR: 0.06, dirtTone: 0.8, dirt: 0.8, hand: 0.55, handTone: 0.88, nose: 0.5, dirtRough: 0.06 },
  wood:      { r: 0.007, bevel: 0.9, wear: 0.5, chip: 0.0, tint: [1.28, 1.17, 1.02], rough: -0.04, dirtR: 0.022, dirtTone: 0.72, dirt: 0.8, hand: 0.7, handTone: 0.84, nose: 1.0, dirtRough: 0.1 },
  woodOut:   { r: 0.009, bevel: 0.9, wear: 0.35, chip: 0.0, tint: [1.12, 1.1, 1.06], rough: 0.06, dirtR: 0.03, dirtTone: 0.7, dirt: 0.8, hand: 0.5, handTone: 0.86, nose: 1.2, dirtRough: 0.1 },
  furniture: { r: 0.0045, bevel: 0.85, wear: 0.4, chip: 0.04, tint: [1.16, 1.1, 1.02], rough: -0.06, dirtR: 0.012, dirtTone: 0.78, dirt: 0.7, hand: 0.8, handTone: 0.88, nose: 0.6, dirtRough: 0.08 },
  lacquer:   { r: 0.0025, bevel: 0.85, wear: 0.45, chip: 0.08, tint: [1.6, 1.3, 1.05], rough: 0.08, dirtR: 0.01, dirtTone: 0.8, dirt: 0.6, hand: 0.6, handTone: 0.9, nose: 0.5, dirtRough: 0.06 },
  metal:     { r: 0.0018, bevel: 0.8, wear: 0.6, chip: 0.0, tint: [1.35, 1.28, 1.15], rough: -0.15, dirtR: 0.008, dirtTone: 0.6, dirt: 0.8, hand: 0.8, handTone: 1.05, nose: 0.4, dirtRough: 0.15 },
  roof:      { r: 0.004, bevel: 0.7, wear: 0.15, chip: 0.3, tint: [1.06, 1.06, 1.05], rough: 0.04, dirtR: 0.02, dirtTone: 0.75, dirt: 0.6, hand: 0.0, handTone: 1, nose: 0.0, dirtRough: 0.08 },
};
export function edgeParams(e) {
  const p = { ...(typeof e === 'string' ? EDGE_PRESETS[e] : EDGE_PRESETS[e?.preset] || EDGE_PRESETS.stone), ...(typeof e === 'object' ? e : {}) };
  return {
    mlEdgeK: new THREE.Vector4(p.r ?? 0.008, p.bevel ?? 0.9, p.wear ?? 0.3, p.chip ?? 0.4),
    mlEdgeT: col3(p.tint, [1.1, 1.08, 1.05]),
    mlEdgeC: new THREE.Vector4(p.dirtR ?? 0.03, p.dirtTone ?? 0.72, p.dirt ?? 0.8, p.rough ?? 0.04),
    mlEdgeH: new THREE.Vector4(p.hand ?? 0.4, p.handTone ?? 0.9, p.nose ?? 1, p.dirtRough ?? 0.1),
  };
}

/** Grime presets: streak, splash, cavity, moss, dust, litter, litter density, leaf size (m) */
export const GRIME_PRESETS = {
  wall:     { streak: 1.0, splash: 1.0, cavity: 0.6, moss: 0.55, dust: 0.0, litter: 0.0 },
  paving:   { streak: 0.5, splash: 0.7, cavity: 0.7, moss: 0.6, dust: 0.4, litter: 1.0, density: 1.0 },
  ground:   { streak: 0.0, splash: 0.0, cavity: 0.3, moss: 0.3, dust: 0.0, litter: 0.8, density: 0.8 },
  woodOut:  { streak: 0.6, splash: 0.9, cavity: 0.5, moss: 0.3, dust: 0.7, litter: 0.7, density: 0.8 },
  timber:   { streak: 0.4, splash: 0.8, cavity: 0.4, moss: 0.15, dust: 0.8, litter: 0.0 },
  roof:     { streak: 0.0, splash: 0.0, cavity: 0.35, moss: 0.0, dust: 0.0, litter: 0.0 },
  interior: { streak: 0.0, splash: 0.0, cavity: 0.6, moss: 0.0, dust: 0.7, litter: 0.0 },
  goods:    { streak: 0.0, splash: 0.0, cavity: 0.5, moss: 0.0, dust: 0.3, litter: 0.0 },
};
/** true when a grime config compiles the leaf-litter code (structural: define MLIB_LITTER, key letter 'j') */
export function grimeHasLitter(g) {
  if (!g) return false;
  const p = { ...(typeof g === 'string' ? GRIME_PRESETS[g] : GRIME_PRESETS[g?.preset] || GRIME_PRESETS.wall), ...(typeof g === 'object' ? g : {}) };
  return (p.litter ?? 0) > 0;
}
export function grimeParams(g, handZones = null) {
  const p = { ...(typeof g === 'string' ? GRIME_PRESETS[g] : GRIME_PRESETS[g?.preset] || GRIME_PRESETS.wall), ...(typeof g === 'object' ? g : {}) };
  const hz = Array.from({ length: 4 }, () => new THREE.Vector4(0, -1e4, 0, 0.001));
  const hk = Array.from({ length: 4 }, () => new THREE.Vector4(0, 1, 0, 0));
  const list = (handZones || p.handZones || []).slice(0, 4);
  list.forEach((z, i) => { hz[i].set(z.c[0], z.c[1], z.c[2], z.r ?? 0.15); hk[i].set(z.k ?? 1, z.tone ?? 0.85, 0, 0); });
  return {
    mlGrime: new THREE.Vector4(p.streak ?? 0, p.splash ?? 0, p.cavity ?? 0, p.moss ?? 0),
    mlGrime2: new THREE.Vector4(p.dust ?? 0, p.litter ?? 0, p.density ?? 1, p.leaf ?? 0.075),
    mlHandZ: hz, mlHandK: hk, mlGrimeN: list.length,
  };
}

// ------------------------------------------------------------------------------------------------ geometry helpers
/**
 * mats.edges(geometry, { angle = 30, coplanar = 10, boundary = true, weld = 1e-4 }) -> geometry with attribute 'mlEdge'.
 * Finds crease edges (dihedral > angle, convex or concave) and open boundaries, then stores for every triangle corner
 * the signed in-plane distance (m) to up to 3 crease LINES of its face (its own creases + the face's creases that
 * touch its vertices). Indexed geometry is converted to non-indexed: USE THE RETURNED GEOMETRY. Cost ~0.5-1 us / tri;
 * run it on template geometries before instancing / merging (merging keeps the attribute).
 */
export function computeEdges(geometry, opts = {}) {
  const g = geometry.index !== null ? geometry.toNonIndexed() : geometry;
  const pos = g.attributes.position;
  const n = pos.count, T = (n / 3) | 0;
  const cosA = Math.cos(THREE.MathUtils.degToRad(opts.angle ?? 30));
  const cosC = Math.cos(THREE.MathUtils.degToRad(opts.coplanar ?? 10));
  const boundary = opts.boundary ?? true;
  const q = 1 / (opts.weld ?? 1e-4);
  const X = new Float64Array(n * 3);
  if (!pos.isInterleavedBufferAttribute && pos.itemSize === 3) X.set(pos.array.subarray(0, n * 3));
  else for (let i = 0; i < n; i++) { X[i * 3] = pos.getX(i); X[i * 3 + 1] = pos.getY(i); X[i * 3 + 2] = pos.getZ(i); }
  // ---- weld vertices by quantised position (open addressing hash)
  let cap = 16; while (cap < n * 2) cap <<= 1;
  let mask = cap - 1;
  const vt = new Int32Array(cap).fill(-1);
  const Q = new Int32Array(n * 3), vid = new Int32Array(n);
  let nv = 0;
  for (let i = 0; i < n; i++) {
    const qx = Math.round(X[i * 3] * q) | 0, qy = Math.round(X[i * 3 + 1] * q) | 0, qz = Math.round(X[i * 3 + 2] * q) | 0;
    Q[i * 3] = qx; Q[i * 3 + 1] = qy; Q[i * 3 + 2] = qz;
    let h = (Math.imul(qx, 73856093) ^ Math.imul(qy, 19349663) ^ Math.imul(qz, 83492791)) & mask;
    for (;;) {
      const j = vt[h];
      if (j < 0) { vt[h] = i; vid[i] = nv++; break; }
      if (Q[j * 3] === qx && Q[j * 3 + 1] === qy && Q[j * 3 + 2] === qz) { vid[i] = vid[j]; break; }
      h = (h + 1) & mask;
    }
  }
  // ---- triangle normals / centroids
  const N = new Float64Array(T * 3), C = new Float64Array(T * 3), ok = new Uint8Array(T);
  for (let t = 0; t < T; t++) {
    const a = t * 9;
    const ux = X[a + 3] - X[a], uy = X[a + 4] - X[a + 1], uz = X[a + 5] - X[a + 2];
    const vx = X[a + 6] - X[a], vy = X[a + 7] - X[a + 1], vz = X[a + 8] - X[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (l < 1e-12) continue;
    ok[t] = 1; N[t * 3] = nx / l; N[t * 3 + 1] = ny / l; N[t * 3 + 2] = nz / l;
    C[t * 3] = (X[a] + X[a + 3] + X[a + 6]) / 3; C[t * 3 + 1] = (X[a + 1] + X[a + 4] + X[a + 7]) / 3; C[t * 3 + 2] = (X[a + 2] + X[a + 5] + X[a + 8]) / 3;
  }
  // ---- edge table: (min id, max id) -> incident triangle-edges te = t*3+i (2 inline slots, rare overflow in a Map)
  cap = 16; while (cap < T * 6) cap <<= 1;
  mask = cap - 1;
  const eA = new Int32Array(cap).fill(-1), eB = new Int32Array(cap), e0 = new Int32Array(cap), e1 = new Int32Array(cap).fill(-1);
  const over = new Map();
  for (let t = 0; t < T; t++) {
    if (!ok[t]) continue;
    for (let i = 0; i < 3; i++) {
      let a = vid[t * 3 + (i + 1) % 3], b = vid[t * 3 + (i + 2) % 3];
      if (a > b) { const s = a; a = b; b = s; }
      let h = (Math.imul(a, 73856093) ^ Math.imul(b, 19349663)) & mask;
      for (;;) {
        if (eA[h] < 0) { eA[h] = a; eB[h] = b; e0[h] = t * 3 + i; break; }
        if (eA[h] === a && eB[h] === b) {
          if (e1[h] < 0) e1[h] = t * 3 + i;
          else { let L = over.get(h); if (!L) { L = []; over.set(h, L); } L.push(t * 3 + i); }
          break;
        }
        h = (h + 1) & mask;
      }
    }
  }
  // ---- crease segments (typed), registered per vertex id (CSR)
  const own = new Int32Array(T * 3).fill(-1);
  let ns = 0, scap = 1024;
  let S = new Float64Array(scap * 11), ST = new Int32Array(scap);           // per seg: ax ay az dx dy dz ix iy iz len concave
  const addSeg = (t, i, concave) => {
    const c0 = t * 3 + (i + 1) % 3, c1 = t * 3 + (i + 2) % 3, co = t * 3 + i;
    const ax = X[c0 * 3], ay = X[c0 * 3 + 1], az = X[c0 * 3 + 2];
    let dx = X[c1 * 3] - ax, dy = X[c1 * 3 + 1] - ay, dz = X[c1 * 3 + 2] - az;
    const dl = Math.sqrt(dx * dx + dy * dy + dz * dz); if (dl < 1e-9) return;
    dx /= dl; dy /= dl; dz /= dl;
    let ix = N[t * 3 + 1] * dz - N[t * 3 + 2] * dy, iy = N[t * 3 + 2] * dx - N[t * 3] * dz, iz = N[t * 3] * dy - N[t * 3 + 1] * dx;
    if (ix * (X[co * 3] - ax) + iy * (X[co * 3 + 1] - ay) + iz * (X[co * 3 + 2] - az) < 0) { ix = -ix; iy = -iy; iz = -iz; }
    if (ns >= scap) { scap *= 2; const S2 = new Float64Array(scap * 11); S2.set(S); S = S2; const T2 = new Int32Array(scap); T2.set(ST); ST = T2; }
    const o = ns * 11;
    S[o] = ax; S[o + 1] = ay; S[o + 2] = az; S[o + 3] = dx; S[o + 4] = dy; S[o + 5] = dz; S[o + 6] = ix; S[o + 7] = iy; S[o + 8] = iz; S[o + 9] = dl; S[o + 10] = concave;
    ST[ns] = t; own[t * 3 + i] = ns; ns++;
  };
  const dotN = (t, u) => N[t * 3] * N[u * 3] + N[t * 3 + 1] * N[u * 3 + 1] + N[t * 3 + 2] * N[u * 3 + 2];
  const classify = (te, L) => {
    const t = (te / 3) | 0, i = te % 3;
    let best = -2, bu = -1;
    for (let k = 0; k < L.length; k++) { const u = (L[k] / 3) | 0; if (u === t) continue; const d = dotN(t, u); if (d > best) { best = d; bu = u; } }
    if (bu < 0) { if (boundary) addSeg(t, i, 0); return; }
    if (best > cosA) return;
    const p0 = (t * 3 + (i + 1) % 3) * 3, p1 = (t * 3 + (i + 2) % 3) * 3;
    const mx = (X[p0] + X[p1]) / 2, my = (X[p0 + 1] + X[p1 + 1]) / 2, mz = (X[p0 + 2] + X[p1 + 2]) / 2;
    const s = N[t * 3] * (C[bu * 3] - mx) + N[t * 3 + 1] * (C[bu * 3 + 1] - my) + N[t * 3 + 2] * (C[bu * 3 + 2] - mz);
    addSeg(t, i, s > 1e-7 ? 1 : 0);
  };
  const L2 = [0, 0];
  for (let h = 0; h < cap; h++) {
    if (eA[h] < 0) continue;
    const ov = over.get(h);
    if (ov) { const L = [e0[h], e1[h], ...ov]; for (const te of L) classify(te, L); continue; }
    if (e1[h] < 0) { L2.length = 1; L2[0] = e0[h]; classify(e0[h], L2); L2.length = 2; continue; }
    // common manifold case, inlined
    const ta = (e0[h] / 3) | 0, tb = (e1[h] / 3) | 0;
    if (dotN(ta, tb) > cosA) continue;
    L2[0] = e0[h]; L2[1] = e1[h];
    classify(e0[h], L2); classify(e1[h], L2);
  }
  // CSR: vertex id -> segments touching it
  const cnt = new Int32Array(nv + 1);
  for (let s = 0; s < ns; s++) { const t = ST[s]; for (let c = 0; c < 3; c++) if (own[t * 3 + c] === s) { cnt[vid[t * 3 + (c + 1) % 3] + 1]++; cnt[vid[t * 3 + (c + 2) % 3] + 1]++; } }
  for (let v = 0; v < nv; v++) cnt[v + 1] += cnt[v];
  const fillp = cnt.slice(0, nv), adj = new Int32Array(cnt[nv]);
  for (let t = 0; t < T; t++) for (let c = 0; c < 3; c++) {
    const s = own[t * 3 + c]; if (s < 0) continue;
    adj[fillp[vid[t * 3 + (c + 1) % 3]]++] = s; adj[fillp[vid[t * 3 + (c + 2) % 3]]++] = s;
  }
  // ---- per triangle: up to 3 crease lines of its own face, nearest to the centroid
  const out = new Float32Array(n * 4);
  const NONE = 9999;
  const cand = new Int32Array(64), cd = new Float64Array(64);
  for (let t = 0; t < T; t++) {
    const o0 = t * 12;
    out[o0] = out[o0 + 1] = out[o0 + 2] = NONE; out[o0 + 3] = 52;
    out[o0 + 4] = out[o0 + 5] = out[o0 + 6] = NONE; out[o0 + 7] = 52;
    out[o0 + 8] = out[o0 + 9] = out[o0 + 10] = NONE; out[o0 + 11] = 52;
    if (!ok[t]) continue;
    let nc = 0;
    const push = (s) => { for (let k = 0; k < nc; k++) if (cand[k] === s) return; if (nc < 64) cand[nc++] = s; };
    for (let i = 0; i < 3; i++) if (own[t * 3 + i] >= 0) push(own[t * 3 + i]);
    for (let c = 0; c < 3; c++) {
      const v = vid[t * 3 + c];
      for (let k = cnt[v]; k < cnt[v + 1]; k++) {
        const s = adj[k], u = ST[s];
        if (u !== t) {
          if (dotN(t, u) < cosC) continue;
          const so = s * 11;
          const pd = Math.abs(N[t * 3] * (S[so] - C[t * 3]) + N[t * 3 + 1] * (S[so + 1] - C[t * 3 + 1]) + N[t * 3 + 2] * (S[so + 2] - C[t * 3 + 2]));
          if (pd > 0.002 + S[so + 9] * 0.02) continue;
          // r5 (arch #1): on a CURVED arris the neighbouring segment's line, extended past the shared vertex, cuts into
          // this triangle (a short slanted 'stitch' line per segment = the dashed seam on the 漏窗 bars) -> skip it
          let cut = false;
          for (let c2 = 0; c2 < 3 && !cut; c2++) {
            const p = (t * 3 + c2) * 3;
            if ((X[p] - S[so]) * S[so + 6] + (X[p + 1] - S[so + 1]) * S[so + 7] + (X[p + 2] - S[so + 2]) * S[so + 8] < -2e-4) cut = true;
          }
          if (cut) continue;
        }
        push(s);
      }
    }
    if (!nc) continue;
    // r5: member width = distance between two opposite, parallel convex creases (lattice bar, rafter, strip face): the
    // shader caps the bevel radius at ~28 % of it (w = 2 + width; 52 = no opposite pair)
    let wid = 50;
    for (let a = 0; a < nc; a++) {
      const sa = cand[a] * 11; if (S[sa + 10] > 0.5) continue;
      for (let b = a + 1; b < nc; b++) {
        const sb = cand[b] * 11; if (S[sb + 10] > 0.5) continue;
        if (Math.abs(S[sa + 3] * S[sb + 3] + S[sa + 4] * S[sb + 4] + S[sa + 5] * S[sb + 5]) < 0.94) continue;
        if (S[sa + 6] * S[sb + 6] + S[sa + 7] * S[sb + 7] + S[sa + 8] * S[sb + 8] > -0.9) continue;
        const da = (C[t * 3] - S[sa]) * S[sa + 6] + (C[t * 3 + 1] - S[sa + 1]) * S[sa + 7] + (C[t * 3 + 2] - S[sa + 2]) * S[sa + 8];
        const db = (C[t * 3] - S[sb]) * S[sb + 6] + (C[t * 3 + 1] - S[sb + 1]) * S[sb + 7] + (C[t * 3 + 2] - S[sb + 2]) * S[sb + 8];
        if (da > -1e-4 && db > -1e-4) wid = Math.min(wid, da + db);
      }
    }
    out[o0 + 3] = out[o0 + 7] = out[o0 + 11] = 2 + Math.max(wid, 0.002);
    for (let k = 0; k < nc; k++) {
      const so = cand[k] * 11;
      const px = C[t * 3] - S[so], py = C[t * 3 + 1] - S[so + 1], pz = C[t * 3 + 2] - S[so + 2];
      const hh = Math.max(0, Math.min(S[so + 9], px * S[so + 3] + py * S[so + 4] + pz * S[so + 5]));
      const ex = px - S[so + 3] * hh, ey = py - S[so + 4] * hh, ez = pz - S[so + 5] * hh;
      cd[k] = ex * ex + ey * ey + ez * ez;
    }
    for (let j = 0; j < 3 && j < nc; j++) {
      let bk = j;
      for (let k = j + 1; k < nc; k++) if (cd[k] < cd[bk]) bk = k;
      const ts = cand[j]; cand[j] = cand[bk]; cand[bk] = ts; const td = cd[j]; cd[j] = cd[bk]; cd[bk] = td;
      const so = cand[j] * 11, conc = S[so + 10] > 0.5;
      for (let c = 0; c < 3; c++) {
        const p = (t * 3 + c) * 3;
        const d = (X[p] - S[so]) * S[so + 6] + (X[p + 1] - S[so + 1]) * S[so + 7] + (X[p + 2] - S[so + 2]) * S[so + 8];
        out[(t * 3 + c) * 4 + j] = conc ? 1000 + d : d;
      }
    }
  }
  g.setAttribute('mlEdge', new THREE.BufferAttribute(out, 4));
  g.userData.mlEdges = { creases: ns, tris: T };
  return g;
}

// small seeded 3D value noise for the geometry helpers
function hash3(x, y, z, s) { let h = (x * 374761393 + y * 668265263 + z * 2147483647 + s * 1442695041) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; }
function vnoise3(x, y, z, s) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z), xf = x - xi, yf = y - yi, zf = z - zi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf), w = zf * zf * (3 - 2 * zf);
  let r = 0;
  for (let k = 0; k < 8; k++) {
    const a = k & 1, b = (k >> 1) & 1, c = (k >> 2) & 1;
    r += hash3(xi + a, yi + b, zi + c, s) * (a ? u : 1 - u) * (b ? v : 1 - v) * (c ? w : 1 - w);
  }
  return r;
}

/**
 * deperf.jitter(geometry, { amp = 0.002 m, scale = 0.4 m, seed = 1, axes = [1,1,1], normals = false }): coherent
 * position noise (a function of position, so welded / coincident vertices stay together: no cracks). In place.
 */
export function jitter(geometry, { amp = 0.002, scale = 0.4, seed = 1, axes = [1, 1, 1], normals = false } = {}) {
  const p = geometry.attributes.position, f = 1 / scale;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    p.setXYZ(i,
      x + (vnoise3(x * f, y * f, z * f, seed) - 0.5) * 2 * amp * axes[0],
      y + (vnoise3(x * f + 17.3, y * f, z * f, seed + 1) - 0.5) * 2 * amp * axes[1],
      z + (vnoise3(x * f, y * f + 9.1, z * f, seed + 2) - 0.5) * 2 * amp * axes[2]);
  }
  p.needsUpdate = true;
  if (normals) geometry.computeVertexNormals();
  geometry.computeBoundingBox(); geometry.computeBoundingSphere();
  return geometry;
}

/** deperf.sag(geometry, { axis: 'x'|'z', amount = 0.01 m (mid-span drop), min, max }): parabolic sag in -Y along a span. In place. */
export function sag(geometry, { axis = 'x', amount = 0.01, min, max } = {}) {
  geometry.computeBoundingBox();
  const bb = geometry.boundingBox, p = geometry.attributes.position;
  const a0 = min ?? bb.min[axis], a1 = max ?? bb.max[axis], L = Math.max(a1 - a0, 1e-6);
  const get = axis === 'x' ? (i) => p.getX(i) : axis === 'y' ? (i) => p.getY(i) : (i) => p.getZ(i);
  for (let i = 0; i < p.count; i++) {
    const u = THREE.MathUtils.clamp((get(i) - a0) / L, 0, 1);
    p.setY(i, p.getY(i) - amount * 4 * u * (1 - u));
  }
  p.needsUpdate = true; geometry.computeBoundingBox(); geometry.computeBoundingSphere();
  return geometry;
}

/** deperf.boxUV(geometry, { scale = 1 }): metre UVs by box projection of the face normal (V = up on vertical faces). In place. */
export function boxUV(geometry, { scale = 1 } = {}) {
  const p = geometry.attributes.position, nrm = geometry.attributes.normal || (geometry.computeVertexNormals(), geometry.attributes.normal);
  const uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    const ax = Math.abs(nrm.getX(i)), ay = Math.abs(nrm.getY(i)), az = Math.abs(nrm.getZ(i));
    let u, v;
    if (ay >= ax && ay >= az) { u = p.getX(i); v = p.getZ(i); }
    else if (ax >= az) { u = p.getZ(i) * Math.sign(nrm.getX(i) || 1); v = p.getY(i); }
    else { u = -p.getX(i) * Math.sign(nrm.getZ(i) || 1); v = p.getY(i); }
    uv[i * 2] = u * scale; uv[i * 2 + 1] = v * scale;
  }
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return geometry;
}

/**
 * deperf.chamferBox(w, h, d, { r = 0.01, seg = 3, edges = false }): box with REAL rounded arrises (three's
 * RoundedBoxGeometry), metre box-projected UVs, centred at the origin. Use where an arris is seen at 0.6-2 m.
 * edges: true also writes mlEdge (useful for the handled / concave shading; the bevel is then geometric).
 */
export function chamferBox(w, h, d, { r = 0.01, seg = 3, edges = false } = {}) {
  r = Math.max(1e-4, Math.min(r, w / 2 - 1e-4, h / 2 - 1e-4, d / 2 - 1e-4));
  const g = new RoundedBoxGeometry(w, h, d, seg, r);
  boxUV(g);
  g.computeBoundingBox(); g.computeBoundingSphere();
  return edges ? computeEdges(g, { angle: 50 }) : g;
}

/**
 * deperf.jitterInstances(instancedMesh, { pos = 0.004 m, rot = 0.6 deg, scale = 0.01, seed = 1, axes: { rot: [1,1,1] } }):
 * per-instance misalignment (lean / twist / offset / size), applied on top of the existing matrices. In place.
 */
export function jitterInstances(mesh, { pos = 0.004, rot = 0.6, scale = 0.01, seed = 1, rotAxes = [1, 1, 1] } = {}) {
  const m = new THREE.Matrix4(), j = new THREE.Matrix4(), e = new THREE.Euler(), r = THREE.MathUtils.degToRad(rot);
  for (let i = 0; i < mesh.count; i++) {
    const h = (k) => hash3(i, k, seed, 77) - 0.5;
    mesh.getMatrixAt(i, m);
    e.set(h(1) * 2 * r * rotAxes[0], h(2) * 2 * r * rotAxes[1], h(3) * 2 * r * rotAxes[2]);
    j.makeRotationFromEuler(e);
    const s = 1 + h(4) * 2 * scale;
    j.scale(new THREE.Vector3(s, s, s));
    j.setPosition(h(5) * 2 * pos, h(6) * 2 * pos * 0.3, h(7) * 2 * pos);
    m.multiply(j);
    mesh.setMatrixAt(i, m);
  }
  mesh.instanceMatrix.needsUpdate = true;
  return mesh;
}
