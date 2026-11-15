// lookdev/bark2fam.js — the other bark families stage 3 needs, built with the bark2 method (r7_s3_bark2):
//   PINE2   plated (黑松 black pine): thick dark-grey plates of stacked scales on a warped cell network, deep stepped
//           fissures exposing reddish-brown inner bark, scales flaking off (reddish patches), little lichen
//   SMOOTH2 smooth grey (鸡爪槭 maple, also magnolia / osmanthus / loquat / wintersweet): thin smooth grey bark with
//           faint vertical striation, horizontal lenticels, shallow wrinkles, mottled tone, crustose lichen, algae film
//   WARTY2  smooth grey + corky warts and short corky ridges (朴树 hackberry)
// No client photo for these: built from the species' known bark, judged on the same trunk / ball lookdev.
// Class codes: 40 plate / bark surface  41 fissure wall  42 fissure bottom  43 lenticel  44 wart / cork  45 lichen
//   46 inner (flaked) layer  36 debris
import { BARK2_LIB } from './bark2.js';

// ============================================================================================ PINE (plated)
export const BARK_PINE2 = {
  name: 'bark_pine2', label: '黑松树皮 v2', tile: 0.6, seed: 11, baseStrips: 16, species: 'pine',
  lib: BARK2_LIB,
  base: /* glsl */`
void base( vec2 uv, out float h, out float cls, out float tone, out float extra ) {
  vec2 pm = barkWarp( uv ); vec2 uvw = pm / uTile;
  float jg = jagField( uvw ) * 1.0;
  float so = 0.5 + 0.5 * fbmM( uvw, vec2( 0.003, 0.02 ), 2, 720u, 0.5 );
  Hit H; H.carve = 0.0; H.u = 0.0; H.eMin = 1e3; H.id = 0.0; H.pop = 0;
  // plate columns: long vertical fissures 60 mm apart (120-400 mm long, 8-20 mm openings, to 22 mm deep, stepped walls)
  lensPop( uv, pm, ivec2( 9, 3 ), 1, 2, 0.97, vec2( 0.06, 0.2 ), vec2( 0.006, 0.014 ), vec3( 1.2, 1.8, 0.025 ),
           0.0, 0.35, vec2( 1.6, 3.0 ), 0.75, jg, so, 721u, 1, H );
  // cross fissures cutting the columns into plates (partial, tilted, 30-90 mm long, to 16 mm deep)
  lensPop( uv, pm, ivec2( 12, 8 ), 2, 1, 0.85, vec2( 0.02, 0.05 ), vec2( 0.004, 0.009 ), vec3( 1.4, 2.2, 0.02 ),
           1.5708, 0.7, vec2( 1.4, 2.4 ), 0.75, jg, so, 722u, 3, H );
  float cv = H.carve, u = H.u;
  float pr = 0.5 + 0.5 * fbmM( uvw, vec2( 0.05, 0.09 ), 2, 704u, 0.5 );     // plate-scale thickness / tone zones
  float top = 0.026 + ( pr - 0.5 ) * 0.004 + 0.005 * smoothstep( 0.0, 0.025, H.eMin );
  float knob = terrace( clamp( fbmM( uvw, vec2( 0.025, 0.04 ), 3, 709u, 0.55 ) + 0.2, 0.0, 1.0 ) * 3.0, 1.0, 0.5 + 0.5 * nM( uvw, vec2( 0.008, 0.012 ), 710u ), 0.45 ) / 3.0;
  top += 0.003 * knob;
  // stacked scales on the plate: independent thresholded noises 20 / 10 / 5 / 2.5 mm, lifted rims; flaked = inner layer
  vec2 sq = uvw + 0.002 * vec2( nM( uvw, vec2( 0.004, 0.006 ), 710u ), nM( uvw + 0.5, vec2( 0.004, 0.006 ), 711u ) ) / uTile;
  float n1 = fbmM( sq, vec2( 0.02, 0.03 ), 3, 712u, 0.55 ) + 0.2 * nM( sq, vec2( 0.003 ), 713u );
  float nf = fbmM( sq + 0.41, vec2( 0.012, 0.018 ), 3, 723u, 0.55 ) + 0.2 * nM( sq, vec2( 0.002 ), 724u );
  float n2 = fbmM( sq, vec2( 0.01, 0.016 ), 3, 714u, 0.55 ) + 0.2 * nM( sq, vec2( 0.0015 ), 715u );
  float n3 = fbmM( sq, vec2( 0.005, 0.008 ), 3, 716u, 0.55 ) + 0.2 * nM( sq, vec2( 0.0009 ), 717u );
  float n4 = fbmM( sq, vec2( 0.0025, 0.004 ), 2, 718u, 0.55 );
  float sc = 0.0012 * smoothstep( - 0.03, 0.01, n1 ) + 0.0008 * smoothstep( 0.0, 0.03, n2 ) + 0.0005 * smoothstep( 0.02, 0.05, n3 ) + 0.00025 * smoothstep( 0.04, 0.07, n4 );
  float rim = smoothstep( - 0.03, - 0.01, n1 ) * ( 1.0 - smoothstep( - 0.01, 0.04, n1 ) ) + smoothstep( 0.0, 0.012, n2 ) * ( 1.0 - smoothstep( 0.012, 0.04, n2 ) );
  float flaked = smoothstep( 0.33, 0.36, nf );                   // the outer scale layer is gone here (~15 %): reddish inner layer
  float bump = fbmM( sq, vec2( 0.002, 0.003 ), 3, 719u, 0.55 );
  float crust = sc + 0.00035 * rim + 0.00025 * bump - 0.0006 * flaked;
  float inF = smoothstep( 0.0, 0.002, cv );
  float wallTex = 0.0005 * fbmM( uvw, vec2( 0.002, 0.008 ), 2, 720u, 0.5 ) + 0.4 * sc;
  h = top + mix( crust, wallTex, inF ) - cv;
  float depth = clamp( cv / 0.022, 0.0, 0.999 );
  cls = cv > 0.0008 ? ( u > 0.8 && cv > 0.005 ? 42.0 : 41.0 ) : ( flaked > 0.5 ? 46.0 : 40.0 );
  tone = clamp( 0.4 * pr + 0.35 * smoothstep( 0.0, 0.03, n2 ) + 0.25 * smoothstep( 0.02, 0.05, n3 ), 0.0, 0.999 );
  extra = depth;
}`,
  steps: [
    { name: 'debris', fines: { f0: 0.0002, concave: 0.4, talus: 0.9, rate: 0.1, cls: 36, cover: 0.0007, passes: [[4, 20], [2, 30], [1, 40]] } },
  ],
  ao: { rMicro: 0.0006, rMax: 0.025 },
  look: /* glsl */`
void look( vec2 uv, vec4 s, vec4 ao, vec3 n, out vec3 alb, out float rough ) {
  int c = int( s.g + 0.5 ); float t = s.b, x = extraOf( s.a );
  vec2 uvw = barkWarp( uv ) / uTile;
  float mott = fbmM( uvw, vec2( 0.006, 0.01 ), 3, 931u, 0.55 ), zone = fbmM( uvw, vec2( 0.1, 0.2 ), 2, 932u, 0.5 );
  float cvx = clamp( - ao.b / 0.0005, 0.0, 1.0 );
  // black pine: dark grey weathered scales, some lighter ash-grey, warm grey-brown underneath
  vec3 outer = mix( vec3( 0.045, 0.042, 0.04 ), vec3( 0.085, 0.08, 0.074 ), clamp( t + 0.3 * zone, 0.0, 1.0 ) );
  outer *= 0.8 + 0.4 * ( 0.5 + 0.5 * mott );
  outer = mix( outer, vec3( 0.14, 0.13, 0.12 ), 0.3 * cvx );    // worn, ashy crests
  vec3 inner = mix( vec3( 0.12, 0.06, 0.038 ), vec3( 0.16, 0.085, 0.055 ), t ) * ( 0.85 + 0.3 * ( 0.5 + 0.5 * mott ) );
  vec3 wall = mix( vec3( 0.1, 0.055, 0.036 ), vec3( 0.07, 0.045, 0.033 ), x );
  vec3 col; rough = 0.93;
  if ( c == 40 ) col = outer;
  else if ( c == 46 ) col = inner;
  else if ( c == 41 ) col = mix( mix( outer, wall, smoothstep( 0.0, 0.3, x ) ), wall * 0.7, smoothstep( 0.5, 0.95, x ) );
  else if ( c == 42 ) col = wall * 0.6;
  else col = vec3( 0.07, 0.05, 0.04 );
  float lich = smoothstep( 0.25, 0.3, fbmM( uvw, vec2( 0.01, 0.014 ), 3, 933u, 0.55 ) + 0.6 * zone - 0.35 ) * ( 1.0 - smoothstep( 0.1, 0.3, x ) );
  col = mix( col, vec3( 0.18, 0.19, 0.15 ), 0.8 * lich * step( 40.0, s.g ) * step( s.g, 40.5 ) );
  col *= mix( 1.0, ao.r, 0.6 );
  alb = col;
}`,
  ball: { mapping: 'uv', R: 0.6 / Math.PI, repU: 2, repV: 1 },
};

// ============================================================================================ SMOOTH GREY (+ warty)
const SMOOTH_BASE = (warts) => /* glsl */`
void base( vec2 uv, out float h, out float cls, out float tone, out float extra ) {
  vec2 pm = uv * uTile; vec2 uvw = uv;
  // thin smooth bark: very gentle undulation (stretched along the stem), faint vertical striation, shallow wrinkles
  float und = 0.0008 * fbmM( uvw, vec2( 0.06, 0.15 ), 3, 801u, 0.5 );
  float stri = 1.0 - abs( fbmM( uvw, vec2( 0.0025, 0.03 ), 3, 802u, 0.5 ) );
  float wr = 1.0 - abs( fbmM( uvw, vec2( 0.03, 0.004 ), 2, 803u, 0.5 ) );        // horizontal wrinkles (growth rings)
  float skin = fbmM( uvw, vec2( 0.0012, 0.0018 ), 3, 804u, 0.5 );                // fine skin texture
  float band = smoothstep( 0.2, 0.5, fbmM( uvw, vec2( 0.2, 0.05 ), 2, 805u, 0.5 ) );   // wrinkles only in bands (under old branch collars)
  h = 0.01 + und - 0.00008 * smoothstep( 0.85, 0.98, stri ) - 0.00018 * smoothstep( 0.93, 0.99, wr ) * band
      + 0.00006 * skin;
  cls = 40.0; extra = 0.0;
  // lenticels: short horizontal raised dashes (1.5-5 mm x 0.4-0.8 mm), lighter, slight central slit
  ivec2 lid; float lf = cellF1( uvw, vec2( 0.006, 0.006 ), 806u, lid );
  vec2 lc = ( vec2( lid ) + rnd2( lid, 806u ) ) / vec2( frq( vec2( 0.006 ) ) );
  vec2 ld = ( uvw - lc ); ld -= floor( ld + 0.5 ); ld *= uTile;
  float ll = mix( 0.0008, 0.0026, rnd( lid, 807u ) ), lw = mix( 0.0002, 0.0004, rnd( lid, 808u ) );
  float lr = length( vec2( ld.x / ll, ld.y / lw ) );
  float len = ( rnd( lid, 809u ) < 0.7 ? 1.0 : 0.0 ) * ( 1.0 - smoothstep( 0.8, 1.0, lr ) );
  h += 0.00018 * len - 0.00012 * len * ( 1.0 - smoothstep( 0.0, 0.35, abs( ld.y ) / lw ) ) * step( lr, 0.7 );
  if ( len > 0.5 ) cls = 43.0;
#if ${warts ? 1 : 0}
  // corky warts and short corky ridges (hackberry): rough, layered bumps 3-12 mm, in clusters
  ivec2 wid; float wf = cellF1( uvw, vec2( 0.014, 0.02 ), 810u, wid );
  float clus = smoothstep( - 0.1, 0.3, fbmM( uvw, vec2( 0.08, 0.12 ), 2, 811u, 0.5 ) );
  float wr0 = mix( 0.15, 0.4, rnd( wid, 812u ) ) * ( 0.8 + 0.4 * nM( uvw, vec2( 0.002, 0.003 ), 813u ) );
  float wart = ( rnd( wid, 814u ) < 0.55 * clus ? 1.0 : 0.0 ) * ( 1.0 - smoothstep( wr0 * 0.8, wr0, wf ) );
  float wh = mix( 0.0012, 0.003, rnd( wid, 815u ) );
  float corky = clamp( terrace( clamp( 1.0 - wf / max( wr0, 1e-3 ), 0.0, 1.0 ), 3.0, 0.5 + 0.5 * nM( uvw, vec2( 0.0015 ), 816u ), 0.4 ), 0.0, 1.0 );
  if ( wart > 0.0 ) h += wart * ( wh * pow( corky, 0.6 ) + 0.0004 * fbmM( uvw, vec2( 0.0012, 0.0015 ), 3, 817u, 0.55 ) );
  if ( wart > 0.5 ) { cls = 44.0; extra = 0.0; }
#endif
  tone = clamp( 0.5 + 0.5 * fbmM( uvw, vec2( 0.03, 0.05 ), 3, 818u, 0.5 ), 0.0, 0.999 );
}`;
const SMOOTH_STEPS = [
  // crustose lichen: flat patches with crisp lobed outlines and a slight thickness (very common on smooth bark)
  { name: 'lichen', field: /* glsl */`
void main() {
  ivec2 px = ivec2( gl_FragCoord.xy ); vec4 s = texelFetch( tS, px, 0 );
  vec2 uv = ( vec2( px ) + 0.5 ) / float( uN );
  float zone = fbmM( uv, vec2( 0.1, 0.15 ), 3, 830u, 0.5 );
  float m = fbmM( uv, vec2( 0.012, 0.015 ), 4, 831u, 0.55 ) + 0.06 * nM( uv, vec2( 0.002 ), 832u ) + 0.9 * zone - 0.42;
  if ( m > 0.0 && int( s.g + 0.5 ) != 44 ) { s.r += 0.00006 + 0.00004 * smoothstep( 0.0, 0.08, m ); s.g = 45.0; s.b = fract( 0.5 + 2.1 * zone + 0.4 * m ); }
  gl_FragColor = s;
}` },
];
const SMOOTH_LOOK = (base) => /* glsl */`
void look( vec2 uv, vec4 s, vec4 ao, vec3 n, out vec3 alb, out float rough ) {
  int c = int( s.g + 0.5 ); float t = s.b;
  float mott = fbmM( uv, vec2( 0.008, 0.014 ), 3, 841u, 0.55 ), big = fbmM( uv, vec2( 0.12, 0.2 ), 2, 842u, 0.5 );
  vec3 g = vec3( ${base} ) * ( 0.75 + 0.5 * t ) * ( 0.88 + 0.24 * ( 0.5 + 0.5 * mott ) );
  g = mix( g, g * vec3( 0.86, 1.02, 0.8 ), 0.5 * smoothstep( 0.0, 0.4, big ) );   // greenish algae film in zones
  vec3 col = g; rough = 0.8;
  if ( c == 43 ) col = g * vec3( 1.25, 1.18, 1.05 ) + vec3( 0.02, 0.015, 0.008 );     // lenticels: paler, warmer
  else if ( c == 44 ) { col = mix( vec3( 0.16, 0.14, 0.12 ), vec3( 0.23, 0.21, 0.19 ), clamp( 0.5 + 0.5 * mott, 0.0, 1.0 ) ); rough = 0.95; }   // cork
  else if ( c == 45 ) { col = mix( vec3( 0.25, 0.26, 0.235 ), vec3( 0.19, 0.22, 0.155 ), t ); col *= 0.9 + 0.2 * ( 0.5 + 0.5 * mott ); rough = 0.95; }   // lichen: whitish / pale green-grey
  float cvx = clamp( - ao.b / 0.0003, 0.0, 1.0 ), ccv = clamp( ao.b / 0.0003, 0.0, 1.0 );
  col *= 1.0 + 0.1 * cvx - 0.15 * ccv;
  col *= mix( 1.0, ao.r, 0.5 );
  alb = col;
}`;
export const BARK_SMOOTH2 = {
  name: 'bark_smooth2', label: '光滑灰树皮 v2 (鸡爪槭)', tile: 0.6, seed: 13, baseStrips: 8, species: 'maple',
  lib: BARK2_LIB, base: SMOOTH_BASE(false), steps: SMOOTH_STEPS, ao: { rMicro: 0.0005, rMax: 0.01 },
  look: SMOOTH_LOOK('0.115, 0.115, 0.1'),
  ball: { mapping: 'uv', R: 0.6 / Math.PI, repU: 2, repV: 1 },
};
export const BARK_WARTY2 = {
  name: 'bark_warty2', label: '朴树树皮 v2', tile: 0.6, seed: 17, baseStrips: 8, species: 'hackberry',
  lib: BARK2_LIB, base: SMOOTH_BASE(true), steps: SMOOTH_STEPS, ao: { rMicro: 0.0005, rMax: 0.012 },
  look: SMOOTH_LOOK('0.15, 0.145, 0.135'),
  ball: { mapping: 'uv', R: 0.6 / Math.PI, repU: 2, repV: 1 },
};

export const BARK2_FAMILIES = { pine2: BARK_PINE2, smooth2: BARK_SMOOTH2, warty2: BARK_WARTY2 };
