// terrain/bake.js — GPU-baked, tileable surface textures for the ground and the 花街铺地 mosaics.
// Each surface is baked in two passes into RGBA8 render targets (mipmapped, RepeatWrapping):
//   A: rgb = albedo (sRGB-encoded, decode with pow 2.2), a = height (0..1)
//   B: rg = tangent-space normal xy (0.5 biased), b = roughness, a = cavity AO
// UV space: one texture tile = uv 0..1; tileSize metres given per surface.
import * as THREE from 'three';
import { fetchJSON, loadWebPRGBA } from '../../core/baked.js';

const COMMON = /* glsl */`
precision highp float;
precision highp int;
varying vec2 vUv;
uniform float uSeedF;
#define PI 3.14159265
uint hashu(uint x){ x ^= x >> 16; x *= 0x7feb352du; x ^= x >> 15; x *= 0x846ca68bu; x ^= x >> 16; return x; }
uint seedU(){ return uint(uSeedF); }
float rnd(ivec2 c, uint s){ uint h = hashu(uint(c.x + 8192) * 7919u ^ hashu(uint(c.y + 8192) + (s + seedU()) * 104729u)); return float(h & 0xffffffu) / 16777216.0; }
vec2 rnd2(ivec2 c, uint s){ return vec2(rnd(c, s), rnd(c, s + 1013u)); }
ivec2 wrapc(ivec2 c, int n){ return (c + ivec2(n * 256)) % ivec2(n); }
vec2 grad2(ivec2 c, int per, uint s){ float a = rnd(wrapc(c, per), s) * 6.2831853; return vec2(cos(a), sin(a)); }
float gnoise(vec2 p, int per, uint s){
  ivec2 i = ivec2(floor(p)); vec2 f = fract(p); vec2 u = f*f*f*(f*(f*6.0-15.0)+10.0);
  float a = dot(grad2(i, per, s), f), b = dot(grad2(i+ivec2(1,0), per, s), f-vec2(1,0));
  float c = dot(grad2(i+ivec2(0,1), per, s), f-vec2(0,1)), d = dot(grad2(i+ivec2(1,1), per, s), f-vec2(1,1));
  return mix(mix(a,b,u.x), mix(c,d,u.x), u.y) * 1.4142;
}
float fbm(vec2 uv, int f0, int oct, uint s){
  float sum = 0.0, amp = 0.5, nrm = 0.0; int f = f0;
  for (int i = 0; i < 8; i++){ if (i >= oct) break; sum += amp * gnoise(uv * float(f), f, s + uint(i) * 31u); nrm += amp; amp *= 0.5; f *= 2; }
  return sum / nrm;
}
// isotropic periodic voronoi: returns F1, F2; id = wrapped cell; rel = nearest centre - p (cell units)
float vF1, vF2; ivec2 vId; vec2 vRel;
void voronoi(vec2 uv, int N, float jit, uint s){
  vec2 p = uv * float(N); ivec2 i = ivec2(floor(p)); vec2 f = fract(p);
  vF1 = 9.0; vF2 = 9.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++){
    ivec2 o = ivec2(x, y); ivec2 w = wrapc(i + o, N);
    vec2 r = vec2(o) + 0.5 + (rnd2(w, s) - 0.5) * jit - f;
    float d = length(r);
    if (d < vF1){ vF2 = vF1; vF1 = d; vId = w; vRel = r; } else if (d < vF2) vF2 = d;
  }
}
mat2 rot2(float a){ float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }
vec3 enc(vec3 c){ return pow(clamp(c, 0.0, 1.0), vec3(1.0/2.2)); }
`;

// --------------------------------------------------------------------------- ground layers
const SOIL = /* glsl */`
// tile 2.5 m. dark wet humus, crumbs, grit, decaying leaf litter, twigs
void surface(vec2 uv, out vec3 alb, out float h, out float rough){
  float m1 = fbm(uv, 3, 5, 1u), m2 = fbm(uv, 16, 4, 2u), m3 = fbm(uv, 96, 3, 3u);
  vec3 humus = mix(vec3(0.050, 0.038, 0.028), vec3(0.092, 0.072, 0.052), smoothstep(-0.5, 0.6, m1));
  humus = mix(humus, vec3(0.072, 0.062, 0.050), smoothstep(0.1, 0.7, m2) * 0.5);   // greyer clay
  humus *= 0.85 + 0.3 * (m3 * 0.5 + 0.5);
  h = 0.30 + 0.10 * m1 + 0.07 * m2 + 0.05 * m3;
  rough = 0.82;
  alb = humus;
  // crumbs / clods
  voronoi(uv, 190, 0.9, 5u);
  float clod = smoothstep(0.62, 0.05, vF1) * (0.4 + 0.6 * rnd(vId, 6u));
  h += clod * 0.05; alb *= 0.9 + 0.18 * clod;
  // grit and small stones
  voronoi(uv, 120, 0.8, 7u);
  float keep = step(0.93, rnd(vId, 8u));
  float rad = mix(0.22, 0.42, rnd(vId, 9u));
  float st = keep * smoothstep(rad, rad * 0.65, vF1);
  if (st > 0.0){
    float t = rnd(vId, 10u);
    vec3 sc = t < 0.5 ? vec3(0.085, 0.08, 0.074) : (t < 0.8 ? vec3(0.1, 0.082, 0.06) : vec3(0.05, 0.05, 0.052));
    sc *= 0.8 + 0.4 * rnd(vId, 11u);
    alb = mix(alb, sc, st);
    h = max(h, 0.36 + 0.07 * sqrt(max(0.0, 1.0 - (vF1 / rad) * (vF1 / rad))) * keep);
    rough = mix(rough, 0.55, st);
  }
  // twigs (capsules) on a coarse grid
  {
    vec2 p = uv * 10.0; ivec2 i = ivec2(floor(p)); vec2 f = fract(p);
    for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++){
      ivec2 o = ivec2(x, y); ivec2 w = wrapc(i + o, 10);
      if (rnd(w, 20u) < 0.80) continue;
      vec2 c = vec2(o) + 0.5 + (rnd2(w, 21u) - 0.5) * 0.8 - f;
      float a = rnd(w, 22u) * 6.283; vec2 d = vec2(cos(a), sin(a));
      float L = mix(0.25, 0.85, rnd(w, 23u)) * 0.5;
      float t = clamp(dot(-c, d), -L, L);
      float dist = length(-c - d * t);
      float r = mix(0.016, 0.028, rnd(w, 24u)) * (1.0 - 0.4 * abs(t) / L);
      if (dist < r){
        float prof = sqrt(1.0 - (dist / r) * (dist / r));
        float th = 0.55 + 0.3 * prof;
        if (th > h){ h = th; alb = mix(vec3(0.075, 0.058, 0.044), vec3(0.11, 0.09, 0.07), rnd(w, 25u)) * (0.7 + 0.35 * prof); rough = 0.68; }
      }
    }
  }
  // leaf litter (pointed ellipses), top-most wins
  {
    vec2 p = uv * 24.0; ivec2 i = ivec2(floor(p)); vec2 f = fract(p);
    float best = -1.0;
    float dens = smoothstep(-0.4, 0.5, fbm(uv, 5, 3, 29u));
    for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++){
      ivec2 o = ivec2(x, y); ivec2 w = wrapc(i + o, 24);
      float pres = rnd(w, 30u); if (pres < 0.68 - 0.4 * dens) continue;
      vec2 c = vec2(o) + 0.5 + (rnd2(w, 31u) - 0.5) * 0.8 - f;
      float a = rnd(w, 32u) * 6.283;
      float kind = rnd(w, 33u);
      float len = kind < 0.35 ? mix(0.85, 1.05, rnd(w, 34u)) : mix(0.5, 0.85, rnd(w, 34u));   // willow/bamboo vs broad
      float wid = kind < 0.35 ? len * 0.16 : len * mix(0.32, 0.5, rnd(w, 35u));
      vec2 q = rot2(a) * (-c);
      float xx = q.x / (len * 0.5); if (abs(xx) > 1.0) continue;
      float hw = wid * 0.5 * pow(max(0.0, 1.0 - xx * xx), 0.75);
      if (abs(q.y) > hw) continue;
      float z = rnd(w, 36u);
      if (z > best){
        best = z;
        float tc = rnd(w, 37u);
        vec3 lc = tc < 0.36 ? vec3(0.040, 0.027, 0.016) : tc < 0.58 ? vec3(0.085, 0.048, 0.024) : tc < 0.76 ? vec3(0.12, 0.085, 0.040) : tc < 0.9 ? vec3(0.07, 0.068, 0.032) : tc < 0.97 ? vec3(0.15, 0.065, 0.03) : vec3(0.24, 0.17, 0.04);
        float edge = abs(q.y) / max(hw, 1e-4);
        float vein = smoothstep(0.08, 0.0, abs(q.y) / max(wid, 1e-4)) * 0.35;
        float decay = smoothstep(0.35, 0.85, gnoise(q * 9.0 + rnd2(w, 38u) * 50.0, 4096, 39u) * 0.5 + 0.5);
        alb = lc * (0.85 + 0.25 * (1.0 - edge)) * (1.0 + vein) * mix(1.0, 0.55, decay * 0.6);
        h = 0.38 + 0.05 * z + 0.02 * (1.0 - edge);
        rough = 0.55;
      }
    }
  }
}`;

const MOSS = /* glsl */`
// tile 1.2 m. fuzzy cushion moss: warped clumps, soft crevices, fibrous tips, two species mixed
void surface(vec2 uv, out vec3 alb, out float h, out float rough){
  vec2 wv = vec2(fbm(uv, 6, 3, 1u), fbm(uv + 0.37, 6, 3, 2u));
  float species = smoothstep(-0.25, 0.35, fbm(uv, 3, 3, 9u));
  voronoi(uv + wv * 0.06, 52, 1.0, 4u);
  float cush = pow(max(0.0, 1.0 - vF1 / mix(0.8, 1.15, rnd(vId, 5u))), 0.45);
  float crev = smoothstep(0.0, 0.6, vF2 - vF1);
  float clump = fbm(uv + wv * 0.05, 24, 4, 3u) * 0.5 + 0.5;
  float fib = fbm(uv, 320, 2, 6u) * 0.5 + 0.5;
  float fib2 = fbm(uv + wv * 0.01, 128, 2, 7u) * 0.5 + 0.5;
  float hc = mix(clump, cush * (0.65 + 0.35 * crev), 0.22 * species + 0.08);
  h = 0.22 + 0.5 * hc + 0.16 * fib + 0.06 * fib2;
  vec3 deep = vec3(0.016, 0.032, 0.008);
  vec3 midA = vec3(0.050, 0.092, 0.018), tipA = vec3(0.115, 0.160, 0.030);     // bright cushion moss
  vec3 midB = vec3(0.038, 0.058, 0.016), tipB = vec3(0.075, 0.092, 0.028);     // darker feather moss
  vec3 mid = mix(midB, midA, species), tip = mix(tipB, tipA, species);
  float t = clamp((h - 0.25) * 1.6, 0.0, 1.0);
  alb = mix(deep, mid, smoothstep(0.05, 0.5, t));
  alb = mix(alb, tip, smoothstep(0.5, 0.95, t) * (0.5 + 0.5 * fib));
  alb *= 0.78 + 0.4 * fib;
  float dead = smoothstep(0.62, 0.8, fbm(uv, 12, 3, 11u) * 0.5 + 0.5);
  alb = mix(alb, vec3(0.07, 0.055, 0.03) * (0.7 + 0.5 * fib), dead * 0.55);
  float bare = smoothstep(0.30, 0.22, h);
  alb = mix(alb, vec3(0.035, 0.028, 0.02), bare);
  rough = 0.8 - 0.12 * fib;
}`;

const SILT = /* glsl */`
// tile 2.0 m. pond silt / shore mud with rounded pebbles and sunken leaves
void surface(vec2 uv, out vec3 alb, out float h, out float rough){
  float m1 = fbm(uv, 4, 5, 1u), m2 = fbm(uv, 32, 4, 2u), m3 = fbm(uv, 160, 2, 3u);
  alb = mix(vec3(0.040, 0.037, 0.026), vec3(0.085, 0.078, 0.056), smoothstep(-0.6, 0.6, m1));
  alb *= 0.85 + 0.25 * (m2 * 0.5 + 0.5);
  alb = mix(alb, vec3(0.05, 0.06, 0.03), smoothstep(0.2, 0.8, m2) * 0.4);   // algal film
  h = 0.25 + 0.06 * m1 + 0.05 * m2 + 0.03 * m3;
  rough = 0.55;
  // pebbles
  for (int k = 0; k < 2; k++){
    int N = k == 0 ? 36 : 95;
    voronoi(uv, N, 0.85, uint(10 + k * 10));
    float keep = step(k == 0 ? 0.80 : 0.91, rnd(vId, uint(11 + k * 10)));
    float a = rnd(vId, uint(12 + k * 10)) * 6.283;
    vec2 q = rot2(a) * vRel; q.x *= mix(1.0, 1.7, rnd(vId, uint(13 + k * 10)));
    float rad = mix(0.25, 0.47, rnd(vId, uint(14 + k * 10)));
    float d = length(q) / rad;
    if (keep > 0.5 && d < 1.0){
      float prof = sqrt(1.0 - d * d);
      float t = rnd(vId, uint(15 + k * 10));
      vec3 pc = t < 0.35 ? vec3(0.13, 0.125, 0.115) : t < 0.6 ? vec3(0.15, 0.11, 0.075) : t < 0.8 ? vec3(0.06, 0.06, 0.06) : vec3(0.30, 0.28, 0.25);
      pc *= (0.75 + 0.5 * rnd(vId, uint(16 + k * 10))) * 0.72;          // silt-coated
      float hh = 0.32 + (k == 0 ? 0.32 : 0.2) * prof;
      if (hh > h){ h = hh; alb = mix(alb, pc * (0.8 + 0.25 * prof), smoothstep(1.0, 0.8, d) * mix(0.55, 1.0, prof)); rough = 0.5; }
    }
  }
  // fine organic flecks in the silt
  float fl = fbm(uv, 220, 2, 45u);
  alb *= 0.9 + 0.2 * smoothstep(-0.2, 0.5, fl);
  // sunken leaves (decaying, silted), two densities
  for (int k = 0; k < 2; k++){
    voronoi(uv, k == 0 ? 18 : 30, 0.9, uint(40 + k * 9));
    if (rnd(vId, uint(41 + k * 9)) > (k == 0 ? 0.5 : 0.72)){
      vec2 q = rot2(rnd(vId, uint(42 + k * 9)) * 6.283) * vRel;
      float L = mix(0.3, 0.5, rnd(vId, uint(43 + k * 9)));
      float xx = q.x / L;
      float t = rnd(vId, uint(44 + k * 9));
      float w = t < 0.25 ? 0.16 : 0.38;
      if (abs(xx) < 1.0 && abs(q.y) < L * w * pow(1.0 - xx * xx, 0.75)){
        vec3 lc = t < 0.25 ? vec3(0.07, 0.06, 0.025) : t < 0.55 ? vec3(0.035, 0.024, 0.014) : t < 0.8 ? vec3(0.07, 0.035, 0.016) : vec3(0.1, 0.08, 0.03);
        float dec = smoothstep(0.3, 0.8, gnoise(q * 11.0 + rnd2(vId, 50u) * 40.0, 4096, 51u) * 0.5 + 0.5);
        alb = mix(lc * (0.8 + 0.4 * rnd(vId, 52u)), alb, dec * 0.45); h = max(h, 0.3); rough = 0.55;
      }
    }
  }
}`;

const GRAVEL = /* glsl */`
// tile 1.0 m. compacted angular gravel with fines
void surface(vec2 uv, out vec3 alb, out float h, out float rough){
  float m1 = fbm(uv, 4, 4, 1u);
  alb = vec3(0.06, 0.052, 0.042) * (0.8 + 0.3 * m1); h = 0.15; rough = 0.8;
  for (int k = 0; k < 2; k++){
    int N = k == 0 ? 24 : 64;
    voronoi(uv, N, 0.95, uint(5 + k * 7));
    float keep = k == 0 ? step(0.55, rnd(vId, 6u)) : 1.0;
    float edge = smoothstep(0.0, k == 0 ? 0.10 : 0.16, vF2 - vF1);
    float t = rnd(vId, uint(7 + k * 7));
    vec3 c = t < 0.4 ? vec3(0.22, 0.21, 0.19) : t < 0.7 ? vec3(0.26, 0.21, 0.15) : t < 0.88 ? vec3(0.12, 0.12, 0.12) : vec3(0.34, 0.33, 0.30);
    c *= 0.75 + 0.45 * rnd(vId, uint(8 + k * 7));
    float hh = (0.3 + 0.35 * rnd(vId, uint(9 + k * 7))) * edge * keep + (k == 0 ? 0.1 : 0.0) * edge * keep;
    hh += 0.08 * (1.0 - vF1) * edge * keep;
    if (hh > h){ h = hh; alb = c * (0.85 + 0.25 * (1.0 - vF1)); rough = 0.62; }
  }
}`;

// --------------------------------------------------------------------------- mosaics (one motif per tile)
const MOSAIC_LIB = /* glsl */`
// region ids: 0 mortar, 1 tile line, 2 light pebble, 3 dark pebble, 4 accent pebble
// pebble in a row cell. (a along, b across) in row space units; returns height (0 if outside)
float pebbleRow(vec2 rs, vec2 cellSize, float rowStagger, uint s, out ivec2 pid, out float pd){
  float row = floor(rs.y / cellSize.y);
  float off = mod(row, 2.0) * rowStagger;
  float col = floor((rs.x + off * cellSize.x) / cellSize.x);
  pid = ivec2(int(col), int(row));
  vec2 jit = (rnd2(pid, s) - 0.5) * vec2(0.16, 0.12);
  vec2 cc = vec2((col + 0.5 + jit.x) * cellSize.x - off * cellSize.x, (row + 0.5 + jit.y) * cellSize.y);
  vec2 q = (rs - cc) / cellSize;           // -0.5..0.5
  // hand-set river pebbles: size ±20 %, own aspect, tilt and set depth; a few sunk flush, a few lost
  float sz = mix(0.66, 1.02, rnd(pid, s + 3u));            // r5 (detail#22): wider size / aspect / turn jitter, egg shapes
  float sa = 0.465 * sz * mix(0.9, 1.06, rnd(pid, s + 21u));
  float sb = 0.44 * sz * mix(0.7, 1.04, rnd(pid, s + 5u));
  float ang = (rnd(pid, s + 7u) - 0.5) * 0.9;
  q = rot2(ang) * q;
  q.x *= 1.0 + (rnd(pid, s + 37u) - 0.5) * 0.5 * q.y / sb;   // egg / wedge: one end blunter
  // superellipse-ish (pebbles are flattish ovals), exponent varies (rounder / blunter stones)
  float ex = mix(2.0, 2.7, rnd(pid, s + 23u));
  float d = pow(pow(abs(q.x / sa), ex) + pow(abs(q.y / sb), ex * 0.95), 1.0 / ex);
  pd = d;
  float lost = step(rnd(pid, s + 25u), 0.035);
  float sink = rnd(pid, s + 27u) < 0.22 ? mix(0.45, 0.75, rnd(pid, s + 29u)) : mix(0.88, 1.0, rnd(pid, s + 31u));
  vec2 tl = (rnd2(pid, s + 33u) - 0.5) * 0.5;
  float hgt = d < 1.0 ? pow(1.0 - d * d, 0.42) * sink * (1.0 + dot(tl, q / vec2(sa, sb))) : 0.0;
  return hgt * (1.0 - lost);
}
vec3 pebbleColor(int region, ivec2 pid, uint s, vec2 uv){
  float t = rnd(pid, s + 11u), v = rnd(pid, s + 13u);
  vec3 c;
  if (region == 2){ c = t < 0.55 ? vec3(0.50, 0.48, 0.43) : t < 0.8 ? vec3(0.56, 0.50, 0.37) : t < 0.93 ? vec3(0.40, 0.40, 0.39) : vec3(0.47, 0.41, 0.33); }
  else if (region == 3){ c = t < 0.5 ? vec3(0.040, 0.041, 0.045) : t < 0.8 ? vec3(0.075, 0.080, 0.088) : t < 0.93 ? vec3(0.11, 0.105, 0.10) : vec3(0.12, 0.08, 0.05); }
  else { c = t < 0.5 ? vec3(0.26, 0.10, 0.05) : vec3(0.30, 0.20, 0.09); }
  c *= 0.78 + 0.4 * v;
  float sp = fbm(uv * 3.0 + vec2(t, v), 64, 2, s + 17u);
  c *= 0.92 + 0.16 * sp;
  return c;
}
// interstice fill: lime mortar silted dark with rain-washed soil, sand grit, green-black algal staining
vec3 mosMortar(vec2 uv, float mn){
  // (tileable: integer base frequencies on the tile uv; fbm is roughly -1..1)
  float sl = fbm(uv, 6, 3, 57u), gr = fbm(uv, 96, 2, 59u);
  vec3 c = mix(vec3(0.20, 0.195, 0.18), vec3(0.085, 0.078, 0.062), smoothstep(-0.15, 0.35, sl));
  c = mix(c, vec3(0.05, 0.065, 0.035), smoothstep(0.2, 0.55, fbm(uv, 12, 3, 61u)) * 0.6);
  c *= 0.9 + 0.2 * gr;
  return c * (0.85 + 0.25 * mn);
}
void tileLine(float dist, float along, float width, uint s, inout vec3 alb, inout float h, inout float rough, inout int region){
  if (dist > width) return;
  float seg = floor(along / 0.075);
  float fs = fract(along / 0.075);
  ivec2 sid = ivec2(int(seg), int(width * 1000.0));
  float gap = smoothstep(0.0, 0.05, fs) * smoothstep(1.0, 0.95, fs);
  float shade = 0.8 + 0.35 * rnd(sid, s);
  vec3 tc = mix(vec3(0.150, 0.150, 0.155), vec3(0.135, 0.120, 0.105), rnd(sid, s + 1u)) * shade;
  float prof = 1.0 - pow(dist / width, 4.0);
  float th = (0.62 + 0.08 * rnd(sid, s + 2u)) * prof * gap + 0.1;
  float edgeBlend = smoothstep(width, width * 0.8, dist);
  alb = mix(alb, tc * (0.85 + 0.2 * prof), edgeBlend); h = mix(h, th, edgeBlend); region = 1;
}
`;

const MOSAIC_HAITANG = /* glsl */`
// 海棠 begonia flowers in a diamond lattice. motif = tile
void surface(vec2 uv, out vec3 alb, out float h, out float rough){
  vec2 p = uv;
  // which diamond: centre (0.5,0.5) or nearest corner
  vec2 q0 = p - 0.5;
  bool inner = abs(q0.x) + abs(q0.y) < 0.5;
  vec2 cc = inner ? vec2(0.5) : floor(p + 0.5);
  vec2 q = p - cc;
  float l1 = abs(q.x) + abs(q.y);
  float dEdge = (0.5 - l1) * 0.70710678;        // euclid distance to diamond edge
  // flower sdf (4 petals toward diamond vertices) + core
  float a = 0.155, r = 0.118;
  vec2 pc[4] = vec2[4](vec2(a, 0.0), vec2(-a, 0.0), vec2(0.0, a), vec2(0.0, -a));
  float sd = 9.0; int pi = 0;
  for (int i = 0; i < 4; i++){ float d = length(q - pc[i]) - r; if (d < sd){ sd = d; pi = i; } }
  float core = length(q) - 0.048;
  // mortar base
  float mn = fbm(uv, 8, 4, 50u);
  alb = mosMortar(uv, mn); h = 0.12 + 0.05 * mn; rough = 0.88;
  int region = 0;
  ivec2 pid; float pd; float ph = 0.0;
  if (core < 0.0){
    // one dark round centre pebble
    float d = length(q) / 0.04;
    ph = d < 1.0 ? pow(1.0 - d * d, 0.45) : 0.0;
    pid = ivec2(int(cc.x * 7.0), int(cc.y * 7.0)); region = 4;
  } else if (sd < 0.0){
    // light pebbles in rings around the petal centre
    vec2 lp = q - pc[pi];
    float rr = length(lp), an = atan(lp.y, lp.x);
    float ringW = 0.030;
    float ring = floor(rr / ringW);
    float circ = max(6.2831 * (ring + 0.5) * ringW, 0.02);
    float nAl = max(1.0, floor(circ / 0.050));
    vec2 rs = vec2((an / 6.2831 + 0.5) * nAl * 0.050 + ring * 0.37, rr);
    ph = pebbleRow(rs, vec2(0.050 * circ / (nAl * 0.050), ringW), 0.0, 60u + uint(pi), pid, pd);
    pid += ivec2(pi * 97 + int(cc.x * 13.0), int(cc.y * 13.0) * 31);
    if (ring < 0.5){ float d = rr / 0.024; ph = d < 1.0 ? pow(1.0 - d * d, 0.45) : 0.0; }
    region = 2;
  } else {
    // dark pebbles in rows parallel to the nearest diamond edge
    vec2 sg = sign(q + 1e-5);
    vec2 aq = abs(q);
    float across = dEdge;                         // distance from edge
    float along = (aq.x - aq.y) * 0.70710678 + 0.5;
    vec2 rs = vec2(along + (sg.x > 0.0 ? 0.0 : 0.37) + (sg.y > 0.0 ? 0.0 : 0.19), across);
    ph = pebbleRow(rs, vec2(0.058, 0.033), 0.5, 70u, pid, pd);
    pid += ivec2(int(sg.x * 3.0 + sg.y * 7.0) * 1000 + int(cc.x * 17.0), int(cc.y * 17.0));
    region = 3;
  }
  if (ph > 0.0){
    h = 0.30 + 0.70 * ph;
    alb = pebbleColor(region, pid, 80u, uv) * (0.82 + 0.25 * ph);
    rough = 0.38 + 0.1 * rnd(pid, 90u);
  } else region = 0;
  // tile lines: diamond edges, petal outlines, core ring
  tileLine(abs(dEdge), (q.x - q.y) * 0.7071 + (q.x + q.y) * 0.7071 * step(0.0, q.x * q.y), 0.0105, 100u, alb, h, rough, region);
  float flowerEdge = abs(sd);
  // suppress internal petal arcs (only outline of the union)
  tileLine(flowerEdge, atan(q.y, q.x) * 0.2, 0.0095, 110u, alb, h, rough, region);
  tileLine(abs(core), atan(q.y, q.x) * 0.05, 0.007, 120u, alb, h, rough, region);
}`;

const MOSAIC_COINS = /* glsl */`
// 套钱 interlocking coins: circles of r=0.7071 on the unit lattice -> lens petals around cell centres
void surface(vec2 uv, out vec3 alb, out float h, out float rough){
  vec2 p = uv;
  float R = 0.70710678;
  // distances to the 4 corner circles
  vec2 cs[4] = vec2[4](vec2(0.0), vec2(1.0, 0.0), vec2(0.0, 1.0), vec2(1.0));
  int inside = 0; float dl = 9.0; int ci = 0; float an = 0.0;
  for (int i = 0; i < 4; i++){
    float d = length(p - cs[i]);
    if (d < R) inside++;
    float e = abs(d - R); if (e < dl){ dl = e; ci = i; an = atan(p.y - cs[i].y, p.x - cs[i].x) * R; }
  }
  // also circles of neighbouring lattice points that reach into the tile
  float mn = fbm(uv, 8, 4, 50u);
  alb = mosMortar(uv, mn); h = 0.12 + 0.05 * mn; rough = 0.88;
  int region = 0; ivec2 pid; float pd; float ph = 0.0;
  if (inside >= 2){
    // lens: rows parallel to its long axis (which joins two cell centres)
    vec2 m = p - 0.5;
    bool vertical = abs(m.x) > abs(m.y);       // lens on left/right edge -> long axis vertical
    vec2 lc = vertical ? vec2(sign(m.x) * 0.5, 0.0) : vec2(0.0, sign(m.y) * 0.5);
    vec2 lq = m - lc;
    vec2 rs = vertical ? vec2(lq.y + 1.0, lq.x + 0.5) : vec2(lq.x + 1.0, lq.y + 0.5);
    ph = pebbleRow(rs, vec2(0.054, 0.032), 0.5, 60u, pid, pd);
    pid += ivec2(vertical ? 500 : 0, int(sign(m.x + m.y) * 50.0));
    region = 2;
  } else {
    // concave-square background around the lattice corner: concentric rows
    vec2 c = floor(p + 0.5);
    vec2 lq = p - c;
    float rr = length(lq), a2 = atan(lq.y, lq.x);
    float ringW = 0.033;
    float ring = floor(rr / ringW);
    float circ = max(6.2831 * (ring + 0.5) * ringW, 0.02);
    float nAl = max(1.0, floor(circ / 0.056));
    vec2 rs = vec2((a2 / 6.2831 + 0.5) * nAl * 0.056 + ring * 0.29, rr);
    ph = pebbleRow(rs, vec2(0.056 * circ / (nAl * 0.056), ringW), 0.0, 70u, pid, pd);
    pid += ivec2(int(c.x * 31.0), int(c.y * 57.0));
    region = rr < 0.05 ? 4 : 3;
    if (ring < 0.5){ float d = rr / 0.028; ph = d < 1.0 ? pow(1.0 - d * d, 0.45) : 0.0; }
  }
  if (ph > 0.0){
    h = 0.30 + 0.70 * ph;
    alb = pebbleColor(region, pid, 80u, uv) * (0.82 + 0.25 * ph);
    rough = 0.38 + 0.1 * rnd(pid, 90u);
  } else region = 0;
  tileLine(dl, an, 0.0105, 100u, alb, h, rough, region);
  // cell-centre rosette: small ring tile
  float cr = abs(length(p - 0.5) - 0.045);
  tileLine(cr, atan(p.y - 0.5, p.x - 0.5) * 0.05, 0.0065, 120u, alb, h, rough, region);
  if (length(p - 0.5) < 0.038){ float d = length(p - 0.5) / 0.036; float pp = d < 1.0 ? pow(1.0 - d * d, 0.45) : 0.0; if (pp > 0.0){ h = 0.3 + 0.62 * pp; alb = vec3(0.24, 0.09, 0.045) * (0.8 + 0.3 * pp); rough = 0.4; } }
}`;

const PASS_A = /* glsl */`
void main(){
  vec3 alb; float h, rough;
  surface(vUv, alb, h, rough);
  gl_FragColor = vec4(enc(alb), clamp(h, 0.0, 1.0));
}`;
// normals + AO from the height field; roughness from a per-surface height rule
const PASS_B = /* glsl */`
precision highp float;
varying vec2 vUv;
uniform sampler2D tA; uniform float uTexel; uniform float uNormScale;  // uNormScale = heightRange(m) / texelSize(m)
uniform vec4 uRough;   // lo, hi, h0, h1 : rough = mix(lo, hi, smoothstep(h0, h1, height))
void main(){
  float e = uTexel;
  float hl = texture2D(tA, vUv - vec2(e, 0.0)).a, hr = texture2D(tA, vUv + vec2(e, 0.0)).a;
  float hd = texture2D(tA, vUv - vec2(0.0, e)).a, hu = texture2D(tA, vUv + vec2(0.0, e)).a;
  vec4 c = texture2D(tA, vUv); float hc = c.a;
  vec2 g = vec2(hr - hl, hu - hd) * 0.5 * uNormScale;
  vec3 n = normalize(vec3(-g, 1.0));
  float acc = 0.0;
  for (int i = 0; i < 12; i++){
    float a = float(i) * 0.5236; float rr = (i % 2 == 0 ? 4.0 : 9.0) * e;
    acc += texture2D(tA, vUv + vec2(cos(a), sin(a)) * rr).a;
  }
  float ao = clamp(1.0 - max(0.0, acc / 12.0 - hc) * 2.6, 0.35, 1.0);
  float rough = mix(uRough.x, uRough.y, smoothstep(uRough.z, uRough.w, hc));
  rough *= 0.92 + 0.16 * fract(sin(dot(floor(vUv * 64.0), vec2(12.9898, 78.233))) * 43758.5453) * 0.5;
  gl_FragColor = vec4(n.xy * 0.5 + 0.5, rough, ao);
}`;

const VS = /* glsl */`varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

function makeRT(size, anis, count = 1) {
  const rt = new THREE.WebGLRenderTarget(size, size, { count,
    type: THREE.UnsignedByteType, format: THREE.RGBAFormat, depthBuffer: false, stencilBuffer: false,
    minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: true,
    wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, anisotropy: anis,
  });
  for (const t of rt.textures) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = anis; t.colorSpace = THREE.NoColorSpace; }
  if (count > 1) for (let i = 1; i < count; i++) { rt.textures[i].generateMipmaps = false; rt.textures[i].minFilter = THREE.LinearFilter; }
  return rt;
}

/**
 * Bake one surface. Returns { A: texture, B: texture, tile: metres }.
 * heightRange: physical relief (m) represented by height 0..1 (for normal strength).
 */
const JOBS = {
  soil: [{ body: SOIL }, { size: 2048, tile: 2.5, heightRange: 0.016, seed: 11, rough: [0.84, 0.55, 0.45, 0.50], arr: 'ground', layer: 0 }],
  moss: [{ body: MOSS }, { size: 2048, tile: 1.2, heightRange: 0.02, seed: 23, rough: [0.84, 0.70, 0.35, 0.75], arr: 'ground', layer: 1 }],
  silt: [{ body: SILT }, { size: 2048, tile: 2.0, heightRange: 0.022, seed: 37, rough: [0.7, 0.5, 0.33, 0.40], arr: 'ground', layer: 2 }],
  gravel: [{ body: GRAVEL }, { size: 2048, tile: 1.0, heightRange: 0.012, seed: 41, rough: [0.82, 0.62, 0.17, 0.25], arr: 'ground', layer: 3 }],
  haitang: [{ lib: MOSAIC_LIB, body: MOSAIC_HAITANG }, { size: 1024, tile: 0.6, heightRange: 0.013, seed: 53, rough: [0.88, 0.40, 0.20, 0.34], arr: 'mosaic', layer: 0 }],
  coins: [{ lib: MOSAIC_LIB, body: MOSAIC_COINS }, { size: 1024, tile: 0.6, heightRange: 0.013, seed: 67, rough: [0.88, 0.40, 0.20, 0.34], arr: 'mosaic', layer: 1 }],
};
const COPY = /* glsl */`
precision highp float;
varying vec2 vUv;
uniform sampler2D tA;
void main(){ gl_FragColor = texture2D(tA, vUv); }`;

function makeArrayRT(size, depth, anis) {
  const rt = new THREE.WebGLArrayRenderTarget(size, size, depth, {
    type: THREE.UnsignedByteType, format: THREE.RGBAFormat, depthBuffer: false, stencilBuffer: false,
    minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: true,
  });
  const t = rt.texture;
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = anis; t.colorSpace = THREE.NoColorSpace;
  t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true;
  return rt;
}

/**
 * Bake every terrain texture into two pairs of 2D-array textures (keeps the sampler count low):
 *   ground{A,B}: layers soil 0, moss 1, silt 2, gravel 3      mosaic{A,B}: haitang 0, coins 1
 * A = albedo (sRGB-encoded) + height, B = normal.xy + roughness + AO.
 * r5: every bake program is compiled up front in parallel (helpers.precompile = ctx.precompile, against the bake's
 * own render target so the drawn variant is the one compiled) and the jobs run one task apart (helpers.yield), so a
 * cold first visit never blocks the main thread for the 6-8 synchronous first-use links (~0.3 s each, r5 core 11.9).
 */
// The merged ground array as a DEFAULT (parity 11-11): the same rule as core/fx/photomode/groundpt.js GROUND_DEFAULT - an explicit ?pmgroundpt=1 | 0
// wins; without it the array is built when this constant is true OR the page has ?pmgrounddef=1 (parity's test switch). false = as before.
// Flipped together with parity's displaced ground group, in its lock: shots/r7/s3/matint/tools/flip_ground_ab.py apply | revert
const GROUND_AB_DEFAULT = false;
// r7 s3 GROUND step 2 (?pmgroundpt pages): the ground A / B arrays copied into ONE 2D-array (A layers 0..D-1, B D..2D-1), exact per mip level
const AB_COPY = /* glsl */`precision highp float; precision highp sampler2DArray;
uniform sampler2DArray tSrc; uniform int uLayer, uLevel;
layout( location = 0 ) out highp vec4 pc_fragColor;   // three declares no output (and no gl_FragColor alias) for GLSL3 materials
void main(){ pc_fragColor = texelFetch( tSrc, ivec3( ivec2( gl_FragCoord.xy ), uLayer ), uLevel ); }`;
export function packGroundAB(renderer, A, B, N, D, anis) {
  const AB = makeArrayRT(N, 2 * D, anis);
  const mat = new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: VS, fragmentShader: AB_COPY, depthTest: false, depthWrite: false,
    uniforms: { tSrc: { value: null }, uLayer: { value: 0 }, uLevel: { value: 0 } } });
  const scene = new THREE.Scene(), cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1), geo = new THREE.PlaneGeometry(2, 2);
  const q = new THREE.Mesh(geo, mat); q.frustumCulled = false; scene.add(q);
  const prev = renderer.getRenderTarget(), vp = AB.viewport.clone(), sc = AB.scissor.clone(), st = AB.scissorTest;
  const levels = Math.floor(Math.log2(N)) + 1, src = [[A, 0], [B, D]];
  const pass = (L) => { for (const [S, off] of src) for (let l = 0; l < D; l++) {
    mat.uniforms.tSrc.value = S.texture; mat.uniforms.uLayer.value = l; mat.uniforms.uLevel.value = L;
    renderer.setRenderTarget(AB, off + l, L); renderer.render(scene, cam); } };
  pass(0);                                   // level 0 of every layer (auto mips allocate + fill the chain meanwhile)
  AB.texture.generateMipmaps = false;        // from here every level is an exact copy (B's Toksvig mips included)
  for (let L = 1; L < levels; L++) { const n = Math.max(1, N >> L); AB.viewport.set(0, 0, n, n); AB.scissor.set(0, 0, n, n); AB.scissorTest = false; pass(L); }
  AB.viewport.copy(vp); AB.scissor.copy(sc); AB.scissorTest = st;
  renderer.setRenderTarget(prev);
  mat.dispose(); geo.dispose(); A.dispose(); B.dispose();
  return AB;
}

export async function bakeTerrainTextures(renderer, helpers = {}) {
  const t0 = performance.now();
  const manifest = await fetchJSON('./baked/terrain/manifest.json');
  if (manifest) {
    const anis = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    const loadArray = async (prefix, N, D) => {
      const layers = await Promise.all(Array.from({ length: D }, (_, l) => loadWebPRGBA(`./baked/terrain/${prefix}_${l}.webp`)));
      const buf = new Uint8Array(N * N * D * 4);
      for (let l = 0; l < D; l++) buf.set(layers[l].data, l * N * N * 4);
      const t = new THREE.DataArrayTexture(buf, N, N, D);
      t.format = THREE.RGBAFormat; t.type = THREE.UnsignedByteType;
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
      t.anisotropy = anis; t.flipY = false; t.needsUpdate = true;
      return t;
    };
    const [groundA, groundB, mosaicA, mosaicB] = await Promise.all([
      loadArray('groundA', manifest.gN, manifest.gD),
      loadArray('groundB', manifest.gN, manifest.gD),
      loadArray('mosaicA', manifest.mN, manifest.mD),
      loadArray('mosaicB', manifest.mN, manifest.mD),
    ]);
    console.log(`[terrain] loaded pre-baked arrays (${manifest.gN}x${manifest.gD}, ${manifest.mN}x${manifest.mD}) in ${(performance.now() - t0).toFixed(0)}ms`);
    return { arrays: { groundA, groundB, mosaicA, mosaicB }, ...manifest.layers };
  }
  // r7 s3 matint: helpers.mt = matpack.js mtOptions(?mtsoil=1): ground arrays at mt.N (2048 / 4096) with mt.depth layers (5 = + leaf
  // litter), the switched layers regenerated by the procedural generator after the old bake (null = the old bake exactly)
  const mt = helpers.mt || null;
  const gN = mt ? mt.N : 2048, gD = mt ? mt.depth : 4;
  const anis = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const scene = new THREE.Scene(), cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const geo = new THREE.PlaneGeometry(2, 2);
  // r3b: ground layers at 2048 (soil 1.2 mm, moss 0.6 mm per texel: no soft smear at 0.6 m); mosaic stays 1024 (0.6 mm)
  const arrays = { ground: { A: makeArrayRT(gN, gD, anis), B: makeArrayRT(gN, gD, anis) }, mosaic: { A: makeArrayRT(1024, 2, anis), B: makeArrayRT(1024, 2, anis) } };
  const tmps = {};
  const tmpFor = (size) => {
    if (tmps[size]) return tmps[size];
    const t = new THREE.WebGLRenderTarget(size, size, {
      type: THREE.UnsignedByteType, format: THREE.RGBAFormat, depthBuffer: false, stencilBuffer: false,
      minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping,
    });
    t.texture.wrapS = t.texture.wrapT = THREE.RepeatWrapping;
    return (tmps[size] = t);
  };
  const matCopy = new THREE.ShaderMaterial({ vertexShader: VS, fragmentShader: COPY, uniforms: { tA: { value: null } }, depthTest: false, depthWrite: false });
  const quad = new THREE.Mesh(geo, matCopy); quad.frustumCulled = false; scene.add(quad);
  const prev = renderer.getRenderTarget(), prevAuto = renderer.autoClear;
  renderer.autoClear = true;
  const out = { arrays: { groundA: arrays.ground.A.texture, groundB: arrays.ground.B.texture, mosaicA: arrays.mosaic.A.texture, mosaicB: arrays.mosaic.B.texture } };
  const times = [];
  // all bake materials first (one program per surface for pass A, one shared copy and one shared pass B)
  const jobs = Object.entries(JOBS).map(([name, [src, o0]]) => {
    const o = mt && o0.arr === 'ground' ? { ...o0, size: gN } : o0;
    const tmp = tmpFor(o.size);
    const uni = { uSeedF: { value: o.seed }, tA: { value: tmp.texture }, uTexel: { value: 1 / o.size }, uNormScale: { value: o.heightRange / (o.tile / o.size) }, uRough: { value: new THREE.Vector4(...o.rough) } };
    const matA = new THREE.ShaderMaterial({ vertexShader: VS, fragmentShader: COMMON + (src.lib || '') + src.body + PASS_A, uniforms: uni, depthTest: false, depthWrite: false });
    const matB = new THREE.ShaderMaterial({ vertexShader: VS, fragmentShader: PASS_B, uniforms: uni, depthTest: false, depthWrite: false });
    return { name, o, tmp, matA, matB };
  });
  if (helpers.precompile) {
    const tc = performance.now();
    const pre = new THREE.Scene();
    for (const m of [matCopy, ...jobs.flatMap((j) => [j.matA, j.matB])]) { const q = new THREE.Mesh(geo, m); q.frustumCulled = false; pre.add(q); }
    try { await helpers.precompile(pre, cam, { target: tmpFor(1024), scene: pre }); } catch (e) { console.warn('[terrain] bake precompile failed', e); }
    times.push('precompile ' + (performance.now() - tc).toFixed(0));
  }
  for (const { name, o, tmp, matA, matB } of jobs) {
    if (helpers.yield) await helpers.yield();
    const ts = performance.now();
    matCopy.uniforms.tA.value = tmp.texture;
    const A = arrays[o.arr].A, B = arrays[o.arr].B;
    renderer.autoClear = true;
    quad.material = matA; renderer.setRenderTarget(tmp); renderer.render(scene, cam);
    quad.material = matCopy; renderer.setRenderTarget(A, o.layer); renderer.render(scene, cam);
    quad.material = matB; renderer.setRenderTarget(B, o.layer); renderer.render(scene, cam);
    matA.dispose(); matB.dispose();
    out[name] = { tile: o.tile, layer: o.layer, arr: o.arr };
    times.push(name + ' ' + (performance.now() - ts).toFixed(0));
  }
  if (mt) {
    const ts = performance.now();
    try {
      out.mt = null;
      for (const [name, st] of Object.entries(out.mt.layers)) out[name] = { tile: st.tile, layer: st.layer, arr: 'ground' };
    } catch (e) { console.warn('[terrain] mt soil layers failed', e); out.mt = { error: String(e) }; }
    times.push('mt ' + (performance.now() - ts).toFixed(0));
  }
  renderer.setRenderTarget(prev); renderer.autoClear = prevAuto;
  matCopy.dispose(); geo.dispose(); for (const t of Object.values(tmps)) t.dispose();
  // r7 s3 GROUND step 2: ?pmgroundpt pages (parity) read ONE ground array (A 0..D-1, B D..2D-1); A / B are disposed after the exact copy
  const gabQ = typeof location !== 'undefined' ? new URLSearchParams(location.search) : null, gabV = gabQ ? gabQ.get('pmgroundpt') : null;
  if (gabQ && (gabV != null ? gabV === '1' : (GROUND_AB_DEFAULT || gabQ.get('pmgrounddef') === '1'))) {   // default rule shared with photomode/groundpt.js (parity 11-11)
    const tg = performance.now();
    try {
      const AB = packGroundAB(renderer, arrays.ground.A, arrays.ground.B, gN, gD, anis);
      out.arrays.groundAB = AB.texture; out.arrays.gabOff = gD; out.arrays.groundA = null; out.arrays.groundB = null;
      times.push('groundAB ' + (performance.now() - tg).toFixed(0));
    } catch (e) { console.warn('[terrain] groundAB pack failed (A / B kept)', e); }
  }
  if (helpers.yield) await helpers.yield();
  console.log(`[terrain] bake ${(performance.now() - t0).toFixed(0)}ms (${times.join(', ')})`);
  return out;
}
