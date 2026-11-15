// Masonry, stone, paving and ground recipes. uv in [0,1) of one tile; uScale = metres per tile.
// For the triplanar rocks (stone_taihu, stone_yellow) V is WORLD-UP on the side projections.

const BOXSD = /* glsl */`
float sdBox2( vec2 p, vec2 b ) { vec2 d = abs( p ) - b; return length( max( d, 0.0 ) ) + min( max( d.x, d.y ), 0.0 ); }
`;

export const STONE = {
  // ------------------------------------------------------------------ exterior lime plaster 粉墙
  // low-contrast: trowel facets, hairline map cracks, soft-edged patch repairs, small flakes, faint vertical run-off
  // (V up). Location-dependent weathering (algae / damp band, efflorescence above it, long streaks below the wall
  // top) is added in the shader by WORLD height (patch ALGAE), so nothing decal-like repeats with the texture.
  plaster_white: {
    res: [4096, 4096], scale: [4, 4],
    detail: 'plaster',
    glsl: /* glsl */`
// r5 (art #14): lime-plaster hairline cracks are short, meandering, OPEN segments that taper out, never a net of closed
// cells: single Voronoi EDGES (cell pairs) are picked, and each cracks only along part of its length, thinning to nothing
float plCrack( vec2 uv, vec2 cellM, float s ) {
  vec2 per = cellsOf( cellM ); vec2 x = uv * per;
  vec2 n = floor( x ), f = fract( x );
  vec2 mg = vec2( 0.0 ), mr = vec2( 0.0 ); float md = 8.0;
  for ( int j = - uK; j <= uK; j ++ ) for ( int i = - uK; i <= uK; i ++ ) {
    vec2 g = vec2( float( i ), float( j ) );
    vec2 r = g + 0.5 + ( hsh2( mod( n + g, per ), s ) - 0.5 ) * 0.9 - f; float d = dot( r, r );
    if ( d < md ) { md = d; mr = r; mg = g; }
  }
  float ed = 8.0; vec2 eg = mg, er = mr;
  for ( int j = - uK; j <= uK; j ++ ) for ( int i = - uK; i <= uK; i ++ ) {
    vec2 g = mg + vec2( float( i ), float( j ) );
    vec2 r = g + 0.5 + ( hsh2( mod( n + g, per ), s ) - 0.5 ) * 0.9 - f;
    vec2 dd = r - mr;
    if ( dot( dd, dd ) > 1e-6 ) { float e = dot( 0.5 * ( mr + r ), normalize( dd ) ); if ( e < ed ) { ed = e; eg = g; er = r; } }
  }
  vec2 eid = mod( n + mg, per ) + mod( n + eg, per );                  // symmetric edge id
  float pick = step( 0.8, hsh( eid, s + 3.0 ) );
  vec2 nd = normalize( er - mr ), tg = vec2( - nd.y, nd.x );
  float a = dot( - 0.5 * ( mr + er ), tg );                                // position along the edge (cells)
  float c0 = ( hsh( eid, s + 5.0 ) - 0.5 ) * 0.5, hl = 0.12 + 0.22 * hsh( eid, s + 7.0 );
  float tp = clamp( 1.0 - abs( a - c0 ) / hl, 0.0, 1.0 );                  // 1 at the crack's middle -> 0 at its open ends
  float wM = uTexel.x * ( 0.25 + 0.75 * tp );                             // hairline, tapering
  return pick * step( 0.001, tp ) * ( 1.0 - smoothstep( 0.0, wM, ed * cellM.x ) ) * smoothstep( 0.0, 0.35, tp );
}
void recipe( vec2 uv, inout Surf s ) {
  vec2 wv = warpM( uv, vec2( 0.4 ), 0.06, 1.0 );
  VR t = vorM( wv, vec2( 0.36 ), 0.85, 2.0 );
  vec2 tilt = hsh2( t.id, 3.0 ) - 0.5;
  float facet = dot( - t.rel * t.cellM, tilt ) * 0.0035 * smoothstep( 0.0, 0.18, t.edge );
  float ridge = ( 1.0 - smoothstep( 0.0, 0.05, t.edge ) ) * 0.00012;
  float sand = vnM( uv, vec2( 0.004 ), 4.0 ) - 0.5;
  float grain = fbmM( uv, vec2( 0.03 ), 3, 0.6, 5.0 );
  // hairline cracks in sparse patches: short open meandering segments (r5, plCrack above)
  vec2 cuv = warpM( warpM( uv, vec2( 0.5 ), 0.03, 6.0 ), vec2( 0.06 ), 0.004, 6.5 );
  float cmask = smoothstep( 0.66, 0.8, fbmvM( uv, vec2( 0.9 ), 3, 0.5, 8.0 ) );
  float crack = max( plCrack( cuv, vec2( 0.22 ), 7.0 ), 0.7 * plCrack( cuv + 0.31, vec2( 0.09 ), 9.0 ) ) * cmask;
  // soft-edged patch repairs: slightly fresher lime, feathered boundary
  float repN = fbmvM( warpM( uv, vec2( 0.4 ), 0.15, 10.0 ), vec2( 1.2 ), 4, 0.55, 11.0 );
  float rep = smoothstep( 0.66, 0.74, repN );
  float repEdge = smoothstep( 0.62, 0.68, repN ) - smoothstep( 0.68, 0.74, repN );
  // small flakes: top coat lost, base coat shows
  float flk = smoothstep( 0.66, 0.69, fbmvM( uv, vec2( 0.09 ), 5, 0.6, 13.0 ) ) * smoothstep( 0.6, 0.85, fbmvM( uv, vec2( 1.1 ), 3, 0.5, 14.0 ) ) * ( 1.0 - rep );
  // faint vertical run-off (long and thin, V = up), low contrast
  float st = fbmvM( uv, vec2( 0.09, 1.4 ), 3, 0.55, 15.0 );
  float streak = smoothstep( 0.6, 0.88, st ) * smoothstep( 0.45, 0.8, vnM( uv, vec2( 0.9, 8.0 ), 16.0 ) ) * ( 1.0 - rep * 0.7 );
  float broad = fbmM( uv, vec2( 1.3 ), 3, 0.5, 18.0 );
  vec3 col = C( 0.84, 0.832, 0.80 );
  col *= 1.0 + 0.025 * sand + 0.03 * grain + 55.0 * facet;
  col *= 1.0 + 0.03 * broad;
  col = mix( col, C( 0.875, 0.87, 0.85 ), rep * 0.6 );
  col *= 1.0 - 0.025 * repEdge;
  col = mix( col, C( 0.66, 0.655, 0.625 ), flk * 0.75 );
  col = mix( col, col * vec3( 0.92, 0.925, 0.915 ), streak * 0.45 );
  col = mix( col, col * 0.87, crack );                                   // r5: halved (0.78 -> 0.87)
  s.albedo = col;
  s.height = facet + ridge + 0.00006 * sand + 0.0001 * grain - 0.0011 * flk - 0.0003 * crack + 0.0002 * repEdge;
  s.rough = 0.9 - 0.04 * rep + 0.04 * flk - 0.02 * streak;
  s.ao = 1.0 - 0.15 * crack;
}`,
    fin: { aoR: 0.006, aoS: 0.5, cavD: 0.12, cavL: 0.03, hr: [-0.0012, 0.0006] },
    wet: { porosity: 0.38, wetRough: 0.45 }, macro: [0.04, 0.04, 1 / 13],
    algae: { strength: 0.8, height: 0.5, efflo: 0.6 },
  },

  // ------------------------------------------------------------------ interior lime plaster
  plaster_interior: {
    res: [2048, 2048], scale: [3, 3],
    detail: { preset: 'plaster', scale: 0.7 },
    // r3: aged warm-grey lime (~0.62-0.68 linear before ageing), smoke toward the purlins, 踢脚 grime, hand marks
    aging: { soot: 0.55, sootTop: 4.3, skirting: 1, hands: 0.7, floorY: 0.45 },
    glsl: /* glsl */`
void recipe( vec2 uv, inout Surf s ) {
  vec2 wv = warpM( uv, vec2( 0.4 ), 0.05, 1.0 );
  VR t = vorM( wv, vec2( 0.4 ), 0.85, 2.0 );
  vec2 tilt = hsh2( t.id, 3.0 ) - 0.5;
  float facet = dot( - t.rel * t.cellM, tilt ) * 0.0025 * smoothstep( 0.0, 0.2, t.edge );
  float ridge = ( 1.0 - smoothstep( 0.0, 0.05, t.edge ) ) * 0.00008;
  float sand = vnM( uv, vec2( 0.006 ), 4.0 ) - 0.5;
  float tone = fbmM( uv, vec2( 0.6 ), 3, 0.5, 5.0 );
  float dust = smoothstep( 0.2, 0.8, fbmvM( uv, vec2( 0.3, 1.0 ), 3, 0.5, 6.0 ) );
  vec3 col = C( 0.845, 0.828, 0.79 );
  col *= 1.0 + 0.02 * sand + 0.03 * tone + 50.0 * facet;
  col *= 1.0 - 0.05 * dust;
  s.albedo = col;
  s.height = facet + ridge + 0.00004 * sand;
  s.rough = 0.88;
}`,
    fin: { aoR: 0.008, aoS: 0.3, cavD: 0.05, cavL: 0.02, hr: [-0.0005, 0.0005] },
    macro: [0.035, 0.03, 1 / 11],
  },

  // ------------------------------------------------------------------ 青砖 grey brick, running bond
  brick_grey: {
    res: [2048, 2048], scale: [1, 1],
    detail: 'brick', pom: 1.4,
    glsl: BOXSD + /* glsl */`
void recipe( vec2 uv, inout Surf s ) {
  float nC = max( 1.0, floor( uScale.y / 0.0625 + 0.5 ) );
  float nB = max( 1.0, floor( uScale.x / 0.25 + 0.5 ) );
  float row = floor( uv.y * nC ); float fy = fract( uv.y * nC );
  float bx = uv.x * nB + mod( row, 2.0 ) * 0.5 + ( hsh( vec2( row, 0.0 ), 1.0 ) - 0.5 ) * 0.06 * 0.0;
  float bi = mod( floor( bx ), nB ); float fx = fract( bx );
  vec2 id = vec2( bi, row );
  vec2 cell = uScale / vec2( nB, nC );
  vec2 q = ( vec2( fx, fy ) - 0.5 ) * cell;
  vec3 h = hsh3( id, 2.0 );
  q += ( h.xy - 0.5 ) * vec2( 0.003, 0.0015 );               // laying irregularity
  vec2 hb = ( cell - vec2( 0.0095, 0.009 ) ) * 0.5;
  float sd = sdBox2( q, hb - 0.0015 ) - 0.0015;
  float edgeN = fbmvM( uv, vec2( 0.006 ), 3, 0.55, 3.0 );
  float er = 0.0018 + 0.0035 * edgeN;
  // chipped corners
  vec2 cc = sign( h.yz - 0.5 ) * hb;
  float chip = step( 0.72, h.x ) * ( 1.0 - smoothstep( 0.0, 0.004, length( q - cc ) - 0.007 - 0.01 * hsh( id, 4.0 ) - 0.004 * edgeN ) );
  float body = smoothstep( 0.0, er, - sd );                   // 0 at the arris, 1 inside
  float brick = step( sd, 0.0 );
  // brick face: firing skin, pits, sand inclusions, slight pillow & tilt
  float skin = fbmM( uv, vec2( 0.02 ), 4, 0.55, 5.0 );
  VR pt = vorM( uv, vec2( 0.0035 ), 0.9, 6.0 );
  float pit = step( hsh( pt.id, 7.0 ), 0.12 ) * smoothstep( 0.45, 0.1, pt.f1 );
  float pillow = 1.0 - dot( q / hb, q / hb ) * 0.25;
  float tiltH = dot( q, h.yz - 0.5 ) * 0.02;
  float faceH = 0.0006 * skin - 0.0006 * pit + 0.0003 * pillow + tiltH;
  float bh = body * ( 0.004 + faceH ) * ( 1.0 - chip * 0.6 ) - chip * 0.002;
  // mortar: recessed lime with sand, dirt and moss
  float mN = fbmM( uv, vec2( 0.008 ), 3, 0.6, 8.0 );
  float mortarH = - 0.0015 + 0.0006 * mN;
  float hgt = mix( mortarH, bh, brick * smoothstep( 0.0, 0.0006, - sd ) );
  // colour per brick
  float tone = 0.82 + 0.32 * h.x;
  vec3 bc = C( 0.40, 0.415, 0.425 ) * tone;
  bc = mix( bc, C( 0.44, 0.42, 0.40 ) * tone, step( 0.6, h.y ) * 0.7 );
  bc = mix( bc, C( 0.35, 0.37, 0.39 ) * tone, step( h.y, 0.18 ) * 0.4 );
  float grime = smoothstep( 0.35, 0.85, fbmvM( uv, vec2( 0.18 ), 4, 0.55, 20.0 ) );
  bc *= 1.0 - 0.18 * grime;
  bc = mix( bc, C( 0.25, 0.25, 0.26 ), step( 0.93, h.z ) * 0.7 );    // overfired
  bc *= 1.0 + 0.07 * skin;
  bc = mix( bc, bc * 0.6, pit );
  float efflo = smoothstep( 0.7, 0.86, fbmvM( uv, vec2( 0.05 ), 4, 0.55, 9.0 ) ) * step( 0.82, hsh( id, 10.0 ) );
  bc = mix( bc, C( 0.62, 0.62, 0.60 ), efflo * 0.3 );
  bc = mix( bc, C( 0.5, 0.5, 0.49 ) * tone, chip * 0.6 );
  float mossM = smoothstep( 0.5, 0.75, fbmvM( uv, vec2( 0.12 ), 4, 0.55, 11.0 ) );
  vec3 mc = C( 0.56, 0.55, 0.52 ) * ( 0.85 + 0.25 * mN );
  mc = mix( mc, C( 0.30, 0.30, 0.28 ), smoothstep( 0.3, 0.8, fbmvM( uv, vec2( 0.05 ), 3, 0.5, 12.0 ) ) * 0.6 );
  mc = mix( mc, C( 0.16, 0.24, 0.08 ) * ( 0.7 + 0.6 * mN ), mossM * 0.85 );
  float edgeMoss = mossM * ( 1.0 - body ) * brick * 0.6;
  vec3 col = mix( mc, bc, brick );
  col = mix( col, C( 0.16, 0.24, 0.08 ), edgeMoss );
  s.albedo = col;
  s.height = hgt;
  s.rough = mix( 0.95, 0.82 - 0.06 * skin + 0.1 * efflo, brick );
  s.ao = 1.0 - 0.25 * ( 1.0 - brick );
}`,
    fin: { aoR: 0.006, aoS: 0.8, cavD: 0.25, cavL: 0.08, hr: [-0.0016, 0.0045] },
    wet: { porosity: 0.7, wetRough: 0.4, puddles: true, puddleAmount: 0.5 }, macro: [0.07, 0.05, 1 / 9],
    algae: { strength: 0.7, height: 0.45 },
  },

  // ------------------------------------------------------------------ 方砖 / 金砖 floor tiles 0.40 m
  // uniform dark blue-grey fired clay; tiles differ mainly in POLISH (roughness), not in value (tone 0.96-1.04)
  floor_tile: {
    res: [4096, 4096], scale: [2.4, 2.4],
    detail: 'tile', pom: 1.0, wear: { edge: 0, footAmt: 0, scratch: 0.45, polish: 1 }, ud: { prepassNormalMap: true, avgRoughness: 0.27 },
    glsl: BOXSD + /* glsl */`
void recipe( vec2 uv, inout Surf s ) {
  float nT = max( 1.0, floor( uScale.x / 0.4 + 0.5 ) );
  vec2 g = uv * nT; vec2 id = mod( floor( g ), nT ); vec2 f = fract( g );
  vec2 cell = uScale / nT;
  vec2 q = ( f - 0.5 ) * cell;
  vec3 h = hsh3( id, 1.0 );
  // r4: hand-laid -> each tile slightly shifted and turned (joints 0.8-2.2 mm wide, never ruler-straight)
  vec2 hj = hsh2( id, 31.0 ) - 0.5;
  float ra = ( hsh( id, 32.0 ) - 0.5 ) * 0.005;
  q = mat2( cos( ra ), sin( ra ), - sin( ra ), cos( ra ) ) * ( q - hj * 0.0011 );
  vec2 hb = cell * 0.5 - 0.0009;
  float edgeN = fbmvM( uv, vec2( 0.005 ), 3, 0.55, 2.0 );
  float sd = sdBox2( q, hb - 0.002 ) - 0.002 + 0.0007 * edgeN;
  float tile = step( sd, 0.0 );
  float arris = smoothstep( 0.0, 0.0018, - sd );
  // corner / edge chips (rare)
  vec2 cc = sign( h.yz - 0.5 ) * hb;
  float chipR = 0.005 + 0.012 * hsh( id, 3.0 );
  float chip = step( 0.62, h.x ) * ( 1.0 - smoothstep( 0.0, 0.0015, length( q - cc ) - chipR - 0.004 * edgeN ) );
  // r3: a second, smaller chip on another corner, and short spalls along the arrises
  vec2 cc2 = vec2( - cc.x, cc.y );
  chip = max( chip, step( 0.8, h.z ) * ( 1.0 - smoothstep( 0.0, 0.0012, length( q - cc2 ) - chipR * 0.6 - 0.003 * edgeN ) ) );
  float spallN = vnM( uv, vec2( 0.03, 0.03 ), 21.0 );
  chip = max( chip, smoothstep( 0.8, 0.9, spallN ) * ( 1.0 - smoothstep( 0.0, 0.0025 + 0.002 * edgeN, - sd ) ) * tile );
  // fired-clay body: fine mottling and clay cloud, sparse specks & pits
  float mott = fbmM( uv, vec2( 0.05 ), 4, 0.55, 4.0 );
  float fine = vnM( uv, vec2( 0.002 ), 5.0 );
  float clay = fbmvM( uv, vec2( 0.018 ), 4, 0.6, 16.0 );
  VR sp = vorM( uv, vec2( 0.006 ), 0.9, 6.0 );
  float speck = step( hsh( sp.id, 7.0 ), 0.05 ) * smoothstep( 0.35, 0.1, sp.f1 );
  float pitv = step( 0.95, hsh( sp.id, 8.0 ) ) * smoothstep( 0.3, 0.05, sp.f1 );
  VR scv = vorM( uv, vec2( 0.07 ), 0.9, 9.0 );
  vec2 sdir = normalize( hsh2( scv.id, 10.0 ) - 0.5 + 1e-3 );
  float sdist = abs( dot( scv.rel * scv.cellM, vec2( - sdir.y, sdir.x ) ) );
  float salong = abs( dot( scv.rel * scv.cellM, sdir ) );
  float scr = ( 1.0 - smoothstep( 0.0002, 0.0007, sdist ) ) * ( 1.0 - smoothstep( 0.01, 0.04, salong ) ) * step( 0.5, hsh( scv.id, 11.0 ) );
  float crk = 0.0;
  if ( h.y > 0.86 ) {
    vec2 cd = normalize( hsh2( id, 12.0 ) - 0.5 + 1e-3 );
    float wob = 0.004 * gn( vec2( dot( q, cd ) * 40.0, h.z * 50.0 ), vec2( 4096.0 ), 13.0 );
    float dl = abs( dot( q, vec2( - cd.y, cd.x ) ) + ( h.z - 0.5 ) * 0.15 + wob );
    crk = 1.0 - smoothstep( 0.0002, 0.0008, dl );
  }
  // use: traffic polish (broad paths + tile centres), grime in the joints and at the rims
  float wear = smoothstep( 0.15, 0.85, fbmvM( uv, vec2( 0.5 ), 4, 0.55, 14.0 ) );
  float tread = ( 1.0 - smoothstep( 0.04, 0.2, length( q ) ) ) * ( 0.3 + 0.7 * hsh( id, 17.0 ) );
  float rimDirt = smoothstep( 0.15, 0.198, max( abs( q.x ), abs( q.y ) ) );
  float grind = fbmvM( uv, vec2( 0.25, 0.012 ), 3, 0.5, 15.0 );
  float tone = 0.93 + 0.13 * h.x;                                    // r4: firing variation (still one family)
  float repl = step( 0.94, hsh( id, 33.0 ) );                        // r4: ~6 % later replacement tiles
  // r3 polished 金砖: darker ink-grey, oiled (桐油) - per-tile sheen differs, not the tone
  vec3 tc = C( 0.19, 0.192, 0.198 ) * tone * ( 0.98 + 0.04 * grind ) * ( 0.95 + 0.1 * clay );
  tc *= vec3( 1.0 + 0.03 * ( h.z - 0.5 ), 1.0, 1.0 - 0.03 * ( h.z - 0.5 ) );   // r4: warmer / cooler firings
  tc = mix( tc, C( 0.225, 0.218, 0.205 ) * ( 0.95 + 0.1 * clay ), repl * 0.85 );
  float stain = smoothstep( 0.62, 0.8, fbmvM( uv, vec2( 0.35 ), 4, 0.55, 34.0 ) ) * smoothstep( 0.3, 0.7, mott );
  tc *= 1.0 - 0.12 * stain;                                          // r4: old oil / water stains across tiles
  tc *= 1.0 + 0.05 * mott + 0.025 * ( fine - 0.5 );
  tc = mix( tc, tc * 1.03, tread * 0.5 );
  tc *= 1.0 - 0.1 * rimDirt;
  tc = mix( tc, tc * 1.05, wear * 0.4 );
  tc = mix( tc, C( 0.34, 0.335, 0.33 ), speck * 0.15 );
  tc = mix( tc, tc * 1.18 + 0.008, scr * 0.25 );
  tc = mix( tc, C( 0.33, 0.315, 0.30 ), chip * 0.7 );
  tc = mix( tc, tc * 0.45, crk + pitv * 0.6 );
  vec3 jc = C( 0.35, 0.342, 0.326 ) * ( 0.85 + 0.3 * edgeN );            // lime putty joint with grey grime
  tc = mix( tc, C( 0.3, 0.295, 0.285 ), rimDirt * 0.22 * ( 0.5 + edgeN ) );  // lime-grey dirt packed along the rims
  vec3 col = mix( jc, tc, tile );
  col *= mix( 0.82, 1.0, arris );
  s.albedo = col;
  // per-tile tilt (+-0.6 mm across a tile), lippage (+-1 mm, per-tile offset) and slight cupping: broken reflections
  float tiltH = dot( q, h.xz - 0.5 ) * 0.006 + ( hsh( id, 19.0 ) - 0.5 ) * 0.002 - dot( q, q ) * 0.008 * h.y;
  s.height = tile * ( 0.0006 * arris + tiltH + 0.00003 * mott + 0.00001 * fine - 0.0012 * chip - 0.0003 * crk - 0.0002 * pitv - 0.00002 * scr ) - ( 1.0 - tile ) * 0.0004;
  float pol = 0.22 + 0.08 * h.z + 0.04 * ( fbmvM( uv, vec2( 0.12 ), 3, 0.5, 22.0 ) - 0.5 ) + 0.12 * repl - 0.03 * stain;   // r3: oiled polish 0.22-0.30, sheen varies per tile
  s.rough = mix( 0.85, pol - 0.04 * wear - 0.03 * tread + 0.16 * rimDirt + 0.03 * mott + 0.35 * chip + 0.1 * scr + 0.2 * crk, tile );
  s.ao = 1.0 - 0.3 * ( 1.0 - tile );
}`,
    fin: { aoR: 0.004, aoS: 0.5, cavD: 0.2, cavL: 0.04, hr: [-0.0026, 0.0017] },
    mat: { props: { envMapIntensity: 1.0 } }, macro: [0.05, 0.08, 1 / 7],
  },

  // ------------------------------------------------------------------ 蝴蝶瓦 roof tile sheet (corrugated geometry)
  // U across slope: lane pitch 0.24 m, U=0 cover-tile crest, U=0.12 pan-tile trough.
  // V DOWN-slope (increasing toward the eave): course step 0.065 m, each tile's lower edge visible.
  // ORM.b = growth potential (pans, under-lap shadows, cover edges) -> moss / lichen are placed in the shader by
  // large WORLD masks (eave, ridge, north slopes, broad patches; see patch.js ROOF), not as texture polka dots.
  roof_tile: {
    res: [4096, 4096], scale: [1.92, 2.08], roof: true,
    detail: 'roof', pom: { scale: 0.45, fade: 14, layers: 16 },
    glsl: /* glsl */`
void recipe( vec2 uv, inout Surf s ) {
  float nL = max( 1.0, floor( uScale.x / 0.24 + 0.5 ) );
  float nC = max( 1.0, floor( uScale.y / 0.065 + 0.5 ) );
  float lu = uv.x * nL;
  float lf = fract( lu );
  float dc = min( lf, 1.0 - lf );                    // 0 cover crest .. 0.5 pan trough (lane units)
  float coverHalf = 0.30;
  float isC0 = 1.0 - step( coverHalf, dc );
  float laneC = mod( floor( lu + 0.5 ), nL );        // cover tile lane index
  float laneP = mod( floor( lu ), nL );              // pan tile lane index
  float lane = isC0 > 0.5 ? laneC : laneP;
  float phase = hsh( vec2( lane, isC0 ), 1.0 );                 // independent course position per lane: no 'zipper'
  float vph0 = uv.y * nC + phase;
  float ci0 = mod( floor( vph0 ), nC );
  vec2 tid0 = vec2( lane * 2.0 + isC0, ci0 );
  float ej = 0.12 * ( hsh( tid0, 2.0 ) - 0.5 ) + 0.05 * gn( vec2( uv.x * nL * 6.0, ci0 * 1.7 + 0.5 ), vec2( nL * 6.0, 4096.0 ), 3.0 );
  float vph = vph0 + ej;
  float ci = mod( floor( vph ), nC );
  float t = fract( vph );                            // 0 top of visible part .. 1 lower edge
  vec2 tid = vec2( lane * 2.0 + isC0, ci );
  vec3 h = hsh3( tid, 4.0 );
  float cH = coverHalf + 0.025 * ( h.x - 0.5 ) + 0.012 * gn( vec2( uv.y * nC * 3.0, lane * 3.3 + 0.5 ), vec2( nC * 3.0, 4096.0 ), 5.0 );
  float isC = 1.0 - smoothstep( cH - 0.004, cH + 0.004, dc );
  float laneM = uScale.x / nL;
  float dSide = ( dc - cH ) * laneM;                 // metres from cover edge (+ in pan)
  // course step profile
  float T = 0.011;
  float chipE = 0.06 * smoothstep( 0.6, 0.9, vnM( vec2( uv.x, uv.y ), vec2( 0.012, 0.03 ), 6.0 ) );
  float tt = clamp( t / ( 1.0 - chipE ), 0.0, 1.0 );
  float hc = T * tt - T * 0.55 * pow( smoothstep( 0.86, 1.0, tt ), 2.0 );
  hc *= 1.0 - step( 1.0, t / ( 1.0 - chipE ) );
  float under = 1.0 - smoothstep( 0.0, 0.16, t );    // shadow / dirt band below the tile above
  float hgt = hc + isC * 0.007 + 0.0004 * fbmM( uv, vec2( 0.02 ), 3, 0.5, 7.0 );
  float crev = ( 1.0 - smoothstep( 0.0, 0.01, dSide ) ) * smoothstep( - 0.003, 0.0, dSide );
  // value: per tile +-6 %, per course jitter, a few lighter replacement tiles and warm-fired ones
  float tone = 0.94 + 0.12 * h.y;
  vec3 tc = C( 0.30, 0.302, 0.306 ) * tone;
  float repl = step( 0.968, h.z );
  tc = mix( tc, C( 0.39, 0.395, 0.40 ) * tone, repl * 0.85 );
  tc = mix( tc, C( 0.325, 0.312, 0.296 ) * tone, step( h.z, 0.1 ) * 0.55 );
  tc *= 0.97 + 0.06 * hsh( vec2( ci, isC0 ), 20.0 );
  float crest = isC * ( 1.0 - dc / coverHalf );
  tc *= 1.0 + 0.08 * crest;
  // soot / water run-off streaks running DOWN-slope (long along V), stronger in the pans
  float strk = smoothstep( 0.52, 0.85, fbmvM( uv, vec2( 0.03, 0.9 ), 4, 0.55, 8.0 ) );
  float strk2 = smoothstep( 0.6, 0.9, fbmvM( uv + 0.37, vec2( 0.012, 0.35 ), 3, 0.55, 18.0 ) );
  tc *= 1.0 - ( 0.16 * strk + 0.08 * strk2 ) * ( 1.0 - 0.5 * isC );
  tc *= 1.0 - 0.3 * under;
  float soot = smoothstep( 0.45, 0.85, fbmvM( uv, vec2( 0.35 ), 4, 0.55, 9.0 ) );
  tc *= 1.0 - 0.12 * soot;
  tc *= 1.0 + 0.05 * fbmM( uv, vec2( 0.008 ), 3, 0.55, 10.0 );
  vec3 col = mix( tc, C( 0.11, 0.11, 0.11 ), crev * 0.65 );
  // a little fine dark grit / organic film in the deepest crevices (the real growth comes from the shader)
  col = mix( col, C( 0.12, 0.14, 0.09 ), crev * smoothstep( 0.5, 0.8, vnM( uv, vec2( 0.03 ), 17.0 ) ) * 0.5 );
  s.albedo = col;
  s.height = hgt;
  s.rough = 0.72 + 0.06 * soot + 0.05 * strk - 0.05 * crest - 0.04 * repl;
  s.ao = 1.0 - 0.45 * crev - 0.2 * under;
  s.metal = clamp( ( 1.0 - isC ) * 0.5 + under * 0.3 + crev * 0.7 + 0.2 * ( vnM( uv, vec2( 0.03 ), 21.0 ) - 0.5 ), 0.0, 1.0 );   // growth potential
}`,
    fin: { aoR: 0.008, aoS: 0.7, cavD: 0.2, cavL: 0.08, hr: [0.0, 0.02] },
    wet: { porosity: 0.5, wetRough: 0.24, top: 0 }, macro: [0.08, 0.05, 1 / 10],
  },

  // ------------------------------------------------------------------ 金山石 granite, 剁斧 axe-dressed
  // warm mid grey (~0.33 linear), fine low-contrast speckle (biotite dark grey, not black), directional chisel
  // striations along U, softened where worn. Damp ramp + algae near the ground / pond by world height (patch).
  stone_granite: {
    res: [4096, 4096], scale: [1.5, 1.5],
    detail: 'granite', pom: 2.0,
    // r5: SSR traces this surface at its RAIN-TOP roughness (fx ssr's resolve fades it out where the pixel is rougher: dry / risers)
    ud: { avgRoughness: 0.23 },
    glsl: /* glsl */`
void recipe( vec2 uv, inout Surf s ) {
  // r3: real 金山石 = medium-grained biotite granite: blocky pale feldspar, smoky glassy quartz, biotite flakes in
  // loose clusters (never an even pepper field = terrazzo), low overall contrast
  VR g1 = vorM( uv, vec2( 0.0036 ), 0.95, 1.0 );
  VR g2 = vorM( uv + 0.37, vec2( 0.0021 ), 0.95, 2.0 );
  float r1 = hsh( g1.id, 3.0 ), r2 = hsh( g2.id, 4.0 ), r3 = hsh( g1.id, 5.0 ), r4 = hsh( g2.id, 6.0 );
  float clus = smoothstep( 0.3, 0.8, fbmvM( uv, vec2( 0.035 ), 3, 0.55, 15.0 ) );
  vec3 col = C( 0.585, 0.575, 0.553 ) * ( 0.955 + 0.09 * r3 );               // feldspar / quartz matrix
  col = mix( col, C( 0.655, 0.64, 0.61 ), step( r1, 0.28 ) * 0.7 );          // paler feldspar
  col = mix( col, C( 0.6, 0.565, 0.535 ), step( 0.93, r3 ) * 0.5 );          // pinkish K-feldspar
  float qz = step( r4, 0.18 + 0.12 * clus ) * ( 1.0 - step( r2, 0.12 ) );
  col = mix( col, C( 0.48, 0.483, 0.487 ), qz * 0.5 );                       // smoky quartz
  float bio = step( r2, 0.018 + 0.07 * clus );
  col = mix( col, C( 0.27, 0.262, 0.255 ), bio * ( 0.45 + 0.35 * hsh( g2.id, 8.0 ) ) );   // biotite, variable darkness
  col *= 1.0 - 0.03 * ( 1.0 - smoothstep( 0.0, 0.08, g1.edge ) );
  float blot = fbmM( uv, vec2( 0.4 ), 4, 0.55, 16.0 );
  col *= 1.0 + 0.07 * blot + 0.03 * fbmM( uv, vec2( 0.08 ), 3, 0.5, 17.0 );
  // 剁斧 striations: hand-struck chisel strokes along U, ~4 mm pitch; every stroke has its own depth, the rows
  // wander and change angle slightly from strike row to strike row (12-20 cm), some strokes are skipped
  float nT = max( 1.0, floor( uScale.y / 0.004 + 0.5 ) );
  float rowW = floor( uv.x * uScale.x / 0.16 + 0.6 * vnM( uv, vec2( 0.4, 0.2 ), 5.0 ) );
  float tilt = ( hsh( vec2( rowW, 3.0 ), 7.0 ) - 0.5 ) * 0.05;
  float tv = uv.y * nT + tilt * uv.x * nT * uScale.x / uScale.y + 0.6 * gnM( uv, vec2( 0.09, 0.05 ), 6.0 );
  float tl = abs( fract( tv ) - 0.5 ) * 2.0;                                // 0 groove .. 1 ridge
  float sid = floor( tv );
  float sdep = 0.3 + 0.7 * hsh( vec2( sid, rowW ), 9.0 );
  float stroke = vnM( uv + vec2( hsh( vec2( sid, 1.0 ), 7.0 ), 0.0 ), vec2( 0.035, 0.004 ), 8.0 );
  float groove = ( 1.0 - smoothstep( 0.0, 0.45, tl ) ) * smoothstep( 0.3, 0.62, stroke ) * sdep;
  float peck = smoothstep( 0.64, 0.95, vnM( uv, vec2( 0.0022 ), 9.0 ) );
  float wear = smoothstep( 0.25, 0.8, fbmvM( uv, vec2( 0.5 ), 4, 0.5, 10.0 ) );
  float grime = smoothstep( 0.4, 0.85, fbmvM( uv, vec2( 0.22 ), 4, 0.55, 11.0 ) );
  float lich = smoothstep( 0.74, 0.8, fbmvM( uv, vec2( 0.012 ), 4, 0.55, 12.0 ) ) * smoothstep( 0.55, 0.85, vnM( uv, vec2( 0.4 ), 13.0 ) );
  col *= 1.0 - 0.045 * groove * ( 1.0 - wear );
  col *= 1.0 + 0.04 * peck * ( 1.0 - wear );
  col = mix( col, col * vec3( 0.84, 0.85, 0.82 ), grime * 0.35 );
  col = mix( col, col * 0.94, wear * 0.3 );
  col = mix( col, C( 0.22, 0.23, 0.20 ), lich * 0.45 );
  s.albedo = col;
  s.height = ( 1.0 - 0.85 * wear ) * ( - 0.00034 * groove - 0.0001 * peck ) + 0.00003 * ( 1.0 - bio ) * r1 + 0.00002 * qz + 0.0003 * fbmM( uv, vec2( 0.1 ), 3, 0.5, 14.0 );
  s.rough = 0.8 - 0.28 * wear + 0.04 * groove + 0.04 * lich - 0.04 * bio - 0.12 * qz * ( 0.4 + 0.6 * wear );
}`,
    fin: { aoR: 0.003, aoS: 0.55, cavD: 0.16, cavL: 0.05, hr: [-0.0005, 0.0003] },
    // r3: steps / curbs drain: few puddles (only in worn dips), wet = dark-damp + satin
    // r5: + rain film on exposed tops (satin 0.3 treads, near-mirror film in tooling hollows / dished centres / joints)
    // r6 (a5-art#2): topDark 0.3 -> 0.7 (pale 金山石 under a film: the broad overcast sky sheen at roughness 0.25 is ~45 %
    // of a wet tread's radiance, so the body must lose more: wet tops ~0.2x of dry albedo -> ~40 % darker on screen)
    wet: { porosity: 0.8, wetRough: 0.12, puddles: false, topRough: 0.25, topDark: 0.7, filmRough: 0.07 }, macro: [0.07, 0.08, 1 / 9],
    algae: { strength: 0.65, height: 0.3 },
  },

  // ------------------------------------------------------------------ 青石 bluestone paving (fine limestone)
  // dark blue-grey, subtle laminations, crinoid fossil specks & rings, sparse calcite veins, weathering bloom;
  // honed smooth rather than sandy (no concrete look); darkens strongly when wet
  stone_bluestone: {
    res: [4096, 4096], scale: [1.5, 1.5],
    detail: 'stone', pom: 2.0,
    // r5: SSR traces this surface at its RAIN-TOP roughness (fx ssr's resolve fades it out where the pixel is rougher: dry / risers)
    ud: { avgRoughness: 0.16 },
    glsl: /* glsl */`
void recipe( vec2 uv, inout Surf s ) {
  float mott = fbmM( uv, vec2( 0.3 ), 5, 0.55, 1.0 );
  float fine = fbmM( uv, vec2( 0.006 ), 3, 0.6, 2.0 );
  float dark = smoothstep( 0.0, 0.6, fbmM( uv, vec2( 0.6 ), 4, 0.5, 3.0 ) );
  // laminations: thin wavy bands along U
  vec2 lw = vec2( uv.x, uv.y + 0.012 * gnM( uv, vec2( 0.4, 0.2 ), 17.0 ) + 0.003 * gnM( uv, vec2( 0.08, 0.03 ), 18.0 ) );
  float lamA = fbmvM( lw, vec2( 0.5, 0.01 ), 3, 0.5, 16.0 );
  float lam = smoothstep( 0.45, 0.8, lamA ) - smoothstep( 0.2, 0.0, lamA ) * 0.5;
  // crinoid ossicles: small discs and rings, some broken stems
  VR fv = vorM( uv, vec2( 0.02 ), 0.9, 4.0 );
  float fsel = step( hsh( fv.id, 5.0 ), 0.12 ) * smoothstep( 0.3, 0.6, vnM( uv, vec2( 0.15 ), 20.0 ) );
  float fr = 0.1 + 0.18 * hsh( fv.id, 6.0 );
  float ring = fsel * ( 1.0 - smoothstep( 0.015, 0.045, abs( fv.f1 - fr ) ) ) * step( fv.f1, fr + 0.08 );
  float disc = fsel * step( 0.45, hsh( fv.id, 7.0 ) ) * ( 1.0 - smoothstep( fr * 0.55, fr * 0.7, fv.f1 ) );
  VR shv = vorM( uv, vec2( 0.006 ), 0.9, 21.0 );
  float shell = step( hsh( shv.id, 22.0 ), 0.05 ) * smoothstep( 0.32, 0.12, shv.f1 );   // shell hash specks
  VR vv = vorM( warpM( uv, vec2( 0.25 ), 0.05, 8.0 ), vec2( 0.45 ), 0.9, 9.0 );
  float vmask = smoothstep( 0.6, 0.72, fbmvM( uv, vec2( 0.7 ), 3, 0.5, 10.0 ) );
  float vein = ( 1.0 - smoothstep( 0.0, uTexel.x * 1.1 / 0.45, vv.edge ) ) * vmask * step( 0.5, hsh( vv.id, 11.0 ) );
  VR pv = vorM( uv, vec2( 0.004 ), 0.9, 12.0 );
  float pit = step( hsh( pv.id, 13.0 ), 0.05 ) * smoothstep( 0.4, 0.1, pv.f1 );
  float wear = smoothstep( 0.2, 0.8, fbmvM( uv, vec2( 0.45 ), 3, 0.5, 14.0 ) );
  float grime = smoothstep( 0.4, 0.9, fbmvM( uv, vec2( 0.14 ), 4, 0.55, 15.0 ) );
  vec3 col = C( 0.405, 0.425, 0.447 );                                      // r3: ~0.42 sRGB blue-grey (reads blue-grey, not black, when wet)
  col *= 1.0 + 0.08 * mott + 0.025 * fine;
  col = mix( col, col * vec3( 0.8, 0.82, 0.84 ), dark * 0.4 );
  col *= 1.0 + 0.06 * lam;
  col = mix( col, C( 0.47, 0.48, 0.48 ), ( ring * 0.7 + disc * 0.5 ) * 0.55 );
  col = mix( col, C( 0.44, 0.45, 0.45 ), shell * 0.35 );
  col = mix( col, C( 0.58, 0.585, 0.58 ), vein * 0.45 );
  col = mix( col, col * vec3( 0.88, 0.87, 0.83 ), grime * 0.35 );
  float bloom = smoothstep( 0.5, 0.85, fbmvM( uv, vec2( 0.35 ), 5, 0.6, 18.0 ) ) * ( 0.6 + 0.4 * fbmvM( uv, vec2( 0.02 ), 3, 0.6, 19.0 ) );
  col = mix( col, C( 0.47, 0.485, 0.49 ), bloom * 0.3 );                   // pale weathering bloom
  col = mix( col, col * 0.5, pit );
  s.albedo = col;
  s.height = 0.00025 * mott + 0.00004 * fine - 0.0004 * pit - 0.00004 * vein + 0.00003 * ( ring + disc ) - 0.00006 * lam;
  s.rough = 0.62 - 0.2 * wear + 0.03 * fine + 0.1 * pit + 0.05 * grime + 0.04 * bloom;
}`,
    fin: { aoR: 0.003, aoS: 0.4, cavD: 0.12, cavL: 0.03, hr: [-0.0005, 0.0004] },
    wet: { porosity: 0.7, wetRough: 0.08, puddles: true, puddleAmount: 0.85, topRough: 0.16, topDark: 0.2, filmRough: 0.05 }, macro: [0.06, 0.08, 1 / 9],
    algae: { strength: 0.55, height: 0.25 },
  },

  // ------------------------------------------------------------------ 太湖石 lake rock (TRIPLANAR)
  // pale grey limestone (~0.45 linear), LOW-contrast macro staining (no camouflage blotches at the 2 m repeat),
  // vertical solution flutes and cups, dark water streaks running down from cavities and ledges, pale lichen
  stone_taihu: {
    res: [2048, 2048], scale: [2, 2], tri: true, rockMoss: 0.8,
    detail: { preset: 'stone', scale: 1.2 },
    glsl: /* glsl */`
float tCav( vec2 uv ) { return smoothstep( 0.55, 0.76, fbmvM( uv, vec2( 0.22, 0.28 ), 4, 0.55, 7.0 ) ); }
void recipe( vec2 uv, inout Surf s ) {
  vec2 w = warpM( uv, vec2( 0.3 ), 0.06, 1.0 );
  float flute = ridgedM( w, vec2( 0.04, 0.45 ), 3, 0.5, 2.0 );           // vertical solution grooves
  VR p1 = vorM( warpM( uv, vec2( 0.08 ), 0.012, 3.0 ), vec2( 0.035 ), 0.9, 4.0 );
  float cup1 = step( hsh( p1.id, 5.0 ), 0.09 ) * smoothstep( 0.6, 0.1, p1.f1 + 0.3 * vnM( uv, vec2( 0.01 ), 21.0 ) );
  VR p2 = vorM( uv, vec2( 0.01 ), 0.9, 6.0 );
  float cup2 = step( hsh( p2.id, 8.0 ), 0.04 ) * smoothstep( 0.5, 0.15, p2.f1 ) * smoothstep( 0.4, 0.7, vnM( uv, vec2( 0.15 ), 23.0 ) );
  float cav = tCav( uv );
  // dark water streaks running DOWN (lower v) from cavities and ledges: thin, long, fading
  float above = max( max( tCav( uv + vec2( 0.0, 0.015 ) ) * 0.9, tCav( uv + vec2( 0.0, 0.04 ) ) * 0.7 ), tCav( uv + vec2( 0.0, 0.08 ) ) * 0.45 );
  float streakN = fbmvM( uv, vec2( 0.012, 0.4 ), 4, 0.6, 9.0 );
  float streak = above * smoothstep( 0.42, 0.78, streakN ) * ( 1.0 - cav );
  float tone = fbmM( uv, vec2( 0.5 ), 4, 0.5, 10.0 );
  float blue = smoothstep( 0.1, 0.6, fbmM( uv, vec2( 0.7 ), 3, 0.5, 11.0 ) );
  float lich = smoothstep( 0.68, 0.76, fbmvM( uv, vec2( 0.018 ), 4, 0.55, 12.0 ) ) * smoothstep( 0.5, 0.8, vnM( uv, vec2( 0.35 ), 13.0 ) );
  float lichW = smoothstep( 0.72, 0.78, fbmvM( uv + 0.5, vec2( 0.014 ), 4, 0.55, 14.0 ) ) * smoothstep( 0.45, 0.75, vnM( uv, vec2( 0.5 ), 15.0 ) );
  vec3 col = C( 0.70, 0.70, 0.68 );
  col *= 1.0 + 0.07 * tone;
  col *= 0.95 + 0.1 * fbmvM( uv, vec2( 0.05 ), 4, 0.55, 22.0 );
  col = mix( col, C( 0.66, 0.68, 0.69 ), blue * 0.35 );
  col *= 1.0 + 0.06 * ( flute - 0.5 );
  col = mix( col, C( 0.38, 0.385, 0.37 ), streak * 0.45 );
  col = mix( col, C( 0.32, 0.31, 0.29 ), cav * 0.5 );
  col = mix( col, col * 0.78, cup1 * 0.45 + cup2 * 0.25 );
  col = mix( col, C( 0.55, 0.58, 0.48 ), lich * 0.4 );
  col = mix( col, C( 0.84, 0.84, 0.80 ), lichW * 0.35 * ( 1.0 - cav ) );
  s.albedo = col;
  s.height = 0.004 * flute - 0.005 * cup1 - 0.0012 * cup2 - 0.012 * cav + 0.0012 * fbmM( uv, vec2( 0.03 ), 3, 0.55, 16.0 ) + 0.0002 * lich;
  s.rough = 0.84 + 0.04 * lich - 0.05 * streak;
  s.ao = 1.0 - 0.35 * cav;
}`,
    fin: { aoR: 0.012, aoS: 0.7, cavD: 0.2, cavL: 0.06, hr: [-0.016, 0.004] },
    wet: { porosity: 0.5, wetRough: 0.14, puddles: true, puddleAmount: 0.35 }, macro: [0.06, 0.05, 1 / 8],
  },

  // ------------------------------------------------------------------ 黄石 yellowstone (TRIPLANAR; V = world up on the sides)
  // massive sandstone: irregular beds 8-30 cm with differential weathering (some stand proud, partings recessed
  // and dark), sparse vertical joints, broad ochre / grey-brown weathering rind, iron run-off; top faces (Y
  // projection) are sampled blurred (topBias) so bedding planes read as mottled surfaces, never as wood grain
  stone_yellow: {
    res: [1024, 1024], scale: [2, 2], tri: true, rockMoss: 0.55, topBias: 3.5,
    detail: 'stone',
    glsl: /* glsl */`
void recipe( vec2 uv, inout Surf s ) {
  float nG = max( 1.0, floor( uScale.y / 0.5 + 0.5 ) );                       // joint groups
  float nS = nG * 3.0;                                                        // beds (~17 cm mean)
  float wv = 0.9 * fbmM( uv, vec2( 1.0, 0.5 ), 3, 0.5, 1.0 ) + 0.25 * gnM( uv, vec2( 0.2, 0.08 ), 2.0 );
  float sv0 = uv.y * nS + wv;
  float sid0 = mod( floor( sv0 ), nS );
  // irregular bed thickness: warp the fractional position by a per-bed curve
  float sf0 = fract( sv0 );
  float bias = 0.25 + 0.5 * hsh( vec2( sid0, 3.0 ), 33.0 );
  float sf = sf0 < bias ? sf0 / bias * 0.5 : 0.5 + ( sf0 - bias ) / ( 1.0 - bias ) * 0.5;
  float sid = sid0;
  float layer = hsh( vec2( sid, 0.0 ), 2.0 );
  float partOn = step( 0.45, hsh( vec2( sid, 5.0 ), 26.0 ) ) * smoothstep( 0.25, 0.6, vnM( uv, vec2( 0.4, 0.8 ), 27.0 ) );
  float part = ( 1.0 - smoothstep( 0.0, 0.12, sf0 ) ) * partOn;
  float lam = smoothstep( 0.5, 0.9, fbmvM( vec2( uv.x, sv0 / nS ), vec2( 0.6, 0.01 ), 3, 0.5, 31.0 ) );
  // sparse vertical joints through a group of beds
  float grp = mod( floor( sv0 / 3.0 ), nG );
  float nJ = max( 1.0, floor( uScale.x / 0.7 + 0.5 ) );
  float jx = uv.x * nJ + hsh( vec2( grp, 7.0 ), 28.0 ) + 0.1 * gnM( uv, vec2( 0.08, 0.3 ), 29.0 );
  float jfr = fract( jx );
  float jd = min( jfr, 1.0 - jfr ) * uScale.x / nJ;
  float jcell = mod( floor( jx + 0.5 ), nJ );
  float joint = ( 1.0 - smoothstep( 0.003, 0.016, jd ) ) * step( 0.6, hsh( vec2( jcell, grp ), 30.0 ) );
  float sand = vnM( uv, vec2( 0.003 ), 6.0 );
  float tone = fbmM( uv, vec2( 0.45 ), 4, 0.5, 7.0 );
  float rind = smoothstep( 0.4, 0.75, fbmvM( uv, vec2( 0.35 ), 4, 0.55, 34.0 ) );    // grey weathering rind
  float rust = smoothstep( 0.45, 0.85, fbmvM( uv, vec2( 0.05, 0.4 ), 4, 0.55, 8.0 ) );   // iron run-off (vertical)
  float lich = smoothstep( 0.7, 0.77, fbmvM( uv, vec2( 0.018 ), 4, 0.55, 9.0 ) ) * smoothstep( 0.45, 0.75, vnM( uv, vec2( 0.35 ), 10.0 ) );
  vec3 col = mix( C( 0.56, 0.45, 0.30 ), C( 0.62, 0.52, 0.37 ), layer );
  col = mix( col, C( 0.54, 0.515, 0.47 ), rind * 0.45 );
  col = mix( col, C( 0.47, 0.32, 0.19 ), rust * 0.3 );
  col *= 0.92 + 0.12 * fbmvM( uv, vec2( 0.07 ), 4, 0.55, 24.0 );
  col *= 1.0 + 0.07 * tone + 0.04 * ( sand - 0.5 );
  col *= 1.0 - 0.05 * lam;
  col = mix( col, col * 0.6, part * 0.55 );
  col = mix( col, C( 0.17, 0.14, 0.10 ), joint * 0.45 );
  col = mix( col, C( 0.11, 0.10, 0.08 ), lich * 0.7 );
  s.albedo = sat( col, 0.95 );
  float proud = ( layer - 0.5 ) * 0.008;                                      // differential weathering of the beds
  s.height = proud - 0.005 * part - 0.0005 * lam - 0.01 * joint + 0.0003 * sand + 0.0015 * tone + 0.0003 * lich + 0.0018 * fbmM( uv, vec2( 0.06 ), 4, 0.55, 28.0 );
  s.rough = 0.87 - 0.04 * rust;
  s.ao = 1.0 - 0.4 * joint - 0.3 * part;
}`,
    fin: { aoR: 0.012, aoS: 0.7, cavD: 0.25, cavL: 0.08, hr: [-0.015, 0.008] },
    wet: { porosity: 0.6, wetRough: 0.18, puddles: true, puddleAmount: 0.3 }, macro: [0.07, 0.05, 1 / 8],
  },

  // ------------------------------------------------------------------ 花街铺地 pebble mosaic: 古钱 / 海棠 pattern
  pebble_mosaic: {
    res: [2048, 2048], scale: [1.2, 1.2],
    detail: 'stone', pom: 1.3,
    ud: { avgRoughness: 0.2 },
    glsl: /* glsl */`
// region of pattern coordinate P (cells of size S): 2 = petal lens (inside two circles), 1 = star, 3 = coin hole
float pmRegion( vec2 P, out float dLine, out float segT ) {
  vec2 gp = floor( P ); vec2 f = P - gp;
  const float R = 0.70710678;
  float ins = 0.0; dLine = 1e3; segT = 0.0;
  for ( int k = 0; k < 4 * uK; k ++ ) {
    vec2 c = vec2( float( k & 1 ), float( k >> 1 ) );
    vec2 d = f - c; float r = length( d );
    ins += step( r, R );
    float dl = abs( r - R );
    if ( dl < dLine ) { dLine = dl; segT = atan( d.y, d.x ) * R; }
  }
  // square coin hole at grid points
  vec2 nc = f - floor( f + 0.5 );
  float sq = max( abs( nc.x ), abs( nc.y ) );
  float dSq = abs( sq - 0.085 );
  if ( dSq < dLine ) { dLine = dSq; segT = ( abs( nc.x ) > abs( nc.y ) ? nc.y : nc.x ) + 0.3 * sign( abs( nc.x ) - abs( nc.y ) ); }
  if ( sq < 0.085 ) return 3.0;
  return ins >= 2.0 ? 2.0 : 1.0;
}
void recipe( vec2 uv, inout Surf s ) {
  float nP = max( 1.0, floor( uScale.x / 0.3 + 0.5 ) );
  float S = uScale.x / nP;
  vec2 P = uv * nP;
  float dLine, segT;
  float reg = pmRegion( P, dLine, segT );
  float dLm = dLine * S;
  // tile-shard outlines: segmented, set on edge
  float segL = 0.045 / S;
  float sgi = floor( segT / segL );
  float sgf = fract( segT / segL );
  float gap = 1.0 - smoothstep( 0.0, 0.05, min( sgf, 1.0 - sgf ) );
  float shardW = 0.0034 + 0.0008 * vnM( uv, vec2( 0.02 ), 1.0 );
  float shard = ( 1.0 - smoothstep( shardW - 0.0006, shardW + 0.0003, dLm ) ) * ( 1.0 - gap * 0.85 );
  float sh = hsh( vec2( sgi, floor( P.x ) * 13.0 + floor( P.y ) ), 2.0 );
  // pebbles
  VR pb = vorM( uv, vec2( 0.016 ), 0.85, 3.0 );
  vec3 ph = hsh3( pb.id, 4.0 );
  vec2 pc = ( uv + pb.rel * pb.cellM / uScale );
  float dl2, sg2;
  float preg = pmRegion( pc * nP, dl2, sg2 );
  float pr = smoothstep( 0.0, 0.28, pb.edge ) * smoothstep( 0.0, 0.006, dLm - shardW );
  float dome = sqrt( pr );
  float missing = step( ph.z, 0.025 );
  vec3 dark = mix( C( 0.13, 0.13, 0.135 ), C( 0.22, 0.21, 0.20 ), ph.x );
  vec3 light = mix( C( 0.50, 0.50, 0.48 ), C( 0.68, 0.67, 0.64 ), ph.x );
  light = mix( light, C( 0.62, 0.55, 0.47 ), step( 0.85, ph.y ) );
  vec3 pcol = preg > 1.5 ? dark : light;
  pcol *= 0.9 + 0.2 * vnM( uv, vec2( 0.004 ), 5.0 );
  float mossN = fbmvM( uv, vec2( 0.05 ), 4, 0.55, 6.0 );
  vec3 mortar = mix( C( 0.25, 0.23, 0.20 ), C( 0.14, 0.2, 0.07 ), smoothstep( 0.45, 0.7, mossN ) );
  float isPeb = step( 0.02, pr ) * ( 1.0 - missing );
  vec3 col = mix( mortar, pcol, smoothstep( 0.02, 0.15, pr ) * ( 1.0 - missing ) );
  vec3 shc = C( 0.30, 0.31, 0.32 ) * ( 0.85 + 0.3 * sh );
  col = mix( col, shc, shard );
  float wear = smoothstep( 0.3, 0.8, fbmvM( uv, vec2( 0.3 ), 3, 0.5, 7.0 ) );
  s.albedo = col;
  s.height = isPeb * dome * ( 0.0022 + 0.0012 * ph.y ) - 0.0015 * ( 1.0 - isPeb ) + shard * 0.0012 + 0.0002 * mossN;
  s.rough = mix( mix( 0.95, 0.5 - 0.15 * wear, isPeb * dome ), 0.72, shard );
  s.ao = 1.0 - 0.3 * ( 1.0 - isPeb ) * ( 1.0 - shard );
}`,
    fin: { aoR: 0.005, aoS: 0.8, cavD: 0.3, cavL: 0.08, hr: [-0.0015, 0.0034] },
    wet: { porosity: 0.5, wetRough: 0.12, puddles: true, puddleAmount: 0.85 }, macro: [0.06, 0.06, 1 / 9],
  },

  // ------------------------------------------------------------------ gravel
  gravel: {
    res: [1024, 1024], scale: [1, 1],
    detail: 'stone',
    glsl: /* glsl */`
void recipe( vec2 uv, inout Surf s ) {
  VR a = vorM( uv, vec2( 0.011 ), 0.9, 1.0 );
  VR b = vorM( uv + 0.5, vec2( 0.006 ), 0.9, 2.0 );
  vec3 ha = hsh3( a.id, 3.0 ), hb = hsh3( b.id, 4.0 );
  float ta = smoothstep( 0.0, 0.22, a.edge ), tb = smoothstep( 0.0, 0.25, b.edge );
  float planeA = dot( - a.rel * a.cellM, ha.xy - 0.5 ) * 0.25;
  float hA = ( 0.004 + 0.003 * ha.z ) * sqrt( ta ) + planeA * ta;
  float hB = ( 0.0025 + 0.002 * hb.z ) * sqrt( tb ) * step( 0.35, hb.x );
  float hgt = max( hA * step( 0.12, ha.x ), hB );
  bool useB = hB > hA * step( 0.12, ha.x );
  vec3 hh = useB ? hb : ha;
  vec3 pal = C( 0.52, 0.51, 0.49 );
  pal = mix( pal, C( 0.48, 0.42, 0.36 ), step( 0.55, hh.y ) );
  pal = mix( pal, C( 0.70, 0.69, 0.66 ), step( 0.85, hh.y ) );
  pal = mix( pal, C( 0.28, 0.28, 0.29 ), step( hh.y, 0.15 ) );
  pal *= 0.85 + 0.3 * hh.z;
  float fines = fbmM( uv, vec2( 0.004 ), 3, 0.6, 5.0 );
  vec3 sandC = C( 0.36, 0.33, 0.29 ) * ( 0.9 + 0.2 * fines );
  float st = smoothstep( 0.0004, 0.0015, hgt );
  s.albedo = mix( sandC, pal * ( 0.9 + 0.15 * vnM( uv, vec2( 0.002 ), 6.0 ) ), st );
  s.height = hgt + 0.0003 * fines;
  s.rough = mix( 0.95, 0.72, st );
  s.ao = 1.0 - 0.35 * ( 1.0 - st );
}`,
    fin: { aoR: 0.006, aoS: 0.9, cavD: 0.3, cavL: 0.08, hr: [0.0, 0.008] },
    wet: { porosity: 0.55, wetRough: 0.2, puddles: true, puddleAmount: 0.4 }, macro: [0.08, 0.05, 1 / 7],
  },

  // ------------------------------------------------------------------ garden soil with leaf litter
  soil: {
    res: [2048, 2048], scale: [3, 3],
    detail: { preset: 'stone', scale: 0.8 },
    glsl: /* glsl */`
float leafShape( vec2 q, float L, float W ) {
  float x = q.x / L;
  if ( abs( x ) > 1.0 ) return - 1.0;
  float hw = W * pow( max( 1.0 - x * x, 0.0 ), 0.75 ) * ( 1.0 - 0.25 * x );
  return hw - abs( q.y );
}
void recipe( vec2 uv, inout Surf s ) {
  float clump = fbmM( uv, vec2( 0.05 ), 5, 0.55, 1.0 );
  VR cr = vorM( uv, vec2( 0.006 ), 0.9, 2.0 );
  float crumb = smoothstep( 0.0, 0.3, cr.edge ) * step( 0.4, hsh( cr.id, 3.0 ) );
  float damp = smoothstep( 0.2, 0.8, fbmvM( uv, vec2( 0.4 ), 3, 0.5, 4.0 ) );
  float clod = smoothstep( 0.0, 0.5, vorM( warpM( uv, vec2( 0.05 ), 0.008, 41.0 ), vec2( 0.025 ), 0.9, 42.0 ).edge );
  vec3 col = mix( C( 0.26, 0.20, 0.15 ), C( 0.16, 0.12, 0.09 ), damp );
  col *= ( 1.0 + 0.15 * clump + 0.12 * crumb ) * ( 0.8 + 0.25 * clod );
  float hgt = 0.003 * clump + 0.0009 * crumb + 0.0014 * clod;
  float rough = 0.93;
  // small stones
  VR st = vorM( uv, vec2( 0.03 ), 0.9, 5.0 );
  float stone = step( hsh( st.id, 6.0 ), 0.07 ) * smoothstep( 0.42, 0.22, st.f1 + 0.1 * vnM( uv, vec2( 0.004 ), 8.0 ) );
  col = mix( col, C( 0.33, 0.31, 0.28 ) * ( 0.6 + 0.5 * hsh( st.id, 7.0 ) ), stone );
  hgt += 0.003 * stone;
  // leaf litter: three layers, each leaf may overlap neighbouring cells
  float top = - 1.0;
  for ( int layer = 0; layer < 3 * uK; layer ++ ) {
    float sd = 10.0 + float( layer ) * 7.0;
    vec2 per = cellsOf( vec2( 0.075 ) );
    vec2 x = uv * per + float( layer ) * 0.37; vec2 n = floor( x ), f = fract( x );
    vec2 cm = uScale / per;
    for ( int j = - uK; j <= uK; j ++ ) for ( int i = - uK; i <= uK; i ++ ) {
      vec2 g = vec2( float( i ), float( j ) ); vec2 id = mod( n + g, per );
      vec3 h = hsh3( id, sd );
      if ( h.z > 0.15 ) continue;
      vec2 c = ( g + 0.2 + 0.6 * h.xy - f ) * cm;
      float ang = hsh( id, sd + 1.0 ) * TAU;
      vec2 q = rot( ang ) * ( - c );
      float L = 0.02 + 0.03 * hsh( id, sd + 2.0 ), W = L * ( 0.28 + 0.25 * hsh( id, sd + 3.0 ) );
      float d = leafShape( q, L, W );
      if ( d > 0.0 ) {
        float lay = float( layer ) + h.z;
        if ( lay > top ) {
          top = lay;
          float kind = hsh( id, sd + 4.0 );
          vec3 lc = kind < 0.25 ? C( 0.44, 0.35, 0.18 ) : kind < 0.6 ? C( 0.30, 0.21, 0.12 ) : kind < 0.9 ? C( 0.17, 0.12, 0.08 ) : C( 0.36, 0.20, 0.11 );
          float rib = 1.0 - smoothstep( 0.0002, 0.0007, abs( q.y ) );
          float veins = smoothstep( 0.75, 0.95, abs( sin( ( q.x - abs( q.y ) * 1.4 ) / L * 14.0 ) ) ) * 0.3;
          float decay = smoothstep( 0.55, 0.9, vnM( uv, vec2( 0.008 ), sd + 5.0 ) );
          lc *= ( 0.85 + 0.3 * hsh( id, sd + 6.0 ) ) * ( 1.0 - 0.25 * rib - veins * 0.3 );
          lc = mix( lc, C( 0.12, 0.085, 0.06 ), decay * 0.7 + 0.15 );
          col = lc;
          float curl = smoothstep( 0.0, W, W - d ) * 0.0007;
          hgt = 0.0035 + 0.0008 * float( layer ) + curl - 0.0002 * rib;
          rough = 0.62 + 0.2 * decay;
        }
      }
    }
  }
  // twigs
  {
    VR tv = vorM( uv, vec2( 0.11 ), 0.9, 30.0 );
    float sel = step( hsh( tv.id, 31.0 ), 0.16 );
    vec2 dir = normalize( hsh2( tv.id, 32.0 ) - 0.5 + 1e-3 );
    vec2 p = tv.rel * tv.cellM;
    float along = dot( p, dir ), across = abs( dot( p, vec2( - dir.y, dir.x ) ) );
    float len = 0.03 + 0.05 * hsh( tv.id, 33.0 ), wd = 0.0012 + 0.0012 * hsh( tv.id, 34.0 );
    float tw = sel * step( abs( along ), len ) * ( 1.0 - smoothstep( wd * 0.6, wd, across ) );
    col = mix( col, C( 0.30, 0.25, 0.20 ) * ( 0.8 + 0.4 * hsh( tv.id, 35.0 ) ), tw );
    hgt = mix( hgt, 0.0045, tw );
    rough = mix( rough, 0.8, tw );
  }
  float moss = smoothstep( 0.66, 0.8, fbmvM( uv, vec2( 0.04 ), 4, 0.55, 40.0 ) ) * step( top, - 0.5 );
  col = mix( col, C( 0.18, 0.26, 0.08 ), moss * 0.8 );
  s.albedo = col;
  s.height = hgt + moss * 0.0008;
  s.rough = rough;
}`,
    fin: { aoR: 0.008, aoS: 0.8, cavD: 0.25, cavL: 0.06, hr: [0.0, 0.006] },
    wet: { porosity: 0.85, wetRough: 0.5, puddles: true, puddleAmount: 0.45 }, macro: [0.1, 0.06, 1 / 9],
  },

  // ------------------------------------------------------------------ cushion moss
  moss: {
    res: [1024, 1024], scale: [1, 1], physical: true,
    detail: { preset: 'fabric', scale: 2.0 },
    glsl: /* glsl */`
void recipe( vec2 uv, inout Surf s ) {
  vec2 w = warpM( uv, vec2( 0.1 ), 0.02, 1.0 );
  float clump = fbmvM( w, vec2( 0.06 ), 4, 0.5, 2.0 );
  float dome = smoothstep( 0.2, 0.85, clump );
  float shoots = vnM( uv, vec2( 0.0018 ), 4.0 );
  float shoots2 = vnM( uv + 0.31, vec2( 0.0032 ), 5.0 );
  float tufts = fbmvM( uv, vec2( 0.012 ), 3, 0.6, 6.0 );
  float dead = smoothstep( 0.62, 0.82, fbmvM( uv, vec2( 0.15 ), 4, 0.55, 7.0 ) );
  VR sp = vorM( uv, vec2( 0.004 ), 0.9, 8.0 );
  float spore = step( hsh( sp.id, 9.0 ), 0.03 ) * smoothstep( 0.25, 0.1, sp.f1 );
  vec3 deep = C( 0.10, 0.17, 0.045 ), yel = C( 0.34, 0.42, 0.12 ), brown = C( 0.32, 0.26, 0.15 );
  vec3 col = mix( deep, yel, s01( 0.15 + 0.55 * dome * tufts + 0.4 * ( shoots - 0.5 ) + 0.2 * shoots2 ) );
  col = mix( col, brown, dead * 0.6 );
  col *= 0.6 + 0.5 * dome;
  col = mix( col, C( 0.45, 0.24, 0.12 ), spore * 0.7 );
  s.albedo = col;
  s.height = 0.006 * dome + 0.0015 * tufts + 0.001 * shoots + 0.0006 * shoots2 + 0.0004 * spore;
  s.rough = 0.88;
}`,
    fin: { aoR: 0.005, aoS: 0.9, cavD: 0.35, cavL: 0.1, hr: [0.0, 0.009] },
    mat: { physical: true, props: { sheen: 0.6, sheenRoughness: 0.5, sheenColor: 0x58702a } },
    wet: { porosity: 0.6, wetRough: 0.5 }, macro: [0.12, 0.05, 1 / 5],
  },

  // ------------------------------------------------------------------ pond-edge silt / mud
  mud: {
    res: [1024, 1024], scale: [2, 2],
    detail: { preset: 'stone', scale: 0.6 },
    glsl: /* glsl */`
void recipe( vec2 uv, inout Surf s ) {
  vec2 w = warpM( uv, vec2( 0.3 ), 0.06, 1.0 );
  float rip = sin( ( w.x * uScale.x ) * TAU / 0.05 + 2.0 * fbmM( uv, vec2( 0.2 ), 3, 0.5, 2.0 ) ) * smoothstep( 0.3, 0.7, vnM( uv, vec2( 0.5 ), 3.0 ) );
  float lump = fbmM( uv, vec2( 0.04 ), 5, 0.55, 4.0 );
  float dry = smoothstep( 0.55, 0.75, fbmvM( uv, vec2( 0.4 ), 4, 0.5, 5.0 ) );
  VR cr = vorM( warpM( uv, vec2( 0.05 ), 0.008, 6.0 ), vec2( 0.06 ), 0.9, 7.0 );
  float crack = ( 1.0 - smoothstep( 0.0, 0.04, cr.edge ) ) * dry * step( 0.3, hsh( cr.id, 12.0 ) );
  float org = smoothstep( 0.45, 0.8, fbmvM( uv, vec2( 0.1 ), 4, 0.55, 8.0 ) );
  float alg = smoothstep( 0.55, 0.8, fbmvM( uv, vec2( 0.25 ), 3, 0.5, 9.0 ) ) * ( 1.0 - dry );
  VR db = vorM( uv, vec2( 0.02 ), 0.9, 10.0 );
  float deb = step( hsh( db.id, 11.0 ), 0.07 ) * smoothstep( 0.35, 0.15, db.f1 );
  vec3 col = mix( C( 0.27, 0.24, 0.16 ), C( 0.38, 0.34, 0.25 ), dry );
  col *= 1.0 + 0.1 * lump;
  col = mix( col, C( 0.13, 0.11, 0.08 ), org * 0.5 );
  col = mix( col, C( 0.17, 0.22, 0.10 ), alg * 0.5 );
  col = mix( col, C( 0.12, 0.1, 0.08 ), crack * 0.8 );
  col = mix( col, C( 0.42, 0.40, 0.36 ), deb );
  s.albedo = col;
  s.height = 0.0006 * rip + 0.0025 * lump - 0.0015 * crack + 0.0012 * deb;
  s.rough = mix( 0.42, 0.8, dry ) + 0.1 * org;
}`,
    fin: { aoR: 0.006, aoS: 0.6, cavD: 0.2, cavL: 0.05, hr: [-0.003, 0.004] },
    wet: { porosity: 0.6, wetRough: 0.2, puddles: true, puddleAmount: 0.7 }, macro: [0.1, 0.08, 1 / 7],
  },

  // ------------------------------------------------------------------ EXTRA: 席纹 on-edge brick paving
  paving_brick: {
    res: [2048, 2048], scale: [1.44, 1.44],
    detail: 'brick', pom: 1.2,
    ud: { avgRoughness: 0.24 },
    glsl: BOXSD + /* glsl */`
void recipe( vec2 uv, inout Surf s ) {
  float nQ = max( 1.0, floor( uScale.x / 0.24 + 0.5 ) );
  vec2 g = uv * nQ; vec2 qi = mod( floor( g ), nQ ); vec2 qf = fract( g );
  float horiz = mod( qi.x + qi.y, 2.0 );
  vec2 lf = horiz > 0.5 ? qf : qf.yx;
  float bi = floor( lf.y * 4.0 ); float by = fract( lf.y * 4.0 );
  vec2 id = vec2( qi.x * 4.0 + bi, qi.y * 2.0 + horiz );
  float cellM = uScale.x / nQ;
  vec2 q = vec2( ( lf.x - 0.5 ) * cellM, ( by - 0.5 ) * cellM / 4.0 );
  vec3 h = hsh3( id, 1.0 );
  vec2 hb = vec2( cellM * 0.5 - 0.004, cellM / 8.0 - 0.004 );
  float edgeN = fbmvM( uv, vec2( 0.006 ), 3, 0.55, 2.0 );
  float sd = sdBox2( q, hb - 0.002 ) - 0.002 + 0.0015 * edgeN;
  float brick = step( sd, 0.0 );
  float body = smoothstep( 0.0, 0.003 + 0.002 * edgeN, - sd );
  float skin = fbmM( uv, vec2( 0.015 ), 4, 0.55, 3.0 );
  float wear = smoothstep( 0.2, 0.8, fbmvM( uv, vec2( 0.35 ), 3, 0.5, 4.0 ) );
  vec3 bc = C( 0.39, 0.40, 0.41 ) * ( 0.8 + 0.35 * h.x );
  bc = mix( bc, C( 0.42, 0.40, 0.38 ) * ( 0.8 + 0.35 * h.x ), step( 0.65, h.y ) * 0.6 );
  bc *= 1.0 + 0.08 * skin;
  bc = mix( bc, bc * 1.12, wear * 0.4 );
  float mossN = fbmvM( uv, vec2( 0.08 ), 4, 0.55, 5.0 );
  vec3 jc = mix( C( 0.22, 0.21, 0.19 ), C( 0.13, 0.20, 0.06 ), smoothstep( 0.4, 0.7, mossN ) );
  s.albedo = mix( jc, bc, brick * smoothstep( 0.0, 0.25, body ) );
  float tilt = dot( q, h.yz - 0.5 ) * 0.02;
  s.height = brick * ( body * 0.003 + 0.0004 * skin + tilt * body ) - ( 1.0 - brick ) * 0.002;
  s.rough = mix( 0.95, 0.78 - 0.18 * wear + 0.05 * skin, brick );
  s.ao = 1.0 - 0.3 * ( 1.0 - brick );
}`,
    fin: { aoR: 0.006, aoS: 0.8, cavD: 0.25, cavL: 0.08, hr: [-0.002, 0.004] },
    wet: { porosity: 0.65, wetRough: 0.18, puddles: true, puddleAmount: 0.8 }, macro: [0.08, 0.07, 1 / 9],
  },

  // ------------------------------------------------------------------ EXTRA: 冰裂纹 ice-crack slab paving
  paving_icecrack: {
    res: [2048, 2048], scale: [2.4, 2.4],
    detail: 'stone', pom: 1.0,
    ud: { avgRoughness: 0.19 },
    glsl: /* glsl */`
void recipe( vec2 uv, inout Surf s ) {
  VR v = vorM( uv, vec2( 0.42 ), 0.9, 1.0 );
  vec3 h = hsh3( v.id, 2.0 );
  float jw = 0.004 + 0.004 * vnM( uv, vec2( 0.05 ), 3.0 );
  // r3b: chipped, softened arrises (small spalls eat into the slab edge), not ruler-cut polygons
  jw += 0.0045 * smoothstep( 0.65, 0.92, vnM( uv, vec2( 0.014 ), 12.0 ) ) + 0.0008 * vnM( uv, vec2( 0.005 ), 13.0 );
  float eM = v.edge * v.cellM.x;
  float slab = smoothstep( jw * 0.5, jw * 0.5 + 0.002, eM );
  float arr = smoothstep( jw * 0.5, jw * 0.5 + 0.006, eM );
  // stone: granite-ish grey with per-slab tone (some bluish slabs)
  VR gr = vorM( uv, vec2( 0.004 ), 0.9, 4.0 );
  float rg = hsh( gr.id, 5.0 );
  vec3 sc = mix( C( 0.50, 0.50, 0.49 ), C( 0.40, 0.43, 0.45 ), step( 0.6, h.x ) );
  sc *= 0.85 + 0.3 * h.y;
  // r3b: fine, low-contrast grain (the old 7 % near-black + 25 % light specks read as terrazzo at 1 m); rare dark
  // inclusions clustered on the granite-ish slabs only
  sc *= 1.0 + 0.07 * ( rg - 0.5 );
  float grainCl = smoothstep( 0.5, 0.85, fbmvM( uv, vec2( 0.05 ), 3, 0.55, 11.0 ) ) * step( h.x, 0.6 ) * step( 0.45, h.z );
  sc = mix( sc, sc * 0.62, step( 0.975, rg + 0.02 * grainCl ) * smoothstep( 0.45, 0.15, gr.f1 ) * ( 0.25 + 0.5 * grainCl ) );
  float mott = fbmM( uv, vec2( 0.15 ), 4, 0.55, 6.0 );
  float wear = smoothstep( 0.2, 0.8, fbmvM( uv, vec2( 0.5 ), 3, 0.5, 7.0 ) );
  sc *= 1.0 + 0.14 * mott + 0.06 * fbmM( uv, vec2( 0.01 ), 3, 0.6, 9.0 );
  sc = mix( sc, sc * 0.82, smoothstep( 0.4, 0.9, fbmvM( uv, vec2( 0.1 ), 4, 0.55, 10.0 ) ) * 0.5 );
  float mossN = fbmvM( uv, vec2( 0.06 ), 4, 0.55, 8.0 );
  vec3 jc = mix( C( 0.20, 0.19, 0.17 ), C( 0.13, 0.21, 0.06 ), smoothstep( 0.35, 0.65, mossN ) );
  vec3 col = mix( jc, sc, slab );
  col *= mix( 0.85, 1.0, arr );
  float tilt = dot( v.rel * v.cellM, h.yz - 0.5 ) * 0.008;
  s.albedo = col;
  s.height = slab * ( 0.004 * arr + tilt + 0.0003 * mott ) - ( 1.0 - slab ) * 0.002 + 0.0005 * mossN * ( 1.0 - slab );
  s.rough = mix( 0.95, 0.68 - 0.2 * wear + 0.04 * mott, slab );
  s.ao = 1.0 - 0.3 * ( 1.0 - slab );
}`,
    fin: { aoR: 0.006, aoS: 0.7, cavD: 0.25, cavL: 0.06, hr: [-0.002, 0.006] },
    wet: { porosity: 0.45, wetRough: 0.13, puddles: true, puddleAmount: 0.85 }, macro: [0.07, 0.07, 1 / 9],
  },
};
