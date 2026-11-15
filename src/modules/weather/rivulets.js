// 水痕 (r3b) — rivulets and wet run-off where water actually runs, drawn as DEFERRED DECALS on the core
// prepass depth (ctx.env.uniforms.uSceneDepth): each decal is a box around a real surface; its fragments
// rebuild the world position of the opaque surface behind the pixel, test it against the box and the
// surface orientation (from depth derivatives), and lay a thin water film over it: darker, glossy (Fresnel
// sky / lamp reflection) with slow glints sliding down. No module geometry is touched or needed.
//   * walls: under every wall coping drip line (walls_coping, hall_frame_coping) on EXPOSED faces, inside the
//     materials library's own run-off streak mask (src/materials/deperf.js GRIME (a), replicated exactly: same
//     hash, value noise, coordinates and rain-occlusion tests), so the water runs in the grey-green dirt
//     streaks the plaster already shows; the dirty lip right under the coping stays dry.
//   * tree trunks (layout.SPECIMENS trees, radius from the collision cylinders): stemflow, a few wet channels
//     meandering down the bark (water the crown collects), strongest on the side facing the wind.
//   * rock drip lips (registered by rockery, source 'rockery'): a wet channel converging onto the lip above it.
// In 雨歇 the film stays (damp, no flow) and slowly dries with the drip clock. One instanced mesh, one program,
// TAA transient layer (the glints move).
import * as THREE from 'three';
import { HASH_GLSL, LIGHT_GLSL, OCC_GLSL, GUST_GLSL, DEPTH_GLSL } from './common.js';

const VS = /* glsl */`
attribute vec4 aC;   // centre xyz (leaf: the tip), type (0 wall, 1 trunk, 2 rock lip, 3 leaf tip)
attribute vec4 aA;   // wall: outward normal xz, half-length, half-height | trunk / rock: lean xz (m per m), radius, half-height
attribute vec4 aB;   // wall: half-depth, seed, -, - | trunk: trunk radius, seed, base y, - | rock: -, seed, lip y, - | leaf: dir x, seed, -, dir z
varying vec3 vW;
varying vec4 vC, vA, vB;
void main() {
  vec3 c = aC.xyz;
  vec3 wp;
  if ( aC.w < 0.5 ) {
    vec3 n = vec3( aA.x, 0.0, aA.y ), t = vec3( - aA.y, 0.0, aA.x );
    wp = c + t * ( position.x * aA.z ) + vec3( 0.0, position.y * aA.w, 0.0 ) + n * ( position.z * aB.x );
  } else {
    float h = position.y * aA.w;
    wp = c + vec3( position.x * aA.z + aA.x * h, h, position.z * aA.z + aA.y * h );
    if ( aC.w > 2.5 ) wp += vec3( - aB.x * 0.17, 0.05, - aB.w * 0.17 );   // leaf: box reaches back up the blade
  }
  vW = wp; vC = aC; vA = aA; vB = aB;
  gl_Position = projectionMatrix * viewMatrix * vec4( wp, 1.0 );
}`;

const FS = /* glsl */`
${HASH_GLSL}
${LIGHT_GLSL}
${OCC_GLSL}
${GUST_GLSL}
${DEPTH_GLSL}
uniform float uT, uFlow, uFilm, uPixelAngle, uDbg;
varying vec3 vW;
varying vec4 vC, vA, vB;
// materials library value noise (patch.js mlN = mlVN( p * cells + cells * 1.37 ); wxH / wxVN are the same hash)
float mlN( vec2 p, float cells ) { return wxVN( p * cells + cells * 1.37 ); }
// radiance a thin water film reflects along r (overcast sky above, dark wet surroundings below)
vec3 envRefl( vec3 r ) {
  float up = clamp( r.y, 0.0, 1.0 );
  vec3 sky = mix( uSkyHorizon, uSkyZenith, sqrt( up ) );
  return mix( uFogColor * 0.25 + uSkyHorizon * 0.12, sky, smoothstep( -0.05, 0.25, r.y ) );
}
// lamp highlights on the film (Blinn lobe, soft-capped)
vec3 lampSpec( vec3 p, vec3 n, vec3 v, float shin ) {
  vec3 sum = vec3( 0.0 );
  for ( int i = 0; i < ${16}; i ++ ) {
    if ( i >= uLampCount ) break;
    vec3 d = uLampPos[ i ].xyz - p;
    float r2 = dot( d, d );
    float win = clamp( 1.0 - r2 * uLampPos[ i ].w, 0.0, 1.0 ); win *= win;
    vec3 l = d * inversesqrt( r2 + 1e-6 );
    vec3 h = normalize( l - v );
    float nl = max( dot( n, l ), 0.0 );
    sum += uLampCol[ i ] * ( win * nl * pow( max( dot( n, h ), 0.0 ), shin ) * ( shin + 8.0 ) / 25.0 / ( r2 + 0.06 ) );
  }
  float m = max( sum.r, max( sum.g, sum.b ) );
  return m > 1e-4 ? sum * ( 3.0 * ( 1.0 - exp( - m / 3.0 ) ) / m ) : sum;
}
// a meandering rivulet line in a column lattice (cell cw m along x): returns (core, glint)
vec2 rivulet( float x, float y, float cw, float salt, float speed, float pix ) {
  float ic = floor( x / cw );
  float h1 = wxH( vec2( ic, salt ) ), h2 = wxH( vec2( ic + 3.7, salt * 1.3 ) ), h3 = wxH( vec2( salt, ic * 0.37 ) );
  if ( h3 < 0.35 ) return vec2( 0.0 );                         // not every column carries a rivulet
  float xc = ( ic + 0.2 + 0.6 * h1 ) * cw + 0.012 * sin( y * 6.3 + h2 * 6.28 ) + 0.005 * sin( y * 17.0 + h1 * 9.0 );
  float w = 0.0018 + 0.0025 * h2;
  float d = abs( x - xc );
  float core = ( 1.0 - smoothstep( w, w + pix * 0.7, d ) ) * min( 1.0, ( w * 2.0 ) / max( pix, 1e-5 ) + 0.25 );
  float halo = 1.0 - smoothstep( w, w * 4.0 + pix, d );      // the wet margin the trickle keeps damp
  // beads of water sliding down the trickle (period ~0.25-0.6 m)
  float per = 0.25 + 0.35 * h2;
  float ph = fract( ( y + uT * speed * ( 0.7 + 0.6 * h1 ) ) / per + h3 * 7.0 );
  float bead = smoothstep( 0.0, 0.08, ph ) * ( 1.0 - smoothstep( 0.08, 0.32, ph ) );
  return vec2( max( core, halo * 0.35 ), core * bead );
}
void main() {
  vec3 rd = vW - cameraPosition;
  float fd = length( rd ); rd /= max( fd, 1e-5 );
  float D = sceneRayDist( rd );
  if ( D > 1e5 ) discard;
  vec3 P = cameraPosition + rd * D;
  // surface normal from the depth derivatives (reject depth discontinuities)
  vec3 dx = dFdx( P ), dy = dFdy( P );
  vec3 N = cross( dx, dy );
  float nl = length( N );
  if ( nl < 1e-9 ) discard;
  N /= nl;
  if ( dot( N, rd ) > 0.0 ) N = - N;
  float pix = D * uPixelAngle;
  if ( max( length( dx ), length( dy ) ) > pix * 12.0 ) discard;
  vec3 c = vC.xyz;
  float film = 0.0, core = 0.0, glint = 0.0, darkK = 1.0;
  // shading normal: analytic where the surface is known (wall plane, trunk radial), else the depth normal
  // (depth derivatives are FACETED on low-poly trunks: their creases would show as glossy stripes)
  vec3 Ns = N;
  float type = vC.w;
  if ( type < 0.5 ) {
    // ------------------------------------------------ wall face under a coping
    vec3 n = vec3( vA.x, 0.0, vA.y ), t = vec3( - vA.y, 0.0, vA.x );
    vec3 q = P - c;
    if ( abs( dot( q, t ) ) > vA.z || abs( q.y ) > vA.w || abs( dot( q, n ) ) > vB.x ) discard;
    float gVert = 1.0 - smoothstep( 0.45, 0.85, abs( N.y ) );
    if ( gVert < 0.01 || dot( N, n ) < 0.5 ) discard;
    Ns = n;
    // --- the materials library's run-off streak mask (deperf.js GRIME (a)), same inputs
    vec2 gH = N.xz / max( length( N.xz ), 1e-4 );
    vec2 tgS = vec2( - gH.y, gH.x ) * gVert;
    float hOut2 = min( rainOccHeight( P.xz + gH * 0.45 * gVert ), rainOccHeight( P.xz + gH * 0.6 * gVert - tgS * 0.05 ) );
    float openS = ( 1.0 - smoothstep( 0.03, 0.35, hOut2 - P.y ) ) * step( 0.5, uRainOccValid );
    if ( openS < 0.01 ) discard;
    vec2 tg = vec2( - gH.y, gH.x );
    float hc = dot( P.xz, tg ) + ( 1.0 - gVert ) * dot( P.xz, vec2( 0.37, 0.61 ) );
    float g1 = mlN( vec2( hc * 0.55, P.y * 0.05 ), 32.0 ), g2 = mlN( vec2( hc * 2.1, P.y * 0.11 ), 32.0 ), g3 = mlN( vec2( hc * 6.5, P.y * 0.31 ), 64.0 );
    float hIn = rainOccHeight( P.xz - gH * 0.06 );
    float dt = hIn - P.y;
    float st = g1 * 0.6 + g2 * 0.28 + g3 * 0.12;
    float len = 0.4 + 2.4 * mlN( vec2( hc * 0.4, 7.3 ), 32.0 );
    float streak = ( 1.0 - smoothstep( 0.0, len, dt ) ) * smoothstep( 0.54, 0.8, st );
    // water runs from just below the dirty lip (dt > ~0.12 m) down the streak and thins out toward its end
    streak *= smoothstep( 0.08, 0.2, dt ) * ( 1.0 - smoothstep( 6.0, 8.0, dt ) ) * gVert * openS;
    if ( streak < 0.02 ) discard;
    film = streak;
    vec2 rv = rivulet( hc, P.y, 0.07, vB.y, 0.35, pix );
    core = rv.x * smoothstep( 0.25, 0.6, streak );
    glint = rv.y * smoothstep( 0.25, 0.6, streak );
  } else if ( type < 1.5 ) {
    // ------------------------------------------------ stemflow on a trunk
    darkK = 0.7;
    vec3 q = P - c;
    vec2 ax = q.xz - vA.xy * q.y;                     // distance from the (leaning) trunk axis
    float r = length( ax );
    if ( abs( q.y ) > vA.w || r > vA.z ) discard;
    vec2 rad = ax / max( r, 1e-4 );
    if ( dot( normalize( N.xz + vec2( 1e-5 ) ), rad ) < 0.25 ) discard;
    float yb = P.y - vB.z;                            // height above the root flare
    float th = atan( ax.y, ax.x );
    float arc = th * vB.x;
    // windward side carries more (rain driven onto the bark), the lee side only the crown's stemflow
    float wind = 0.55 + 0.45 * dot( rad, - normalize( uWind.xy + vec2( 1e-4, 0.0 ) ) );
    float vert = smoothstep( 0.05, 0.4, yb ) * ( 1.0 - smoothstep( vA.w * 1.6, vA.w * 2.0, yb ) );
    // a few distinct stemflow channels (2-4 around a trunk): one per ~0.22 m of girth with p = 0.55, each
    // 1.5-3.5 cm wide, meandering slowly down the bark furrows
    float mq = arc + 0.03 * sin( yb * 2.3 + vB.y ) + 0.012 * sin( yb * 7.1 + vB.y * 1.7 );
    float ic = floor( mq / 0.22 );
    float hc1 = wxH( vec2( ic, vB.y ) ), hc2 = wxH( vec2( ic + 7.7, vB.y * 0.37 ) );
    float cwid = 0.015 + 0.02 * hc2;
    float dch = abs( mq - ( ic + 0.25 + 0.5 * hc1 ) * 0.22 );
    float band = step( hc2, 0.55 ) * ( 1.0 - smoothstep( cwid * 0.5, cwid, dch ) ) * smoothstep( 0.2, 0.6, mlN( vec2( mq * 0.7, yb * 0.15 ), 16.0 ) + 0.25 );
    film = vert * band * wind * 0.8;
    vec2 rv = rivulet( mq, P.y, 0.11, vB.y, 0.18, pix );
    core = rv.x * vert * band;
    glint = rv.y * vert * band;
    Ns = normalize( vec3( rad.x, 0.0, rad.y ) );
  } else if ( type > 2.5 ) {
    // ------------------------------------------------ water running down a leaf blade (banana) to its dripping tip
    // the film follows the local steepest descent on the blade (from the depth normal) and converges onto the
    // registered tip; steep / hanging parts of the blade shed the water and carry no channel
    darkK = 0.45;
    if ( N.y < 0.35 ) discard;
    vec3 g = normalize( vec3( 0.0, -1.0, 0.0 ) + N * N.y );   // downhill on the surface
    vec3 dq = c - P;                                           // toward the tip
    float along = dot( dq, g );
    float lat = length( dq - g * along );
    if ( along < -0.015 || along > 0.3 || abs( dq.y ) > 0.2 ) discard;
    float mea = 0.004 * sin( along * 38.0 + vB.y ) * smoothstep( 0.02, 0.12, along );
    float w = 0.004 + 0.03 * smoothstep( 0.0, 0.28, along );
    film = ( 1.0 - smoothstep( w * 0.45, w, abs( lat - mea ) ) ) * ( 1.0 - smoothstep( 0.18, 0.3, along ) ) * 0.7;
    float cw = 0.0012 + 0.0014 * smoothstep( 0.0, 0.25, along );
    core = ( 1.0 - smoothstep( cw, cw + pix * 0.7, abs( lat - mea ) ) ) * min( 1.0, cw * 2.0 / max( pix, 1e-5 ) + 0.3 ) * ( 1.0 - smoothstep( 0.15, 0.28, along ) );
    // beads gathering and sliding toward the tip
    float ph = fract( ( along + uT * 0.07 ) / 0.075 + vB.y * 0.13 );
    glint = core * smoothstep( 0.0, 0.1, ph ) * ( 1.0 - smoothstep( 0.1, 0.35, ph ) );
  } else {
    // ------------------------------------------------ wet channel converging onto a rock drip lip
    vec3 q = P - c;
    float ly = P.y - vB.z;                            // height above the lip
    if ( ly < - 0.03 || ly > vA.w * 2.0 || length( q.xz ) > vA.z ) discard;
    if ( uDbg > 0.5 ) { gl_FragColor = vec4( 0.4, 0.0, 0.4, 0.5 ); return; }
    // lateral coordinate across the view (no depth-derived normal: on a low-poly rock it is faceted / blocky)
    vec2 tg = normalize( vec2( - rd.z, rd.x ) + vec2( 1e-5, 0.0 ) );
    float lt = dot( q.xz, tg );
    Ns = normalize( vec3( - rd.x, 0.25, - rd.z ) );
    float wch = 0.02 + 0.09 * smoothstep( 0.0, vA.w * 1.6, ly );
    float mea = 0.025 * sin( ly * 9.0 + vB.y ) * smoothstep( 0.02, 0.2, ly );
    float ch = 1.0 - smoothstep( wch * 0.55, wch, abs( lt - mea ) );
    film = ch * ( 1.0 - smoothstep( vA.w * 1.2, vA.w * 2.0, ly ) ) * smoothstep( -0.03, 0.01, ly );
    vec2 rv = rivulet( lt - mea + 0.035, P.y, 0.07, vB.y, 0.3, pix );
    core = rv.x * film;
    glint = rv.y * film;
  }
  film = clamp( film * uFilm, 0.0, 1.0 );
  if ( film + core < 0.01 ) discard;
  // film shading: water F0 0.02, reflection of the overcast sky / lamps; flowing trickles are glossier
  vec3 v = rd;
  float cosv = clamp( dot( Ns, - v ), 0.0, 1.0 );
  float F = 0.03 + 0.97 * pow( 1.0 - cosv, 5.0 );
  float Fr = min( F, 0.45 );                       // a damp, rough film never turns into a mirror rim
  vec3 R = reflect( v, Ns );
  // a damp streak is a rough film (soft sheen of the whole sky); a running trickle is a sharp mirror line
  vec3 envSoft = mix( uSkyHorizon, uSkyZenith, 0.35 ) * smoothstep( -0.4, 0.3, R.y + Ns.y * 0.5 );
  vec3 env = envRefl( R );
  float flow = uFlow;
  vec3 spec = envSoft * Fr * 0.4 * film + env * min( F, 0.7 ) * 1.3 * core + lampSpec( P, Ns, v, 90.0 ) * ( 0.05 * film + 0.3 * core ) * F * 12.0;
  // sliding beads catch the sky (and the lamps) as small bright glints
  spec += ( env * 0.14 + lampSpec( P, Ns, v, 30.0 ) * 0.4 ) * glint * flow;
  // wet plaster / bark / stone darkens where water runs (on top of the library's overall damp)
  float dark = ( 0.26 * film + 0.24 * core ) * darkK;
  // premultiplied: result = spec + scene * (1 - dark)
  gl_FragColor = vec4( spec, clamp( dark, 0.0, 0.5 ) );
}`;

export function buildRivulets(ctx, root, shared) {
  const { layout } = ctx;
  const occ = ctx.rainOcc;
  if (!occ) return null;
  const heightAt = (x, z) => { const h = occ.heightAt(x, z); return h > -99 ? h : layout.groundHeight(x, z); };
  const inst = [];   // [cx, cy, cz, type, a0, a1, a2, a3, b0, b1, b2, b3]
  const r = ctx.rand(4747);
  // ------------------------------------------------ walls: coping drip lines
  let wallSegs = 0;
  for (const line of ctx.registry.eaves || []) {
    if (!/coping/.test(line.source || '')) continue;
    const pts = line.points;
    // merge collinear runs into boxes up to ~4 m long
    let i0 = 0;
    while (i0 < pts.length - 1) {
      let i1 = i0 + 1;
      const a = pts[i0];
      while (i1 < pts.length - 1) {
        const b = pts[i1 + 1];
        const len = Math.hypot(b.x - a.x, b.z - a.z);
        if (len > 4) break;
        const m = pts[i1];
        // deviation of the middle point from the chord
        const dx = b.x - a.x, dz = b.z - a.z;
        const dev = Math.abs((m.x - a.x) * dz - (m.z - a.z) * dx) / Math.max(len, 1e-4);
        if (dev > 0.04 || Math.abs(b.y - a.y) > 0.3) break;
        i1++;
      }
      const b = pts[i1];
      i0 = i1;
      const dx = b.x - a.x, dz = b.z - a.z;
      const len = Math.hypot(dx, dz);
      if (len < 0.3) continue;
      const tx = dx / len, tz = dz / len;
      let nx = -tz, nz = tx;
      const mx = (a.x + b.x) / 2, mz = (a.z + b.z) / 2, top = Math.max(a.y, b.y);
      // the wall is on the side whose rain-occlusion height is higher (coping above it): normal points away
      const hp = heightAt(mx + nx * 0.2, mz + nz * 0.2), hn = heightAt(mx - nx * 0.2, mz - nz * 0.2);
      if (hp > hn) { nx = -nx; nz = -nz; }
      const gy = Math.min(heightAt(mx + nx * 0.4, mz + nz * 0.4), top - 0.3);
      if (top - gy < 0.4) continue;
      // box from the drip line 0.4 m into the wall (the face sits behind the coping overhang), ground to coping
      const hd = 0.22, cx = mx - nx * 0.18, cz = mz - nz * 0.18;
      const hh = (top - gy) / 2 + 0.05;
      inst.push([cx, (top + gy) / 2, cz, 0, nx, nz, len / 2 + 0.05, hh, hd, 1 + Math.floor(r() * 9000), 0, 0]);
      wallSegs++;
    }
  }
  // ------------------------------------------------ tree trunks
  const cyl = [];
  for (const o of ctx.collision?.obstSrc || []) {
    const g = o.geometry;
    if (!g || g.type !== 'CylinderGeometry') continue;
    if (!g.boundingBox) g.computeBoundingBox();
    const bb = g.boundingBox;
    cyl.push({ x: (bb.min.x + bb.max.x) / 2, z: (bb.min.z + bb.max.z) / 2, r: g.parameters.radiusTop, y0: bb.min.y, y1: bb.max.y });
  }
  const TREE = /^(willow|maple|magnolia|osmanthus|plum|crapemyrtle|hackberry|ginkgo|camphor|wingnut|pine|loquat|crabapple|pomegranate|wintersweet|elm|paulownia|pagoda|sophora|persimmon|bamboo_no)$/;
  let trunks = 0;
  for (const S of layout.SPECIMENS || []) {
    if (!TREE.test(S.sp)) continue;
    const [px, pz] = S.pos;
    let best = null;
    for (const c of cyl) { const d = Math.hypot(c.x - px, c.z - pz); if (d < 0.7 && (!best || d < best.d)) best = { ...c, d }; }
    if (!best) continue;
    const trunkR = Math.max(0.05, best.r - 0.06);
    const base = S.baseY ?? best.y0 + 0.2;
    // under a roof: no stemflow
    if (heightAt(best.x + trunkR + 0.15, best.z) > base + 2.8) continue;
    const H = Math.min(2.6, (S.height || 6) * 0.45);
    const lean = S.lean || [0, 0];
    const lk = 0.35 * (S.height || 6) / Math.max(S.height || 6, 1) ;   // lean offset per metre of height (approx.)
    const R = trunkR + 0.14 + Math.hypot(lean[0], lean[1]) * 0.1;
    inst.push([best.x + lean[0] * lk * H / 2, base + H / 2, best.z + lean[1] * lk * H / 2, 1, lean[0] * lk, lean[1] * lk, R, H / 2 + 0.05, trunkR, 1 + Math.floor(r() * 9000), base, 0]);
    trunks++;
  }
  // ------------------------------------------------ rock drip lips
  let lips = 0;
  const lipPts = [];
  for (const e of ctx.registry.drips || []) if (/rock/.test(e.source || '')) for (const p of e.points || []) lipPts.push(p);
  for (let i = lipPts.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); const t = lipPts[i]; lipPts[i] = lipPts[j]; lipPts[j] = t; }
  const lipList = [];
  for (const p of lipPts.slice(0, 160)) {
    if (heightAt(p.x, p.z) > p.y + 0.6) continue;   // under a roof
    lipList.push([+p.x.toFixed(2), +p.y.toFixed(2), +p.z.toFixed(2)]);
    const hh = 0.22 + 0.12 * r();
    inst.push([p.x, p.y + hh, p.z, 2, 0, 0, 0.28, hh + 0.04, 0, 1 + Math.floor(r() * 9000), p.y, 0]);
    lips++;
  }
  // ------------------------------------------------ banana leaf tips (plants registers the real tips)
  let leaves = 0;
  const bananas = (layout.SPECIMENS || []).filter((S) => S.sp === 'banana');
  for (const e of ctx.registry.drips || []) {
    if (!/banana|芭蕉/.test(e.source || '')) continue;
    for (const p of e.points || []) {
      let best = null;
      for (const S of bananas) { const d = Math.hypot(p.x - S.pos[0], p.z - S.pos[1]); if (d < 3.5 && (!best || d < best.d)) best = { S, d }; }
      if (!best || best.d < 0.15 || leaves >= 240) continue;
      const dx = (p.x - best.S.pos[0]) / best.d, dz = (p.z - best.S.pos[1]) / best.d;
      inst.push([p.x, p.y, p.z, 3, 0, 0, 0.26, 0.17, dx, 1 + Math.floor(r() * 9000), 0, dz]);
      leaves++;
    }
  }
  if (!inst.length) return null;

  const box = new THREE.BoxGeometry(2, 2, 2);
  const g = new THREE.InstancedBufferGeometry();
  g.index = box.index;
  g.setAttribute('position', box.getAttribute('position'));
  const aC = new Float32Array(inst.length * 4), aA = new Float32Array(inst.length * 4), aB = new Float32Array(inst.length * 4);
  inst.forEach((v, i) => { aC.set(v.slice(0, 4), i * 4); aA.set(v.slice(4, 8), i * 4); aB.set(v.slice(8, 12), i * 4); });
  g.setAttribute('aC', new THREE.InstancedBufferAttribute(aC, 4));
  g.setAttribute('aA', new THREE.InstancedBufferAttribute(aA, 4));
  g.setAttribute('aB', new THREE.InstancedBufferAttribute(aB, 4));
  g.instanceCount = inst.length;
  const P = ctx.params;
  const uniforms = { ...shared, uFlow: { value: 1 }, uFilm: { value: P.has('wxfilm') ? Number(P.get('wxfilm')) : 1 }, uDbg: { value: P.get('wxrivdbg') === '1' ? 1 : 0 } };
  const m = new THREE.ShaderMaterial({
    uniforms, vertexShader: VS, fragmentShader: FS,
    transparent: true, depthWrite: false, depthTest: false, side: THREE.BackSide,
    blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
  });
  const mesh = new THREE.Mesh(g, m);
  mesh.name = 'rainRivulets';
  mesh.renderOrder = 30;   // on the surfaces: before every falling particle
  ctx.tag(mesh, { noAO: true, noRainOcc: true, noShadow: true, noReflect: true });
  mesh.frustumCulled = false;
  mesh.userData.taaLayer = P.get('wxrivtaa') !== '0';   // A/B: ?wxrivtaa=0 keeps it in the accumulation
  root.add(mesh);
  const info = { walls: wallSegs, trunks, lips, leaves };
  if (ctx.params.get('wxdebug') === '1') info.lipXYZ = lipList;
  return {
    mesh, info,
    update(dt, t, env) {
      // the film thins as the garden dries in 雨歇 (wetness 1 -> 0.74); trickles flow only while it rains
      const wet = THREE.MathUtils.smoothstep(env.wetness ?? 1, 0.6, 0.95);
      // and with the weather's own drying clock (drips.dryT: seconds since the rain stopped)
      const dry = Math.exp(-(ctx.weather?.drips?.dryT ?? 0) / 240);
      uniforms.uFilm.value = (P.has('wxfilm') ? Number(P.get('wxfilm')) : 1) * (0.45 + 0.55 * wet) * (0.55 + 0.45 * Math.min(1, env.rain * 2)) * (0.3 + 0.7 * dry);
      uniforms.uFlow.value = THREE.MathUtils.smoothstep(env.rain, 0.02, 0.3);
      mesh.visible = uniforms.uFilm.value > 0.01 && shared.uUseDepth.value > 0.5;
    },
  };
}
