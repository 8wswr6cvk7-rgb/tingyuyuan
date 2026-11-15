// terrain/stone.js — paving/stone material variants built on the shared catalog materials.
// Adds: per-stone tint (vertex colour), fibrous moss creeping from the joints onto the top edges (driven by the
// aStone edge-distance attribute and eroded by the baked moss cushion texture — never hard-edged splats),
// soil-line grime / moss on the visible sides, soft lichen rosettes, a waterline algae band, traffic polish,
// optional roughness remap (outdoor bricks cut from the polished tile texture) and — only while the material
// library is still a flat stand-in — fallback grain & wetness.
// Samplers: only the library's (map, normal, ORM / triplanar set, rain-occlusion, puddle reflection, sky
// volume) — the terrain patch is pure ALU so library stone stays within 16 units with 4 point shadows.
import * as THREE from 'three';
import { occGlsl } from './occ.js';

const VERT_PARS = /* glsl */`
attribute vec2 aStone;
attribute vec3 aStone2;
varying vec2 vStoneP;
varying vec3 vStone2;
varying vec3 vSW;
varying vec3 vSNW;
`;
const VERT_MAIN = /* glsl */`
vStoneP = aStone;
vStone2 = aStone2;
#ifdef USE_INSTANCING
  vSW = ( modelMatrix * instanceMatrix * vec4( transformed, 1.0 ) ).xyz;
  vSNW = normalize( mat3( modelMatrix ) * mat3( instanceMatrix ) * objectNormal );
#else
  vSW = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;
  vSNW = normalize( mat3( modelMatrix ) * objectNormal );
#endif
`;
const FRAG_PARS = /* glsl */`
varying vec2 vStoneP;
varying vec3 vStone2;
varying vec3 vSW;
varying vec3 vSNW;
uniform float uWaterY, uSelfWet, uMossiness, uLichen, uFallback, uPolish, uRoughTo, uRoughMix, uCleft, uTool, uJoint, uPudBias, uFilm, uWetSatin;
uniform vec3 uMossTint;
uniform vec4 uPoolA, uPoolB;     // r5: authored settled hollows (x, z, rx, rz; rx = 0 off) where standing water pools
__RAINOCC__
float tsH( vec2 p ) { vec3 p3 = fract( vec3( p.xyx ) * 0.1031 ); p3 += dot( p3, p3.yzx + 33.33 ); return fract( ( p3.x + p3.y ) * p3.z ); }
float tsN( vec2 p ) {
  vec2 i = floor( p ), f = fract( p ); vec2 u = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( tsH( i ), tsH( i + vec2( 1.0, 0.0 ) ), u.x ), mix( tsH( i + vec2( 0.0, 1.0 ) ), tsH( i + vec2( 1.0, 1.0 ) ), u.x ), u.y );
}
float tsNR( vec2 p, float k ) { float c = cos( k ), s = sin( k ); return tsN( vec2( c * p.x - s * p.y, s * p.x + c * p.y ) + k * 7.3 ); }
`;
const FRAG_COLOR = /* glsl */`
float sMoss = 0.0, sPolish = 0.0, sGrain = 0.0, sJoint = 0.0, sTraffic = 0.0, sLowP = 0.0, sFilm = 0.0, sSatin = 0.0, sPoolK = 0.0; vec2 sMossN = vec2( 0.0 ); vec3 sRelief = vec3( 0.0 );
{
  vec3 sw = vSW; vec3 snw = normalize( vSNW );
  float edge = max( vStoneP.x, 0.0 ), foot = clamp( - vStoneP.x, 0.0, 1.0 ), sr = vStoneP.y;
  // r3b (aStone2): bd = metres to the paved band's outer edge (9 = interior), trf = walked centre band 0..1,
  // lowS = the stone sits low / sunk / dished (standing water)
  float bd = max( vStone2.x, 0.0 ), trf = clamp( vStone2.y, 0.0, 1.0 ), lowS = clamp( vStone2.z, 0.0, 1.0 ), lowX = clamp( vStone2.z - 1.0, 0.0, 1.0 );
  float jd = vStone2.x < 0.0 ? - vStone2.x : 9.0;     // coursed walls: metres along the face to a vertical joint
  vec2 hq = sw.xz + sw.y * 0.37;
  float n1 = tsN( hq * 14.0 + sr * 57.0 );
  float n2 = tsN( hq * 41.0 + sr * 23.0 ) * 0.6 + tsN( hq * 97.0 ) * 0.4;
  float n3 = tsN( sw.xz * 0.9 + 3.1 ) * 0.65 + tsN( sw.xz * 2.3 - 1.7 ) * 0.35;
  float n4 = tsN( hq * 260.0 + sr * 11.0 );
  float up = smoothstep( 0.55, 0.9, snw.y );
  // ---- surface relief (ALU, world space, triplanar): cleft split faces, tooling grooves, pitting; per-stone
  // variant. Triplanar (not a per-vertex tangent frame) so curved stone ends never compress the noise into streaks.
  {
    vec3 tw = pow( abs( snw ), vec3( 4.0 ) ); tw /= ( tw.x + tw.y + tw.z );
    vec2 qX = sw.zy + sr * 31.0, qY = sw.xz + sr * 31.0, qZ = sw.xy + sr * 31.0;
    float vk = fract( sr * 13.7 );
    vec3 gw = vec3( 0.0 );
    // cleft: ridged low-relief facets of a split face (steps everywhere; other stones on the sides only)
    float cl = max( uCleft, ( 1.0 - up ) * 0.55 );
    if ( cl > 0.01 ) {
      // rotated octaves (value-noise grid never shows); slopes ~0.05 / 0.08 / 0.09 (2-6 mm relief) — a split
      // granite face is rough at the grain scale, not a field of tilted tiles
      const float e = 0.006;
      for ( int o = 0; o < 3; o ++ ) {
        float f = o == 0 ? 5.5 : ( o == 1 ? 15.0 : 41.0 );
        float k = o == 0 ? 0.6 : ( o == 1 ? 1.9 : 2.7 );
        float a = ( o == 0 ? 0.0055 : ( o == 1 ? 0.0035 : 0.0016 ) ) / e;
        if ( tw.x > 0.02 ) { vec2 qq = qX * f; float h0 = tsNR( qq, k ); gw += tw.x * a * vec3( 0.0, tsNR( qq + vec2( 0.0, e * f ), k ) - h0, tsNR( qq + vec2( e * f, 0.0 ), k ) - h0 ); }
        if ( tw.y > 0.02 ) { vec2 qq = qY * f; float h0 = tsNR( qq, k ); gw += tw.y * a * vec3( tsNR( qq + vec2( e * f, 0.0 ), k ) - h0, 0.0, tsNR( qq + vec2( 0.0, e * f ), k ) - h0 ); }
        if ( tw.z > 0.02 ) { vec2 qq = qZ * f; float h0 = tsNR( qq, k ); gw += tw.z * a * vec3( tsNR( qq + vec2( e * f, 0.0 ), k ) - h0, tsNR( qq + vec2( 0.0, e * f ), k ) - h0, 0.0 ); }
      }
      gw *= cl * ( 1.0 + ( 1.0 - up ) * 0.8 );
    }
    // tooling grooves (dressed tops only, on ~40 % of the stones), faded by pixel footprint (never aliases)
    float tool = uTool * up * step( vk, 0.4 ) * ( 1.0 - uCleft ) * ( 1.0 - trf );
    if ( tool > 0.01 ) {
      float ang = sr * 6.2832;
      vec2 dir = vec2( cos( ang ), sin( ang ) );
      float t = dot( sw.xz, dir ) * 230.0 + tsN( sw.xz * 9.0 ) * 1.6;
      float fw = fwidth( t );
      float fade = 1.0 - smoothstep( 0.25, 0.7, fw );
      float ph = fract( t ) - 0.5;
      float rowA = 0.6 + 0.4 * tsN( vec2( t * 0.07, sr * 9.0 ) );
      gw.xz += dir * ( ph * 2.0 ) * 0.22 * rowA * fade * tool;
      diffuseColor.rgb *= 1.0 + ( 0.06 - 0.12 * abs( ph ) ) * fade * tool;
    }
    // pitting (weathered granite / bluestone): small dark pits on another ~30 %
    float pit = up * step( 0.4, vk ) * step( vk, 0.7 ) * ( 1.0 - 0.85 * trf );
    if ( pit > 0.01 ) {
      vec2 pq = sw.xz * 70.0 + sr * 17.0;
      float p0 = tsN( pq ), px = tsN( pq + vec2( 0.25, 0.0 ) ), py = tsN( pq + vec2( 0.0, 0.25 ) );
      float pm = smoothstep( 0.72, 0.86, p0 );
      gw.xz -= vec2( px - p0, py - p0 ) * 1.4 * pm;
      diffuseColor.rgb *= 1.0 - 0.28 * pm;
    }
    gw *= 1.0 - 0.7 * trf * up;          // walked tops are worn smooth (cleft relief / tooling rounded off)
    sRelief = gw - snw * dot( gw, snw );
    // split faces carry no tooling: flatten the library texture (its tooling rows read as "wood grain" on
    // sides) toward its own mean colour (lowest mip, same sampler) with a fine granular speckle
#ifdef USE_MAP
    float sFlat = max( uCleft * mix( 0.3, 0.8, 1.0 - up ), ( 1.0 - up ) * 0.45 );
    if ( sFlat > 0.01 ) {
      vec3 mAvg = texture2D( map, vMapUv, 10.0 ).rgb * diffuse;
#ifdef USE_COLOR
      mAvg *= vColor.rgb;
#endif
      vec2 qm = qX * tw.x + qY * tw.y + qZ * tw.z;
      float spk = tsN( qm * 260.0 ), spk2 = tsN( qm * 610.0 + 7.0 );
      float fwq = fwidth( qm.x ) + fwidth( qm.y );
      float fine1 = 1.0 - smoothstep( 0.6, 1.6, fwq * 260.0 ), fine2 = 1.0 - smoothstep( 0.6, 1.6, fwq * 610.0 );
      float mott = 0.94 + 0.08 * tsNR( qm * 3.1, 0.7 ) + 0.05 * tsNR( qm * 23.0, 1.1 );
      // granite crystals: pale feldspar flecks, dark mica / hornblende specks (fade to their mean when sub-pixel)
      mott *= 1.0 + fine1 * ( smoothstep( 0.62, 0.8, spk ) * 0.3 - 0.03 ) - fine2 * ( smoothstep( 0.66, 0.84, spk2 ) * 0.42 - 0.05 );
      diffuseColor.rgb = mix( diffuseColor.rgb, mAvg * mott, sFlat );
    }
#endif
  }
  // walked centre band: worn smooth (texture contrast softened toward the stone's own mean), a faint greasy
  // foot patina; a little darker
  sTraffic = trf * up;
#ifdef USE_MAP
  if ( sTraffic > 0.02 ) {
    vec3 tAvg = texture2D( map, vMapUv, 10.0 ).rgb * diffuse;
#ifdef USE_COLOR
    tAvg *= vColor.rgb;
#endif
    diffuseColor.rgb = mix( diffuseColor.rgb, tAvg, 0.3 * sTraffic );
  }
#endif
  diffuseColor.rgb *= 1.0 - 0.07 * sTraffic;
  // fallback grain while the library is a flat stand-in
  sGrain = ( n1 - 0.5 ) * 0.22 + ( n2 - 0.5 ) * 0.14 + ( n4 - 0.5 ) * 0.10;
  diffuseColor.rgb *= 1.0 + sGrain * ( 0.12 + 0.88 * uFallback );
  // procedural cushion moss (ALU only — no sampler: library stone already uses 6 + three's 9 of 16 units):
  // clumps, tufts and fibre speckle; normal from the clump-height gradient
  vec2 mq = up > 0.5 ? sw.xz : vec2( sw.x + sw.z, sw.y * 1.3 );
  vec2 mp = mq * 38.0 + sr * 17.0;
  float c0 = tsN( mp ), cx = tsN( mp + vec2( 0.35, 0.0 ) ), cz = tsN( mp + vec2( 0.0, 0.35 ) );
  float tuft = tsN( mq * 115.0 - 3.0 );
  float fib = tsN( mq * 430.0 + 1.7 ) * 0.6 + tsN( vec2( mq.x * 900.0, mq.y * 300.0 ) ) * 0.4;
  float mH = c0 * 0.55 + tuft * 0.3 + fib * 0.15;
  vec3 mossC = mix( vec3( 0.016, 0.03, 0.008 ), vec3( 0.07, 0.105, 0.022 ), smoothstep( 0.25, 0.8, mH ) );
  mossC = mix( mossC, vec3( 0.11, 0.14, 0.03 ), smoothstep( 0.72, 0.95, c0 * 0.6 + fib * 0.4 ) * 0.6 );   // bright tips
  mossC = mix( mossC, mossC * vec3( 1.15, 0.92, 0.6 ), smoothstep( 0.45, 0.75, n3 ) * 0.45 );            // second, browner species
  mossC *= ( 0.78 + 0.44 * fib ) * uMossTint;
  vec2 mGrad = vec2( cx - c0, cz - c0 ) * 2.4 + ( vec2( tuft, fib ) - 0.5 ) * 0.25;
  vec4 mB = vec4( mGrad * 0.5 + 0.5, 0.8, 0.75 + 0.25 * smoothstep( 0.2, 0.7, mH ) );
  // moss only creeps out of the joints: per-stone and regional amount, wide eroded fibrous transition
  float region = smoothstep( 0.2, 0.8, n3 );
  float mossiness = uMossiness * ( 0.2 + 0.95 * fract( sr * 3.17 ) ) * ( 0.35 + 0.95 * region );
  float reach = 0.006 + 0.065 * mossiness * ( 0.35 + 0.65 * n1 );
  float field = 1.0 - edge / max( reach, 1e-3 );
  // patchy along the perimeter (shaded / damp stretches of a joint), absent on a third of the stones
  float along = smoothstep( 0.3, 0.7, tsN( sw.xz * 2.6 + sr * 13.0 ) * 0.7 + n1 * 0.3 );
  float mossTop = smoothstep( 0.05, 0.75, field + ( mH - 0.5 ) * 1.1 + ( n2 - 0.5 ) * 0.4 ) * up * smoothstep( 0.02, 0.2, mossiness ) * along * step( 0.33, fract( sr * 5.71 ) );
  mossTop *= 1.0 - 0.85 * trf;         // feet keep the walked line clean (moss survives in the joints only)
  // outer edge of the paved band: moss and soil creep in from the bed over the outer arris (irregular reach
  // 3-17 cm, patchy along the edge), a soil-stained / splashed band ~20-30 cm wide
  float bAlong = smoothstep( 0.25, 0.65, tsN( sw.xz * 1.6 + 5.3 ) * 0.6 + tsN( sw.xz * 5.1 - 2.1 ) * 0.4 );
  float bReach = 0.025 + 0.13 * bAlong * ( 0.4 + 0.6 * n3 ) * ( 1.0 - 0.6 * trf );
  float bEdge = ( 1.0 - smoothstep( 0.0, bReach, bd + ( mH - 0.5 ) * 0.045 + ( n2 - 0.5 ) * 0.02 ) ) * up;
  float bDirt = ( 1.0 - smoothstep( 0.0, 0.18 + 0.14 * n3, bd ) ) * up;
  diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * vec3( 0.8, 0.72, 0.6 ), bDirt * ( 0.35 + 0.3 * n1 ) );
  diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.04, 0.032, 0.022 ) * ( 0.8 + 0.5 * n2 ), bEdge * ( 1.0 - smoothstep( 0.45, 0.7, mH ) ) * 0.75 );
  mossTop = max( mossTop, bEdge * smoothstep( 0.35, 0.6, mH + ( n1 - 0.5 ) * 0.3 ) * clamp( uMossiness, 0.3, 1.2 ) );
  // visible sides: grime and moss at the soil line (foot), algae-dark in the shade below the arris
  float side = 1.0 - up;
  float soilLine = smoothstep( 0.08, 0.6, foot + ( mH - 0.5 ) * 0.5 + ( n1 - 0.5 ) * 0.35 );
  float mossSide = soilLine * side * clamp( uMossiness, 0.0, 1.5 ) * 0.7 * ( 0.4 + 0.6 * region );
  // vertical joints of coursed walls (o.sideJoints): dirt packed into the joint, moss and fern-spore green
  // growing out of it in damp stretches, a dark run-off tail under the joint
  float jMoss = 0.0;
  if ( jd < 8.0 ) {
    float jw = 0.012 + 0.035 * n1 * ( 0.5 + n2 );
    float jIn = side * ( 1.0 - smoothstep( 0.0, jw, jd + ( mH - 0.5 ) * 0.02 ) );
    diffuseColor.rgb *= 1.0 - 0.45 * jIn - 0.15 * side * ( 1.0 - smoothstep( 0.0, 0.07, jd ) ) * ( 0.5 + 0.5 * n3 );
    jMoss = jIn * smoothstep( 0.35, 0.65, mH * 0.6 + n3 * 0.4 ) * clamp( uMossiness + 0.4, 0.0, 1.5 ) * ( 0.5 + 0.5 * region );
    // r5 (art#23): damp courses near the water grow more moss / algae in the joints
    jMoss = clamp( jMoss * ( 1.0 + 1.3 * ( 1.0 - smoothstep( uWaterY + 0.1, uWaterY + 0.7, sw.y ) ) ), 0.0, 1.0 );
    // r5 (art#23): lime efflorescence bleeding from the joints and from the top bed under the coping (aStone2.y on
    // the side vertices of coursed walls, o.sideEffl): pale broken streaks; the library wet model darkens them in the
    // rain, but they stay lighter than the stone
    float effl = clamp( vStone2.y, 0.0, 1.0 ) * side;
    if ( effl > 0.01 ) {
      vec2 eq = vec2( sw.x + sw.z, sw.y );
      float streak = tsN( vec2( eq.x * 22.0, eq.y * 1.6 + sr * 7.0 ) ) * 0.65 + tsN( vec2( eq.x * 61.0, eq.y * 3.1 ) ) * 0.35;
      float fromJoint = 1.0 - smoothstep( 0.0, 0.04 + 0.07 * n1, jd );
      float fromTop = 1.0 - smoothstep( 0.0, 0.35 + 0.35 * n2, foot );
      float em = effl * max( fromJoint * 0.8, fromTop ) * smoothstep( 0.42, 0.72, streak ) * ( 0.6 + 0.4 * n4 );
      diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.68, 0.675, 0.64 ) * ( 0.85 + 0.3 * n2 ), em * 0.75 );
    }
  }
  float mossAmt = clamp( max( max( mossTop, mossSide ), jMoss ), 0.0, 1.0 );
  // dark grime hugging the joint, then moss
  float grime = ( 1.0 - smoothstep( 0.0, 0.01 + 0.025 * n2, edge ) ) * up * 0.55 + soilLine * side * 0.35;
  diffuseColor.rgb *= 1.0 - grime * 0.45;
  diffuseColor.rgb = mix( diffuseColor.rgb, mossC * mix( 0.75, 1.0, mB.w ), mossAmt );
  // pointed joints (brick pavers): the upper part of each side reads as the sandy lime / silt fill of the
  // joint (a horizontal surface, see FRAG_NORMAL), mossy in damp stretches — no black voids between bricks
  if ( uJoint > 0.0 ) {
    float jf = uJoint * side * ( 1.0 - smoothstep( 0.3, 0.7, foot ) );
    vec3 lime = vec3( 0.25, 0.24, 0.21 ) * ( 0.75 + 0.5 * n2 );
    lime = mix( lime, vec3( 0.12, 0.11, 0.085 ), smoothstep( 0.35, 0.75, n3 * 0.7 + n1 * 0.3 ) * 0.7 );
    lime = mix( lime, mossC, smoothstep( 0.5, 0.8, n1 * 0.5 + n3 * 0.5 ) * 0.75 );
    diffuseColor.rgb = mix( diffuseColor.rgb, lime, jf );
    sJoint = jf;
  }
  // soft grey-green lichen rosettes on some stones (fine structure from n4, no hard outline)
  float lmask = smoothstep( 0.58, 0.86, n1 * 0.5 + n3 * 0.3 + n2 * 0.2 ) * step( 0.55, fract( sr * 7.31 ) ) * up * uLichen;
  float lich = lmask * smoothstep( 0.25, 0.75, n4 * 0.6 + n2 * 0.4 ) * ( 1.0 - mossAmt ) * ( 1.0 - trf );
  diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * vec3( 1.18, 1.22, 1.1 ) + vec3( 0.025, 0.03, 0.02 ), lich * 0.4 );
  // waterline: dark algae band (green-black slime), a pale calcified tide line just above, darker submerged stone
  float wl = 1.0 - smoothstep( uWaterY + 0.03, uWaterY + 0.22 + 0.12 * n1, sw.y );
  float tide = smoothstep( uWaterY + 0.16, uWaterY + 0.28, sw.y ) * ( 1.0 - smoothstep( uWaterY + 0.3 + 0.1 * n2, uWaterY + 0.45 + 0.1 * n1, sw.y ) ) * side;
  diffuseColor.rgb *= mix( 1.0, 0.45, wl );
  diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.022, 0.04, 0.016 ) * ( 0.7 + 0.6 * n2 ), wl * ( 0.35 + 0.45 * n2 ) * side );
  diffuseColor.rgb *= 1.0 + tide * 0.12 * ( 0.5 + n2 );
  sMoss = max( mossAmt, lich * 0.5 );
  sMossN = ( mB.xy * 2.0 - 1.0 ) * mossAmt * up;
  sPolish = up * smoothstep( 0.05, 0.18, edge ) * ( 1.0 - mossAmt );
  // standing water (fed into the library puddle depth, MLIB_PUDDLES entries): low / sunk / dished stones hold
  // a film that deepens toward the centre; stones standing proud shed the water (fewer noise puddles)
  // (r5: aStone2.z in 1..2 = an authored settled hollow: deeper standing water, a pool rather than a film; and
  // per-material world-space hollows uPoolA / uPoolB with a noise-warped outline)
  float poolK = 0.0;
  {
    vec2 wq = sw.xz + ( vec2( n1, n2 ) - 0.5 ) * 0.1;
    if ( uPoolA.z > 0.0 ) poolK = max( poolK, 1.0 - smoothstep( 0.5, 1.05, length( ( wq - uPoolA.xy ) / uPoolA.zw ) ) );
    if ( uPoolB.z > 0.0 ) poolK = max( poolK, 1.0 - smoothstep( 0.5, 1.05, length( ( wq - uPoolB.xy ) / uPoolB.zw ) ) );
    poolK *= up * smoothstep( 0.015, 0.09, edge );
    lowS = max( lowS, poolK );
    sPoolK = poolK;
  }
  sLowP = lowS * ( 0.1 + 0.26 * smoothstep( 0.012, 0.12, edge ) ) * up - uPudBias * ( 1.0 - lowS ) + max( lowX * smoothstep( 0.02, 0.14, edge ) * up, poolK ) * 0.55;
  // r5: rain water the stone itself holds (terrain-specific, on top of the library wet model): water wicks along
  // every joint arris (a dark wet line), a patchy film in the dished walked centre, a film over low / sunk stones.
  // Roughness is lowered BEFORE the library WET block (which keeps the minimum), so the film survives it.
  {
    float wetE = uWetness * rainExposure( sw, 0.5 ) * uFilm;
    // soaked dressed stone is satin, not matte: exposed tops (and, less, the run-off sides) drop to uWetSatin,
    // patchy at slab scale (water lies longer in some stretches)
    sSatin = uWetSatin > 0.0 ? smoothstep( 0.0, 0.7, wetE ) * mix( 0.45, 1.0, up ) * ( 0.7 + 0.3 * smoothstep( 0.3, 0.75, n3 ) ) * ( 1.0 - mossAmt ) : 0.0;
    if ( wetE > 0.01 ) {
      float jointW = ( 1.0 - smoothstep( 0.003, 0.016 + 0.014 * n2, edge ) ) * up * ( 1.0 - mossAmt );
      float dishF = trf * up * smoothstep( 0.42, 0.72, n3 * 0.55 + n1 * 0.45 ) * smoothstep( 0.02, 0.08, edge );
      float lowF = lowS * up * smoothstep( 0.008, 0.05, edge );
      sFilm = clamp( max( max( jointW * 0.65, dishF * 0.85 ), lowF ) * smoothstep( 0.0, 0.6, wetE ), 0.0, 1.0 ) * ( 1.0 - mossAmt );
      diffuseColor.rgb *= 1.0 - ( 0.2 * jointW + 0.08 * sFilm ) * smoothstep( 0.0, 0.6, wetE );
    }
  }
  // fallback wetness
  float expo = rainExposure( sw, 0.5 );
  float wet = uWetness * mix( 0.3, 1.0, expo ) * uSelfWet;
  diffuseColor.rgb *= mix( 1.0, 0.62, wet * ( 1.0 - sMoss * 0.5 ) );
  sGrain = wet + wl * 0.0;
}
`;
const FRAG_ROUGH = /* glsl */`
roughnessFactor = mix( roughnessFactor, roughnessFactor * ( 0.85 + 0.3 * tsN( vSW.xz * 30.0 ) ), uFallback );
roughnessFactor = mix( roughnessFactor, uRoughTo, uRoughMix );
roughnessFactor = mix( roughnessFactor, roughnessFactor * uPolish, sPolish );
roughnessFactor = mix( roughnessFactor, roughnessFactor * 0.62, sTraffic );
roughnessFactor = mix( roughnessFactor, 0.9, sMoss );
roughnessFactor = mix( roughnessFactor, min( roughnessFactor, uWetSatin + 0.08 * ( tsN( vSW.xz * 3.7 ) - 0.5 ) ), sSatin );
roughnessFactor = mix( roughnessFactor, min( roughnessFactor, 0.07 ), sFilm );
roughnessFactor = mix( roughnessFactor, 0.92, sJoint );
roughnessFactor = mix( roughnessFactor, max( 0.06, roughnessFactor * 0.38 ), sGrain );
`;
const FRAG_NORMAL = /* glsl */`
if ( dot( sRelief, sRelief ) > 1e-6 ) normal = normalize( normal - mat3( viewMatrix ) * sRelief * ( 1.0 - sMoss ) * ( 1.0 - 0.8 * sFilm ) );
if ( sFilm > 0.01 ) normal = normalize( mix( normal, normalize( vNormal ), sFilm * 0.7 ) );
if ( sJoint > 0.01 ) normal = normalize( mix( normal, mat3( viewMatrix ) * vec3( 0.0, 1.0, 0.0 ), sJoint * 0.85 ) );
if ( sMoss > 0.01 ) {
  vec3 mW = normalize( vec3( sMossN.x, 1.0, sMossN.y ) );
  normal = normalize( mix( normal, normalize( ( viewMatrix * vec4( mW, 0.0 ) ).xyz ), clamp( length( sMossN ) * 2.0, 0.0, 0.9 ) ) );
}
`;

// r5: see the GLSL comment (shared by stone.js and mosaic.js)
export const PUD_POST = /* glsl */`
// r5 (terrain): puddle / pool mirror re-applied AFTER every radiance override. fx gi inserts its late block (which
// rewrites radiance) before lights_fragment_end and anchors on a library string that changed in r5, so the library
// PUDREFL could end up before it (black pools at night). This acts on the accumulated indirect specular instead.
#ifdef MLIB_PUDDLES
{
  float tPk = max( mlPud, 0.7 * mlFilm );
  if ( tPk > 0.001 && mlReflValid > 0.5 ) {
    float tNear = 1.0 - smoothstep( 0.07, 0.15, abs( mlWP.y - mlReflY ) );
    vec4 trc = mlReflMat * vec4( mlWP, 1.0 );
    vec2 truv = trc.xy / trc.w + mlRip * 0.035;
    if ( tNear > 0.001 && trc.w > 0.0 && all( greaterThan( truv, vec2( 0.002 ) ) ) && all( lessThan( truv, vec2( 0.998 ) ) ) ) {
      vec3 trr = texture2D( mlReflMap, truv ).rgb * EnvironmentBRDF( normal, geometryViewDir, material.specularColor, material.specularF90, material.roughness );
      reflectedLight.indirectSpecular = mix( reflectedLight.indirectSpecular, trr, tPk * tNear );
    }
  }
}
#endif
`;

/**
 * Create a stone material for merged paving geometry (needs attributes: color, aStone, uv).
 * catalog: catalog material name, or null for a plain base. tex: bakeTerrainTextures() result (moss layer).
 * opts: {mossiness, lichen, polish, color, roughness, plain, wet (force library wetness), roughTo/roughMix, mossTint}
 */
export function makeStoneMaterial(ctx, catalog, tex, opts = {}) {
  const base = catalog && ctx.mats.has(catalog) ? ctx.mats.get(catalog) : null;
  let m;
  if (base && !opts.plain) m = ctx.mats.clone(catalog, { vertexColors: true });
  else {
    m = new THREE.MeshStandardMaterial({ color: opts.color ?? 0x6e6e6a, roughness: opts.roughness ?? 0.82, metalness: 0, vertexColors: true });
  }
  m.name = 'terrain_' + (opts.name || catalog || 'stone');
  if (opts.color !== undefined && base && !opts.plain) m.color = new THREE.Color(opts.color);
  const hasMap = !!(m.map || base?.map || (base && !opts.plain && catalog === 'stone_yellow'));
  const env = ctx.env.uniforms;
  // library wetness: the catalog outdoor materials come pre-patched; plain ones (or opts.wet) we patch here
  const defaultOBC = THREE.Material.prototype.onBeforeCompile;
  if (!base || opts.plain || opts.wet) {
    try { ctx.mats.applyWetness(m, { exposure: 'auto', puddles: opts.puddles ?? true, porosity: opts.porosity ?? 0.55, wetRough: opts.wetRough, puddleAmount: opts.puddleAmount, topDark: opts.topDark, topRough: opts.topRough }); } catch (e) { /* stub */ }
  }
  const libPatch = m.onBeforeCompile !== defaultOBC ? m.onBeforeCompile : null;
  const libKey = m.customProgramCacheKey;
  const wetActive = !!libPatch;
  const uniforms = {
    uWaterY: { value: ctx.layout.WATER_Y }, uSelfWet: { value: wetActive ? 0.0 : 1.0 },
    uMossiness: { value: opts.mossiness ?? 1.0 }, uLichen: { value: opts.lichen ?? 1.0 },
    uFallback: { value: hasMap ? 0.0 : 1.0 }, uPolish: { value: opts.polish ?? 0.8 },
    uRoughTo: { value: opts.roughTo ?? 0.8 }, uRoughMix: { value: opts.roughMix ?? 0.0 },
    uMossTint: { value: new THREE.Color(opts.mossTint ?? 0xffffff) },
    uCleft: { value: opts.cleft ?? 0.0 }, uTool: { value: opts.tool ?? 1.0 }, uJoint: { value: opts.joint ?? 0.0 },
    // r5: puddle bias away from low spots (granite: no noise puddles, only real low stones / dishes) and film amount
    uPudBias: { value: opts.pudBias ?? 0.05 }, uFilm: { value: opts.film ?? 1.0 }, uWetSatin: { value: opts.wetSatin ?? 0.0 },
    uPoolA: { value: new THREE.Vector4(...((opts.pools || [])[0] || [0, 0, 0, 1])) }, uPoolB: { value: new THREE.Vector4(...((opts.pools || [])[1] || [0, 0, 0, 1])) },
  };
  m.userData.stoneUniforms = uniforms;
  // library per-stone variation (value / hue / roughness / drying after the rain), geometry attribute mlSlab
  if (base && !opts.plain) m.userData.slabVar = opts.slabVar ?? 0.06;
  m.onBeforeCompile = function (sh, r) {
    if (libPatch) libPatch.call(this, sh, r);
    Object.assign(sh.uniforms, uniforms);
    for (const k of ['uWetness', 'uRainOccMap', 'uRainOccBounds', 'uRainOccValid']) if (!sh.uniforms[k]) sh.uniforms[k] = env[k];
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\n' + VERT_PARS)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n' + VERT_MAIN);
    let fs = sh.fragmentShader;
    const pars = FRAG_PARS.replace('__RAINOCC__', occGlsl(fs));
    fs = fs.replace('#include <common>', '#include <common>\n' + pars)
      .replace('#include <color_fragment>', '#include <color_fragment>\n' + FRAG_COLOR)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n' + FRAG_ROUGH)
      .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\n' + FRAG_NORMAL)
      .replace('#include <lights_physical_fragment>', 'roughnessFactor = max( roughnessFactor, sMoss * 0.6 );\n#include <lights_physical_fragment>');
    // triplanar library materials (stone_yellow) replace the roughness / normal chunks: hook after their code
    const triR = 'float roughnessFactor = roughness * mlTO.g;', triN = 'normal = normalize( mat3( viewMatrix ) * wn );\n}';
    if (!fs.includes('sMoss, 0.9') && fs.includes(triR)) fs = fs.replace(triR, triR + '\n' + FRAG_ROUGH);
    if (!fs.includes('sMossN.x, 1.0') && fs.includes(triN)) fs = fs.replace(triN, triN + '\n' + FRAG_NORMAL);
    // r3b: puddles gather where the stones really sit low (library puddle depth + sLowP); guarded
    const pudA = 'float depthB = ( pn - 0.64 ) * 1.7';
    if (fs.includes(pudA)) fs = fs.replace(pudA, pudA + ' * ( 1.0 - 0.85 * sPoolK ) + sLowP');
    if (fs.includes('#include <lights_fragment_end>')) fs = fs.replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\n' + PUD_POST);
    sh.fragmentShader = fs;
  };
  m.customProgramCacheKey = function () { return (libKey ? libKey.call(this) : '') + '|terrainStone15'; };
  return m;
}

/** stone tint helpers */
export function tintBluestone(r) { const k = 0.8 + 0.5 * r() * r() + 0.12 * r(); const w = (r() - 0.5) * 0.14; return [k * (0.97 + w), k * (0.99 + w * 0.3), k * (1.02 - w)]; }
export function tintGranite(r) { const k = 0.66 + 0.24 * r(); const w = (r() - 0.5) * 0.06; return [k * (1.0 + w), k * (0.99 + w * 0.5), k * (0.97 - w * 0.5)]; }
export function tintYellow(r) { const k = 0.66 + 0.3 * r(); const w = (r() - 0.5) * 0.1; return [k * (0.84 + w), k * (0.86 + w * 0.4), k * (0.92 - w * 0.6)]; }
/** weathered step slabs (bluestone base): dulled toward a warm dirty grey-brown, some darker (older, shaded) */
export function tintStepStone(r) {
  const k = 0.72 + 0.5 * r() * (0.55 + 0.45 * r()); const w = 0.02 + 0.1 * r();
  return [k * (1.0 + w), k * (0.98 + w * 0.4), k * (0.93 - w * 0.3)];
}
/** 黄石 boulders: the ochre greyed by lichen and weather */
export function tintBoulder(r) {
  const k = 0.5 + 0.28 * r(); const g = 0.45 + 0.35 * r();
  return [0.92, 0.88, 0.84].map((v, i) => (v * (1 - g) + [0.8, 0.84, 0.9][i] * g) * k);
}
export function tintBrick(r) {
  const t = r(); let c;
  if (t < 0.12) c = [0.82, 0.82, 0.84]; else if (t < 0.22) c = [1.08, 1.07, 1.04]; else if (t < 0.3) c = [0.94, 0.9, 0.86]; else c = [0.97, 0.97, 0.98];
  const k = 0.9 + 0.18 * r(); return [c[0] * k, c[1] * k, c[2] * k];
}
