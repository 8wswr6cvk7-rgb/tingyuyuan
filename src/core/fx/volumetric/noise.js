// Volumetric FX helpers: tileable 3D mist noise and the top-down ground / water map that shapes the mist.
import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

// ------------------------------------------------------------------ tileable 3D noise (RG8, 64^3, GPU-baked)
// R: 4-octave gradient (Perlin) fbm, periods 4..32 cells over the tile  -> soft drifting banks
// G: inverted 2-octave Worley (cells 4 / 8)                             -> billowy wisps
// Rendered slice by slice into a 3D render target (~1 ms instead of ~0.5 s on the CPU).
const NOISE_FS = /* glsl */`
uniform float uZ, uN;
varying vec2 vUv;
uvec3 pcg3( uvec3 v ) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return v;
}
vec3 h3( ivec3 c, int P, uint seed ) {
  uvec3 u = uvec3( ( c % P + P ) % P ) + uvec3( seed, seed * 7u, seed * 13u );
  return vec3( pcg3( u ) & uvec3( 0xffffu ) ) / 65535.0;
}
float perlin( vec3 x, int P, uint seed ) {
  ivec3 i0 = ivec3( floor( x ) ); vec3 f = fract( x );
  vec3 u = f * f * f * ( f * ( f * 6.0 - 15.0 ) + 10.0 );
  float acc = 0.0;
  for ( int c = 0; c < 8; c ++ ) {
    ivec3 o = ivec3( c & 1, ( c >> 1 ) & 1, ( c >> 2 ) & 1 );
    vec3 g = normalize( h3( i0 + o, P, seed ) * 2.0 - 1.0 + 1e-4 );
    vec3 w = mix( 1.0 - u, u, vec3( o ) );
    acc += dot( g, f - vec3( o ) ) * w.x * w.y * w.z;
  }
  return acc;
}
float worley( vec3 x, int P, uint seed ) {
  ivec3 i0 = ivec3( floor( x ) );
  float best = 9.0;
  for ( int k = -1; k <= 1; k ++ ) for ( int j = -1; j <= 1; j ++ ) for ( int i = -1; i <= 1; i ++ ) {
    ivec3 c = i0 + ivec3( i, j, k );
    vec3 p = vec3( c ) + h3( c, P, seed );
    vec3 d = p - x; best = min( best, dot( d, d ) );
  }
  return sqrt( best );
}
void main() {
  vec3 q = vec3( gl_FragCoord.xy, uZ + 0.5 ) / uN;     // [0,1)^3
  float f = 0.5 * perlin( q * 4.0, 4, 11u ) + 0.27 * perlin( q * 8.0, 8, 18u ) + 0.15 * perlin( q * 16.0, 16, 25u ) + 0.08 * perlin( q * 32.0, 32, 32u );
  float r = clamp( 0.5 + f * 1.1, 0.0, 1.0 );
  float w = 0.65 * worley( q * 4.0, 4, 97u ) + 0.35 * worley( q * 8.0, 8, 131u );
  float g = clamp( 1.0 - w * 1.15, 0.0, 1.0 );
  gl_FragColor = vec4( r, g, 0.0, 1.0 );
}`;

export function makeNoise3D(renderer, N = 64) {
  const target = new THREE.WebGL3DRenderTarget(N, N, N, { format: THREE.RGFormat, type: THREE.UnsignedByteType, depthBuffer: false });
  const t = target.texture;
  t.format = THREE.RGFormat; t.type = THREE.UnsignedByteType;
  t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping;
  t.minFilter = t.magFilter = THREE.LinearFilter; t.generateMipmaps = false;
  const q = new FullScreenQuad(new THREE.ShaderMaterial({
    uniforms: { uZ: { value: 0 }, uN: { value: N } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }',
    fragmentShader: NOISE_FS, depthTest: false, depthWrite: false,
  }));
  const prev = renderer.getRenderTarget();
  for (let z = 0; z < N; z++) {
    q.material.uniforms.uZ.value = z;
    renderer.setRenderTarget(target, z);
    q.render(renderer);
  }
  renderer.setRenderTarget(prev);
  q.material.dispose(); q.dispose();
  return { texture: t, target };
}

// ------------------------------------------------------------------ ground / water map (RGBA half float)
// R: surface height the mist lies on (natural ground, or the water surface over the pond)
// G: open-water mask (thick away from the banks), B: low-ground mask (hollows, shore)
// A: openness — fraction of open sky within ~2 m (rooms ~0, open porches ~0.3, courtyard 1), from the
//    rain-occlusion heights: falling drizzle stays out of rooms, mist drifts under porches but not into rooms
export function makeGroundMap(layout, rainOcc = null, bounds = { minX: -36, minZ: -30, sizeX: 72, sizeZ: 60 }, res = 0.5) {
  const W = Math.round(bounds.sizeX / res), H = Math.round(bounds.sizeZ / res);
  const vals = new Float32Array(W * H * 4);
  const ss = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  for (let j = 0; j < H; j++) {
    const z = bounds.minZ + (j + 0.5) * res;
    for (let i = 0; i < W; i++) {
      const x = bounds.minX + (i + 0.5) * res;
      let gh = 0, sd = 10;
      try { gh = layout.groundHeight(x, z); sd = layout.shoreDistance(x, z); } catch { /* outside plan */ }
      const surf = sd < 0 ? Math.max(gh, layout.WATER_Y) : gh;
      const water = sd < 0 ? ss(0.2, 4.0, -sd) : 0;
      const low = sd < 0 ? 1 : Math.max(Math.exp(-sd / 2.5) * 0.8, 1 - ss(0.05, 1.2, gh));
      let open = 1;
      if (rainOcc) { const oh = rainOcc.heightAt(x, z); open = oh > surf + 1.2 ? 0 : 1; }
      const k = (j * W + i) * 4;
      vals[k] = surf; vals[k + 1] = water; vals[k + 2] = low; vals[k + 3] = open;
    }
  }
  // soften the masks (not the height) so the mist has no shoreline outline
  const blur = (ch, r) => {
    const tmp = new Float32Array(W * H);
    for (let pass = 0; pass < 2; pass++) {
      for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
        let s = 0, n = 0;
        for (let k = -r; k <= r; k++) { const ii = Math.min(W - 1, Math.max(0, i + k)); s += vals[(j * W + ii) * 4 + ch]; n++; }
        tmp[j * W + i] = s / n;
      }
      for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
        let s = 0, n = 0;
        for (let k = -r; k <= r; k++) { const jj = Math.min(H - 1, Math.max(0, j + k)); s += tmp[jj * W + i]; n++; }
        vals[(j * W + i) * 4 + ch] = s / n;
      }
    }
  };
  blur(1, 3); blur(2, 3); blur(3, Math.max(1, Math.round(1.6 / res)));
  const half = new Uint16Array(W * H * 4);
  for (let k = 0; k < half.length; k++) half[k] = THREE.DataUtils.toHalfFloat(vals[k]);
  const t = new THREE.DataTexture(half, W, H, THREE.RGBAFormat, THREE.HalfFloatType);
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.minFilter = t.magFilter = THREE.LinearFilter; t.generateMipmaps = false;
  // DataTexture rows run +z with v (flipY false): v = (z - minZ) / sizeZ
  t.flipY = false; t.needsUpdate = true;
  return { texture: t, bounds: new THREE.Vector4(bounds.minX, bounds.minZ, bounds.sizeX, bounds.sizeZ) };
}
