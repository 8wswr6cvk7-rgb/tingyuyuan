// lookdev/bark2.js — bark polish round (r7_s3_bark2): camphor bark rebuilt height first against the client's photo
// (shots/r7/s3/ref_bark_photo.webp, visual reference only). Same MatGen pipeline as recipes.js (base / field / fines,
// then AO + LOOK), new recipe.
//
// Model (all sizes in METRES, tile 0.6 m around x 0.6 m along the stem, seamless):
//   1. RIDGE NETWORK = what is left between lens-shaped FURROWS. Furrows are scattered per cell (cells 25 x 100 mm),
//      each a tapering lens (pointed ends, belly, bend, asymmetry), on a domain-warped plane whose flow direction
//      wanders, so ridges split around a lens and merge where it ends (anastomosing). A second population of narrow
//      shallow fissures splits ridge tops into strands; a third population of short cross cracks breaks them.
//   2. Furrows are CARVED out of the crusty top: the opening edge is jagged (multi-scale noise + thresholded chips),
//      walls are steep (V or U per lens) and STEPPED (noisy ledges), a broken ledge runs along the rims, depth tapers
//      with the lens. Deepest carve wins (sharp intersections, never a smooth trough).
//   3. Crust on the tops: layered scales with lifted lower edges (warped anisotropic cells), flakes with curled rims,
//      peeled spots, pits, fibrous vertical micro-grooves, granular crumbs; then a few noise-threshold passes that
//      snap the crust to crisp terraces.
//   4. Debris settles in the furrow bottoms (thermal settling), lichen crusts on tops / upper walls in patches.
//   5. Look: colour from cavity / curvature / depth (crests lighter grey, walls brown, bottoms dark brown-grey, never
//      black), per-scale tone, warmer exposed patches, greenish algae film in furrows and shaded lows, lichen.
// Class codes (state.g): 30 ridge crust  31 furrow wall  32 furrow bottom  33 fissure / cross crack  34 lichen
//   36 debris  37 peeled (fresh inner layer)
// state.b = per-scale tone 0..1; state.a = depth fraction 0..0.999 (+ integer fines thickness, see glsl.js FOLD).

const F = (v) => { const t = String(+v); return /[.e]/.test(t) ? t : t + '.0'; };   // JS number -> GLSL float literal

// ---------------------------------------------------------------------------------------------- shared GLSL
export const BARK2_LIB = /* glsl */`
float finesOf( float a ) { return floor( a ) * 1e-4; }
float extraOf( float a ) { return fract( a ); }
// periodic noise with a feature size in METRES (sx across, sy along): whole cycles per tile, so seamless
ivec2 frq( vec2 sz ) { return max( ivec2( round( vec2( uTile ) / sz ) ), ivec2( 1 ) ); }
float nM( vec2 uv, vec2 sz, uint s ) { ivec2 f = frq( sz ); return gnoise( uv * vec2( f ), f, s ); }
float fbmM( vec2 uv, vec2 sz, int oct, uint s, float gain ) { return fbmA( uv, frq( sz ), oct, s, gain ); }
// cheap periodic F1 cell noise (pits, granules): returns F1 in cell units, id of the nearest cell
float cellF1( vec2 uv, vec2 sz, uint s, out ivec2 id ) {
  ivec2 C = frq( sz ); vec2 p = uv * vec2( C ); ivec2 i = ivec2( floor( p ) ); vec2 f = fract( p );
  float asp = sz.y / sz.x; float d1 = 1e9; id = ivec2( 0 );
  for ( int y = - 1; y <= 1; y ++ ) for ( int x = - 1; x <= 1; x ++ ) {
    ivec2 o = ivec2( x, y ); ivec2 w = wrapc( i + o, C );
    vec2 r = vec2( o ) + rnd2( w, s ) - f; r.y *= asp;
    float d = dot( r, r ); if ( d < d1 ) { d1 = d; id = w; }
  }
  return sqrt( d1 );
}
// terrace: flat ledges with steep risers (n steps per unit, o = per-pixel offset, sharp = riser width 0..1)
float terrace( float x, float n, float o, float sharp ) {
  float y = x * n + o, i = floor( y ), f = y - i;
  return ( i + smoothstep( 1.0 - sharp, 1.0, f ) - o ) / n;
}

// ---- warped bark plane (metres). Periodic warp: a slow meander of the furrow bundles + finer wobble.
vec2 barkWarp( vec2 uv ) {
  vec2 w;
  w.x = 0.011 * fbmM( uv, vec2( 0.2, 0.3 ), 3, 501u, 0.5 ) + 0.004 * fbmM( uv, vec2( 0.05, 0.12 ), 3, 502u, 0.5 );
  w.y = 0.006 * fbmM( uv + 0.31, vec2( 0.15, 0.3 ), 2, 503u, 0.5 );
  return uv * uTile + w;
}
float flowAng( vec2 uv ) { return 0.2 * fbmM( uv, vec2( 0.3, 0.6 ), 2, 504u, 0.5 ) + 0.08 * fbmM( uv, vec2( 0.08, 0.15 ), 2, 505u, 0.5 ); }   // local furrow direction (rad from the stem)

// ---- jagged edge field (m): positive = edge pushed into the furrow (ridge wider), negative = chipped away.
// Bark fibres run along the stem, so the breakage is elongated along y.
float jagField( vec2 uv ) {
  float j = 0.0014 * fbmM( uv, vec2( 0.008, 0.016 ), 3, 511u, 0.6 )
          + 0.0006 * fbmM( uv, vec2( 0.0025, 0.005 ), 2, 512u, 0.55 );
  // broken outlines: piecewise-constant bites per (warped) cell -> stepped, chipped edges, not waves and not polygons
  vec2 wq = uv + vec2( 0.0014 * nM( uv, vec2( 0.003, 0.005 ), 523u ) + 0.0006 * nM( uv, vec2( 0.0012, 0.002 ), 524u ),
                       0.0012 * nM( uv + 0.3, vec2( 0.003, 0.005 ), 525u ) ) / uTile;
  ivec2 id; cellF1( wq, vec2( 0.003, 0.006 ), 516u, id );
  float b = rnd( id, 517u );
  j += b < 0.35 ? - 0.002 * ( 0.5 + rnd( id, 518u ) ) : ( b > 0.85 ? 0.0012 : 0.0 );
  cellF1( wq, vec2( 0.007, 0.014 ), 519u, id );             // bigger chunks broken out of the rim
  j += rnd( id, 520u ) < 0.22 ? - 0.003 : 0.0;
  // torn fibres along the stem: fine vertical tearing of the rim (0.8 x 5 mm)
  j += 0.0007 * fbmM( uv, vec2( 0.0008, 0.005 ), 2, 526u, 0.5 );
  return j;
}

// ---- one lens-shaped furrow. d = point - centre (m). Writes the edge distance e (m, < 0 inside the opening) and the
// across fraction u (0 at the edge, 1 on the axis). Returns the carve depth (m).
float lensCarve( vec2 d, float hl, float w0, float D, float a, float bend, float k, float asym, float jg, float so, float stepK,
                 float rid, out float e, out float u ) {
  vec2 ax = vec2( sin( a ), cos( a ) ), pr = vec2( ax.y, - ax.x );
  float al = dot( d, ax ), ac = dot( d, pr );
  float t = al / hl;
  e = 1e3; u = 0.0;
  if ( abs( t ) >= 1.0 ) { e = ( abs( t ) - 1.0 ) * hl + max( 0.0, abs( ac ) - w0 * 0.3 ); return 0.0; }
  float tt = 1.0 - t * t;
  ac -= bend * tt;
  float w = w0 * pow( tt, 0.62 ) * ( 1.0 + asym * t );
  w *= 0.65 + 0.7 * ( 0.5 + 0.5 * gnoise( vec2( t * 2.2 + 37.0 * rid, 5.3 ), ivec2( 4096 ), 77u ) );   // pinch and swell
  e = abs( ac ) - w + jg;
  if ( e >= 0.0 ) return 0.0;
  u = clamp( - e / max( w, 1e-5 ), 0.0, 1.0 );
  float kk = ( ac > 0.0 ) == ( rid > 0.5 ) ? k : mix( 1.0, k, 0.35 );   // one wall a cliff, the other a slope
  float prof = 1.0 - pow( 1.0 - u, kk );                          // k > 1: steep walls near the rim, U bottom
  prof = mix( prof, clamp( terrace( prof, 3.0, so, 0.35 ), 0.0, 1.0 ), stepK );   // stepped layers in the walls
  return D * pow( tt, 0.28 ) * prof;
}

// ---- a population of lenses on a cell grid C (cells per tile). RX / RY = cell search reach.
// Lr = half-length range (m), Wr = half-width range (m), dpw = depth per width + offset, ang0 = base axis angle,
// angSd = random angle spread. Updates the deepest carve and its lens data.
struct Hit { float carve; float u; float eMin; float id; int pop; };
void lensPop( vec2 uv, vec2 pm, ivec2 C, int RX, int RY, float prob, vec2 Lr, vec2 Wr, vec3 dpw, float ang0, float angSd,
              vec2 kr, float stepK, float jg, float so, uint s, int pop, inout Hit H ) {
  vec2 cs = vec2( uTile ) / vec2( C );
  ivec2 ic = ivec2( floor( pm / cs ) );
  float fa = flowAng( uv );
  for ( int yy = - 3; yy <= 3; yy ++ ) {
    if ( yy < - RY || yy > RY ) continue;
    for ( int xx = - 2; xx <= 2; xx ++ ) {
      if ( xx < - RX || xx > RX ) continue;
      ivec2 cu = ic + ivec2( xx, yy ); ivec2 cw = wrapc( cu, C );
      if ( rnd( cw, s ) > prob ) continue;
      vec2 c = ( vec2( cu ) + rnd2( cw, s + 1u ) ) * cs;
      float hl = mix( Lr.x, Lr.y, pow( rnd( cw, s + 3u ), 0.9 ) );
      float w0 = mix( Wr.x, Wr.y, pow( rnd( cw, s + 4u ), 1.6 ) );
      float D = min( dpw.z, w0 * mix( dpw.x, dpw.y, rnd( cw, s + 5u ) ) + 0.0015 );
      float a = ang0 + fa + ( rnd( cw, s + 6u ) - 0.5 ) * angSd;
      float bend = ( rnd( cw, s + 7u ) - 0.5 ) * 0.25 * hl;
      float k = mix( kr.x, kr.y, rnd( cw, s + 8u ) );
      float asym = ( rnd( cw, s + 9u ) - 0.5 ) * 0.6;
      float e, u;
      float cv = lensCarve( pm - c, hl, w0, D, a, bend, k, asym, jg * clamp( w0 / 0.003, 0.35, 1.0 ), so + rnd( cw, s + 10u ), stepK, rnd( cw, s + 12u ), e, u );
      if ( pop == 1 ) H.eMin = min( H.eMin, e );                   // rim ledges follow the major furrows only
      if ( cv > H.carve ) { H.carve = cv; H.u = u; H.id = rnd( cw, s + 11u ); H.pop = pop; }
    }
  }
}
`;

// ============================================================================================ CAMPHOR v2
export const BARK_CAMPHOR2 = {
  name: 'bark_camphor2', label: '樟树皮 v2', tile: 0.6, seed: 7, baseStrips: 16, species: 'camphor',
  lib: BARK2_LIB,
  base: /* glsl */`
void base( vec2 uv, out float h, out float cls, out float tone, out float extra ) {
  vec2 pm = barkWarp( uv );
  vec2 uvw = pm / uTile;                                        // warped uv (for the noises that follow the furrows)
  float jg = jagField( uvw );
  float so = 0.5 + 0.5 * fbmM( uvw, vec2( 0.0025, 0.02 ), 2, 520u, 0.5 ) + 0.08 * nM( uvw, vec2( 0.0012, 0.003 ), 522u );   // ledge offsets: run along the furrow, broken
  float smask = 0.65 * smoothstep( - 0.15, 0.25, nM( uvw, vec2( 0.005, 0.025 ), 521u ) );     // ledges in segments
  Hit H; H.carve = 0.0; H.u = 0.0; H.eMin = 1e3; H.id = 0.0; H.pop = 0;
  // A: major furrows, 28.6 x 120 mm cells, 100-320 mm long, 7-20 mm wide openings, to 20 mm deep
  lensPop( uv, pm, ivec2( 17, 5 ), 1, 3, 0.95, vec2( 0.05, 0.16 ), vec2( 0.003, 0.009 ), vec3( 1.0, 1.6, 0.018 ),
           0.0, 0.3, vec2( 1.4, 3.2 ), smask, jg, so, 601u, 1, H );
  // B: narrow fissures splitting the ridges into strands
  lensPop( uv, pm, ivec2( 48, 14 ), 1, 1, 0.22, vec2( 0.01, 0.04 ), vec2( 0.0006, 0.0018 ), vec3( 1.4, 2.2, 0.0045 ),
           0.0, 0.25, vec2( 1.2, 2.0 ), 0.3, jg * 0.8, so, 701u, 2, H );
  // C: short cross cracks (across the ridges, tilted), uneven spacing
  lensPop( uv, pm, ivec2( 30, 22 ), 1, 1, 0.22, vec2( 0.004, 0.012 ), vec2( 0.0003, 0.0009 ), vec3( 1.5, 3.0, 0.004 ),
           1.5708, 1.1, vec2( 1.0, 1.6 ), 0.0, jg * 0.8, so, 801u, 3, H );
  // ---- crusty top surface (before carving)
  float zone = fbmM( uvw, vec2( 0.06, 0.16 ), 3, 530u, 0.5 );
  float top = 0.018 + 0.0022 * zone;
  top += 0.0022 * smoothstep( 0.0, 0.012, H.eMin ) * ( 0.6 + 0.4 * nM( uvw, vec2( 0.03, 0.06 ), 532u ) );   // convex ridge body
  float knob = fbmM( uvw, vec2( 0.016, 0.032 ), 3, 533u, 0.55 );
  knob = terrace( clamp( knob + 0.15, 0.0, 1.0 ) * 3.0, 1.0, 0.5 + 0.5 * nM( uvw, vec2( 0.006, 0.01 ), 534u ), 0.45 ) / 3.0;
  top += 0.0044 * knob * smoothstep( 0.0, 0.004, H.eMin );        // bulges grow from the ridge body, stepped
  // broken ledge along the rims: the outer layer stops 1-4 mm short of the furrow edge at a noisy offset
  float ledgeW = 0.0012 + 0.0022 * ( 0.5 + 0.5 * nM( uvw, vec2( 0.005, 0.012 ), 531u ) );
  float ledge = 1.0 - smoothstep( ledgeW - 0.00025, ledgeW + 0.00025, H.eMin );
  top -= 0.0016 * ledge * step( 0.0, H.eMin );
  // fractured facets: warped anisotropic cells (6 x 12 mm), each a tilted plate (lower edge mostly lifted) with its own
  // offset; a third of the borders open into a hairline crack
  vec2 sq = uvw + vec2( 0.004 * fbmM( uvw, vec2( 0.006, 0.01 ), 2, 540u, 0.5 ) + 0.0015 * nM( uvw, vec2( 0.002, 0.003 ), 538u ),
                        0.003 * fbmM( uvw + 0.2, vec2( 0.006, 0.01 ), 2, 541u, 0.5 ) + 0.0015 * nM( uvw + 0.4, vec2( 0.002, 0.003 ), 539u ) ) / uTile;
  ivec2 FC = frq( vec2( 0.008, 0.022 ) );
  voronoiA( sq, FC, 0.95, 542u );
  float cellX = uTile / float( FC.x );
  float sc = rnd( vId, 543u );
  vec2 gdir = normalize( vec2( rnd( vId, 544u ) - 0.5, - 0.9 ) + vec2( 0.0, rnd( vId, 545u ) - 0.3 ) );
  float fzone = 0.3 + 0.7 * smoothstep( - 0.2, 0.3, fbmM( uvw, vec2( 0.05, 0.08 ), 2, 548u, 0.5 ) );   // chunky zones vs smoother strands
  float facet = ( ( sc - 0.5 ) * 0.0008 + dot( - vRel * cellX, gdir ) * mix( 0.02, 0.09, rnd( vId, 546u ) ) ) * fzone;
  float hair = ( rnd( vId, 547u ) < 0.33 ? 1.0 : 0.0 ) * ( 1.0 - smoothstep( 0.00012, 0.0003, vEdge * cellX ) );
  // stacked crust plates: independent thresholded noises at 16 / 8 / 4 / 2 mm, sharp jagged outlines, curled rims
  float n1 = fbmM( sq, vec2( 0.016, 0.03 ), 3, 550u, 0.55 ) + 0.22 * nM( sq, vec2( 0.002, 0.003 ), 551u );
  float n2 = fbmM( sq, vec2( 0.008, 0.014 ), 3, 552u, 0.55 ) + 0.22 * nM( sq, vec2( 0.0012, 0.0018 ), 553u );
  float n3 = fbmM( sq, vec2( 0.004, 0.007 ), 3, 554u, 0.55 ) + 0.2 * nM( sq, vec2( 0.0008, 0.001 ), 555u );
  float n4 = fbmM( sq, vec2( 0.002, 0.0035 ), 2, 556u, 0.55 );
  float plates = 0.0006 * smoothstep( - 0.02, 0.02, n1 ) + 0.0004 * smoothstep( 0.0, 0.03, n2 )
               + 0.00032 * smoothstep( 0.02, 0.05, n3 ) + 0.00018 * smoothstep( 0.05, 0.08, n4 );
  float rim = smoothstep( - 0.02, 0.0, n1 ) * ( 1.0 - smoothstep( 0.0, 0.05, n1 ) ) + smoothstep( 0.0, 0.015, n2 ) * ( 1.0 - smoothstep( 0.015, 0.05, n2 ) );
  float flake = smoothstep( 0.0, 0.03, n2 );
  // peeled spots (fresh inner layer), small and jagged
  float pn = fbmM( sq + 0.53, vec2( 0.008, 0.012 ), 3, 557u, 0.55 ) + 0.25 * nM( sq, vec2( 0.0015, 0.002 ), 558u );
  float peel = smoothstep( 0.36, 0.39, pn );
  // irregular pits and granules
  float pitN = fbmM( uvw, vec2( 0.0022, 0.003 ), 2, 560u, 0.5 ) + 0.4 * nM( uvw, vec2( 0.0008, 0.001 ), 561u );
  float pit = smoothstep( 0.4, 0.46, pitN );
  ivec2 gid; float g1 = cellF1( uvw, vec2( 0.0012, 0.0016 ), 562u, gid );
  float gran = ( 1.0 - smoothstep( 0.2, 0.55, g1 ) ) * rnd( gid, 563u );
  // fibrous vertical micro-grooves (ridged noise along the stem)
  float fib = 1.0 - abs( fbmM( uvw, vec2( 0.0016, 0.02 ), 3, 570u, 0.55 ) );
  float fibG = pow( fib, 6.0 );   // (fine fibres)
  // long vertical strands on the ridge tops (fibre bundles 3 mm across, 40 mm long), ridged
  float strand = 1.0 - abs( fbmM( sq, vec2( 0.0035, 0.04 ), 3, 572u, 0.5 ) );
  strand = smoothstep( 0.55, 0.95, strand );
  float grain = fbmM( uvw, vec2( 0.0007, 0.001 ), 2, 571u, 0.5 );
  float bump = fbmM( sq, vec2( 0.0025, 0.004 ), 3, 575u, 0.55 );   // crumb bumps on the plate tops (not flat mesas)
  // crumbly zones vs smoother streaky strand zones along the ridges (the photo alternates both)
  float cz = smoothstep( - 0.25, 0.25, fbmM( uvw, vec2( 0.04, 0.09 ), 2, 549u, 0.5 ) );
  float czf = 0.35 + 0.65 * cz;
  plates = 0.0006 * smoothstep( - 0.02, 0.02, n1 ) + 0.0004 * smoothstep( 0.0, 0.03, n2 )
         + czf * ( 0.00032 * smoothstep( 0.02, 0.05, n3 ) + 0.00018 * smoothstep( 0.05, 0.08, n4 ) );
  facet *= czf; bump *= czf; strand *= 1.3 - 0.6 * cz;
  float crust = facet + plates + 0.00024 * bump + 0.0008 * strand + 0.0002 * rim - 0.0007 * hair - 0.0005 * peel * ( 1.0 - flake )
              - 0.0006 * pit + 0.00006 * gran + 0.0002 * fibG + 0.00004 * grain;
  // noise-threshold sharpening of the crust only (terracing the whole height would draw contour lines)
  float o2 = 0.5 + 0.5 * fbmM( uvw, vec2( 0.0025, 0.0045 ), 2, 591u, 0.5 );
  crust = mix( crust, terrace( crust / 0.0004, 1.0, o2, 0.35 ) * 0.0004, 0.35 );
  // ---- carve
  float cv = H.carve;
  float inF = smoothstep( 0.0, 0.002, cv );                     // inside a furrow / crack
  float u = H.u;
  // walls / bottoms keep a fibrous, layered texture (not a clean trough)
  float wallTex = 0.0006 * fibG + 0.00025 * fbmM( uvw, vec2( 0.003, 0.012 ), 2, 580u, 0.5 ) + 0.00015 * grain + 0.5 * ( plates - 0.0008 );
  h = top + mix( crust, wallTex, inF ) - cv;
  float depth = clamp( cv / 0.016, 0.0, 0.999 );
  cls = 30.0;
  if ( cv > 0.0008 ) cls = H.pop >= 2 ? 33.0 : ( u > 0.8 && cv > 0.004 ? 32.0 : 31.0 );
  else if ( peel > 0.5 && flake < 0.5 ) cls = 37.0;
  float layT = 0.35 * smoothstep( 0.0, 0.03, n2 ) + 0.25 * smoothstep( 0.02, 0.05, n3 ) + 0.2 * smoothstep( - 0.02, 0.02, n1 );
  tone = clamp( 0.45 * fract( sc * 7.31 + 0.37 * zone ) + 0.55 * layT + 0.1 * peel, 0.0, 0.999 );
  extra = depth;
}`,
  steps: [
    { name: 'debris', fines: { f0: 0.0002, concave: 0.4, talus: 0.9, rate: 0.1, cls: 36, cover: 0.0007, passes: [[4, 20], [2, 30], [1, 40]] } },
    // lichen crusts on tops and upper walls, patchy at 10-20 cm, rosettes 3-15 mm
    { name: 'lichen', field: /* glsl */`
void main() {
  ivec2 px = ivec2( gl_FragCoord.xy ); vec4 s = texelFetch( tS, px, 0 );
  vec2 uv = ( vec2( px ) + 0.5 ) / float( uN );
  float x = fract( s.a );
  int c = int( s.g + 0.5 );
  float zone = fbmM( uv, vec2( 0.12, 0.2 ), 3, 610u, 0.5 );
  float m = fbmM( uv, vec2( 0.012, 0.016 ), 4, 611u, 0.55 ) + 0.5 * nM( uv, vec2( 0.003 ), 613u ) * 0.3 + 1.1 * zone - 0.5;
  float ok = 1.0 - smoothstep( 0.2, 0.5, x );
  if ( c != 36 && m * ok > 0.0 && smoothstep( 0.0, 0.025, m ) * ok > 0.5 ) {
    s.r += 0.00007 + 0.00008 * max( 0.0, nM( uv, vec2( 0.0006 ), 612u ) );
    s.g = 34.0; s.b = fract( 0.5 + zone * 2.3 + 0.3 * m );
  }
  gl_FragColor = s;
}` },
  ],
  ao: { rMicro: 0.0006, rMax: 0.02 },
  look: /* glsl */`
void look( vec2 uv, vec4 s, vec4 ao, vec3 n, out vec3 alb, out float rough ) {
  int c = int( s.g + 0.5 ); float t = s.b, x = extraOf( s.a ), Fn = finesOf( s.a );
  vec2 uvw = barkWarp( uv ) / uTile;
  float zoneT = fbmM( uvw, vec2( 0.09, 0.2 ), 3, 901u, 0.5 );
  float mott = fbmM( uvw, vec2( 0.004, 0.007 ), 3, 902u, 0.55 );
  float spk = nM( uvw, vec2( 0.0011 ), 903u );
  float cav = 1.0 - ao.g;                                       // macro cavity (0 open crest .. 1 deep in a furrow)
  float cvx = clamp( - ao.b / 0.0005, 0.0, 1.0 ), ccv = clamp( ao.b / 0.0005, 0.0, 1.0 );
  // ridge crust: grey-brown, warmer zones, per-scale tone, light bleached crests
  vec3 grey = vec3( 0.2, 0.166, 0.134 ), warm = vec3( 0.216, 0.152, 0.096 );
  vec3 top = mix( grey, warm, clamp( 0.45 + 0.9 * zoneT + 0.5 * ( t - 0.5 ), 0.0, 1.0 ) * 0.7 );
  top *= 0.5 + 1.0 * t;                                        // flake layers weather differently
  float flk = fbmM( uvw, vec2( 0.005, 0.009 ), 3, 906u, 0.55 ) + 0.25 * nM( uvw, vec2( 0.0012, 0.0016 ), 907u );
  top = mix( top, vec3( 0.3, 0.29, 0.27 ), 0.75 * smoothstep( 0.22, 0.34, flk ) * ( 0.55 + 0.45 * t ) );       // bleached flakes (3-10 mm)
  float spec = nM( uvw, vec2( 0.0012, 0.0018 ), 908u );
  top *= 1.0 - 0.45 * smoothstep( 0.55, 0.7, spec ) * smoothstep( 0.1, - 0.2, flk );                          // sparse dark specks
  top *= 0.85 + 0.3 * ( 0.5 + 0.5 * mott );
  top *= 0.86 + 0.28 * ( 0.5 + 0.5 * fbmM( uvw, vec2( 0.0014, 0.022 ), 3, 909u, 0.55 ) );   // vertical fibre streaks
  top *= 0.9 + 0.2 * ( 0.5 + 0.5 * spk );
  top = mix( top, vec3( 0.29, 0.27, 0.235 ), 0.45 * cvx * ( 1.0 - cav ) );   // bleached crests
  top *= 1.0 - 0.25 * ccv;
  vec3 wall = mix( vec3( 0.115, 0.096, 0.08 ), vec3( 0.095, 0.082, 0.072 ), t ) * ( 0.85 + 0.3 * ( 0.5 + 0.5 * mott ) );
  vec3 bot = vec3( 0.072, 0.063, 0.056 ) * ( 0.85 + 0.3 * ( 0.5 + 0.5 * spk ) );
  vec3 col;
  rough = 0.95;
  if ( c == 30 ) col = mix( top, wall, smoothstep( 0.0, 0.35, x ) );
  else if ( c == 31 || c == 33 ) col = mix( mix( top * 0.8, wall, smoothstep( 0.0, 0.25, x ) ), bot, smoothstep( 0.35, 0.9, x ) );
  else if ( c == 32 ) col = mix( wall, bot, smoothstep( 0.3, 0.7, x ) );
  else if ( c == 36 ) col = vec3( 0.08, 0.062, 0.045 ) * ( 0.8 + 0.4 * ( 0.5 + 0.5 * spk ) );
  else if ( c == 37 ) col = vec3( 0.19, 0.125, 0.085 ) * ( 0.85 + 0.3 * ( 0.5 + 0.5 * mott ) );   // fresh inner layer
  else {   // lichen: pale grey-green to yellow-green crust
    col = mix( vec3( 0.16, 0.162, 0.1 ), vec3( 0.2, 0.19, 0.075 ), t ) * ( 0.85 + 0.3 * ( 0.5 + 0.5 * spk ) );
    rough = 0.97;
  }
  // green-grey algae film in furrows and shaded lows, patchy
  float az = smoothstep( 0.0, 0.5, fbmM( uvw, vec2( 0.1, 0.15 ), 3, 905u, 0.5 ) + 0.25 );
  float alg = az * ( 0.3 * smoothstep( 0.2, 0.7, max( x, cav * 1.2 ) ) + 0.18 * smoothstep( 0.2, 0.5, az ) );   // furrows + a film on tops in zones
  if ( c != 34 ) col = mix( col, col * vec3( 0.9, 1.04, 0.78 ) + vec3( 0.002, 0.006, 0.0 ), alg );
  col *= mix( 1.0, ao.r, 0.6 );                                  // sub-mesh cavities only (the PT shadows the rest)
  alb = col;
}`,
  ball: { mapping: 'uv', R: 0.6 / Math.PI, repU: 2, repV: 1 },
  trunk: { tileU: 0.6, tileV: 0.6 },
};

export const BARK2_RECIPES = { camphor2: BARK_CAMPHOR2 };
