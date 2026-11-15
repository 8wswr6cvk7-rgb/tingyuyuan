// Interior goods: paper, silk, ceramics, metals, lacquer, stone and wax.
// `auxAlpha` entries store a translucency mask in ORM.a (drives emissive modulation when lit from behind).

const WEAVE = /* glsl */`
// plain weave: returns height (0..1) and thread id along the dominant direction
float weave( vec2 uv, float pitchM, float s, out float gapM ) {
  vec2 n = cellsOf( vec2( pitchM ) );
  vec2 x = uv * n;
  vec2 c = floor( x ); vec2 f = fract( x );
  float slubU = 0.2 * vn( vec2( x.x * 0.05, c.y ), vec2( n.x * 0.05, n.y ), s );
  float slubV = 0.2 * vn( vec2( c.x, x.y * 0.05 ), vec2( n.x, n.y * 0.05 ), s + 1.0 );
  float wu = 0.5 + 0.5 * cos( ( f.y - 0.5 ) * PI * ( 1.15 - slubU ) );   // weft thread (runs along U)
  float wv = 0.5 + 0.5 * cos( ( f.x - 0.5 ) * PI * ( 1.15 - slubV ) );   // warp thread (runs along V)
  float over = mod( c.x + c.y, 2.0 );
  float hu = wu * ( 0.6 + 0.4 * ( over > 0.5 ? cos( ( f.x - 0.5 ) * PI ) : 1.0 - cos( ( f.x - 0.5 ) * PI ) ) );
  float hv = wv * ( 0.6 + 0.4 * ( over > 0.5 ? 1.0 - cos( ( f.y - 0.5 ) * PI ) : cos( ( f.y - 0.5 ) * PI ) ) );
  gapM = ( 1.0 - max( wu, wv ) );
  return max( hu, hv );
}
`;

export const GOODS = {
  // ------------------------------------------------------------------ window paper 窗纸 (皮纸 mulberry paper)
  // daytime albedo ~0.6 linear warm grey (not cream), visible long bast fibres and fibre clumps, soft sheen,
  // cloudy formation; ORM.a = translucency (thin cloud = more light) modulates the emissive glow at night
  paper_window: {
    res: [1024, 1024], scale: [0.5, 0.5], auxAlpha: true,
    detail: 'fabric', sss: { mode: 'sheet', color: 0xffe2b8, strength: 0.85, thin: 1.0, forward: 0.4, power: 4, hint: 0.5 },
    glsl: /* glsl */`
void recipe( vec2 uv, inout Surf s ) {
  float cloud = fbmvM( uv, vec2( 0.03 ), 5, 0.62, 1.0 );
  float cloud2 = fbmvM( uv, vec2( 0.008 ), 3, 0.6, 21.0 );
  float fib = 0.0, fibD = 0.0;
  for ( int l = 0; l < 4 * uK; l ++ ) {
    VR v = vorM( uv + float( l ) * 0.31, vec2( l < 2 ? 0.016 : 0.009 ), 0.95, 2.0 + float( l ) * 5.0 );
    vec2 dir = normalize( hsh2( v.id, 3.0 + float( l ) ) - 0.5 + 1e-3 );
    vec2 p = v.rel * v.cellM;
    float bend = dot( p, dir ); float across = dot( p, vec2( - dir.y, dir.x ) ) + bend * bend * 14.0 * ( hsh( v.id, 9.0 ) - 0.5 );
    float len = ( l < 2 ? 0.012 : 0.005 ) + 0.012 * hsh( v.id, 4.0 );
    float wdt = l < 2 ? 0.00012 : 0.00007;
    float fl = ( 1.0 - smoothstep( wdt, wdt * 3.0, abs( across ) ) ) * ( 1.0 - smoothstep( len * 0.6, len, abs( bend ) ) ) * step( 0.3, hsh( v.id, 5.0 ) );
    if ( hsh( v.id, 6.0 ) > 0.8 ) fibD = max( fibD, fl ); else fib = max( fib, fl );
  }
  float clump = smoothstep( 0.72, 0.9, fbmvM( uv, vec2( 0.006 ), 3, 0.6, 22.0 ) ) * smoothstep( 0.5, 0.8, vnM( uv, vec2( 0.04 ), 23.0 ) );
  float age = smoothstep( 0.35, 0.9, fbmvM( uv, vec2( 0.25 ), 3, 0.5, 20.0 ) );
  VR bk = vorM( uv, vec2( 0.012 ), 0.9, 24.0 );
  // r3b: bark specks come in clusters (one dirty batch of bast), not an even sprinkle (hall_joinery report)
  float bkCl = smoothstep( 0.5, 0.85, fbmvM( uv, vec2( 0.09 ), 3, 0.55, 28.0 ) );
  // flecks are irregular slivers of bark (elongated, ragged), 0.6-2 mm long, not round dots
  vec2 bq = rot( hsh( bk.id, 29.0 ) * 6.2832 ) * ( bk.rel * bk.cellM );
  float bsz = 0.0006 + 0.0013 * hsh( bk.id, 26.0 );
  float bd = length( bq * vec2( 1.0, 2.5 + 3.0 * hsh( bk.id, 30.0 ) ) ) * ( 0.8 + 0.4 * vnM( uv, vec2( 0.0006 ), 31.0 ) );
  float bark = step( hsh( bk.id, 25.0 ), 0.004 + 0.09 * bkCl ) * smoothstep( bsz, bsz * 0.55, bd );
  float form = fbmvM( uv, vec2( 0.05 ), 4, 0.6, 27.0 );
  vec3 col = C( 0.80, 0.785, 0.745 ) * ( 0.9 + 0.08 * cloud + 0.04 * cloud2 + 0.1 * form );
  col = mix( col, C( 0.77, 0.73, 0.64 ), age * 0.3 );
  col = mix( col, col * 1.06 + 0.01, fib * 0.6 );
  col = mix( col, col * 0.84, fibD * 0.6 + clump * 0.45 );
  col = mix( col, C( 0.45, 0.38, 0.30 ), bark * 0.7 );
  s.albedo = col;
  s.height = 0.00002 * cloud + 0.00002 * fib + 0.00001 * fibD + 0.00003 * clump;
  s.rough = 0.82 - 0.08 * fib;
  s.aux = clamp( 0.2 + 0.7 * ( 1.0 - cloud ) + 0.35 * ( 0.5 - form ) - 0.3 * fib - 0.4 * clump - 0.5 * bark, 0.0, 1.0 );
}`,
    fin: { aoR: 0.001, aoS: 0.1, cavD: 0.02, hr: [0.0, 0.00005] },
    mat: { side: 'double', physical: true, props: { emissive: 0xffc98a, emissiveIntensity: 0, sheen: 0.35, sheenRoughness: 0.55, sheenColor: 0xd8d0c0 } }, transl: true,
  },

  // ------------------------------------------------------------------ lantern silk / paper 灯笼
  silk_lantern: {
    res: [1024, 1024], scale: [0.3, 0.3], auxAlpha: true,
    // r3: matte silk / paper (roughness ~0.8, never glassy) with a thin-sheet day translucency (sss sheet: light from
    // behind the panel, GI-fed); modules: keep it opaque, pass housing + prepassMaterial (CONTRACT 11.2 / 11.4)
    detail: 'fabric', sss: { mode: 'sheet', color: 0xffd8a0, strength: 0.5, thin: 1.0, forward: 0.5, power: 4, hint: 0.6, shell: true },   // r3b: closed shell -> dim interior behind the bottom panel
    glsl: WEAVE + /* glsl */`
void recipe( vec2 uv, inout Surf s ) {
  float gap;
  float w = weave( uv, 0.0009, 1.0, gap );
  float cloud = fbmvM( uv, vec2( 0.02 ), 4, 0.6, 2.0 );
  vec3 col = C( 0.93, 0.86, 0.70 ) * ( 0.93 + 0.1 * w ) * ( 0.96 + 0.06 * cloud );
  s.albedo = col;
  s.height = 0.00004 * w;
  s.rough = 0.84 - 0.08 * w;
  s.aux = clamp( 0.5 + 0.6 * gap + 0.12 * ( 1.0 - cloud ), 0.0, 1.0 );
}`,
    fin: { aoR: 0.0008, aoS: 0.3, cavD: 0.05, hr: [0.0, 0.00004] },
    mat: { side: 'double', physical: true, props: { sheen: 0.3, sheenRoughness: 0.55, sheenColor: 0xfff0d0, specularIntensity: 0.5, emissive: 0xffb060, emissiveIntensity: 0 } }, transl: true,
  },

  // ------------------------------------------------------------------ bed-curtain gauze 帐幔 (纱): open plain weave
  // map.a (and textures().alphaMap, RGB) = thread coverage with real holes (0.625 mm pitch); mipmaps average to the
  // fabric's coverage at distance. Default material: blended (transparent, no depth write), opacity rising toward
  // grazing angles (patch 'gauze') so folds read as fabric. For a cut-out version set { alphaHash: true,
  // transparent: false, depthWrite: true } on a clone (or use alphaToCoverage with MSAA).
  fabric_silk: {
    res: [2048, 2048], scale: [0.25, 0.25], alphaTex: true,
    sss: { mode: 'sheet', color: 0xe8f0e0, strength: 0.45, thin: 0.0, forward: 0.6, power: 6, hint: 0.35 },
    glsl: /* glsl */`
float thread( float d, float hw, float aa ) { return 1.0 - smoothstep( hw - aa, hw + aa, abs( d ) ); }
void recipe( vec2 uv, inout Surf s ) {
  vec2 n = cellsOf( vec2( 0.000625 ) );            // 400 threads per 0.25 m tile
  vec2 x = uv * n;
  vec2 c = floor( x ); vec2 f = fract( x ) - 0.5;
  // slubs: thread thickness varies along each thread; slight wander of the thread lines
  float slubU = vn( vec2( x.x * 0.04, c.y ), vec2( n.x * 0.04, n.y ), 1.0 );
  float slubV = vn( vec2( c.x, x.y * 0.04 ), vec2( n.x, n.y * 0.04 ), 2.0 );
  float wobU = 0.12 * ( vn( vec2( x.x * 0.1, c.y * 0.37 ), vec2( n.x * 0.1, n.y ), 3.0 ) - 0.5 );
  float wobV = 0.12 * ( vn( vec2( c.x * 0.37, x.y * 0.1 ), vec2( n.x, n.y * 0.1 ), 4.0 ) - 0.5 );
  float aa = 0.06;
  float weft = thread( f.y - wobU, 0.17 + 0.09 * slubU, aa );     // runs along U
  float warp = thread( f.x - wobV, 0.15 + 0.08 * slubV, aa );     // runs along V
  float over = mod( c.x + c.y, 2.0 );
  float hu = weft * ( 0.65 + 0.35 * ( over > 0.5 ? cos( f.x * PI ) : 1.0 - cos( f.x * PI ) ) );
  float hv = warp * ( 0.65 + 0.35 * ( over > 0.5 ? 1.0 - cos( f.y * PI ) : cos( f.y * PI ) ) );
  float cov = max( weft, warp );
  float barre = vn( vec2( 0.5, c.y * 0.06 ), vec2( 1.0, n.y * 0.06 ), 7.0 ) * 0.6 + vn( vec2( c.x * 0.035, 0.5 ), vec2( n.x * 0.035, 1.0 ), 8.0 ) * 0.4;
  cov *= 0.86 + 0.28 * barre;
  float tone = fbmM( uv, vec2( 0.05 ), 3, 0.5, 5.0 );
  float sheenBand = vn( vec2( c.x * 0.5, 0.5 ), vec2( n.x * 0.5, 1.0 ), 6.0 );
  vec3 col = C( 0.88, 0.905, 0.865 ) * ( 0.93 + 0.08 * max( hu, hv ) ) * ( 1.0 + 0.03 * tone ) * ( 0.97 + 0.05 * sheenBand );
  s.albedo = col;
  s.height = 0.00003 * max( hu, hv );
  s.rough = 0.62 - 0.12 * max( hu, hv );
  s.alpha = clamp( cov * 0.96 + 0.02, 0.0, 1.0 );
}`,
    fin: { aoR: 0.0006, aoS: 0.25, cavD: 0.05, hr: [0.0, 0.00003] },
    mat: { side: 'double', physical: true, props: { transparent: true, depthWrite: false, opacity: 0.9, roughness: 1, sheen: 0.55, sheenRoughness: 0.45, sheenColor: 0xe6efe2, specularIntensity: 0.25 } }, gauze: true,
  },

  // ------------------------------------------------------------------ brocade 锦 (cushions)
  fabric_brocade: {
    res: [1024, 1024], scale: [0.3, 0.3],
    detail: 'fabric',
    glsl: /* glsl */`
void recipe( vec2 uv, inout Surf s ) {
  float nM = max( 1.0, floor( uScale.x / 0.0375 + 0.5 ) );
  vec2 m = uv * nM; vec2 mi = floor( m ); vec2 mf = fract( m ) - 0.5;
  float off = mod( mi.y, 2.0 ) * 0.5;
  vec2 mf2 = fract( m + vec2( off, 0.0 ) ) - 0.5;
  float r = length( mf2 ), a = atan( mf2.y, mf2.x );
  // 团花 roundel: ring + four-petal flower + centre; diamond fillers between
  float ring = 1.0 - smoothstep( 0.025, 0.04, abs( r - 0.36 ) );
  float petal = step( r, 0.27 * ( 0.55 + 0.45 * abs( cos( 2.0 * a ) ) ) ) * step( 0.07, r );
  float centre = step( r, 0.06 );
  vec2 dq = abs( fract( m + vec2( off, 0.0 ) ) - vec2( 0.0 ) );
  vec2 cq = abs( mf2 ) - 0.5;
  float dia = step( abs( abs( mf2.x ) - 0.5 ) + abs( abs( mf2.y ) - 0.5 ), 0.09 );
  float gold = clamp( ring + centre + dia, 0.0, 1.0 );
  float blue = petal * ( 1.0 - centre );
  // twill ground weave
  vec2 tn = cellsOf( vec2( 0.0007 ) );
  float tw = 0.5 + 0.5 * sin( ( uv.x * tn.x + uv.y * tn.y ) * TAU / 3.0 * 3.0 );
  float fl = 0.5 + 0.5 * sin( uv.x * tn.x * TAU * 0.5 );           // weft floats in the pattern
  vec3 ground = C( 0.10, 0.12, 0.25 ) * ( 0.85 + 0.25 * tw );
  vec3 col = ground;
  col = mix( col, C( 0.62, 0.48, 0.22 ) * ( 0.85 + 0.25 * fl ), gold );
  col = mix( col, C( 0.40, 0.50, 0.64 ) * ( 0.85 + 0.25 * fl ), blue );
  float wearN = smoothstep( 0.5, 0.85, fbmvM( uv, vec2( 0.06 ), 3, 0.5, 3.0 ) );
  col = mix( col, sat( col, 0.6 ) * 1.1, wearN * 0.3 );
  s.albedo = col;
  float pat = max( gold, blue );
  s.height = 0.00006 * tw * ( 1.0 - pat ) + pat * ( 0.0001 + 0.00005 * fl );
  s.rough = mix( 0.72, 0.5, pat );
}`,
    fin: { aoR: 0.001, aoS: 0.4, cavD: 0.1, hr: [0.0, 0.00015] },
    mat: { physical: true, props: { sheen: 1.0, sheenRoughness: 0.45, sheenColor: 0x9a8a70 } },
  },

  // ------------------------------------------------------------------ 青瓷 celadon with crackle
  ceramic_celadon: {
    res: [1024, 1024], scale: [0.2, 0.2],
    glsl: /* glsl */`
void recipe( vec2 uv, inout Surf s ) {
  float thick = 0.4 * fbmM( uv, vec2( 0.05 ), 3, 0.5, 1.0 );
  VR c1 = vorM( warpM( uv, vec2( 0.02 ), 0.003, 2.0 ), vec2( 0.014 ), 0.95, 3.0 );
  float l1 = 1.0 - smoothstep( 0.0, uTexel.x * 1.4 / c1.cellM.x, c1.edge );
  VR c2 = vorM( warpM( uv, vec2( 0.01 ), 0.0012, 4.0 ), vec2( 0.0045 ), 0.95, 5.0 );
  float l2 = ( 1.0 - smoothstep( 0.0, uTexel.x * 0.7 / c2.cellM.x, c2.edge ) ) * step( 0.3, hsh( c2.id, 6.0 ) );
  VR bb = vorM( uv, vec2( 0.0015 ), 0.9, 7.0 );
  float bub = step( hsh( bb.id, 8.0 ), 0.04 ) * smoothstep( 0.3, 0.1, bb.f1 );
  vec3 col = mix( C( 0.56, 0.66, 0.52 ), C( 0.42, 0.58, 0.50 ), s01( 0.5 + thick ) );
  col = mix( col, C( 0.26, 0.29, 0.21 ), l1 * 0.7 );
  col = mix( col, C( 0.62, 0.63, 0.46 ), l2 * 0.3 );
  col += bub * 0.03;
  s.albedo = col;
  s.height = 0.00002 * gnM( uv, vec2( 0.006 ), 9.0 ) - 0.000004 * l1;
  s.rough = 0.3;
}`,
    fin: { aoR: 0.001, aoS: 0.0, cavD: 0.0, cavL: 0.0, hr: [-0.00002, 0.00002] },
    mat: { physical: true, props: { clearcoat: 1.0, clearcoatRoughness: 0.05, envMapIntensity: 1.0 } },
  },

  // ------------------------------------------------------------------ 青花 blue-and-white (NORMALISED UVs: u around 0..1, v foot->rim 0..1)
  ceramic_bluewhite: {
    res: [2048, 1024], scale: [0.6, 0.3], uv: 'normalized',
    glsl: /* glsl */`
float brushLine( float d, float w, vec2 uv, float s ) {
  float ww = w * ( 0.75 + 0.5 * vnM( uv, vec2( 0.02, 0.01 ), s ) );
  return 1.0 - smoothstep( ww * 0.6, ww, abs( d ) );
}
void recipe( vec2 uv, inout Surf s ) {
  vec2 M = vec2( uv.x * uScale.x, uv.y * uScale.y );        // pseudo-metres on the vessel
  float wob = 0.0012 * gnM( uv, vec2( 0.08, 0.05 ), 1.0 );
  float y = M.y + wob;
  float ink = 0.0, wash = 0.0;
  // bands of double lines
  float lines[8] = float[8]( 0.012, 0.0175, 0.066, 0.071, 0.214, 0.219, 0.262, 0.268 );
  for ( int i = 0; i < 8 * uK; i ++ ) ink = max( ink, brushLine( y - lines[ i ], 0.0007, uv, 2.0 + float( i ) ) );
  // lotus-petal panels at the foot (y 0.018..0.064)
  {
    float nP = 12.0;
    float pu = fract( uv.x * nP ) - 0.5;
    float t = ( y - 0.019 ) / 0.045;
    float px = pu * uScale.x / nP;
    float shape = ( 1.0 - t ) - pow( abs( pu ) * 2.0, 1.6 ) * 0.95;
    float inBand = step( 0.0, t ) * step( t, 1.0 );
    float out1 = brushLine( shape * 0.03, 0.0008, uv, 20.0 ) * inBand;
    float out2 = brushLine( ( shape - 0.22 ) * 0.03, 0.0006, uv, 21.0 ) * inBand * step( 0.0, shape );
    ink = max( ink, max( out1, out2 ) );
    wash = max( wash, step( 0.22, shape ) * inBand * 0.8 );
  }
  // main body: scrolling lotus with leaves (y 0.075..0.21)
  {
    float yc = 0.142, amp = 0.028;
    float k = 3.0;
    float ph = uv.x * k * TAU;
    float ys = yc + amp * sin( ph );
    float dyd = amp * cos( ph ) * k * TAU / uScale.x;
    float dStem = ( y - ys ) / sqrt( 1.0 + dyd * dyd );
    ink = max( ink, brushLine( dStem, 0.0011, uv, 30.0 ) );
    // flowers at crests and troughs
    float fi = floor( uv.x * k * 2.0 + 0.25 );
    float fu = ( fi + 0.25 ) / ( k * 2.0 );
    float fyc = yc + amp * sin( fu * k * TAU );
    vec2 fc = vec2( fu * uScale.x, fyc );
    vec2 dv = vec2( ( fract( uv.x - fu + 0.5 ) - 0.5 ) * uScale.x, y - fyc );
    float r = length( dv ), a = atan( dv.y, dv.x );
    float R = 0.022;
    float pet = R * ( 0.72 + 0.28 * abs( cos( a * 3.5 ) ) );
    float pet2 = R * 0.6 * ( 0.7 + 0.3 * abs( cos( a * 3.5 + 0.8 ) ) );
    ink = max( ink, brushLine( r - pet, 0.0009, uv, 31.0 ) );
    ink = max( ink, brushLine( r - pet2, 0.0008, uv, 32.0 ) );
    ink = max( ink, step( r, R * 0.18 ) );
    wash = max( wash, step( r, pet ) * step( pet2, r ) * 0.75 );
    ink = max( ink, step( r, pet2 ) * step( R * 0.18, r ) * smoothstep( 0.4, 0.8, vnM( uv, vec2( 0.004 ), 33.0 ) ) * 0.5 );
    // leaves along the stem, alternating up/down
    float nl = k * 6.0;
    float li = floor( uv.x * nl ); float lu = ( li + 0.5 ) / nl;
    float lys = yc + amp * sin( lu * k * TAU );
    float side = mod( li, 2.0 ) * 2.0 - 1.0;
    vec2 base = vec2( 0.0, lys );
    vec2 lp = vec2( ( fract( uv.x - lu + 0.5 ) - 0.5 ) * uScale.x, y - lys );
    float ang = side * 0.9 + 0.3 * ( hsh( vec2( li, 1.0 ), 34.0 ) - 0.5 );
    vec2 q = rot( - ang ) * lp;
    q.x -= 0.011;
    float L = 0.011, W = 0.0042;
    float lx = q.x / L;
    float hw = W * sqrt( max( 1.0 - lx * lx, 0.0 ) ) * ( 1.0 - 0.3 * lx );
    float far = step( 0.012, length( dv ) - pet );
    float leaf = step( abs( lx ), 1.0 ) * step( abs( q.y ), hw ) * far;
    float leafEdge = step( abs( lx ), 1.0 ) * ( 1.0 - smoothstep( 0.0005, 0.0009, abs( abs( q.y ) - hw ) ) ) * far;
    wash = max( wash, leaf * 0.9 );
    ink = max( ink, leafEdge );
    ink = max( ink, leaf * ( 1.0 - smoothstep( 0.0002, 0.0005, abs( q.y ) ) ) * 0.8 );
  }
  // ruyi cloud collar on the shoulder (y 0.22..0.26)
  {
    float nR = 4.0;
    float ru = fract( uv.x * nR ) - 0.5;
    vec2 p = vec2( ru * uScale.x / nR, y - 0.232 );
    float c1 = length( p - vec2( 0.0, 0.006 ) ) - 0.0085;
    float c2 = length( vec2( abs( p.x ) - 0.0085, p.y + 0.001 ) ) - 0.0065;
    float tip = max( abs( p.x ) * 1.2 - ( p.y + 0.017 ) * 0.55, - p.y - 0.016 );
    float sdr = min( min( c1, c2 ), max( tip, p.y - 0.004 ) );
    float upper = step( 0.0, p.y + 0.03 ) * step( p.y, 0.028 );
    ink = max( ink, brushLine( sdr, 0.0008, uv, 40.0 ) * upper );
    wash = max( wash, step( sdr, - 0.0012 ) * upper * 0.85 );
    ink = max( ink, brushLine( sdr + 0.0028, 0.0006, uv, 41.0 ) * upper * step( sdr, 0.0 ) );
  }
  // neck: wave band (y 0.272..0.292)
  {
    float wv = sin( uv.x * 40.0 * TAU ) * 0.004;
    ink = max( ink, brushLine( y - 0.282 - wv, 0.0007, uv, 50.0 ) );
    ink = max( ink, brushLine( y - 0.296, 0.0008, uv, 51.0 ) );
  }
  // cobalt: heaped-and-piled dark specks inside strokes, pale wash, glaze tint
  float heap = smoothstep( 0.55, 0.9, vnM( uv, vec2( 0.0025 ), 60.0 ) );
  float washN = 0.75 + 0.35 * fbmvM( uv, vec2( 0.01 ), 3, 0.5, 61.0 );
  vec3 glaze = C( 0.93, 0.945, 0.95 ) * ( 0.97 + 0.04 * fbmM( uv, vec2( 0.05 ), 3, 0.5, 62.0 ) );
  vec3 col = glaze;
  col = mix( col, C( 0.38, 0.52, 0.76 ), clamp( wash * washN, 0.0, 1.0 ) * 0.85 );
  col = mix( col, mix( C( 0.13, 0.22, 0.52 ), C( 0.05, 0.08, 0.25 ), heap ), clamp( ink, 0.0, 1.0 ) );
  // unglazed foot ring and brown rim
  col = mix( col, C( 0.80, 0.72, 0.60 ), 1.0 - smoothstep( 0.004, 0.006, y ) );
  col = mix( col, C( 0.45, 0.32, 0.22 ), smoothstep( 0.297, 0.299, y ) );
  s.albedo = col;
  s.height = 0.000012 * gnM( uv, vec2( 0.006 ), 63.0 ) - 0.000004 * ink;
  s.rough = 0.25 + 0.05 * ink;
}`,
    fin: { aoR: 0.001, aoS: 0.0, cavD: 0.0, cavL: 0.0, hr: [-0.00002, 0.00002] },
    mat: { physical: true, props: { clearcoat: 1.0, clearcoatRoughness: 0.04, envMapIntensity: 1.0 } },
  },

  // ------------------------------------------------------------------ 白瓷 white porcelain
  ceramic_white: {
    res: [512, 512], scale: [0.2, 0.2],
    glsl: /* glsl */`
void recipe( vec2 uv, inout Surf s ) {
  float pool = fbmM( uv, vec2( 0.04 ), 4, 0.5, 1.0 );
  VR sp = vorM( uv, vec2( 0.006 ), 0.9, 2.0 );
  float speck = step( hsh( sp.id, 3.0 ), 0.03 ) * smoothstep( 0.25, 0.08, sp.f1 );
  vec3 col = mix( C( 0.93, 0.915, 0.86 ), C( 0.89, 0.90, 0.88 ), s01( 0.5 + pool ) );
  col = mix( col, C( 0.40, 0.35, 0.30 ), speck * 0.7 );
  s.albedo = col;
  s.height = 0.000015 * gnM( uv, vec2( 0.005 ), 4.0 );
  s.rough = 0.3;
}`,
    fin: { aoR: 0.001, aoS: 0.0, cavD: 0.0, cavL: 0.0, hr: [-0.00002, 0.00002] },
    mat: { physical: true, props: { clearcoat: 0.9, clearcoatRoughness: 0.06, envMapIntensity: 1.0 } },
  },

  // ------------------------------------------------------------------ patinated bronze
  bronze: {
    res: [1024, 1024], scale: [0.6, 0.6], metal: true,
    detail: 'metal',
    glsl: /* glsl */`
void recipe( vec2 uv, inout Surf s ) {
  float n1 = fbmM( uv, vec2( 0.08 ), 4, 0.5, 1.0 );
  float n2 = fbmvM( uv, vec2( 0.01 ), 4, 0.6, 2.0 );
  VR pv = vorM( uv, vec2( 0.003 ), 0.9, 3.0 );
  float pit = step( hsh( pv.id, 4.0 ), 0.08 ) * smoothstep( 0.4, 0.05, pv.f1 );
  float worn = smoothstep( 0.78, 0.92, n1 * 0.5 + 0.5 );
  float green = smoothstep( 0.55, 0.85, fbmvM( uv, vec2( 0.09 ), 4, 0.5, 5.0 ) ) * ( 1.0 - worn );
  vec3 dark = mix( C( 0.11, 0.085, 0.06 ), C( 0.18, 0.14, 0.095 ), s01( 0.5 + n1 ) );
  dark *= 0.9 + 0.2 * n2;
  vec3 metalC = C( 0.60, 0.45, 0.28 );
  vec3 gc = mix( C( 0.19, 0.23, 0.19 ), C( 0.26, 0.31, 0.25 ), n2 );
  vec3 col = mix( dark, metalC, worn );
  col = mix( col, gc, green * 0.45 );
  col = mix( col, col * 0.6, pit );
  s.albedo = col;
  s.metal = mix( 0.45, 1.0, worn ) * ( 1.0 - green * 0.7 );
  s.rough = mix( mix( 0.5, 0.3, worn ), 0.8, green * 0.7 ) + 0.1 * pit + 0.05 * n2;
  s.height = 0.0001 * green * n2 - 0.0003 * pit + 0.00004 * n1;
}`,
    fin: { aoR: 0.002, aoS: 0.6, cavD: 0.25, cavL: 0.1, hr: [-0.0003, 0.0003] },
    mat: { props: { envMapIntensity: 1.0 } },
  },

  // ------------------------------------------------------------------ brass
  brass: {
    res: [1024, 1024], scale: [0.6, 0.6], metal: true,
    detail: 'metal',
    // r3: old brass, not yellow plastic: F0 ~ (0.78, 0.62, 0.36) linear on bright handled spots, brown tarnish over most
    // of the surface, the patina speckle of the 顶箱柜 面叶 everywhere, roughness 0.3-0.6; recesses brown-black (wear.cavity)
    wear: { edge: 0.9, curv: 120, foot: 0, footAmt: 0, scratch: 0.5, tint: [1.18, 1.15, 1.08], cavity: 1, cavTone: 0.42, cavRough: 0.2 },
    glsl: /* glsl */`
void recipe( vec2 uv, inout Surf s ) {
  float tar = smoothstep( 0.25, 0.8, fbmvM( uv, vec2( 0.08 ), 4, 0.5, 1.0 ) );
  float tar2 = fbmvM( uv, vec2( 0.012 ), 4, 0.6, 6.0 );
  float smudge = smoothstep( 0.6, 0.85, fbmvM( uv, vec2( 0.02 ), 3, 0.55, 2.0 ) );
  VR sc = vorM( uv, vec2( 0.03 ), 0.9, 3.0 );
  vec2 dir = normalize( hsh2( sc.id, 4.0 ) - 0.5 + 1e-3 );
  float scr = ( 1.0 - smoothstep( 0.0001, 0.0004, abs( dot( sc.rel * sc.cellM, vec2( - dir.y, dir.x ) ) ) ) ) * step( 0.5, hsh( sc.id, 5.0 ) );
  VR pv = vorM( uv, vec2( 0.0025 ), 0.9, 7.0 );
  float spk = step( hsh( pv.id, 8.0 ), 0.05 + 0.14 * tar ) * smoothstep( 0.45, 0.08, pv.f1 );
  float grn = step( 0.7, hsh( pv.id, 9.0 ) );
  vec3 bright = C( 0.90, 0.815, 0.635 ), tarn = C( 0.64, 0.535, 0.38 );
  vec3 col = mix( bright, tarn, clamp( tar * 0.7 + 0.25 * tar2, 0.0, 1.0 ) );
  col = mix( col, col * 0.82, smudge * 0.4 );
  col = mix( col, mix( C( 0.25, 0.2, 0.14 ), C( 0.34, 0.37, 0.3 ), grn ), spk * 0.75 );
  col = mix( col, bright, scr * 0.35 );
  s.albedo = col;
  s.metal = 1.0 - 0.65 * spk;
  s.rough = 0.3 + 0.2 * tar + 0.1 * smudge + 0.25 * spk - 0.06 * scr;
  s.height = - 0.00001 * scr + 0.000015 * spk;
}`,
    fin: { aoR: 0.002, aoS: 0.3, cavD: 0.1, hr: [-0.00002, 0.00003] },
    mat: { props: { envMapIntensity: 1.0 } },
  },

  // ------------------------------------------------------------------ 锡 pewter (Ming altar sets, tea caddies, candlesticks)
  pewter: {
    res: [1024, 1024], scale: [0.6, 0.6], metal: true,
    detail: 'metal',
    wear: { edge: 0.9, curv: 120, foot: 0, footAmt: 0, scratch: 0.6, tint: [1.2, 1.2, 1.2], cavity: 1, cavTone: 0.5, cavRough: 0.15 },
    glsl: /* glsl */`
void recipe( vec2 uv, inout Surf s ) {
  float ox = smoothstep( 0.3, 0.8, fbmvM( uv, vec2( 0.07 ), 4, 0.5, 1.0 ) );
  float ox2 = fbmvM( uv, vec2( 0.01 ), 4, 0.6, 2.0 );
  VR sc = vorM( uv, vec2( 0.025 ), 0.9, 3.0 );
  vec2 dir = normalize( hsh2( sc.id, 4.0 ) - 0.5 + 1e-3 );
  float scr = ( 1.0 - smoothstep( 0.0001, 0.0004, abs( dot( sc.rel * sc.cellM, vec2( - dir.y, dir.x ) ) ) ) ) * step( 0.45, hsh( sc.id, 5.0 ) );
  VR pv = vorM( uv, vec2( 0.002 ), 0.9, 6.0 );
  float pit = step( hsh( pv.id, 7.0 ), 0.06 ) * smoothstep( 0.4, 0.06, pv.f1 );
  vec3 col = mix( C( 0.78, 0.78, 0.77 ), C( 0.6, 0.6, 0.585 ), clamp( ox * 0.6 + 0.25 * ox2, 0.0, 1.0 ) );   // soft grey, dulls to darker grey
  col = mix( col, col * 0.6, pit );
  col = mix( col, C( 0.85, 0.85, 0.84 ), scr * 0.3 );
  s.albedo = col;
  s.metal = 1.0 - 0.4 * ox * ox2;
  s.rough = 0.36 + 0.2 * ox + 0.1 * pit - 0.06 * scr;
  s.height = - 0.00001 * scr - 0.00002 * pit;
}`,
    fin: { aoR: 0.002, aoS: 0.35, cavD: 0.12, hr: [-0.00003, 0.00002] },
    mat: { props: { envMapIntensity: 1.0 } },
  },

  // ------------------------------------------------------------------ old wrought iron
  iron: {
    res: [512, 512], scale: [0.6, 0.6], metal: true,
    detail: { preset: 'metal', scale: 1.5 },
    glsl: /* glsl */`
void recipe( vec2 uv, inout Surf s ) {
  float rust = smoothstep( 0.5, 0.85, fbmvM( uv, vec2( 0.08 ), 4, 0.55, 1.0 ) );
  float rust2 = fbmvM( uv, vec2( 0.01 ), 4, 0.6, 2.0 );
  VR pv = vorM( uv, vec2( 0.004 ), 0.9, 3.0 );
  float pit = step( hsh( pv.id, 4.0 ), 0.15 ) * smoothstep( 0.45, 0.05, pv.f1 );
  float r = clamp( rust * ( 0.7 + 0.5 * rust2 ), 0.0, 1.0 );
  vec3 col = mix( C( 0.17, 0.165, 0.16 ) * ( 0.85 + 0.3 * rust2 ), mix( C( 0.22, 0.15, 0.10 ), C( 0.32, 0.20, 0.12 ), rust2 ), r * 0.7 );
  col = mix( col, col * 0.55, pit );
  s.albedo = col;
  s.metal = mix( 0.75, 0.0, r );
  s.rough = mix( 0.55, 0.9, r ) + 0.05 * pit;
  s.height = 0.0002 * r * rust2 - 0.0003 * pit;
}`,
    fin: { aoR: 0.002, aoS: 0.6, cavD: 0.25, cavL: 0.1, hr: [-0.0004, 0.0003] },
    wet: { porosity: 0.5, wetRough: 0.25 },
  },

  // ------------------------------------------------------------------ black lacquer with 断纹 (U along the object's length)
  lacquer_black: {
    res: [1024, 1024], scale: [0.5, 0.5],
    glsl: /* glsl */`
void recipe( vec2 uv, inout Surf s ) {
  float nX = max( 1.0, floor( uScale.x / 0.018 + 0.5 ) );
  float xph = uv.x * nX + 0.7 * gnM( uv, vec2( 0.06, 0.04 ), 1.0 ) + 0.15 * gnM( uv, vec2( 0.01 ), 2.0 );
  float xi = mod( floor( xph ), nX ); float xf = fract( xph );
  float pos = 0.5 + 0.6 * ( hsh( vec2( xi, 0.0 ), 3.0 ) - 0.5 );
  float on = smoothstep( 0.25, 0.45, vnM( vec2( uv.x, uv.y ), vec2( 0.05, 0.012 ), 4.0 + xi ) );
  float dX = ( xf - pos ) * uScale.x / nX;
  float crack = ( 1.0 - smoothstep( 0.00012, 0.0004, abs( dX ) ) ) * on;
  VR nv = vorM( warpM( uv, vec2( 0.02 ), 0.002, 5.0 ), vec2( 0.008, 0.004 ), 0.95, 6.0 );
  float net = ( 1.0 - smoothstep( 0.0, uTexel.x * 0.8 / nv.cellM.y, nv.edge ) ) * smoothstep( 0.55, 0.75, fbmvM( uv, vec2( 0.08 ), 3, 0.5, 7.0 ) );
  float wear = smoothstep( 0.7, 0.85, fbmvM( uv, vec2( 0.05 ), 5, 0.55, 8.0 ) );
  float dust = smoothstep( 0.4, 0.9, fbmvM( uv, vec2( 0.1 ), 3, 0.5, 9.0 ) );
  vec3 col = C( 0.032, 0.029, 0.027 ) * ( 1.0 + 0.2 * dust );
  col = mix( col, C( 0.075, 0.068, 0.06 ), max( crack, net * 0.6 ) );
  col = mix( col, C( 0.16, 0.07, 0.04 ), wear * 0.7 );
  s.albedo = col;
  float ridge = ( 1.0 - smoothstep( 0.0003, 0.0008, abs( dX ) ) ) * on;
  s.height = 0.000008 * gnM( uv, vec2( 0.006 ), 10.0 ) - 0.00003 * crack + 0.00001 * ridge - 0.000008 * net - 0.00001 * wear;
  s.rough = 0.3 + 0.25 * max( crack, net * 0.5 ) + 0.15 * wear + 0.05 * dust;
}`,
    fin: { aoR: 0.001, aoS: 0.2, cavD: 0.1, cavL: 0.0, hr: [-0.00004, 0.00002] },
    mat: { physical: true, ccNormal: true, props: { clearcoat: 1.0, clearcoatRoughness: 0.1, envMapIntensity: 1.0 } },
  },

  // ------------------------------------------------------------------ cinnabar lacquer
  lacquer_red: {
    res: [1024, 1024], scale: [0.5, 0.5],
    glsl: /* glsl */`
void recipe( vec2 uv, inout Surf s ) {
  float mott = fbmM( uv, vec2( 0.04 ), 4, 0.55, 1.0 );
  VR nv = vorM( warpM( uv, vec2( 0.03 ), 0.003, 2.0 ), vec2( 0.012, 0.007 ), 0.95, 3.0 );
  float net = ( 1.0 - smoothstep( 0.0, uTexel.x * 0.8 / nv.cellM.y, nv.edge ) ) * smoothstep( 0.6, 0.78, fbmvM( uv, vec2( 0.1 ), 3, 0.5, 4.0 ) );
  float wear = smoothstep( 0.74, 0.86, fbmvM( uv, vec2( 0.05 ), 5, 0.55, 5.0 ) );
  vec3 col = mix( C( 0.46, 0.065, 0.035 ), C( 0.36, 0.045, 0.028 ), s01( 0.5 + mott * 0.5 ) );
  col = mix( col, col * 0.55, net * 0.6 );
  col = mix( col, C( 0.06, 0.035, 0.03 ), wear * 0.75 );
  s.albedo = col;
  s.height = 0.000008 * gnM( uv, vec2( 0.006 ), 6.0 ) - 0.00001 * net - 0.00001 * wear;
  s.rough = 0.3 + 0.15 * net + 0.15 * wear;
}`,
    fin: { aoR: 0.001, aoS: 0.2, cavD: 0.1, cavL: 0.0, hr: [-0.00003, 0.00002] },
    mat: { physical: true, ccNormal: true, props: { clearcoat: 1.0, clearcoatRoughness: 0.12, envMapIntensity: 1.0 } },
  },

  // ------------------------------------------------------------------ 端砚 inkstone
  ink_stone: {
    res: [512, 512], scale: [0.3, 0.3],
    detail: { preset: 'metal', scale: 0.6 },
    glsl: /* glsl */`
void recipe( vec2 uv, inout Surf s ) {
  float mott = fbmM( uv, vec2( 0.03 ), 5, 0.55, 1.0 );
  float ice = smoothstep( 0.6, 0.85, fbmvM( uv, vec2( 0.05 ), 4, 0.55, 2.0 ) );
  VR ev = vorM( uv, vec2( 0.06 ), 0.8, 3.0 );
  float eyeSel = step( hsh( ev.id, 4.0 ), 0.12 );
  float er = ev.f1 * ev.cellM.x;
  float eye = eyeSel * ( 1.0 - smoothstep( 0.004, 0.005, er ) );
  float eyeRing = eyeSel * ( 1.0 - smoothstep( 0.0004, 0.0008, abs( er - 0.0025 ) ) );
  VR sp = vorM( uv, vec2( 0.003 ), 0.9, 5.0 );
  float speck = step( hsh( sp.id, 6.0 ), 0.05 ) * smoothstep( 0.3, 0.1, sp.f1 );
  vec3 col = C( 0.215, 0.165, 0.185 ) * ( 1.0 + 0.12 * mott );
  col = mix( col, C( 0.30, 0.27, 0.30 ), ice * 0.35 );
  col = mix( col, C( 0.46, 0.46, 0.30 ), eye * 0.85 );
  col = mix( col, C( 0.20, 0.22, 0.14 ), eyeRing * 0.8 );
  col = mix( col, C( 0.08, 0.09, 0.14 ), speck * 0.8 );
  s.albedo = col;
  s.height = 0.00002 * mott;
  s.rough = 0.4 - 0.05 * ice;
}`,
    fin: { aoR: 0.001, aoS: 0.1, cavD: 0.05, hr: [-0.00004, 0.00004] },
    mat: { physical: true, props: { clearcoat: 0.3, clearcoatRoughness: 0.25 } },
  },

  // ------------------------------------------------------------------ xuan / book paper
  paper_plain: {
    res: [1024, 1024], scale: [0.5, 0.5],
    detail: 'fabric',
    glsl: /* glsl */`
void recipe( vec2 uv, inout Surf s ) {
  float cloud = fbmvM( uv, vec2( 0.03 ), 5, 0.6, 1.0 );
  float fib = 0.0;
  for ( int l = 0; l < 2 * uK; l ++ ) {
    VR v = vorM( uv + float( l ) * 0.43, vec2( 0.012 ), 0.95, 2.0 + float( l ) * 5.0 );
    vec2 dir = normalize( hsh2( v.id, 3.0 + float( l ) ) - 0.5 + 1e-3 );
    vec2 p = v.rel * v.cellM;
    float bend = dot( p, dir ); float across = dot( p, vec2( - dir.y, dir.x ) ) + bend * bend * 15.0 * ( hsh( v.id, 9.0 ) - 0.5 );
    float len = 0.004 + 0.008 * hsh( v.id, 4.0 );
    fib = max( fib, ( 1.0 - smoothstep( 0.00008, 0.0003, abs( across ) ) ) * ( 1.0 - smoothstep( len * 0.7, len, abs( bend ) ) ) * step( 0.4, hsh( v.id, 5.0 ) ) );
  }
  VR fx = vorM( uv, vec2( 0.03 ), 0.9, 10.0 );
  float fox = step( hsh( fx.id, 11.0 ), 0.04 ) * smoothstep( 0.3, 0.05, fx.f1 + 0.2 * vnM( uv, vec2( 0.003 ), 12.0 ) );
  float age = smoothstep( 0.3, 0.9, fbmvM( uv, vec2( 0.15 ), 3, 0.5, 13.0 ) );
  vec3 col = C( 0.905, 0.865, 0.76 ) * ( 0.96 + 0.06 * cloud );
  col = mix( col, C( 0.84, 0.77, 0.62 ), age * 0.35 );
  col = mix( col, C( 0.62, 0.47, 0.30 ), fox * 0.6 );
  col += fib * 0.015;
  s.albedo = col;
  s.height = 0.000015 * cloud + 0.00001 * fib;
  s.rough = 0.9;
}`,
    fin: { aoR: 0.001, aoS: 0.1, cavD: 0.02, hr: [0.0, 0.00003] },
    mat: { side: 'double' },
  },

  // ------------------------------------------------------------------ jade
  jade: {
    res: [512, 512], scale: [0.2, 0.2],
    sss: { mode: 'volume', color: 0xa8d898, strength: 0.85, thin: 0.45, wrap: 0.5, forward: 0.3, power: 4 },
    glsl: /* glsl */`
void recipe( vec2 uv, inout Surf s ) {
  float cloud = fbmvM( warpM( uv, vec2( 0.03 ), 0.005, 1.0 ), vec2( 0.02 ), 5, 0.6, 2.0 );
  float cotton = smoothstep( 0.55, 0.8, cloud );
  VR v = vorM( warpM( uv, vec2( 0.04 ), 0.006, 3.0 ), vec2( 0.05 ), 0.9, 4.0 );
  float vein = ( 1.0 - smoothstep( 0.0, 0.04, v.edge ) ) * step( 0.6, hsh( v.id, 5.0 ) );
  vec3 col = mix( C( 0.58, 0.68, 0.52 ), C( 0.76, 0.80, 0.70 ), cotton * 0.6 );
  col = mix( col, C( 0.50, 0.60, 0.44 ), vein * 0.4 );
  s.albedo = col;
  s.height = 0.000008 * gnM( uv, vec2( 0.005 ), 6.0 );
  s.rough = 0.26;
}`,
    fin: { aoR: 0.001, aoS: 0.0, cavD: 0.0, cavL: 0.0, hr: [-0.00001, 0.00001] },
    mat: { physical: true, props: { clearcoat: 0.6, clearcoatRoughness: 0.12, sheen: 0.4, sheenRoughness: 0.6, sheenColor: 0xd8e6cc } },
  },

  // ------------------------------------------------------------------ candle wax (V = up)
  candle: {
    res: [512, 512], scale: [0.2, 0.2],
    sss: { mode: 'volume', color: 0xffa860, strength: 0.9, thin: 0.7, wrap: 0.7, forward: 0.25, power: 3 },
    glsl: /* glsl */`
void recipe( vec2 uv, inout Surf s ) {
  float drip = smoothstep( 0.5, 0.8, fbmvM( uv, vec2( 0.006, 0.06 ), 4, 0.6, 1.0 ) );
  float tone = fbmM( uv, vec2( 0.03 ), 3, 0.5, 2.0 );
  vec3 col = C( 0.93, 0.89, 0.80 ) * ( 0.97 + 0.05 * tone );
  col = mix( col, col * 0.94, drip * 0.5 );
  s.albedo = col;
  s.height = 0.0003 * drip + 0.00003 * tone;
  s.rough = 0.42 - 0.1 * drip;
}`,
    fin: { aoR: 0.002, aoS: 0.2, cavD: 0.05, hr: [0.0, 0.0003] },
    mat: { physical: true, props: { sheen: 0.35, sheenRoughness: 0.5, sheenColor: 0xfff2dd } },
  },
};
