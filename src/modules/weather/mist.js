// Mist 烟: (1) a low ray-marched mist bank hugging the pond and low ground. It is a box volume
// (water level .. a noise-broken top ±0.3 m); each fragment intersects its view ray with the box and
// marches through drifting anisotropic noise, terminating at the TRUE scene depth (core prepass depth
// texture: soft-particle intersection with banks, rocks, trunks, piers) and the water plane. The
// rain-occlusion height field still shapes the vertical profile (a bank lying on the ground, never
// under roofs / inside rooms). Density follows a widely blurred mask that peaks in open water away
// from the shoreline (no outline of the pond), is ~0.35 by day (水汽通透) and full at dawn/dusk/night,
// and thins when the camera rises above ~3 m so the model view stays clear.
// (2) drifting wisp sprites among the hill rocks, bamboo and shore, soft-faded against scene depth.
import * as THREE from 'three';
import { HASH_GLSL, LIGHT_GLSL, OCC_GLSL, DEPTH_GLSL, CAP_GLSL, particleMaterial, tagParticles } from './common.js';
import { pointInPolygon, distToPolygonEdge, rng, noise as snoise } from '../../core/util.js';

const SLAB_BASE = 0.95;      // mean top of the bank (world y)
const SLAB_VAR = 0.3;        // ± vertical noise on the top
const BOX_TOP = SLAB_BASE + SLAB_VAR + 0.05;
let BREATH = 0.16;           // extinction (1/m) of the water breath at full mask (r3); ?wxbreath= to tune

// ------------------------------------------------------------------ density mask (CPU, once)
function buildMask(ctx, bounds) {
  const { layout } = ctx;
  const W = 128, H = Math.round(128 * bounds.sizeZ / bounds.sizeX);
  const px = bounds.sizeX / W;
  const v = new Float32Array(W * H);
  // r3: G channel = 'breath', a thin film hugging the water near the banks and under overhanging crowns
  // (audit: 轻雾水汽 must read by day too). Narrow blur only, so it stays a band along the water's edge.
  const vb = new Float32Array(W * H);
  const crowns = (layout.SPECIMENS || []).filter((S) => S.pos && S.height).map((S) => {
    const lean = S.lean || [0, 0];
    return { x: S.pos[0] + lean[0] * S.height * 0.25, z: S.pos[1] + lean[1] * S.height * 0.25, r: 1.2 + 0.33 * S.height };
  });
  const bamboo = layout.PLANT_ZONES?.bamboo || [];
  const shrubs = layout.PLANT_ZONES?.shrubBeds || [];
  const G = layout.GARDEN;
  const ss = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  for (let j = 0; j < H; j++) {
    const z = bounds.minZ + (j + 0.5) / H * bounds.sizeZ;
    for (let i = 0; i < W; i++) {
      const x = bounds.minX + (i + 0.5) / W * bounds.sizeX;
      const sd = layout.shoreDistance(x, z);
      const gh = layout.groundHeight(x, z);
      let m;
      // open water: thickest well away from the banks, thin along the shoreline (no pond outline)
      if (sd < 0) m = 0.22 + 0.78 * ss(0.6, 5.0, -sd);
      else m = 0.2 * Math.exp(-sd / 2.2) * (1 - ss(0.05, 0.8, gh));
      // a breath over low ground everywhere
      m = Math.max(m, 0.07 * (1 - ss(0.2, 1.4, gh)));
      for (const poly of bamboo) {
        const inside = pointInPolygon(x, z, poly);
        const d = inside ? 0 : distToPolygonEdge(x, z, poly);
        if (d < 2.5) m = Math.max(m, 0.24 * (1 - d / 2.5));
      }
      for (const poly of shrubs) if (pointInPolygon(x, z, poly)) m = Math.max(m, 0.1);
      const outside = x < G.minX || x > G.maxX || z < G.minZ || z > G.maxZ;
      if (outside) m = 0.08;
      // large slow patchiness (banks of 10-20 m, not a uniform sheet)
      m *= Math.max(0.15, 0.7 + 1.1 * snoise.fbm2(x * 0.06 + 11.3, z * 0.06 - 4.1, 3));
      v[j * W + i] = m;
      if (sd < 0.3 && !outside) {
        // band 0.5-3 m out from the bank, fading by ~6 m into open water
        let b = ss(-0.3, 0.6, -sd) * (1 - ss(2.5, 6.0, -sd));
        // under / beside crowns that lean over the water
        for (const c of crowns) {
          const d = Math.hypot(x - c.x, z - c.z);
          if (d < c.r * 1.3) b = Math.max(b, 0.9 * (1 - ss(c.r * 0.5, c.r * 1.3, d)) * ss(-0.3, 0.4, -sd));
        }
        vb[j * W + i] = b * Math.max(0.35, 0.8 + 0.6 * snoise.fbm2(x * 0.17 - 3.7, z * 0.17 + 8.2, 2));
      }
    }
  }
  // wide blur: 3 separable box passes of radius r ≈ Gaussian σ = sqrt(r(r+1)) px (~2.7 m)
  const r = Math.max(1, Math.round(2.4 / px));
  const tmp = new Float32Array(W * H);
  for (let pass = 0; pass < 3; pass++) {
    for (let j = 0; j < H; j++) {
      let s = 0, n = 0;
      for (let k = -r; k <= r; k++) { const ii = Math.min(W - 1, Math.max(0, k)); s += v[j * W + ii]; n++; }
      for (let i = 0; i < W; i++) {
        tmp[j * W + i] = s / n;
        const a = Math.max(0, i - r), b = Math.min(W - 1, i + r + 1);
        s += v[j * W + b] - v[j * W + a];
      }
    }
    for (let i = 0; i < W; i++) {
      let s = 0, n = 0;
      for (let k = -r; k <= r; k++) { const jj = Math.min(H - 1, Math.max(0, k)); s += tmp[jj * W + i]; n++; }
      for (let j = 0; j < H; j++) {
        v[j * W + i] = s / n;
        const a = Math.max(0, j - r), b = Math.min(H - 1, j + r + 1);
        s += tmp[b * W + i] - tmp[a * W + i];
      }
    }
  }
  // breath: 2 narrow passes (~1 m)
  const rb = Math.max(1, Math.round(0.8 / px));
  for (let pass = 0; pass < 2; pass++) {
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      let s = 0, n = 0; for (let k = -rb; k <= rb; k++) { const ii = i + k; if (ii >= 0 && ii < W) { s += vb[j * W + ii]; n++; } }
      tmp[j * W + i] = s / n;
    }
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      let s = 0, n = 0; for (let k = -rb; k <= rb; k++) { const jj = j + k; if (jj >= 0 && jj < H) { s += tmp[jj * W + i]; n++; } }
      vb[j * W + i] = s / n;
    }
  }
  const data = new Uint8Array(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    const b = Math.round(Math.min(1, v[i]) * 255);
    data[i * 4] = b; data[i * 4 + 1] = Math.round(Math.min(1, vb[i]) * 255); data[i * 4 + 2] = b; data[i * 4 + 3] = 255;
  }
  const t = new THREE.DataTexture(data, W, H, THREE.RGBAFormat);
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearFilter; t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.needsUpdate = true;
  return t;
}

// ------------------------------------------------------------------ slab (box volume)
const SLAB_VS = /* glsl */`
varying vec3 vWorld;
#include <fog_pars_vertex>
void main() {
  vec4 w = modelMatrix * vec4( position, 1.0 );
  vWorld = w.xyz;
  vec4 mvPosition = viewMatrix * w;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;
const SLAB_FS = /* glsl */`
${HASH_GLSL}
${LIGHT_GLSL}
${OCC_GLSL}
${DEPTH_GLSL}
${CAP_GLSL}
uniform sampler2D uMask, uNoise;
uniform vec4 uMaskBounds;
uniform vec4 uBox;            // minX, minZ, maxX, maxZ
uniform float uBase, uVar, uBoxTop, uDensity, uHScale, uMistT, uCamFade, uInside, uBreath;
uniform vec2 uDrift;
varying vec3 vWorld;
#include <fog_pars_fragment>
float ign( vec2 p ) { return fract( 52.9829189 * fract( dot( p, vec2( 0.06711056, 0.00583715 ) ) ) ); }
// broken top of the bank: slow drifting swells (±uVar)
float topAt( vec2 xz ) {
  float a = texture2D( uNoise, xz * 0.028 + uDrift * 0.6 + vec2( 0.31, 0.17 ) ).r;
  float b = texture2D( uNoise, xz * 0.061 - uDrift * 0.9 + vec2( 0.73, 0.41 ) ).g;
  float n = ( a * 0.65 + b * 0.35 ) * 2.0 - 1.0;
  return uBase + uVar * clamp( n * 1.7, -1.0, 1.0 );
}
float dens( vec3 p, float hAbove, float top ) {
  vec2 muv = ( p.xz - uMaskBounds.xy ) / uMaskBounds.zw;
  vec2 mk = texture2D( uMask, muv ).rg;
  float m = mk.x;
  // anisotropic: veils stretched along the drift direction
  vec2 wd = normalize( uWind.xy + vec2( 1e-4 ) );
  vec2 ax = vec2( dot( p.xz, wd ), dot( p.xz, vec2( - wd.y, wd.x ) ) );
  vec2 q = ax * vec2( 0.024, 0.04 ) + uDrift;
  float n1 = texture2D( uNoise, q ).r;
  float n2 = texture2D( uNoise, q * 2.3 + vec2( p.y * 0.11, - p.y * 0.07 ) - uDrift * 1.5 ).g;
  float n3 = texture2D( uNoise, ax * vec2( 0.07, 0.11 ) - uDrift * 2.2 ).b;
  float n = n1 * 0.6 + n2 * 0.3 + n3 * 0.22;
  // drifting banks with clear gaps between them (not a uniform veil)
  float shape = smoothstep( 0.4, 0.9, n + m * 0.06 ) * 1.3;
  // a lying bank: thickest a little above the surface, thinning upward (no dense film on slopes)
  float hprof = smoothstep( 0.0, 0.3, hAbove ) * exp( - hAbove / uHScale );
  float topF = 1.0 - smoothstep( top - 0.45, top, p.y );
  // r3 breath: thin wisps lying ON the water near the banks / under crowns, within ~0.5 m of the surface
  float bprof = smoothstep( 0.0, 0.05, hAbove ) * exp( - hAbove / 0.2 ) * ( 1.0 - smoothstep( 0.32, 0.55, hAbove ) );
  float bshape = smoothstep( 0.32, 0.8, n1 * 0.55 + n3 * 0.45 + 0.08 );
  return m * shape * hprof * topF + uBreath * mk.y * bshape * bprof;
}
void main() {
  // outside the box only its front faces march (depth-tested); inside, its back faces (no depth test)
  if ( uDensity <= 0.0 || ( uInside < 0.5 ) != gl_FrontFacing ) discard;
  vec3 ro = cameraPosition;
  vec3 rd = normalize( vWorld - ro );
  // ray / box
  vec3 bmin = vec3( uBox.x, WATER_Y - 0.05, uBox.y ), bmax = vec3( uBox.z, uBoxTop, uBox.w );
  vec3 inv = 1.0 / ( abs( rd ) + 1e-6 ) * sign( rd + 1e-9 );
  vec3 t0 = ( bmin - ro ) * inv, t1 = ( bmax - ro ) * inv;
  vec3 tlo = min( t0, t1 ), thi = max( t0, t1 );
  float tEnter = max( max( max( tlo.x, tlo.y ), tlo.z ), 0.0 );
  float tExit = min( min( thi.x, thi.y ), thi.z );
  if ( rd.y < -1e-4 ) tExit = min( tExit, ( WATER_Y - 0.02 - ro.y ) / rd.y );
  // true soft intersection with the opaque scene
  tExit = min( tExit, sceneRayDist( rd ) );
  tExit = min( tExit, tEnter + 45.0 );
  if ( tExit <= tEnter + 0.01 ) discard;
  const int N = 24;
  float dt = ( tExit - tEnter ) / float( N );
  float j = ign( gl_FragCoord.xy );
  float trans = 1.0;
  vec3 wsum = vec3( 0.0 ); float asum = 0.0;
  for ( int i = 0; i < N; i ++ ) {
    float t = tEnter + ( float( i ) + j ) * dt;
    vec3 p = ro + rd * t;
    float ground = max( rainOccHeight( p.xz ), WATER_Y );
    float hAbove = p.y - ground;
    if ( hAbove < 0.0 ) continue;          // under a roof / inside solids: no mist
    float top = topAt( p.xz );
    if ( p.y > top ) continue;
    // no hard sheet right at the eye when the camera skims or enters the bank
    float d = dens( p, hAbove, top ) * uDensity * smoothstep( 0.4, 3.0, t );
    float a = 1.0 - exp( - d * dt );
    wsum += p * ( a * trans ); asum += a * trans;
    trans *= 1.0 - a;
    if ( trans < 0.02 ) break;
  }
  float alpha = ( 1.0 - trans ) * uCamFade;
  if ( alpha < 0.002 ) discard;
  vec3 pm = asum > 1e-4 ? wsum / asum : ro + rd * tEnter;
  vec3 lamp = capLamp( lampLight( pm, rd, 2.5, 4.0 ), 1.2 );
  // night: the veil scatters the cloud glow, reading as a pale blue-grey breath over dark water
  vec3 col = uFogColor * ( 1.06 + 0.1 * uDay + 0.8 * uNight ) + uSkyHorizon * 0.9 * uNight + uSkyZenith * 0.08 * uDay + lamp * 0.14;
  gl_FragColor = vec4( capColor( col, alpha ), alpha );
  #include <fog_fragment>
}`;

// ------------------------------------------------------------------ wisps
const WISP_VS = /* glsl */`
${HASH_GLSL}
${LIGHT_GLSL}
${OCC_GLSL}
attribute vec4 aAnchor;   // xyz centre, width
attribute vec4 aW;        // phase, speed, loop length, alpha
uniform float uMistT, uDensity;
varying vec2 vUv;
varying vec3 vWorld, vCol;
varying float vA, vSeed;
#include <fog_pars_vertex>
void main() {
  float width = aAnchor.w, hgt = width * 0.38;
  vec2 wd = normalize( uWind.xy + vec2( 1e-4 ) );
  float f = fract( uMistT * aW.y / aW.z + aW.x );
  vec3 c = aAnchor.xyz + vec3( wd.x, 0.0, wd.y ) * ( f - 0.5 ) * aW.z;
  c.y += sin( uMistT * 0.05 + aW.x * 6.28 ) * 0.15;
  vec3 toCam = cameraPosition - c;
  float dist = length( toCam ); toCam /= max( dist, 1e-4 );
  vec3 right = normalize( cross( vec3( 0.0, 1.0, 0.0 ), toCam ) + vec3( 1e-5, 0.0, 0.0 ) );
  vec3 up = normalize( cross( toCam, right ) );
  vec3 wp = c + right * ( position.x * width * 0.5 ) + up * ( position.y * hgt * 0.5 );
  vWorld = wp;
  vec4 mvPosition = viewMatrix * vec4( wp, 1.0 );
  gl_Position = projectionMatrix * mvPosition;
  float breathe = 0.6 + 0.4 * sin( uMistT * 0.07 + aW.x * 17.0 );
  float loopFade = sin( 3.14159 * f );
  float near = smoothstep( width * 0.25, width * 0.9, dist );
  vA = aW.w * uDensity * breathe * loopFade * near;
  if ( vA < 0.002 ) gl_Position = vec4( 2.0, 2.0, 2.0, 1.0 );
  vUv = position.xy;
  vSeed = aW.x;
  vec3 lamp = capLamp( lampLight( c, - toCam, 2.0, 4.0 ), 1.2 );
  vCol = uFogColor * ( 1.08 + 0.1 * uDay + 0.8 * uNight ) + uSkyHorizon * 0.9 * uNight + uSkyZenith * 0.08 * uDay + lamp * 0.12;
  #include <fog_vertex>
}`;
const WISP_FS = /* glsl */`
${OCC_GLSL}
${DEPTH_GLSL}
${CAP_GLSL}
uniform sampler2D uNoise;
uniform float uMistT;
uniform vec2 uDrift;
varying vec2 vUv;
varying vec3 vWorld, vCol;
varying float vA, vSeed;
#include <fog_pars_fragment>
void main() {
  vec2 q = vUv;
  float r = length( q * vec2( 1.0, 1.15 ) );
  float fall = 1.0 - smoothstep( 0.25, 1.0, r );
  vec2 nuv = vWorld.xz * 0.11 + vec2( vWorld.y * 0.13, 0.0 ) + uDrift * 1.3 + vSeed * 3.7;
  float n = texture2D( uNoise, nuv ).g * 0.6 + texture2D( uNoise, nuv * 2.7 - uDrift ).b * 0.4;
  float shape = smoothstep( 0.35, 0.8, n * 0.9 + fall * 0.35 ) * fall;
  float ground = max( rainOccHeight( vWorld.xz ), WATER_Y );
  float soft = smoothstep( 0.0, 0.7, vWorld.y - ground );
  // soft particle: fade where the sprite plane meets real geometry (rocks, trunks, walls)
  soft *= softDepth( vWorld, 1.2 );
  float a = vA * shape * soft;
  if ( a < 0.002 ) discard;
  gl_FragColor = vec4( capColor( vCol, a ), a );
  #include <fog_fragment>
}`;

function wispAnchors(ctx) {
  const { layout } = ctx;
  const r = rng(3131);
  const out = [];
  const gh = (x, z) => layout.groundHeight(x, z);
  const push = (x, z, y, w, alpha, loop = 3.5, speed = 0.06) => out.push({ x, y, z, w, phase: r(), speed: speed * (0.7 + 0.6 * r()), loop: loop * (0.7 + 0.6 * r()), alpha });
  // hill: wisps clinging to the rock flanks and the cliff over the water
  const Hc = layout.HILL.center;
  for (let i = 0; i < 9; i++) {
    const a = r() * Math.PI * 2, d = 2.5 + r() * 5.5;
    const x = Hc[0] + Math.cos(a) * d, z = Hc[1] + Math.sin(a) * d;
    if (!layout.isClear(x, z, 0, { water: true, paths: true })) continue;
    push(x, z, gh(x, z) + 0.6 + r() * 1.4, 3 + r() * 3, 0.13 + 0.06 * r());
  }
  for (let i = 0; i < 6; i++) {
    const zz = -1.5 + (i + r()) * 2.0, xx = 11.2 + r() * 1.6;
    push(xx, zz, layout.WATER_Y + 0.35 + r() * 1.3, 3.5 + r() * 3, 0.15 + 0.05 * r());
  }
  // NE inlet "source" among rocks
  for (let i = 0; i < 4; i++) push(14.2 + r() * 3.5, -8 + r() * 3.5, 0.2 + r() * 1.1, 2.5 + r() * 2.5, 0.16);
  // bamboo groves: drifting through the culms
  for (const poly of layout.PLANT_ZONES.bamboo) {
    let cx = 0, cz2 = 0; for (const p of poly) { cx += p[0]; cz2 += p[1]; } cx /= poly.length; cz2 /= poly.length;
    for (let k = 0; k < 2; k++) {
      const x = cx + (r() - 0.5) * 3, z = cz2 + (r() - 0.5) * 2;
      push(x, z, 0.9 + r() * 1.8, 3 + r() * 3, 0.12 + 0.05 * r(), 3, 0.05);
    }
  }
  // over the pond: low banks drifting across the water, under the bridge, by the water pavilion
  const P = [[-3, 4], [3, 6.5], [7, 1.5], [-8, 6], [-14.5, 5.5], [0, 9], [9.5, 7.5], [-5, 1], [5, -1.2], [-12, 2.2]];
  for (const [x, z] of P) push(x + (r() - 0.5) * 2, z + (r() - 0.5) * 2, layout.WATER_Y + 0.25 + r() * 0.5, 5 + r() * 4, 0.12 + 0.05 * r(), 5, 0.08);
  // west court plum & rockery corner, south grove
  push(-24.5, -11, 0.8, 4, 0.1); push(-25, -2, 0.7, 4, 0.1); push(3, 17, 0.9, 5, 0.09); push(-6, 18, 1.1, 5, 0.09);
  return out;
}

export function buildMist(ctx, root, shared) {
  if (ctx.params.has('wxbreath')) BREATH = Number(ctx.params.get('wxbreath')) || 0;
  const occB = ctx.rainOcc?.bounds || { minX: -32, minZ: -26, sizeX: 64, sizeZ: 52 };
  const mask = buildMask(ctx, occB);
  const noise = ctx.noiseTexture;
  const mistT = { value: 0 };
  const drift = { value: new THREE.Vector2() };
  const box = { minX: occB.minX + 0.5, minZ: occB.minZ + 0.5, maxX: occB.minX + occB.sizeX - 0.5, maxZ: occB.minZ + occB.sizeZ - 0.5 };
  const yLo = ctx.layout.WATER_Y - 0.05;

  // ---- slab
  const slabU = {
    ...shared,
    uMask: { value: mask }, uNoise: { value: noise },
    uMaskBounds: { value: new THREE.Vector4(occB.minX, occB.minZ, occB.sizeX, occB.sizeZ) },
    uBox: { value: new THREE.Vector4(box.minX, box.minZ, box.maxX, box.maxZ) },
    uBase: { value: SLAB_BASE }, uVar: { value: SLAB_VAR }, uBoxTop: { value: BOX_TOP },
    uDensity: { value: 0.3 }, uHScale: { value: 0.55 }, uMistT: mistT, uDrift: drift,
    uCamFade: { value: 1 }, uInside: { value: 0 }, uBreath: { value: 0 },
  };
  // DoubleSide + gl_FrontFacing select (switching material.side would compile a second program)
  const slabM = particleMaterial(THREE, { uniforms: slabU, vertexShader: SLAB_VS, fragmentShader: SLAB_FS, side: THREE.DoubleSide });
  const bg = new THREE.BoxGeometry(box.maxX - box.minX, BOX_TOP - yLo, box.maxZ - box.minZ);
  bg.translate((box.minX + box.maxX) / 2, (BOX_TOP + yLo) / 2, (box.minZ + box.maxZ) / 2);
  const slab = new THREE.Mesh(bg, slabM);
  slab.name = 'mistSlab';
  slab.renderOrder = 30;
  tagParticles(ctx, slab, false);
  root.add(slab);

  // ---- wisps
  const A = wispAnchors(ctx);
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0], 3));
  g.setIndex([0, 1, 2, 2, 1, 3]);
  const aA = new Float32Array(A.length * 4), aW = new Float32Array(A.length * 4);
  A.forEach((a, i) => { aA.set([a.x, a.y, a.z, a.w], i * 4); aW.set([a.phase, a.speed, a.loop, a.alpha], i * 4); });
  g.setAttribute('aAnchor', new THREE.InstancedBufferAttribute(aA, 4));
  g.setAttribute('aW', new THREE.InstancedBufferAttribute(aW, 4));
  g.instanceCount = A.length;
  const wispU = { ...shared, uNoise: { value: noise }, uMistT: mistT, uDrift: drift, uDensity: { value: 1 } };
  const wispM = particleMaterial(THREE, { uniforms: wispU, vertexShader: WISP_VS, fragmentShader: WISP_FS });
  const wisps = new THREE.Mesh(g, wispM);
  wisps.name = 'mistWisps';
  wisps.renderOrder = 31;
  tagParticles(ctx, wisps, false);
  root.add(wisps);

  const S = THREE.MathUtils.smoothstep;
  return {
    slab, wisps, mask,
    update(dt, t, env) {
      mistT.value += dt;
      const w = env.uniforms.uWind.value;
      // mist drifts very slowly (it barely follows the breeze)
      drift.value.x -= w.x * 0.0022 * dt * (0.6 + w.z);
      drift.value.y -= w.y * 0.0022 * dt * (0.6 + w.z);
      drift.value.x %= 64; drift.value.y %= 64;
      // time of day: ~0.5 by day (r3 audit: 0.35 read as no mist at all), full at dawn / dusk / night
      const tod = 0.5 + 0.5 * Math.min(1, Math.max(env.night, env.dusk * 1.15, 1 - env.day));
      // r3b: night bank thinner (0.45 -> 0.25): with fx volumetric on top it washed the night pond flat
      const k = (0.34 + 0.25 * env.night + 0.28 * env.dusk + 0.12 * (1 - env.rain)) * tod;
      // camera height above the ground it stands over: thin out above ~3 m so the overview stays clear
      const cam = ctx.camera.position;
      const camH = cam.y - Math.max(ctx.layout.WATER_Y, ctx.layout.groundHeight(cam.x, cam.z));
      const residual = 0.18 + 0.22 * env.night;
      const camK = 1 - (1 - residual) * S(camH, 3.0, 12.0);
      slabU.uDensity.value = 0.2 * k;
      // breath on the water (both states; at night the full bank above already carries it, so it does not
      // grow further: a milky sheet over the dark pond reads as fog, not 水汽)
      const wet = Math.min(1, Math.max(0, ((env.wetness ?? 1) - 0.4) / 0.4));
      slabU.uBreath.value = BREATH * (0.75 + 0.2 * env.dusk + 0.15 * (1 - env.rain)) * (1 - 0.35 * env.night) * (0.4 + 0.6 * wet);
      slabU.uCamFade.value = camK;
      wispU.uDensity.value = 0.6 * k * (1 - (1 - residual) * S(camH, 4.0, 16.0));
      // camera inside the box: render back faces without depth test (the march itself stops at the
      // scene depth); outside: front faces with depth test (foliage in front of the bank occludes it)
      const inside = cam.y < BOX_TOP + 0.05 && cam.y > yLo && cam.x > box.minX && cam.x < box.maxX && cam.z > box.minZ && cam.z < box.maxZ;
      slabU.uInside.value = inside ? 1 : 0;
      slabM.depthTest = !inside;
    },
  };
}
