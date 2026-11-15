// Timber family recipes. Convention: U runs ALONG the grain, V across; uv in [0,1) of one tile.
// Heights in metres. All colours authored in sRGB via C(r,g,b) and converted to linear.

// Flat-sawn board figure: concentric growth rings of a log cut by the board plane.
// x = across-board offset from the pith (m), z = depth of the cut below the pith (m, varies along U).
const BOARD = /* glsl */`
float boardPhaseG( float xM, float zc, float id, float ringsPerM, float s ) {
  float c = ( hsh( vec2( id, 1.0 ), s ) - 0.5 ) * 0.22;
  float x = xM - c;
  return sqrt( x * x + zc * zc ) * ringsPerM;
}
// periodic along U (boards spanning the whole tile length)
float boardPhase( float xM, float uvx, float id, float ringsPerM, float s ) {
  float d = 0.02 + 0.13 * hsh( vec2( id, 2.0 ), s );
  float nU = max( 1.0, floor( uScale.x / 0.9 + 0.5 ) );
  float z = d + 0.05 * gn( vec2( uvx * nU, id * 3.7 + 0.5 ), vec2( nU, 4096.0 ), s + 3.0 )
              + 0.012 * gn( vec2( uvx * nU * 4.0, id * 1.3 + 0.5 ), vec2( nU * 4.0, 4096.0 ), s + 4.0 );
  return boardPhaseG( xM, z, id, ringsPerM, s );
}
// non-periodic along the board (ul in [0,1) from one butt joint to the next): grain breaks at joints
float boardPhaseL( float xM, float ul, float id, float ringsPerM, float s ) {
  float d = 0.02 + 0.13 * hsh( vec2( id, 2.0 ), s );
  float nU = max( 1.0, floor( uScale.x / 0.9 + 0.5 ) );
  float z = d + 0.05 * gn( vec2( ul * nU + id * 7.1, id * 3.7 + 0.5 ), vec2( 4096.0 ), s + 3.0 )
              + 0.012 * gn( vec2( ul * nU * 4.0, id * 1.3 + 0.5 ), vec2( 4096.0 ), s + 4.0 )
              + 0.03 * ( hsh( vec2( id, 5.0 ), s ) - 0.5 ) * ( ul - 0.5 );
  return boardPhaseG( xM, z, id, ringsPerM, s );
}
`;

export const WOOD = {
  // ------------------------------------------------------------------ structural fir, 栗壳色 lacquer
  wood_frame: {
    res: [2048, 4096], scale: [2, 2], wood: true,
    detail: 'wood',
    glsl: /* glsl */`
void recipe( vec2 uv, inout Surf s ) {
  float rings = floor( uScale.y * 75.0 + 0.5 );
  float ph = grainPhase( uv, rings, 3.5, vec2( 1.2, 0.35 ), 1.0 );
  float kc, kr; float kn = knots( uv, vec2( 1.0, 0.45 ), 0.14, 0.014, 3.0, kc, kr );
  ph += 3.0 * kn;
  vec2 G = vec2( uv.x, ph / rings );
  float late = latewood( ph, 0.55, rings, 4.0 );
  float fib = fbmvM( G, vec2( 0.08, max( 0.0016, uTexel.y * 1.6 ) ), 3, 0.6, 5.0 );
  float fib2 = fbmM( G, vec2( 0.4, 0.008 ), 3, 0.5, 6.0 );
  float pore = smoothstep( 0.7, 0.95, vnM( G, vec2( 0.02, max( 0.0012, uTexel.y * 1.4 ) ), 7.0 ) );
  float ck = checks( G, vec2( 0.9, 0.09 ), 0.12, 0.0008, 8.0 );
  float tone = fbmM( uv, vec2( 0.6, 0.5 ), 3, 0.5, 9.0 );
  // lacquer thickness: thin (worn) areas let the fir show through, thick areas are darker & glossier
  float thin = smoothstep( 0.45, 0.8, fbmvM( uv, vec2( 0.35, 0.15 ), 5, 0.55, 10.0 ) );
  float dents = smoothstep( 0.75, 0.9, fbmvM( uv, vec2( 0.012 ), 3, 0.6, 11.0 ) ) * smoothstep( 0.4, 0.7, vnM( uv, vec2( 0.3 ), 12.0 ) );
  vec3 lacq = mix( C( 0.315, 0.195, 0.085 ), C( 0.205, 0.12, 0.05 ), late * 0.75 );
  vec3 bare = mix( C( 0.44, 0.305, 0.165 ), C( 0.29, 0.18, 0.085 ), late * 0.85 );
  vec3 col = mix( lacq, bare, thin * 0.55 );
  col *= 0.88 + 0.2 * fib + 0.06 * fib2;
  col *= 1.0 + 0.1 * tone;
  col = mix( col, C( 0.11, 0.06, 0.035 ), kc * 0.75 );
  col *= 1.0 - 0.22 * pore;
  col = mix( col, col * 0.75, dents * 0.6 );
  col = mix( col, C( 0.06, 0.035, 0.025 ), ck * 0.85 );
  s.albedo = col;
  s.height = 0.000012 * gnM( uv, vec2( 0.007 ), 13.0 ) - 0.00005 * ( 1.0 - late ) * ( 0.5 + thin ) - 0.0001 * pore - 0.0012 * ck + 0.00004 * fib - 0.00012 * dents;
  s.rough = 0.48 + 0.18 * thin + 0.14 * pore + 0.3 * ck - 0.06 * late + 0.04 * tone + 0.08 * dents;
  s.ao = 1.0 - 0.5 * ck;
}`,
    fin: { aoR: 0.003, aoS: 0.5, cavD: 0.2, cavL: 0.05, hr: [-0.0012, 0.0001] },
    mat: { props: { envMapIntensity: 0.9 } },
    wet: { porosity: 0.35, wetRough: 0.25 }, macro: [0.07, 0.08, 1 / 9],
  },

  // ------------------------------------------------------------------ rafters 椽 / 望板: smoke-darkened, duller
  wood_rafter: {
    res: [512, 1024], scale: [1, 1], wood: true,
    detail: 'wood',
    glsl: /* glsl */`
void recipe( vec2 uv, inout Surf s ) {
  float rings = floor( uScale.y * 90.0 + 0.5 );
  float ph = grainPhase( uv, rings, 2.5, vec2( 0.7, 0.25 ), 1.0 );
  float kc, kr; float kn = knots( uv, vec2( 0.5, 0.25 ), 0.15, 0.011, 3.0, kc, kr ); ph += 3.0 * kn;
  vec2 G = vec2( uv.x, ph / rings );
  float late = latewood( ph, 0.5, rings, 4.0 );
  float fib = fbmvM( G, vec2( 0.06, max( 0.0012, uTexel.y * 1.6 ) ), 3, 0.6, 5.0 );
  float ck = checks( G, vec2( 0.45, 0.06 ), 0.12, 0.0008, 7.0 );
  float soot = smoothstep( 0.3, 0.9, fbmvM( uv, vec2( 0.25, 0.2 ), 4, 0.55, 8.0 ) );
  vec3 col = mix( C( 0.275, 0.17, 0.08 ), C( 0.185, 0.108, 0.048 ), late * 0.5 );
  col *= 0.9 + 0.15 * fib;
  col *= mix( 1.0, 0.62, soot * 0.6 );
  col = mix( col, C( 0.1, 0.05, 0.03 ), kc * 0.7 );
  col = mix( col, C( 0.05, 0.03, 0.02 ), ck );
  s.albedo = col;
  s.height = - 0.00006 * ( 1.0 - late ) - 0.001 * ck + 0.00005 * kc + 0.00003 * fib;
  s.rough = 0.6 + 0.1 * soot + 0.3 * ck - 0.05 * late;
  s.ao = 1.0 - 0.5 * ck;
}`,
    fin: { aoR: 0.003, aoS: 0.5, cavD: 0.2, hr: [-0.001, 0.0001] },
    mat: { props: { envMapIntensity: 0.8 } }, macro: [0.08, 0.06, 1 / 7],
  },

  // ------------------------------------------------------------------ lattice / joinery: finer, hand-polished
  wood_lattice: {
    res: [512, 1024], scale: [0.5, 0.5], wood: true,
    detail: 'wood',
    glsl: /* glsl */`
void recipe( vec2 uv, inout Surf s ) {
  float rings = floor( uScale.y * 140.0 + 0.5 );
  float ph = grainPhase( uv, rings, 2.0, vec2( 0.5, 0.12 ), 1.0 );
  vec2 G = vec2( uv.x, ph / rings );
  float late = latewood( ph, 0.52, rings, 4.0 );
  float fib = fbmvM( G, vec2( 0.04, max( 0.0008, uTexel.y * 1.6 ) ), 3, 0.6, 5.0 );
  float pore = smoothstep( 0.72, 0.95, vnM( G, vec2( 0.012, max( 0.0007, uTexel.y * 1.5 ) ), 6.0 ) );
  float tone = fbmM( uv, vec2( 0.25, 0.2 ), 3, 0.5, 8.0 );
  float polish = smoothstep( 0.0, 0.8, fbmM( uv, vec2( 0.12, 0.08 ), 4, 0.5, 9.0 ) );
  vec3 col = mix( C( 0.34, 0.21, 0.095 ), C( 0.235, 0.138, 0.06 ), late * 0.55 );
  col *= 0.92 + 0.13 * fib;
  col *= 1.0 + 0.1 * tone;
  col *= 1.0 - 0.12 * pore;
  col = mix( col, col * 1.1, polish * 0.4 );
  s.albedo = col;
  s.height = 0.00001 * gnM( uv, vec2( 0.004 ), 11.0 ) - 0.00004 * ( 1.0 - late ) - 0.00006 * pore + 0.00002 * fib;
  s.rough = 0.42 - 0.08 * polish + 0.1 * pore - 0.03 * late;
}`,
    fin: { aoR: 0.002, aoS: 0.3, cavD: 0.1, hr: [-0.0001, 0.00003] },
    mat: { props: { envMapIntensity: 0.9 } }, macro: [0.05, 0.06, 1 / 5],
  },

  // ------------------------------------------------------------------ board panels 裙板 / 屏门 / 板壁
  wood_panel: {
    res: [2048, 2048], scale: [1, 1], wood: true,
    detail: 'wood',
    glsl: BOARD + /* glsl */`
void recipe( vec2 uv, inout Surf s ) {
  float nb = max( 1.0, floor( uScale.y / 0.25 + 0.5 ) );
  float bi = floor( uv.y * nb ); float bf = fract( uv.y * nb );
  float bw = uScale.y / nb;
  float ph = boardPhase( ( bf - 0.5 ) * bw, uv.x, bi, 150.0, 1.0 );
  ph += 0.3 * gnM( uv, vec2( 0.2, 0.03 ), 2.0 );
  float late = latewood( ph, 0.52, 4096.0, 4.0 );
  vec2 G = vec2( uv.x, uv.y + 0.004 * gnM( uv, vec2( 0.4, 0.1 ), 3.0 ) );
  float fib = fbmvM( G, vec2( 0.06, max( 0.0012, uTexel.y * 1.6 ) ), 3, 0.6, 5.0 );
  float pore = smoothstep( 0.72, 0.95, vnM( G, vec2( 0.02, max( 0.0012, uTexel.y * 1.5 ) ), 6.0 ) );
  float tint = hsh( vec2( bi, 9.0 ), 7.0 );
  float tone = fbmM( uv, vec2( 0.3, 0.25 ), 3, 0.5, 8.0 );
  float wear = smoothstep( 0.3, 0.85, fbmM( uv, vec2( 0.25, 0.15 ), 4, 0.55, 9.0 ) * 0.5 + 0.5 );
  vec3 col = mix( C( 0.32, 0.195, 0.085 ), C( 0.215, 0.127, 0.054 ), late * 0.5 );
  col *= ( 0.92 + 0.16 * tint ) * ( 0.92 + 0.13 * fib ) * ( 1.0 + 0.1 * tone );
  col = mix( col, sat( col * 1.18, 0.82 ), wear * 0.3 );
  col *= 1.0 - 0.14 * pore;
  float dE = min( bf, 1.0 - bf ) * bw;
  float seam = 1.0 - smoothstep( 0.0002, 0.0011, dE );
  col = mix( col, C( 0.07, 0.04, 0.028 ), seam * 0.85 );
  s.albedo = col;
  s.height = 0.00001 * gnM( uv, vec2( 0.006 ), 11.0 ) - 0.00004 * ( 1.0 - late ) - 0.00007 * pore - 0.0007 * seam + 0.00002 * fib;
  s.rough = 0.46 + 0.12 * wear + 0.1 * pore + 0.3 * seam - 0.04 * late;
  s.ao = 1.0 - 0.6 * seam;
}`,
    fin: { aoR: 0.003, aoS: 0.4, cavD: 0.15, hr: [-0.0007, 0.00003] },
    mat: { props: { envMapIntensity: 0.9 } }, macro: [0.06, 0.06, 1 / 6],
  },

  // ------------------------------------------------------------------ interior floorboards: aged waxed 杉木 (fir)
  // mostly rift / quarter-sawn (straight, parallel grain), a few low-contrast flat-sawn boards, +-15% tone per board
  wood_floor: {
    res: [2048, 4096], scale: [2, 2], wood: true,
    detail: 'wood', wear: { edge: 0, footAmt: 0, scratch: 0.5, polish: 1, pathTone: -0.12 },
    glsl: BOARD + /* glsl */`
void recipe( vec2 uv, inout Surf s ) {
  float nb = max( 1.0, floor( uScale.y / 0.22 + 0.5 ) );
  // r3: board widths vary (+-15 %): every board edge is shifted by its own random offset (periodic over the tile)
  float yb = uv.y * nb;
  float bi = floor( yb );
  float o0 = 0.3 * ( hsh( vec2( mod( bi, nb ), 31.0 ), 3.0 ) - 0.5 ), o1 = 0.3 * ( hsh( vec2( mod( bi + 1.0, nb ), 31.0 ), 3.0 ) - 0.5 );
  if ( yb < bi + o0 ) { bi -= 1.0; o1 = o0; o0 = 0.3 * ( hsh( vec2( mod( bi, nb ), 31.0 ), 3.0 ) - 0.5 ); }
  else if ( yb >= bi + 1.0 + o1 ) { bi += 1.0; o0 = o1; o1 = 0.3 * ( hsh( vec2( mod( bi + 1.0, nb ), 31.0 ), 3.0 ) - 0.5 ); }
  float bf = ( yb - bi - o0 ) / ( 1.0 + o1 - o0 );
  float bw = uScale.y / nb * ( 1.0 + o1 - o0 );
  bi = mod( bi, nb );
  // one butt joint per board row at a random position along U (all boards = one tile long)
  float jx = hsh( vec2( bi, 3.0 ), 2.0 );
  float ul = fract( uv.x - jx );
  float dJ = min( ul, 1.0 - ul ) * uScale.x;
  float id = bi;
  float xM = ( bf - 0.5 ) * bw;
  float flatS = step( 0.72, hsh( vec2( id, 4.0 ), 8.0 ) );
  // rift: straight parallel growth lines (slightly slanted to the board edge, gentle drift)
  float slant = ( hsh( vec2( id, 5.0 ), 9.0 ) - 0.5 ) * 0.02;
  float phR = ( xM + slant * ( ul - 0.5 ) * uScale.x + 0.0025 * gn( vec2( ul * 3.0 + id * 1.7, id * 0.37 + 0.5 ), vec2( 4096.0 ), 21.0 ) ) * 210.0 + id * 17.31;
  float phF = boardPhaseL( xM, ul, id, 170.0, 1.0 ) + 0.3 * gnM( uv, vec2( 0.15, 0.03 ), 2.0 );
  float ph = mix( phR, phF, flatS );
  float late = latewood( ph, 0.55, 4096.0, 4.0 );
  vec2 G = vec2( uv.x, uv.y + 0.002 * gnM( uv, vec2( 0.3, 0.05 ), 21.0 ) );
  float fib = fbmvM( G, vec2( 0.06, max( 0.0014, uTexel.y * 1.6 ) ), 3, 0.6, 22.0 );
  float pore = smoothstep( 0.74, 0.95, vnM( G, vec2( 0.03, max( 0.0014, uTexel.y * 1.5 ) ), 6.0 ) );
  float tint = hsh( vec2( id, 9.0 ), 7.0 );
  float grey = smoothstep( 0.7, 1.0, hsh( vec2( id, 4.5 ), 10.0 ) );
  float tone = fbmM( uv, vec2( 0.45, 0.2 ), 3, 0.5, 8.0 );
  float wear = smoothstep( 0.15, 0.85, fbmM( uv, vec2( 0.6, 0.3 ), 4, 0.55, 9.0 ) * 0.5 + 0.5 );
  float scr = 0.0;
  {
    VR v = vorM( uv, vec2( 0.09 ), 0.9, 13.0 );
    vec2 dirr = normalize( hsh2( v.id, 14.0 ) - 0.5 + 1e-3 );
    float dd = abs( dot( v.rel * v.cellM, vec2( - dirr.y, dirr.x ) ) );
    float along = abs( dot( v.rel * v.cellM, dirr ) );
    scr = ( 1.0 - smoothstep( 0.00015, 0.0006, dd ) ) * ( 1.0 - smoothstep( 0.01, 0.035, along ) ) * step( 0.6, hsh( v.id, 15.0 ) );
  }
  float dent = smoothstep( 0.8, 0.95, vnM( uv, vec2( 0.012 ), 16.0 ) ) * step( 0.6, vnM( uv, vec2( 0.25 ), 17.0 ) );
  // r3: waxed mid-brown fir (not salmon laminate): less saturated, figure contrast halved, +-10 % per board
  vec3 col = mix( C( 0.42, 0.312, 0.205 ), C( 0.38, 0.272, 0.172 ), late * 0.16 );
  col = mix( col, col * vec3( 0.88, 0.9, 0.93 ), grey * 0.45 );                  // a few older, greyer boards
  col *= ( 0.9 + 0.2 * tint ) * ( 1.0 + 0.05 * tone ) * ( 0.96 + 0.06 * fib );
  col = sat( col, 0.86 );
  col = mix( col, col * 0.86, wear * 0.25 );                                    // wax & grime build-up
  col *= 1.0 - 0.14 * pore;
  col = mix( col, col * 1.12 + 0.01, scr * 0.3 );
  col *= 1.0 - 0.18 * dent;
  float dE = min( bf, 1.0 - bf ) * bw;
  float seam = 1.0 - smoothstep( 0.0003, 0.0014, min( dE, dJ ) );
  float seamDirt = 1.0 - smoothstep( 0.0, 0.006, min( dE, dJ ) );               // wax / dirt packed along the joints
  float nU = max( 1.0, floor( uScale.x / 0.5 + 0.5 ) );
  float jxp = abs( fract( uv.x * nU + 0.5 ) - 0.5 ) * uScale.x / nU;
  float ny = abs( dE - 0.035 );
  float nail = 1.0 - smoothstep( 0.0018, 0.0028, length( vec2( jxp, ny ) ) );
  col *= 1.0 - 0.32 * seamDirt;
  col = mix( col, C( 0.10, 0.08, 0.07 ), nail * 0.85 );
  col = mix( col, C( 0.06, 0.04, 0.03 ), seam * 0.9 );
  s.albedo = col;
  s.height = 0.00001 * gnM( uv, vec2( 0.008 ), 11.0 ) - 0.00004 * ( 1.0 - late ) - 0.0001 * pore - 0.001 * seam - 0.00004 * scr - 0.0001 * nail - 0.00012 * dent
           + 0.0002 * ( tint - 0.5 ) * smoothstep( 0.0, 0.01, dE ) - 0.00015 * seamDirt + 0.00002 * fib;
  s.rough = 0.46 - 0.12 * wear + 0.1 * pore + 0.35 * seam + 0.08 * scr - 0.03 * late + 0.1 * nail + 0.08 * seamDirt;
  s.ao = 1.0 - 0.6 * seam;
}`,
    fin: { aoR: 0.003, aoS: 0.45, cavD: 0.15, hr: [-0.001, 0.0002] },
    mat: { props: { envMapIntensity: 0.9 } }, macro: [0.08, 0.1, 1 / 6],
  },

  // ------------------------------------------------------------------ weathered exterior timber
  wood_exterior: {
    res: [1024, 1024], scale: [1, 1], wood: true,
    detail: { preset: 'wood', scale: 1.6 },
    glsl: /* glsl */`
void recipe( vec2 uv, inout Surf s ) {
  float rings = floor( uScale.y * 70.0 + 0.5 );
  float ph = grainPhase( uv, rings, 3.0, vec2( 0.6, 0.2 ), 1.0 );
  float kc, kr; float kn = knots( uv, vec2( 0.5, 0.3 ), 0.2, 0.013, 3.0, kc, kr ); ph += 4.0 * kn;
  vec2 G = vec2( uv.x, ph / rings );
  float late = latewood( ph, 0.45, rings, 4.0 );
  float fib = fbmvM( G, vec2( 0.05, max( 0.0012, uTexel.y * 1.5 ) ), 4, 0.6, 5.0 );
  float ck = checks( G, vec2( 0.45, 0.05 ), 0.28, 0.0014, 7.0 );
  float ck2 = checks( G, vec2( 0.16, 0.02 ), 0.22, 0.0006, 17.0 );
  float stain = smoothstep( 0.45, 0.85, fbmvM( uv, vec2( 0.06, 0.35 ), 4, 0.55, 8.0 ) );
  float silver = smoothstep( 0.25, 0.75, fbmvM( uv, vec2( 0.35, 0.2 ), 4, 0.5, 9.0 ) );
  float lich = smoothstep( 0.74, 0.8, fbmvM( uv, vec2( 0.02 ), 4, 0.55, 10.0 ) ) * smoothstep( 0.45, 0.75, vnM( uv, vec2( 0.3 ), 11.0 ) );
  vec3 grey = C( 0.50, 0.475, 0.44 ), brown = C( 0.37, 0.30, 0.235 );
  vec3 col = mix( brown, grey, 0.35 + 0.6 * silver );
  col *= mix( 1.0, 0.72, late * 0.7 );
  col *= 0.88 + 0.2 * fib;
  col = mix( col, col * vec3( 0.68, 0.66, 0.64 ), stain * 0.5 );
  col = mix( col, C( 0.56, 0.58, 0.50 ), lich * 0.5 );
  col = mix( col, C( 0.13, 0.10, 0.08 ), kc * 0.6 );
  col = mix( col, C( 0.08, 0.065, 0.05 ), max( ck, ck2 * 0.6 ) * 0.9 );
  s.albedo = col;
  s.height = 0.00035 * late + 0.00015 * fib - 0.002 * ck - 0.0006 * ck2 + 0.00015 * kc + 0.00008 * lich;
  s.rough = 0.82 - 0.06 * late + 0.1 * ck;
  s.ao = 1.0 - 0.5 * max( ck, ck2 );
}`,
    fin: { aoR: 0.004, aoS: 0.7, cavD: 0.25, cavL: 0.1, hr: [-0.002, 0.0005] },
    wet: { porosity: 0.75, wetRough: 0.32 }, macro: [0.1, 0.06, 1 / 7],
  },

  // ------------------------------------------------------------------ 黄花梨 huanghuali (furniture)
  // fine, mostly straight honey-amber grain (quarter / rift stock), long darker colour streaks, rare soft 鬼脸 eyes;
  // interlocked fibre bands drive the anisotropy map => subtle chatoyant shimmer under a waxed satin finish
  wood_huanghuali: {
    res: [2048, 2048], scale: [0.5, 0.5], wood: true, aniso: true,
    detail: 'wood', wear: { edge: 0.85, scratch: 0.6, tint: [1.22, 1.16, 1.06], cavity: 0.7, cavTone: 0.72, cavRough: 0.12 },
    glsl: /* glsl */`
void recipe( vec2 uv, inout Surf s ) {
  // r3: fine, nearly straight quarter-sawn grain (no domain-warped 'crayon' squiggles), rare soft 鬼脸 eyes
  vec2 w = warpM( uv, vec2( 0.5, 0.12 ), 0.0012, 1.0 );
  float kc, kr; float kn = knots( uv, vec2( 0.5, 0.25 ), 0.09, 0.012, 3.0, kc, kr );   // rare, large 鬼脸
  float rings = floor( uScale.y * 300.0 + 0.5 );                      // ~3.3 mm mean ring spacing
  float ph = w.y * rings + 1.6 * fbmM( w, vec2( 0.5, 0.06 ), 3, 0.5, 2.0 ) + 0.35 * gnM( w, vec2( 0.06, 0.012 ), 4.0 ) + 0.08 * gnM( w, vec2( 0.02, 0.004 ), 5.0 ) + 6.0 * kn;
  float f = fract( ph );
  float rv = hsh( vec2( mod( floor( ph ), rings ), 3.0 ), 5.0 );
  float line = smoothstep( 0.74 + 0.12 * rv, 0.93, f ) * ( 1.0 - smoothstep( 0.95, 1.0, f ) ) * ( 0.25 + 0.75 * rv );
  float clus = smoothstep( 0.35, 0.75, fbmvM( vec2( uv.x, ph / rings ), vec2( 0.8, 0.02 ), 3, 0.5, 14.0 ) );   // lines come in clusters
  vec2 G = vec2( uv.x, ph / rings );
  float streak = smoothstep( 0.5, 0.86, fbmvM( G, vec2( 0.7, 0.014 ), 3, 0.55, 9.0 ) );
  float pale = smoothstep( 0.55, 0.9, fbmvM( G + 0.31, vec2( 0.9, 0.03 ), 3, 0.5, 10.0 ) );
  float eye = ( 1.0 - smoothstep( 0.6, 2.6, kr ) ) * smoothstep( 0.25, 0.7, kr ) * ( 0.5 + 0.5 * cos( kr * 5.0 ) );
  float pore = smoothstep( 0.66, 0.93, vnM( G, vec2( 0.0045, max( 0.0005, uTexel.y * 1.2 ) ), 7.0 ) );
  float tone = fbmM( uv, vec2( 0.3, 0.15 ), 3, 0.5, 8.0 );
  // r3: golden brown (#8f6638 mean), less orange; long darker colour ribbons carry the figure, ring lines stay fine
  vec3 honey = C( 0.64, 0.465, 0.27 ), amber = C( 0.55, 0.385, 0.205 ), dark = C( 0.33, 0.205, 0.105 );
  vec3 col = mix( honey, amber, s01( 0.5 + tone * 0.9 ) );
  col *= 1.0 + 0.05 * pale;
  col = mix( col, dark, clamp( line * ( 0.16 + 0.3 * clus ) + streak * 0.42 + eye * 0.22 + kc * 0.12, 0.0, 1.0 ) );
  col *= 1.0 - 0.12 * pore;
  col = sat( col, 0.84 ) * 0.97;
  s.albedo = col;
  s.height = 0.000005 * gnM( uv, vec2( 0.003 ), 11.0 ) - 0.000015 * pore - 0.000004 * line;
  s.rough = 0.4 + 0.05 * pore - 0.03 * line;
  s.aux = 0.5 + 0.2 * fbmM( G, vec2( 1.0, 0.008 ), 2, 0.5, 12.0 );   // fibre tilt bands (interlocked grain)
}`,
    fin: { aoR: 0.002, aoS: 0.2, cavD: 0.05, hr: [-0.00003, 0.00001] },
    mat: { physical: true, props: { clearcoat: 0.22, clearcoatRoughness: 0.35, envMapIntensity: 1.0, anisotropy: 0.4 } }, macro: [0.035, 0.05, 1 / 3],
  },

  // ------------------------------------------------------------------ 紫檀 zitan (furniture): near-black purple-brown, hair-fine grain, polished
  wood_zitan: {
    res: [2048, 2048], scale: [0.5, 0.5], wood: true, aniso: true,
    detail: 'wood', wear: { edge: 0.7, scratch: 0.7, tint: [1.4, 1.25, 1.15], cavity: 0.6, cavTone: 0.75, cavRough: 0.12 },
    glsl: /* glsl */`
void recipe( vec2 uv, inout Surf s ) {
  float rings = floor( uScale.y * 900.0 + 0.5 );
  vec2 w = warpM( uv, vec2( 0.3, 0.06 ), 0.0015, 1.0 );
  float ph = w.y * rings + 6.0 * fbmM( w, vec2( 0.4, 0.04 ), 3, 0.5, 2.0 ) + 0.4 * gnM( w, vec2( 0.05, 0.006 ), 3.0 );
  float f = fract( ph );
  float rv = hsh( vec2( mod( floor( ph ), rings ), 1.0 ), 4.0 );
  float hair = smoothstep( 0.78, 0.95, f ) * ( 1.0 - smoothstep( 0.95, 1.0, f ) ) * ( 0.3 + 0.7 * rv );
  vec2 G = vec2( uv.x, ph / rings );
  float crab = smoothstep( 0.6, 0.95, vnM( G, vec2( 0.005, max( 0.0005, uTexel.y * 1.2 ) ), 3.0 ) );   // 牛毛纹 pores
  float band = smoothstep( 0.4, 0.8, fbmvM( G, vec2( 0.6, 0.01 ), 3, 0.5, 6.0 ) );
  VR gv = vorM( uv, vec2( 0.0035 ), 0.9, 5.0 );
  float gold = step( hsh( gv.id, 6.0 ), 0.012 ) * smoothstep( 0.3, 0.08, gv.f1 );   // 金星 flecks
  float tone = fbmM( uv, vec2( 0.2, 0.1 ), 3, 0.5, 8.0 );
  // r3: near-black purple-brown (~0.16/0.09/0.08 sRGB), 牛毛纹 hairlines a little lighter and browner, pores DARKER
  // (never red); 金星 flecks only as a faint sparkle in the roughness, not as albedo dots; satin wax 0.35-0.5
  vec3 col = mix( C( 0.15, 0.085, 0.078 ), C( 0.19, 0.11, 0.095 ), band * 0.55 + 0.25 * s01( 0.5 + tone ) );
  col = mix( col, C( 0.235, 0.15, 0.12 ), hair * 0.4 );
  col *= 1.0 - 0.3 * crab;
  col = mix( col, C( 0.26, 0.19, 0.13 ), gold * 0.12 );
  s.albedo = col;
  s.height = 0.000004 * gnM( uv, vec2( 0.003 ), 11.0 ) - 0.000008 * crab;
  s.rough = 0.38 + 0.1 * crab - 0.12 * gold - 0.03 * hair;
  s.aux = 0.5 + 0.12 * fbmM( G, vec2( 1.0, 0.006 ), 2, 0.5, 13.0 );
}`,
    fin: { aoR: 0.002, aoS: 0.15, cavD: 0.05, hr: [-0.00002, 0.00001] },
    mat: { physical: true, props: { clearcoat: 0.18, clearcoatRoughness: 0.3, envMapIntensity: 1.0, anisotropy: 0.15 } }, macro: [0.035, 0.05, 1 / 3],
  },

  // ------------------------------------------------------------------ 榉木 Suzhou jumu: reddish, subtle 宝塔纹 cathedral figure + ray flecks
  // flat-sawn boards 0.25 m wide (two per 0.5 m tile), ring-porous earlywood bands, oiled
  wood_jumu: {
    res: [4096, 2048], scale: [1.0, 0.5], wood: true, aniso: true,
    detail: 'wood', wear: { edge: 0.8, scratch: 0.6, tint: [1.22, 1.15, 1.07], cavity: 0.65, cavTone: 0.74, cavRough: 0.12 },
    glsl: BOARD + /* glsl */`
// 宝塔纹 cathedral figure: the saw cut runs out of the log slowly along the board (long linear ramp of the cut
// depth z => stacked arches), with a short return per tile period; staggered per board (no rows of 'eyes')
float boardPhaseJ( float xM, float uvx, float id, float ringsPerM, float s ) {
  float d = 0.05 + 0.06 * hsh( vec2( id, 2.0 ), s );
  float t = fract( uvx + hsh( vec2( id, 6.0 ), s ) );
  float saw = t < 0.82 ? t / 0.82 : ( 1.0 - t ) / 0.18;
  saw = saw * saw * ( 3.0 - 2.0 * saw ) * 0.25 + saw * 0.75;
  float z = d + 0.055 * saw + 0.004 * gn( vec2( uvx * 9.0, id * 2.1 + 0.5 ), vec2( 9.0, 4096.0 ), s + 4.0 );
  float c = ( hsh( vec2( id, 1.0 ), s ) - 0.5 ) * 0.18 + 0.03 * gn( vec2( uvx * 2.0, id + 0.5 ), vec2( 2.0, 4096.0 ), s + 5.0 );
  float x = xM - c;
  return sqrt( x * x + z * z ) * ringsPerM;
}
void recipe( vec2 uv, inout Surf s ) {
  float nb = max( 1.0, floor( uScale.y / 0.25 + 0.5 ) );
  float bi = floor( uv.y * nb ); float bf = fract( uv.y * nb );
  float bw = uScale.y / nb;
  float ph = boardPhaseJ( ( bf - 0.5 ) * bw, uv.x, bi, 150.0, 1.0 );
  ph += 0.3 * gnM( uv, vec2( 0.25, 0.03 ), 2.0 );
  float late = latewood( ph, 0.5, 4096.0, 5.0 );
  vec2 G = vec2( uv.x, uv.y + 0.003 * gnM( uv, vec2( 0.4, 0.06 ), 3.0 ) );
  float f = fract( ph );
  float poreBand = 1.0 - smoothstep( 0.0, 0.2, f );                      // ring-porous: pores just after each boundary
  float pore = smoothstep( 0.6, 0.92, vnM( G, vec2( 0.006, max( 0.0006, uTexel.y * 1.3 ) ), 8.0 ) ) * ( 0.3 + 0.7 * poreBand );
  VR v = vorM( uv, vec2( 0.008, 0.0022 ), 0.9, 6.0 );
  float fl = ( 1.0 - smoothstep( 0.12, 0.3, abs( v.rel.y ) ) ) * ( 1.0 - smoothstep( 0.25, 0.5, abs( v.rel.x ) ) ) * step( 0.72, hsh( v.id, 7.0 ) );
  float tint = hsh( vec2( bi, 9.0 ), 7.0 );
  float tone = fbmM( uv, vec2( 0.25, 0.12 ), 3, 0.5, 9.0 );
  vec3 col = mix( C( 0.585, 0.385, 0.26 ), C( 0.48, 0.295, 0.18 ), late * 0.4 );
  col *= ( 0.94 + 0.12 * tint ) * ( 1.0 + 0.08 * tone );
  col = mix( col, col * 1.12 + 0.01, fl * 0.35 );
  col *= 1.0 - 0.14 * pore;
  s.albedo = col;
  s.height = 0.000006 * gnM( uv, vec2( 0.004 ), 11.0 ) - 0.000025 * pore - 0.000015 * ( 1.0 - late );
  s.rough = 0.44 + 0.08 * pore - 0.04 * late + 0.04 * fl;
  s.aux = 0.5 + 0.1 * fbmM( vec2( uv.x, ph / 150.0 ), vec2( 1.0, 0.01 ), 2, 0.5, 13.0 );
}`,
    fin: { aoR: 0.002, aoS: 0.2, cavD: 0.06, hr: [-0.0002, 0.00001] },
    mat: { physical: true, props: { clearcoat: 0.12, clearcoatRoughness: 0.4, envMapIntensity: 1.0, anisotropy: 0.2 } }, macro: [0.035, 0.05, 1 / 3],
  },

  // ------------------------------------------------------------------ bamboo cane (U along cane; V around)
  wood_bamboo: {
    res: [1024, 512], scale: [1, 1], wood: true,
    detail: { preset: 'wood', scale: 0.7 },
    glsl: /* glsl */`
void recipe( vec2 uv, inout Surf s ) {
  float nN = max( 1.0, floor( uScale.x / 0.32 + 0.5 ) );
  float k = floor( uv.x * nN );
  float j = ( hsh( vec2( mod( k, nN ), 1.0 ), 1.0 ) - 0.5 ) * 0.25;
  float fu = fract( uv.x * nN ) - 0.5 - j;
  float dn = fu * uScale.x / nN;
  float node = exp( - dn * dn / ( 0.003 * 0.003 ) );
  float ridge = exp( - ( dn - 0.003 ) * ( dn - 0.003 ) / ( 0.0012 * 0.0012 ) );
  float scar = 1.0 - smoothstep( 0.0, 0.0018, abs( dn + 0.0025 ) );
  float fib = fbmvM( uv, vec2( 0.2, 0.002 ), 3, 0.6, 2.0 );
  float spot = smoothstep( 0.76, 0.84, fbmvM( uv, vec2( 0.02, 0.012 ), 4, 0.55, 3.0 ) );
  float tone = fbmM( uv, vec2( 0.3, 0.2 ), 3, 0.5, 4.0 );
  float age = smoothstep( 0.2, 0.8, fbmvM( uv, vec2( 0.4, 0.3 ), 3, 0.5, 5.0 ) );
  vec3 col = mix( C( 0.62, 0.53, 0.34 ), C( 0.54, 0.50, 0.36 ), age * 0.6 );
  col *= 0.92 + 0.12 * fib + 0.08 * tone;
  col = mix( col, C( 0.44, 0.37, 0.24 ), node * 0.55 );
  col = mix( col, C( 0.30, 0.25, 0.17 ), scar * 0.6 );
  col = mix( col, C( 0.33, 0.29, 0.21 ), spot * 0.5 );
  s.albedo = col;
  s.height = 0.0006 * node + 0.0005 * ridge - 0.0003 * scar + 0.00002 * fib;
  s.rough = 0.38 + 0.15 * spot + 0.1 * scar - 0.05 * node;
}`,
    fin: { aoR: 0.003, aoS: 0.4, cavD: 0.2, hr: [-0.0003, 0.0012] },
    wet: { porosity: 0.2, wetRough: 0.2 }, macro: [0.05, 0.05, 1 / 5],
  },
};
