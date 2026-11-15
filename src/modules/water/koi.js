// 锦鲤 — procedural koi: fusiform body + fins, one InstancedMesh (single draw call).
// MeshStandardMaterial patched with onBeforeCompile:
//   vertex: carangiform tail undulation (wave amplitude grows toward the tail), turn bending,
//           pectoral/pelvic paddling, refraction wobble from the shared ripple field;
//   fragment: per-fish procedural patterns (kohaku, tancho, sanke, showa, ogon, platinum,
//           chagoi, asagi), scale reticulation, translucent rayed fins, eyes;
//           underwater compositing: light attenuated on its way down, alpha = (1-F)*T(view path),
//           so the fish read through the turbid water and fade with depth.
// Drawn right after the water surface (opaque list, higher renderOrder, custom blending).
import * as THREE from 'three';
import { signedDistPolygon } from '../../core/util.js';

// ----------------------------------------------------------------------------- geometry
function cr(table, s) { // Catmull-Rom through [s, v] pairs
  const n = table.length;
  if (s <= table[0][0]) return table[0][1];
  if (s >= table[n - 1][0]) return table[n - 1][1];
  let i = 0; while (table[i + 1][0] < s) i++;
  const p0 = table[Math.max(0, i - 1)], p1 = table[i], p2 = table[i + 1], p3 = table[Math.min(n - 1, i + 2)];
  const t = (s - p1[0]) / (p2[0] - p1[0]);
  const t2 = t * t, t3 = t2 * t;
  return 0.5 * (2 * p1[1] + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3);
}
const HT = [[0, 0.0], [0.004, 0.014], [0.012, 0.024], [0.035, 0.040], [0.07, 0.060], [0.12, 0.083], [0.19, 0.103], [0.28, 0.118], [0.37, 0.121], [0.47, 0.111], [0.57, 0.090], [0.66, 0.064], [0.73, 0.046], [0.80, 0.035], [0.82, 0.034]];
const HB = [[0, 0.0], [0.004, 0.013], [0.012, 0.022], [0.035, 0.037], [0.07, 0.054], [0.12, 0.072], [0.19, 0.088], [0.28, 0.099], [0.37, 0.102], [0.47, 0.094], [0.57, 0.074], [0.66, 0.051], [0.73, 0.037], [0.80, 0.030], [0.82, 0.029]];
const HW = [[0, 0.0], [0.004, 0.017], [0.012, 0.028], [0.035, 0.050], [0.07, 0.070], [0.12, 0.090], [0.19, 0.105], [0.28, 0.112], [0.37, 0.110], [0.47, 0.097], [0.57, 0.075], [0.66, 0.050], [0.73, 0.032], [0.80, 0.020], [0.82, 0.019]];
const YC = [[0, -0.012], [0.1, -0.006], [0.3, 0.0], [0.82, 0.004]];

function buildKoiGeometry() {
  const pos = [], nor = [], aK = [], aF = [], idx = [];
  const push = (p, n, k, f) => { pos.push(p[0], p[1], p[2]); nor.push(n[0], n[1], n[2]); aK.push(k[0], k[1], k[2], k[3]); aF.push(f[0], f[1], f[2]); return pos.length / 3 - 1; };

  // ---- body (closed tube, smooth normals, no seam)
  const S = [0.0, 0.004, 0.012, 0.024, 0.04, 0.06, 0.085, 0.115, 0.15, 0.19, 0.235, 0.285, 0.335, 0.385, 0.435, 0.485, 0.535, 0.585, 0.63, 0.675, 0.715, 0.75, 0.78, 0.805, 0.82];
  const M = 22;
  const bodyStart = 0;
  const bpos = [];
  const se = (v, e) => Math.sign(v) * Math.pow(Math.abs(v), e);
  for (let i = 0; i < S.length; i++) {
    const s = S[i], x = 0.5 - s;
    const ht = cr(HT, s), hb = cr(HB, s), hw = cr(HW, s), yc = cr(YC, s);
    if (i === 0) { bpos.push([[x, yc, 0], 0, 0]); continue; }
    const ring = [];
    for (let j = 0; j < M; j++) {
      const ph = (j / M) * Math.PI * 2;
      const c = Math.cos(ph), sn = Math.sin(ph);
      const e = sn > 0 ? 0.86 : 0.8;            // fuller, slightly squarish sections
      const z = hw * se(c, e), y = yc + (sn > 0 ? ht : hb) * se(sn, e);
      ring.push([[x, y, z], c, sn]);
    }
    bpos.push(ring);
  }
  // vertices
  const vid = [];
  vid.push(push(bpos[0][0], [1, 0, 0], [0, 0, 0, 0], [0, 0, 0]));
  for (let i = 1; i < S.length; i++) {
    const row = [];
    for (let j = 0; j < M; j++) { const [p, c, sn] = bpos[i][j]; row.push(push(p, [0, 0, 0], [S[i], c, sn, 0], [0, 0, 0])); }
    vid.push(row);
  }
  // tail cap point
  const sEnd = S[S.length - 1];
  const capId = push([0.5 - sEnd - 0.004, cr(YC, sEnd), 0], [-1, 0, 0], [sEnd, 0, 0, 0], [0, 0, 0]);
  for (let j = 0; j < M; j++) { const j1 = (j + 1) % M; idx.push(vid[0], vid[1][j1], vid[1][j]); }
  for (let i = 1; i < S.length - 1; i++) for (let j = 0; j < M; j++) {
    const j1 = (j + 1) % M; const a = vid[i][j], b = vid[i][j1], c = vid[i + 1][j], d = vid[i + 1][j1];
    idx.push(a, b, c, b, d, c);
  }
  const last = vid[S.length - 1];
  for (let j = 0; j < M; j++) { const j1 = (j + 1) % M; idx.push(last[j], last[j1], capId); }
  // smooth normals for the body part
  const nb = pos.length / 3;
  const acc = new Float32Array(nb * 3);
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t], b = idx[t + 1], c = idx[t + 2];
    const ax = pos[a * 3], ay = pos[a * 3 + 1], az = pos[a * 3 + 2];
    const ux = pos[b * 3] - ax, uy = pos[b * 3 + 1] - ay, uz = pos[b * 3 + 2] - az;
    const vx = pos[c * 3] - ax, vy = pos[c * 3 + 1] - ay, vz = pos[c * 3 + 2] - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const k of [a, b, c]) { acc[k * 3] += nx; acc[k * 3 + 1] += ny; acc[k * 3 + 2] += nz; }
  }
  for (let k = bodyStart; k < nb; k++) {
    const l = Math.hypot(acc[k * 3], acc[k * 3 + 1], acc[k * 3 + 2]) || 1;
    nor[k * 3] = acc[k * 3] / l; nor[k * 3 + 1] = acc[k * 3 + 1] / l; nor[k * 3 + 2] = acc[k * 3 + 2] / l;
  }
  // ensure outward winding (normal at mid-body top should point +y)
  {
    const k = vid[10][Math.round(M / 4)];
    if (nor[k * 3 + 1] < 0) {
      for (let t = 0; t < idx.length; t += 3) { const tmp = idx[t + 1]; idx[t + 1] = idx[t + 2]; idx[t + 2] = tmp; }
      for (let q = 0; q < nb * 3; q++) nor[q] = -nor[q];
    }
  }

  // ---- fins: two-sided sheets. grid(u,v) -> position; part id; finU (0 base..1 edge); ray coordinate
  const sheet = (nu, nv, fn, part, sAt, side = 0) => {
    for (const flip of [false, true]) {
      const base = pos.length / 3;
      const P = [];
      for (let i = 0; i <= nu; i++) for (let j = 0; j <= nv; j++) {
        const u = i / nu, v = j / nv;
        const r = fn(u, v);
        P.push(r);
      }
      // normals from grid derivatives (fallback: overall sheet normal where the grid collapses)
      const c00 = P[0].p, c10 = P[nu * (nv + 1)].p, c01 = P[nv].p, c11 = P[nu * (nv + 1) + nv].p;
      const d1 = [c11[0] - c00[0], c11[1] - c00[1], c11[2] - c00[2]], d2 = [c10[0] - c01[0], c10[1] - c01[1], c10[2] - c01[2]];
      let gn = [d1[1] * d2[2] - d1[2] * d2[1], d1[2] * d2[0] - d1[0] * d2[2], d1[0] * d2[1] - d1[1] * d2[0]];
      { const gl = Math.hypot(...gn) || 1; gn = gn.map((q) => -q / gl); }   // (du+dv)x(du-dv) = -2 du x dv
      for (let i = 0; i <= nu; i++) for (let j = 0; j <= nv; j++) {
        const g = (ii, jj) => P[Math.min(nu, Math.max(0, ii)) * (nv + 1) + Math.min(nv, Math.max(0, jj))].p;
        const du = [g(i + 1, j)[0] - g(i - 1, j)[0], g(i + 1, j)[1] - g(i - 1, j)[1], g(i + 1, j)[2] - g(i - 1, j)[2]];
        const dv = [g(i, j + 1)[0] - g(i, j - 1)[0], g(i, j + 1)[1] - g(i, j - 1)[1], g(i, j + 1)[2] - g(i, j - 1)[2]];
        let n = [du[1] * dv[2] - du[2] * dv[1], du[2] * dv[0] - du[0] * dv[2], du[0] * dv[1] - du[1] * dv[0]];
        const l = Math.hypot(...n);
        if (l < 1e-10) { n = gn.slice(); if (n[0] * gn[0] + n[1] * gn[1] + n[2] * gn[2] < 0) n = n.map((q) => -q); }
        else n = n.map((q) => q / l);
        if (n[0] * gn[0] + n[1] * gn[1] + n[2] * gn[2] < 0) n = n.map((q) => -q);   // consistent side
        n = n.map((q) => q * (flip ? -1 : 1));
        const r = P[i * (nv + 1) + j];
        push(r.p, n, [r.s ?? sAt, 0, 0, part], [r.fu, r.ray, side]);
      }
      for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
        const a = base + i * (nv + 1) + j, b = a + 1, c = a + (nv + 1), d = c + 1;
        if (!flip) idx.push(a, c, b, b, c, d); else idx.push(a, b, c, b, d, c);
      }
    }
  };
  // dorsal fin (part 1): along the back s 0.34..0.66, tallest in front
  sheet(10, 3, (u, v) => {
    const s = 0.34 + 0.32 * u;
    const h = 0.072 * Math.pow(1 - u, 0.7) * (0.35 + 0.65 * Math.min(1, u * 9)) + 0.025 * u;
    const y0 = cr(YC, s) + cr(HT, s) - 0.006;
    return { p: [0.5 - s - 0.45 * h * v, y0 + h * v, 0], s, fu: v, ray: u * 9 };
  }, 1, 0.5);
  // anal fin (part 4)
  sheet(4, 2, (u, v) => {
    const s = 0.66 + 0.08 * u;
    const h = 0.05 * Math.pow(1 - u, 0.5) * (0.4 + 0.6 * Math.min(1, u * 6));
    const y0 = cr(YC, s) - cr(HB, s) + 0.005;
    return { p: [0.5 - s - 0.5 * h * v, y0 - h * v, 0], s, fu: v, ray: u * 5 };
  }, 4, 0.7);
  // caudal fin (part 5): forked, spreading lobes
  sheet(7, 10, (u, v) => {
    const vv = v * 2 - 1;
    const sEndV = 0.80 + 0.105 + 0.085 * Math.pow(Math.abs(vv), 1.25);
    const s = 0.795 + (sEndV - 0.795) * u;
    const hh = 0.032 + 0.115 * Math.pow(u, 0.85);
    return { p: [0.5 - s, cr(YC, 0.8) + vv * hh, 0], s, fu: u, ray: vv * 7 };
  }, 5, 0.9);
  // paired fins: fan in a local frame, then oriented
  const pairFin = (sAt, len, spread, attachV, yaw, pitch, roll, part) => {
    for (const side of [-1, 1]) {
      const ht = cr(HT, sAt), hb = cr(HB, sAt), hw = cr(HW, sAt), yc = cr(YC, sAt);
      const root = new THREE.Vector3(0.5 - sAt, yc + (attachV > 0 ? ht : hb) * attachV, side * hw * Math.sqrt(1 - attachV * attachV) * 0.92);
      const m = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(roll * side, yaw * side, pitch, 'YXZ'));
      sheet(5, 6, (u, v) => {
        const a = (v * 2 - 1) * spread;
        const rr = len * u * (1 - 0.55 * (a / spread) * (a / spread)) * (0.92 + 0.08 * Math.cos(a * 3));
        const local = new THREE.Vector3(-Math.cos(a) * rr, 0, side * Math.sin(a) * rr * 0.9 + side * 0.006);
        local.applyMatrix4(m).add(root);
        return { p: [local.x, local.y, local.z], s: sAt, fu: u, ray: a * 14 };
      }, part, sAt, side);
    }
  };
  pairFin(0.21, 0.2, 0.55, -0.45, 0.6, 0.28, 0.38, 2);   // pectorals: large rounded paddles
  pairFin(0.47, 0.085, 0.42, -0.85, 0.35, 0.40, 0.5, 3);  // pelvics

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('aK', new THREE.Float32BufferAttribute(aK, 4));
  g.setAttribute('aF', new THREE.Float32BufferAttribute(aF, 3));
  g.setIndex(idx);
  g.computeBoundingSphere();
  return g;
}

// ----------------------------------------------------------------------------- shaders
const V_PARS = /* glsl */`
attribute vec4 aK;      // s, lateral, vertical, part
attribute vec3 aF;      // finU, ray, side
attribute vec4 aI0;     // tail phase, amplitude, curvature (local), pectoral phase
attribute vec4 aI1;     // pattern type, seed, metal, size (m)
uniform sampler2D tKoiSlope; uniform float uKoiTile; uniform float uWaterYK;
varying vec4 vK; varying vec3 vF; varying vec4 vI1; varying vec3 vKW;
float koiF( float s ) {
  float env = 0.010 + 0.105 * pow( smoothstep( 0.08, 1.0, s ), 1.35 );
  float sw = aI0.y * env * sin( 6.2831853 * s / 0.92 - aI0.x );
  float bend = -0.5 * aI0.z * ( s - 0.36 ) * ( s - 0.36 );
  return sw + bend;
}`;
const V_NORMAL = /* glsl */`
  vec3 objectNormal = vec3( normal );
  {
    float s = aK.x;
    float dfds = ( koiF( s + 0.006 ) - koiF( s - 0.006 ) ) / 0.012;
    if ( aK.w < 1.5 || aK.w > 3.5 ) objectNormal.x += dfds * objectNormal.z;
    objectNormal = normalize( objectNormal );
  }
  #ifdef USE_TANGENT
    vec3 objectTangent = vec3( tangent.xyz );
  #endif`;
const V_BEGIN = /* glsl */`
  vec3 transformed = vec3( position );
  {
    float s = aK.x;
    float part = aK.w;
    if ( part > 1.5 && part < 3.5 ) {
      // paired fins paddle (up/down at the tips), rigidly carried by the body wave
      float ph = aI0.w + ( part > 2.5 ? 1.7 : 0.0 );
      transformed.y += sin( ph ) * ( part > 2.5 ? 0.012 : 0.03 ) * aF.x;
      transformed.z += aF.z * cos( ph ) * 0.012 * aF.x;
    }
    transformed.z += koiF( part == 5.0 ? s + 0.02 * aF.x : s );
    // r5: soft caudal lobes cup with the beat (and the upper lobe leads), so from above the tail reads as a fan
    if ( part == 5.0 ) { float vv = aF.y / 7.0; transformed.z += aF.x * ( 0.08 * vv * vv * sin( aI0.x - 1.2 ) + 0.03 * vv ); }
    vK = aK; vF = aF; vI1 = aI1;
  }`;
const V_PROJECT = /* glsl */`
  vec4 kwp = modelMatrix * instanceMatrix * vec4( transformed, 1.0 );
  vKW = kwp.xyz;
  {
    float dB = max( uWaterYK - kwp.y, 0.0 );
    vec2 sl = textureLod( tKoiSlope, kwp.xz / uKoiTile, 3.0 ).zw + textureLod( tKoiSlope, kwp.xz / uKoiTile, 3.0 ).xy;
    kwp.xz += sl * dB * 0.45;                       // refraction wobble
    kwp.y = uWaterYK - dB * 0.86;                   // apparent depth (refraction lifts it a little)
  }
  vec4 mvPosition = viewMatrix * kwp;
  gl_Position = projectionMatrix * mvPosition;`;

const F_PARS = /* glsl */`
varying vec4 vK; varying vec3 vF; varying vec4 vI1; varying vec3 vKW;
uniform float uWaterYK; uniform vec3 uSigmaK;
float khash( vec3 p ) { p = fract( p * 0.3183099 + 0.1 ); p *= 17.0; return fract( p.x * p.y * p.z * ( p.x + p.y + p.z ) ); }
float kn3( vec3 x ) {
  vec3 i = floor( x ), f = fract( x ); f = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( mix( khash( i ), khash( i + vec3( 1, 0, 0 ) ), f.x ), mix( khash( i + vec3( 0, 1, 0 ) ), khash( i + vec3( 1, 1, 0 ) ), f.x ), f.y ),
              mix( mix( khash( i + vec3( 0, 0, 1 ) ), khash( i + vec3( 1, 0, 1 ) ), f.x ), mix( khash( i + vec3( 0, 1, 1 ) ), khash( i + vec3( 1, 1, 1 ) ), f.x ), f.y ), f.z );
}
float kfbm( vec3 p ) { return 0.55 * kn3( p ) + 0.3 * kn3( p * 2.1 + 3.7 ) + 0.15 * kn3( p * 4.3 + 9.1 ); }
const vec3 K_WHITE = vec3( 0.66, 0.64, 0.57 );   // fish skin is not paper-white: ~0.6 linear, warm
const vec3 K_RED = vec3( 0.66, 0.065, 0.012 );
const vec3 K_BLACK = vec3( 0.008, 0.008, 0.009 );
// ---- scales (r5): staggered lattice, 46 per body unit along s (~30 along the scaled flank, as in Cyprinus) and
// 32 rows around the girth (even -> the stagger wraps without a seam). Cycloid scales overlap tail-ward: the visible
// scale at a point is the most anterior one covering it; its posterior free edge is lifted and throws a thin
// shadow pocket on the scale it overlaps.
const float K_SX = 46.0;
const float K_SY = 5.0929582;      // 32 / 2pi
const float K_SR = 1.04;           // scale radius in cells: deep overlap, each scale shows a posterior crescent
vec2 kGradH = vec2( 0.0 );         // screen-space scale height gradient (m / px) consumed by the bump below
struct KoiScale { vec2 c; vec2 d; float dist; float shadow; vec2 id; };
KoiScale koiScale( vec2 p ) {
  KoiScale r; r.c = vec2( 0.0 ); r.d = vec2( 0.0 ); r.dist = 1.0; r.shadow = 0.0;
  float bestX = 1e9;
  float r0 = floor( p.y );
  for ( int dy = -1; dy <= 1; dy++ ) {
    float row = r0 + float( dy ), off = 0.5 * mod( row, 2.0 ), ix = floor( p.x - off );
    for ( int dx = -1; dx <= 1; dx++ ) {
      vec2 C = vec2( ix + float( dx ) + 0.5 + off, row + 0.5 );
      vec2 d = p - C; float dist = length( d );
      if ( dist < K_SR && C.x < bestX ) { bestX = C.x; r.c = C; r.d = d; r.dist = dist; }
    }
  }
  for ( int dy = -1; dy <= 1; dy++ ) {
    float row = r0 + float( dy ), off = 0.5 * mod( row, 2.0 ), ix = floor( p.x - off );
    for ( int dx = -1; dx <= 1; dx++ ) {
      vec2 C = vec2( ix + float( dx ) + 0.5 + off, row + 0.5 );
      if ( C.x < bestX - 0.01 ) {
        float e = length( p - C ) - K_SR;
        r.shadow = max( r.shadow, ( 1.0 - smoothstep( 0.0, 0.15, e ) ) * smoothstep( -0.2, 0.3, p.x - C.x ) );
      }
    }
  }
  r.id = vec2( r.c.x, mod( r.c.y - 0.5, 32.0 ) );
  return r;
}
vec3 koiPattern( out float metal, out float rough, out float alpha, float edgeOn ) {
  float s = vK.x, lat = vK.y, vert = vK.z, part = vK.w;
  float type = vI1.x, seed = vI1.y, size = vI1.w;
  metal = vI1.z; rough = 0.42; alpha = 1.0;
  // screen derivatives first, in uniform control flow
  float ang = atan( vert, lat + 1e-4 );
  vec2 sp = vec2( s * K_SX, ang * K_SY );
  vec2 spx = dFdx( sp ), spy = dFdy( sp );
  spx.y -= 32.0 * floor( spx.y / 32.0 + 0.5 ); spy.y -= 32.0 * floor( spy.y / 32.0 + 0.5 );
  float foot = max( length( spx ), length( spy ) );       // scale cells per pixel
  float rayFw = fwidth( vF.y );
  kGradH = vec2( 0.0 );
  vec3 P = vec3( s * 5.5, lat * 0.9, vert * 0.9 ) + seed * vec3( 3.1, 1.7, 2.3 );
  float top = smoothstep( -0.30, 0.20, vert );
  float belly = smoothstep( -0.2, -0.85, vert );
  vec3 col = K_WHITE;
  if ( part < 0.5 ) {
    KoiScale ks = koiScale( sp );
    float sc = smoothstep( 0.12, 0.17, s ) * ( 1.0 - smoothstep( 0.78, 0.82, s ) );   // head and peduncle tip bare
    float res = 1.0 - smoothstep( 0.35, 0.85, foot );                                  // scales resolved on screen
    // pattern sampled mostly at the scale centre: red / white borders step along the scale outlines (kiwa)
    float angC = ks.c.y / K_SY;
    vec3 Pc = vec3( ( ks.c.x + 0.55 ) / K_SX * 5.5, cos( angC ) * 0.9, sin( angC ) * 0.9 ) + seed * vec3( 3.1, 1.7, 2.3 );
    vec3 Pm = mix( P, Pc, 0.75 * sc );
    float topM = mix( top, smoothstep( -0.30, 0.20, sin( angC ) ), 0.75 * sc );
    float n1 = kfbm( Pm * 1.15 );
    float n2 = kfbm( P * 2.4 + 7.0 );
    float tail = smoothstep( 0.62, 0.78, s );
    float hi = smoothstep( 0.50, 0.53, n1 + 0.10 * topM - 0.25 * tail + ( s < 0.13 ? 0.08 : 0.0 ) ) * top;
    float net = 0.10, tiltAmp = 0.04;
    if ( type < 0.5 ) {                       // kohaku: the net shows on the hi, barely on the white skin
      col = mix( K_WHITE, K_RED, hi );
      net = mix( 0.035, 0.12, hi );
    } else if ( type < 1.5 ) {                // tancho: one red disc on the head
      float d = length( vec2( ( s - 0.072 ) / 0.040, ( 1.0 - vert ) / 0.55 ) );
      col = mix( K_WHITE, K_RED, 1.0 - smoothstep( 0.85, 1.0, d ) );
      net = 0.035;
    } else if ( type < 2.5 ) {                // sanke: sumi lies under the skin -> soft edged
      float sumi = smoothstep( 0.62, 0.67, n2 ) * top * step( 0.14, s );
      col = mix( mix( K_WHITE, K_RED, hi * 0.95 ), K_BLACK, sumi );
      net = mix( 0.035, 0.12, hi );
    } else if ( type < 3.5 ) {                // showa
      float wh = smoothstep( 0.47, 0.51, kfbm( P * 1.3 + 11.0 ) + 0.12 * belly - 0.1 * top );
      float rd = smoothstep( 0.53, 0.56, n1 ) * top;
      col = mix( mix( K_BLACK, K_WHITE, wh ), K_RED, rd );
      net = mix( 0.05, 0.12, rd );
    } else if ( type < 4.5 ) {                // yamabuki ogon: guanine mirror scales, each tilted its own way
      col = vec3( 0.86, 0.36, 0.04 ) * ( 0.92 + 0.12 * n2 );
      metal = 0.5; rough = 0.30; net = 0.10; tiltAmp = 0.13;
    } else if ( type < 5.5 ) {                // 朱 vermilion red carp (the common pond fish of Ming gardens):
      // deep red-orange back fading to a paler orange-gold belly, darker dorsal ridge, reticulated scale net
      col = mix( vec3( 0.70, 0.17, 0.025 ), vec3( 0.80, 0.36, 0.07 ), smoothstep( 0.1, -0.6, vert ) );
      col *= ( 0.86 + 0.22 * n2 ) * mix( 1.0, 0.72, smoothstep( 0.55, 0.95, vert ) );
      col = mix( col, vec3( 0.78, 0.55, 0.30 ), belly * 0.55 );
      metal = 0.14; rough = 0.36; net = 0.22; tiltAmp = 0.07;
    } else if ( type < 6.5 ) {                // 青鲤 wild carp: olive-bronze back, brassy flanks, pale belly, dark net
      col = mix( vec3( 0.42, 0.29, 0.085 ), vec3( 0.085, 0.066, 0.03 ), smoothstep( 0.10, 0.85, vert ) );
      col = mix( col, vec3( 0.55, 0.47, 0.30 ), belly );
      col *= 0.88 + 0.22 * n2;
      metal = 0.22; rough = 0.34; net = 0.40; tiltAmp = 0.10;
    } else {                                  // 金银 / 橙白: orange-gold saddles on a silvery white (gin-rin sheen)
      float or = smoothstep( 0.53, 0.57, kfbm( Pm * 0.95 + 21.0 ) + 0.12 * topM - 0.12 * tail ) * smoothstep( -0.45, 0.1, vert );
      col = mix( K_WHITE * 1.03, vec3( 0.86, 0.40, 0.045 ) * ( 0.9 + 0.15 * n2 ), or );
      metal = 0.22; rough = 0.32; net = 0.06; tiltAmp = 0.12;
    }
    // belly paler
    if ( type < 3.5 || type > 6.5 ) col = mix( col, K_WHITE * vec3( 1.0, 0.97, 0.9 ), belly * 0.6 );
    // scale shading: lifted free-edge rim + the shadow pocket under it, per-scale value / roughness jitter
    float edgeT = smoothstep( K_SR - 0.2, K_SR - 0.03, ks.dist ) * smoothstep( 0.15, 0.55, ks.d.x );
    float cellh = khash( vec3( ks.id, seed ) );
    float netK = net * sc * mix( 0.5, 1.0, res );
    col *= 1.0 - netK * ( 0.5 * edgeT + 0.75 * ks.shadow );
    col *= 1.0 + ( cellh - 0.5 ) * ( metal > 0.1 ? 0.24 : 0.08 ) * sc;
    rough += ( cellh - 0.5 ) * 0.12 * sc;
    // bump: each scale tilts up toward its free edge, plus a random per-scale tilt (glints break up scale by scale)
    vec2 tilt = ( vec2( khash( vec3( ks.id, seed + 7.3 ) ), khash( vec3( ks.id + 17.0, seed ) ) ) - 0.5 ) * 2.0 * tiltAmp;
    vec2 gH = vec2( 0.03, 0.0 ) - 0.26 * ( ks.d - vec2( 0.55, 0.0 ) ) + tilt;      // exposed crescent domes gently
    kGradH = vec2( dot( gH, spx ), dot( gH, spy ) ) * ( size / K_SX ) * sc * res;
    rough += ( 1.0 - res ) * sc * ( metal > 0.1 ? 0.10 : 0.04 );   // unresolved scales: broader lobe, no sparkle
    // lateral line: a faint row of pores along the mid-flank
    float ll = ( 1.0 - smoothstep( 0.025, 0.05, abs( vert - 0.05 ) ) ) * smoothstep( 0.17, 0.22, s ) * ( 1.0 - smoothstep( 0.74, 0.8, s ) );
    float pore = 1.0 - smoothstep( 0.08, 0.16, length( ks.d - vec2( 0.5, 0.0 ) ) );
    col *= 1.0 - ll * ( 0.05 + 0.22 * pore * res );
    // head: bare, smoother wet skin; gill cover edge, red gill flush behind it, mouth slit, nostrils, eyes
    float opS = 0.150 - 0.022 * vert * vert;
    float side = smoothstep( 0.15, 0.45, abs( lat ) );
    float op = ( 1.0 - smoothstep( 0.0012, 0.0045, abs( s - opS ) ) ) * side * smoothstep( -0.95, -0.55, vert );
    col *= 1.0 - 0.38 * op;
    float gill = smoothstep( opS, opS + 0.004, s ) * ( 1.0 - smoothstep( opS + 0.005, opS + 0.016, s ) ) * side * ( 1.0 - 0.6 * top );
    col = mix( col, col * vec3( 1.0, 0.6, 0.56 ), 0.35 * gill );
    float mouth = ( 1.0 - smoothstep( 0.004, 0.014, s ) ) * smoothstep( -0.05, -0.35, vert );
    col *= 1.0 - 0.45 * mouth;
    float nos = 1.0 - smoothstep( 0.7, 1.0, length( vec2( ( s - 0.034 ) / 0.0055, ( vert - 0.52 ) / 0.1 ) ) );
    col *= 1.0 - 0.6 * nos * step( 0.2, abs( lat ) );
    rough = mix( rough, 0.32, 1.0 - smoothstep( 0.12, 0.16, s ) );
    float eye = length( vec2( ( s - 0.068 ) / 0.014, ( vert - 0.24 ) / 0.13 ) ) + 10.0 * ( 1.0 - step( 0.5, abs( lat ) ) );   // set high: seen from above
    col = mix( col, vec3( 0.55, 0.40, 0.12 ) * 0.5, 1.0 - smoothstep( 1.0, 1.35, eye ) );
    col = mix( col, vec3( 0.004 ), 1.0 - smoothstep( 0.55, 0.75, eye ) );
    if ( eye < 1.0 ) rough = 0.15;
    col *= mix( 0.9, 1.0, smoothstep( 0.0, 0.03, s ) );
  } else {
    // fins: bony rays that branch in two toward the edge, near-clear membranes between them, ragged rim
    float fu = vF.x;
    float spl = 0.2 * smoothstep( 0.35, 0.9, fu );
    float k = floor( vF.y + 0.5 );
    float dd = min( abs( vF.y - k - spl ), abs( vF.y - k + spl ) );
    float wR = mix( 0.12, 0.05, fu );
    float rayM = 1.0 - smoothstep( wR, wR + 1.2 * rayFw + 0.02, dd );
    float rayAvg = 2.0 * wR * ( 1.0 + smoothstep( 0.05, 0.15, spl ) );
    rayM = mix( rayM, rayAvg, smoothstep( 0.15, 0.5, rayFw ) );   // AA: mean coverage
    // a fin seen edge-on (the dorsal from above) is a thin even sliver, not a dashed line of ray ends
    rayM = mix( rayAvg, rayM, smoothstep( 0.08, 0.35, edgeOn ) );
    vec3 fc = vec3( 0.72, 0.70, 0.64 );
    if ( type > 2.5 && type < 3.5 ) fc = mix( K_BLACK, fc, smoothstep( 0.2, 0.6, fu ) * step( 1.5, part ) * step( part, 2.5 ) + ( part < 1.5 || part > 2.5 ? 0.25 : 0.0 ) ); // showa motoguro
    else if ( type > 3.5 && type < 4.5 ) fc = vec3( 0.86, 0.52, 0.08 );
    else if ( type > 4.5 && type < 5.5 ) fc = mix( vec3( 0.80, 0.30, 0.05 ), vec3( 0.86, 0.62, 0.36 ), smoothstep( 0.0, 1.0, fu ) );
    else if ( type > 5.5 && type < 6.5 ) fc = mix( vec3( 0.30, 0.18, 0.08 ), vec3( 0.45, 0.20, 0.08 ), step( 3.5, part ) );   // carp: reddish anal / caudal
    else if ( type > 6.5 ) fc = mix( vec3( 0.84, 0.45, 0.07 ), vec3( 0.80, 0.77, 0.70 ), smoothstep( 0.0, 1.0, fu ) );
    else if ( type > 1.5 && type < 2.5 ) fc = mix( fc, K_BLACK, step( 0.5, fract( vF.y * 0.5 + seed ) ) * step( part, 2.5 ) * step( 1.5, part ) * 0.85 );
    if ( type < 0.5 && part > 4.5 ) fc = mix( fc, K_RED, 0.25 * ( 1.0 - fu ) );
    col = fc * mix( 1.0, 0.86, rayM );
    alpha = mix( mix( 0.20, 0.06, smoothstep( 0.05, 1.0, fu ) ), mix( 0.70, 0.40, fu ), rayM );
    float fray = kn3( vec3( vF.y * 2.7, seed * 1.3, part * 3.1 ) );
    alpha *= 1.0 - 0.85 * smoothstep( 0.84 + 0.12 * fray, 1.0, fu );
    metal *= 0.5; rough = 0.45;
  }
  return col;
}`;
// Under water the fish sees the sky only through Snell's window overhead; every other direction is the
// dark water body (and the total internal reflection of the pond floor). The scene IBL is the ABOVE-water
// sky, so the diffuse sky light is cut on the down-facing side, and the specular follows the refracted view
// ray: reflected inside Snell's window (r.y > cos 48.6 deg) it sees the sky, outside it the dark pond. Skin and
// water are nearly index-matched (F ~ 0), only the guanine of metallic scales mirrors -> plain fish keep a faint sheen.
const F_SNELL = /* glsl */`
  {
    vec3 nWk = inverseTransformDirection( geometryNormal, viewMatrix );
    float upK = smoothstep( -0.4, 0.8, nWk.y );
    iblIrradiance *= mix( 0.08, 1.0, upK );
    irradiance *= mix( 0.3, 1.0, upK );
    vec3 vWk = normalize( cameraPosition - vKW );
    vec3 vTk = vec3( vWk.x / 1.33, sqrt( max( 0.0, 1.0 - ( 1.0 - vWk.y * vWk.y ) / 1.7689 ) ), vWk.z / 1.33 );
    vec3 rK = reflect( - vTk, nWk );
    float winK = smoothstep( 0.50, 0.72, rK.y );
    radiance *= mix( 0.04, 0.85, winK ) * mix( 0.22, 1.0, smoothstep( 0.05, 0.4, kMetal ) );
  }`;
const F_BUMP = /* glsl */`
#include <normal_fragment_maps>
  {
    // scale relief (Mikkelsen surface-gradient bump from the analytic per-scale height gradient)
    vec3 kpx = dFdx( - vViewPosition ), kpy = dFdy( - vViewPosition );
    vec3 kR1 = cross( kpy, normal ), kR2 = cross( normal, kpx );
    float kDet = dot( kpx, kR1 );
    vec3 kG = sign( kDet ) * ( kGradH.x * kR1 + kGradH.y * kR2 );
    vec3 kN = abs( kDet ) * normal - kG;
    if ( abs( kDet ) > 1e-14 && dot( kN, kN ) > 1e-30 ) normal = normalize( kN );
    // fins are thin translucent sheets lit through from either side: shade the face the eye sees (the mirrored
    // left / right fin sheets otherwise carried normals pointing away from the camera and went black)
    if ( vK.w > 0.5 && dot( normal, vViewPosition ) < 0.0 ) normal = - normal;
    // thin membranes scatter the overhead light through: shade them closer to an up-facing surface, so a dorsal
    // fin over a white back reads as a pale translucent sliver, not a row of dark ray dashes
    if ( vK.w > 0.5 ) normal = normalize( mix( normal, ( viewMatrix * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz, 0.6 ) );
  }`;
const F_UNDERWATER = /* glsl */`
  float kOmF = 1.0;
  {
    // drawn between the water-body pass and the additive reflection pass:
    // out = tv * (1-F) * fogged(K * Td) + (1 - tv) * waterBody
    float dB = max( uWaterYK - vKW.y, 0.0 );
    vec3 Vv = normalize( cameraPosition - vKW );
    float cosI = clamp( Vv.y, 0.02, 1.0 );
    float cosT = sqrt( 1.0 - ( 1.0 - cosI * cosI ) / 1.7689 );
    vec3 Td = exp( - uSigmaK * dB * 1.15 );                 // daylight on its way down
    vec3 Tv = exp( - uSigmaK * dB / cosT );                 // and back up to the eye
    float tv = dot( Tv, vec3( 0.3, 0.45, 0.25 ) );
    kOmF = 1.0 - ( 0.02 + 0.98 * pow( 1.0 - cosI, 5.0 ) );
    gl_FragColor.rgb *= Td * ( Tv / max( tv, 1e-3 ) );
    gl_FragColor.a *= tv;
    // forward scattering in the turbid water blurs the outline: the body's grazing rim fades out (more
    // with depth), so the fish sit IN the water instead of reading as stickers on its surface
    if ( vK.w < 0.5 ) {
      float rimK = abs( dot( normalize( nonPerturbedNormal ), normalize( vViewPosition ) ) );
      gl_FragColor.a *= smoothstep( 0.0, 0.22 + 0.9 * dB, rimK );
    }
  }`;

// ----------------------------------------------------------------------------- module part
export function createKoi(ctx, root, { field, ripple, waterY, sigma, addRipple, reflection }) {
  const { THREE: T, layout } = ctx;
  const geo = buildKoiGeometry();
  // Song/Ming pond fish: red carp (红鲤) and the pond-kept 朱砂鱼 varieties of the Ming fish books
  // (白身红片 red patches on white, 鹤顶红 red cap, 玳瑁 tortoiseshell, 墨/金/朱, wild bronze 青鲤)
  const TYPES = [0, 5, 0, 3, 2, 5, 1, 4, 6, 7, 0];
  const N = TYPES.length;
  const mat = new T.MeshStandardMaterial({ color: 0xffffff, roughness: 0.42, metalness: 0.0, envMapIntensity: 0.9 });
  mat.transparent = false;                       // stays in the opaque list, drawn right after the water
  mat.blending = T.CustomBlending;
  mat.blendSrc = T.SrcAlphaFactor; mat.blendDst = T.OneMinusSrcAlphaFactor;
  mat.blendSrcAlpha = T.ZeroFactor; mat.blendDstAlpha = T.OneFactor;
  mat.depthWrite = true;
  mat.name = 'koi';
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.tKoiSlope = { value: ripple.slopeTex };
    sh.uniforms.uKoiTile = { value: ripple.tile };
    sh.uniforms.uWaterYK = { value: waterY };
    sh.uniforms.uSigmaK = { value: sigma };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\n' + V_PARS)
      .replace('#include <beginnormal_vertex>', V_NORMAL)
      .replace('#include <begin_vertex>', V_BEGIN)
      .replace('#include <project_vertex>', V_PROJECT);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\n' + F_PARS)
      .replace('#include <color_fragment>', '#include <color_fragment>\n float kMetal, kRough, kAlpha;\n diffuseColor.rgb = koiPattern( kMetal, kRough, kAlpha, abs( dot( normalize( vNormal ), normalize( vViewPosition ) ) ) );\n diffuseColor.a = kAlpha;')
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n roughnessFactor = kRough;')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\n metalnessFactor = kMetal;')
      .replace('#include <normal_fragment_maps>', F_BUMP)
      .replace('#include <lights_fragment_end>', F_SNELL + '\n#include <lights_fragment_end>')
      .replace('#include <opaque_fragment>', '#include <opaque_fragment>\n' + F_UNDERWATER)
      .replace('#include <fog_fragment>', '#include <fog_fragment>\n gl_FragColor.rgb *= kOmF;');
  };
  mat.customProgramCacheKey = () => 'koi-v4';

  const aI0 = new T.InstancedBufferAttribute(new Float32Array(N * 4), 4); aI0.setUsage(T.DynamicDrawUsage);
  const aI1 = new T.InstancedBufferAttribute(new Float32Array(N * 4), 4);
  geo.setAttribute('aI0', aI0); geo.setAttribute('aI1', aI1);
  const mesh = new T.InstancedMesh(geo, mat, N);
  mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);
  mesh.frustumCulled = false;
  mesh.renderOrder = 11;
  mesh.name = 'koi';
  mesh.userData.taaLayer = true;                // moving content: TAA transient layer (CONTRACT 11.3)
  ctx.tag(mesh, { noAO: true, noRainOcc: true, noCastShadow: true });
  root.add(mesh);
  reflection?.addOwn(mesh);

  // ---- fish population
  let r = ctx.rand(5151);   // r7 s3 parity 11-09: let (pinned() swaps it)
  // pattern ids: 0 白身红片 (kohaku-like), 1 鹤顶红, 2 玳瑁 (red/white/black), 3 墨红 (black/red/white),
  // 4 金 (golden), 5 朱 (vermilion red carp), 6 青鲤 (wild bronze), 7 金银 (orange saddles on white)
  const types = TYPES;
  const lotus = layout.AQUATIC.lotus;
  const bridgePts = layout.BRIDGES.zigzag.path;
  const WP = layout.WATER_PAVILION;
  let fish = [];   // r7 s3 parity 11-09: let (pinned() swaps it)
  const rockZones = [[layout.ROCKS.cliffZone, 0.7], [layout.ROCKS.inletRocks, 1.0]];
  const okSpot = (x, z) => field.smoothDepthAt(x, z) > 0.8 && signedDistPolygon(x, z, lotus) > 0.9 && rockZones.every(([p, k]) => signedDistPolygon(x, z, p) > k + 0.5);
  // r7 s3 parity 11-09: the population as a function of the rng (pinned() re-spawns it from the same seed); live: unchanged
  function spawn() {
    const F = [];
    for (let i = 0; i < N; i++) {
      let x = 0, z = 0;
      for (let k = 0; k < 400; k++) {
        x = r.range(field.minX, field.maxX); z = r.range(field.minZ, field.maxZ);
        if (okSpot(x, z) && F.every((f) => Math.hypot(f.x - x, f.z - z) > 2.2)) break;
      }
      const type = types[i];
      const size = type === 6 ? r.range(0.66, 0.74) : r.range(0.42, 0.62);
      F.push({
        x, z, y: waterY - r.range(0.18, 0.35), heading: r.range(0, Math.PI * 2), v: r.range(0.08, 0.2), turn: 0,
        phase: r() * 10, pec: r() * 10, size, type, seed: r.range(0, 50), amp: 0.6, curv: 0, depthT: 0.25,
        ns: r.range(0, 100), rise: r.range(8, 40), rising: 0, gulped: false, lotusBold: 0, pitch: 0, roll: 0,
      });
    }
    return F;
  }
  fish = spawn();
  for (let i = 0; i < N; i++) aI1.setXYZW(i, fish[i].type, fish[i].seed, 0, fish[i].size);
  aI1.needsUpdate = true;

  const m4 = new T.Matrix4(), qt = new T.Quaternion(), eu = new T.Euler(0, 0, 0, 'YZX'), sc = new T.Vector3(), ps = new T.Vector3();
  const smoothNoise = (t, s) => Math.sin(t * 0.91 + s) * 0.5 + Math.sin(t * 0.37 + s * 1.7) * 0.35 + Math.sin(t * 1.73 + s * 0.3) * 0.15;
  const angDiff = (a, b) => { let d = a - b; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; return d; };

  function steer(f, t, dt) {
    const dx = Math.cos(f.heading), dz = -Math.sin(f.heading);
    // desired direction accumulates weighted vectors
    let wx = dx, wz = dz;
    // wander
    const wa = smoothNoise(t * 0.06, f.ns) * 1.1;
    wx += Math.cos(f.heading + wa) * 0.6; wz += -Math.sin(f.heading + wa) * 0.6;
    // shore: look ahead, steer toward deeper water
    const look = 0.7 + 3.0 * f.v + f.size;
    for (const [la, wgt] of [[look, 1.0], [look * 0.5, 1.4]]) {
      const ax = f.x + dx * la, az = f.z + dz * la;
      const dep = field.smoothDepthAt(ax, az);
      const need = 0.72;
      if (dep < need) {
        const [gx, gz] = field.depthGrad(ax, az, 0.4);
        const gl = Math.hypot(gx, gz) || 1;
        const k = (need - dep) * 6.0 * wgt;
        wx += (gx / gl) * k; wz += (gz / gl) * k;
      }
    }
    const here = field.smoothDepthAt(f.x, f.z);
    if (here < 0.6) { const [gx, gz] = field.depthGrad(f.x, f.z, 0.4); const gl = Math.hypot(gx, gz) || 1; wx += gx / gl * 3; wz += gz / gl * 3; }
    // lotus bed (mostly avoided; occasionally a bold fish skirts its edge)
    {
      const ax = f.x + dx * look * 0.8, az = f.z + dz * look * 0.8;
      const sd = signedDistPolygon(ax, az, lotus);
      const keep = f.lotusBold > 0 ? 0.1 : 0.9;
      if (sd < keep) {
        const e = 0.25;
        const gx = signedDistPolygon(ax + e, az, lotus) - signedDistPolygon(ax - e, az, lotus);
        const gz = signedDistPolygon(ax, az + e, lotus) - signedDistPolygon(ax, az - e, lotus);
        const gl = Math.hypot(gx, gz) || 1;
        const k = (keep - sd) * (f.lotusBold > 0 ? 1.2 : 3.0);
        wx += gx / gl * k; wz += gz / gl * k;
      }
    }
    // bridge piers (at path vertices) and the pavilion's pier field
    for (const [bx, bz] of bridgePts) {
      const ddx = f.x + dx * 0.6 - bx, ddz = f.z + dz * 0.6 - bz, d = Math.hypot(ddx, ddz);
      if (d < 0.9) { wx += ddx / (d + 1e-3) * (0.9 - d) * 4; wz += ddz / (d + 1e-3) * (0.9 - d) * 4; }
    }
    if (f.x > WP.minX - 0.5 && f.x < WP.maxX + 0.5 && f.z > WP.minZ - 0.5 && f.z < WP.maxZ + 0.5) wx += 1.5;
    // rock zones standing in the water (cliff foot, inlet rocks): keep clear
    for (const [poly, keep] of rockZones) {
      const ax = f.x + dx * look * 0.7, az = f.z + dz * look * 0.7;
      const sd = signedDistPolygon(ax, az, poly);
      if (sd < keep) {
        const e = 0.25;
        const gx = signedDistPolygon(ax + e, az, poly) - signedDistPolygon(ax - e, az, poly);
        const gz = signedDistPolygon(ax, az + e, poly) - signedDistPolygon(ax, az - e, poly);
        const gl = Math.hypot(gx, gz) || 1;
        const k = (keep - sd) * 3.5;
        wx += gx / gl * k; wz += gz / gl * k;
      }
    }
    // separation
    for (const o of fish) {
      if (o === f) continue;
      const ddx = f.x - o.x, ddz = f.z - o.z, d = Math.hypot(ddx, ddz);
      const R = 0.8 + (f.size + o.size);
      if (d < R) { const k = (R - d) / R * 4.0; wx += ddx / (d + 1e-3) * k; wz += ddz / (d + 1e-3) * k; }
    }
    const want = Math.atan2(-wz, wx);
    const err = angDiff(want, f.heading);
    const maxTurn = 0.55 + 0.6 * Math.min(1, Math.abs(err));
    const target = Math.max(-maxTurn, Math.min(maxTurn, err * 1.2));
    f.turn += (target - f.turn) * Math.min(1, dt * 1.4);
  }

  // r7 s3 parity 11-09: every write of update() goes through a sink; live = the mesh / attribute / ripple field exactly as before,
  // pinned() points it at scratch arrays (no live side effect)
  const liveSink = { mat: (i, m) => mesh.setMatrixAt(i, m), att: (i, a, b, c, d) => aI0.setXYZW(i, a, b, c, d), rip: (x, z, s) => addRipple(x, z, s) };
  let sink = liveSink;
  // DEBUG ONLY (?koilineup=x,z[,depth]): all fish held in a 4-wide grid heading +x, for pattern checks
  const lineup = ctx.params.has('koilineup') ? ctx.params.get('koilineup').split(',').map(Number) : null;
  function update(dt, t) {
    dt = Math.min(dt, 0.05);
    for (let i = 0; i < N; i++) {
      const f = fish[i];
      steer(f, t, dt);
      // speed: slow cruising with pauses
      const n = smoothNoise(t * 0.05, f.ns + 13.0);
      let vt = 0.05 + 0.20 * Math.max(0, n * 0.8 + 0.45);
      if (f.rising > 0) vt = 0.09;
      const prevV = f.v;
      f.v += (vt - f.v) * Math.min(1, dt * 0.6);
      const accel = (f.v - prevV) / Math.max(dt, 1e-3);
      f.heading += f.turn * dt;
      f.x += Math.cos(f.heading) * f.v * dt;
      f.z += -Math.sin(f.heading) * f.v * dt;
      // hard constraint: bodies never interpenetrate (and stay a little apart)
      for (const o of fish) {
        if (o === f) continue;
        const ddx = f.x - o.x, ddz = f.z - o.z, d = Math.hypot(ddx, ddz), minD = 0.55 * (f.size + o.size);
        if (d < minD) { const push = (minD - d) * 0.5 / (d + 1e-4); f.x += ddx * push; f.z += ddz * push; o.x -= ddx * push; o.z -= ddz * push; }
      }
      // safety: never leave the water
      if (field.smoothDepthAt(f.x, f.z) < 0.35) { const [gx, gz] = field.depthGrad(f.x, f.z, 0.4); const gl = Math.hypot(gx, gz) || 1; f.x += gx / gl * dt * 0.3; f.z += gz / gl * dt * 0.3; }
      if (lineup) { f.x = lineup[0] + (i % 4) * 0.85; f.z = lineup[1] + Math.floor(i / 4) * 0.9; f.heading = 0; f.turn = 0; f.v = 0.1; f.rise = 1e9; f.rising = 0; }
      // lotus boldness / rising schedule
      if (f.lotusBold > 0) f.lotusBold -= dt; else if (r() < dt / 90) f.lotusBold = 12;
      f.rise -= dt;
      if (f.rise <= 0 && f.rising <= 0 && field.smoothDepthAt(f.x, f.z) > 0.6) { f.rising = 4.5; f.gulped = false; }
      if (f.rising > 0) { f.rising -= dt; if (f.rising <= 0) f.rise = 40 + r() * 60; }
      // depth
      const floorD = field.depthAt(f.x, f.z);
      let dT = 0.10 + 0.24 * (0.5 + 0.5 * smoothNoise(t * 0.03, f.ns + 5));   // r5: 0.10-0.34 m (turbid water: deeper fish went olive)
      if (f.rising > 0) {
        const k = f.rising > 3.0 ? (4.5 - f.rising) / 1.5 : f.rising > 1.6 ? 1 : f.rising / 1.6;
        dT = dT * (1 - k) + 0.04 * k;
        if (!f.gulped && f.rising < 2.6 && f.rising > 2.0) {
          f.gulped = true;
          const L = f.size * 0.45;
          sink.rip(f.x + Math.cos(f.heading) * L, f.z - Math.sin(f.heading) * L, 0.28 + 0.12 * f.size);
        }
      }
      dT = Math.min(dT, Math.max(0.05, floorD - 0.17));
      if (lineup) dT = lineup[2] ?? 0.25;
      const yPrev = f.y;
      f.y += ((waterY - dT) - f.y) * Math.min(1, dt * 0.7);
      const vy = (f.y - yPrev) / Math.max(dt, 1e-3);
      f.pitch += (Math.atan2(vy, Math.max(f.v, 0.05)) * 0.8 - f.pitch) * Math.min(1, dt * 2);
      f.roll += (-f.turn * 0.18 - f.roll) * Math.min(1, dt * 2);
      // tail beat: frequency and amplitude follow effort; glide when easing off
      const effort = Math.max(0.22, Math.min(1.0, 0.25 + f.v * 2.4 + Math.max(0, accel) * 6 + Math.abs(f.turn) * 0.35));
      f.amp += (effort - f.amp) * Math.min(1, dt * 1.5);
      const freq = 0.35 + (f.v / f.size) * 1.5 + Math.abs(f.turn) * 0.3;
      f.phase += 2 * Math.PI * freq * dt;
      f.pec += 2 * Math.PI * (0.45 + 0.4 * (1 - f.amp)) * dt;
      const curvWorld = f.turn / Math.max(f.v, 0.06);
      f.curv += (Math.max(-1.6, Math.min(1.6, curvWorld * f.size)) - f.curv) * Math.min(1, dt * 3);
      sink.att(i, f.phase, f.amp, f.curv, f.pec);
      ps.set(f.x, f.y, f.z);
      eu.set(f.roll, f.heading, f.pitch);
      qt.setFromEuler(eu);
      sc.setScalar(f.size);
      m4.compose(ps, qt, sc);
      sink.mat(i, m4);
    }
    if (sink === liveSink) { mesh.instanceMatrix.needsUpdate = true; aI0.needsUpdate = true; }
  }
  update(0.016, 0);
  // r7 s3 parity 11-09 PT-facing (photomode/water.js buildKoiTwin, ?pmpondpin=1): the fish at time T as a DETERMINISTIC function of T -
  // re-spawned from the same seed and stepped at a fixed dt from the load-time state (the live swim integrates the real frame dt, so a
  // photo at a pinned utime otherwise shows the fish wherever this page happened to bring them). No live side effect.
  function pinned(T, dt = 1 / 30) {
    const keep = { fish, r, sink }, M = new Float32Array(N * 16), A = new Float32Array(N * 4), t0 = performance.now();
    let n = 0;
    try {
      r = ctx.rand(5151); fish = spawn();
      sink = { mat: (i, m) => m.toArray(M, i * 16), att: (i, a, b, c, d) => { A[i * 4] = a; A[i * 4 + 1] = b; A[i * 4 + 2] = c; A[i * 4 + 3] = d; }, rip: () => {} };
      update(0.016, 0);
      n = Math.max(0, Math.round(T / dt));
      for (let k = 1; k <= n; k++) update(dt, k * dt);
    } finally { fish = keep.fish; r = keep.r; sink = keep.sink; }
    return { matrices: M, aI0: A, T, steps: n, ms: Math.round(performance.now() - t0) };
  }
  mesh.userData.koiPinned = pinned;
  return { mesh, fish, update, pinned };
}
