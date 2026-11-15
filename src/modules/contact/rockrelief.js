// 湖石 RELIEF FOR THE PATH TRACER (r7 s3 contact, parity #7). DEFAULT OFF (?ctrockpt).
// RT draws the lake-rock skin analytically in object space (rockery/material.js: clustered solution cups 2-16 cm, 皱 creases
// 4-8 cm apart running down the fall line, 0.6-2 cm solution pits, a shader-only cavity occlusion rkMAO) and replaces the
// library's pit normal map by the geometry normal. The tracer gets per-vertex albedo only and re-adds the library pit map
// (faceted dents, no dark cavities). This bakes ONE tileable 0.5 m tile of the same relief vocabulary on the GPU at load
// (periodic value noise, integer cell counts per tile; not the exact RT pattern - the RT one is 3D object-space noise):
//   normalMap  RGBA8 tangent-space normal (the tracer's triplanar 'tri' path tiles it per tileM metres)
//   cavityMap  RGBA8: R = cavity occlusion (1 open .. ~.55 deep in a cup / pit / crease hollow), G = height (debug)
// Read back to CPU DataTextures (the tracer's texture arrays pack image data). The rock materials carry
// userData.pmRockPT = { noLibNormal: true, relief: { normalMap, cavityMap, tileM, strength } } (rockery.js) - the photo-mode
// owner's materials.js uses it on ?ctrockpt pages (NOTES hook, r7_s3_parity).
import * as THREE from 'three';

const PARAMS = typeof location !== 'undefined' ? new URLSearchParams(location.search) : new URLSearchParams('');
// post-freeze flip (planner 11-06: parity matrix #7, a parity fix -> DEFAULT ON); '?ctrockpt=0' restores the library pits
export const ROCKPT_ON = PARAMS.get('ctrockpt') !== '0';
const N = 1024, TILE_M = 0.5;

const VS = /* glsl */`varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }`;
const COMMON = /* glsl */`
varying vec2 vUv;
float hs( vec2 c, float P, float s ) { c = mod( c, P ); vec3 p = fract( vec3( c, s ) * vec3( 0.1031, 0.1030, 0.0973 ) ); p += dot( p, p.yzx + 33.33 ); return fract( ( p.x + p.y ) * p.z ); }
float vn( vec2 x, float P, float s ) {
  vec2 i = floor( x ), f = fract( x ); f = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( hs( i, P, s ), hs( i + vec2( 1.0, 0.0 ), P, s ), f.x ), mix( hs( i + vec2( 0.0, 1.0 ), P, s ), hs( i + vec2( 1.0, 1.0 ), P, s ), f.x ), f.y );
}
float fbm( vec2 x, float P, float s ) { float a = 0.5, t = 0.0; for ( int i = 0; i < 4; i ++ ) { t += a * vn( x, P, s + float( i ) * 7.1 ); x *= 2.0; P *= 2.0; a *= 0.5; } return t * 1.0667; }
// isolated cups (only cells whose hash < share carry one): x depth 0..1 (parabolic dish), y rim band
vec2 cups( vec2 x, float P, float share, float s ) {
  vec2 i = floor( x ), f = fract( x ); float dep = 0.0, rim = 0.0;
  for ( int yy = -1; yy <= 1; yy ++ ) for ( int xx = -1; xx <= 1; xx ++ ) {
    vec2 g = vec2( float( xx ), float( yy ) ), c = i + g;
    if ( hs( c, P, s + 5.7 ) > share ) continue;
    vec2 o = g + vec2( hs( c, P, s ), hs( c, P, s + 17.31 ) ) * 0.8 + 0.1 - f;
    o.y *= mix( 0.7, 0.92, hs( c, P, s + 6.6 ) );                     // a little elongated down the fall line (v = up)
    float r = mix( 0.3, 0.74, hs( c, P, s + 9.1 ) ), d = length( o ) / r;
    float w = mix( 0.55, 1.0, hs( c, P, s + 8.8 ) );
    // v2 (11-06 PT A/B: the clipped parabola + a 2.5 mm rim band drew closed OUTLINES on every cup in the tracer): a dish with zero
    // slope at its edge, and only a broad, faint lip
    float q = max( 0.0, 1.0 - d * d );
    dep = max( dep, q * q * w );
    rim = max( rim, smoothstep( 0.6, 1.0, d ) * ( 1.0 - smoothstep( 1.0, 1.5, d ) ) );
  }
  return vec2( dep, rim );
}
// relief at uv (tile 0..1): x height (m-ish, negative = hollow), y cavity occlusion
vec2 relief( vec2 uv ) {
  // cell counts per 0.5 m tile ~ the RT frequencies (cups 9 / 24 per m, creases 15 x 7 / 34 x 15 per m, pits 55 per m)
  vec2 w = vec2( fbm( uv * 6.0, 6.0, 1.0 ), fbm( uv * 6.0, 6.0, 4.0 ) ) - 0.5;   // slow warp
  float cl = smoothstep( 0.45, 0.75, fbm( uv * 2.0, 2.0, 13.0 ) );                 // clusters
  vec2 cb = cups( uv * 5.0 + w * 0.7, 5.0, 0.16 + 0.2 * cl, 21.0 );
  vec2 cs = cups( uv * 12.0 + w * 1.6, 12.0, 0.7 * cl, 37.0 );
  float sc = max( cb.x * 0.8, cs.x );
  // 皱 creases: |noise| ridges, stretched down the fall line (v)
  vec2 cw = uv + w * 0.06;
  float k1 = 1.0 - abs( 2.0 * vn( vec2( cw.x * 8.0, cw.y * 4.0 ), 8.0, 51.0 ) - 1.0 );
  float k2 = 1.0 - abs( 2.0 * vn( vec2( cw.x * 17.0, cw.y * 8.0 ), 17.0, 61.0 ) - 1.0 );
  float kp = 0.45 + 0.55 * smoothstep( 0.3, 0.7, vn( uv * 2.0, 2.0, 19.0 ) );
  float kv = k1 * k1 * k1 * 0.7 + k2 * k2 * k2 * 0.3;
  // solution pits 0.6-2 cm, clustered
  float pm = smoothstep( 0.55, 0.8, fbm( uv * 2.0, 2.0, 31.0 ) );
  vec2 pc = cups( uv * 28.0 + w * 0.9, 28.0, 0.55 * smoothstep( 0.35, 0.75, fbm( uv * 4.0, 4.0, 17.0 ) ), 71.0 );
  float pit = smoothstep( 0.2, 0.7, pc.x ) * pm;
  float soft = fbm( uv * 4.0, 4.0, 81.0 ) - 0.5;
  float h = - 0.010 * cb.x * 0.8 - 0.006 * cs.x + 0.0006 * ( cb.y + cs.y ) - 0.004 * pit + 0.004 * ( kv - 0.35 ) * kp + 0.006 * soft;
  // v2: the cup hollows themselves read darker (the tracer has no rkMAO; occlusion by depth), pits darker still
  float cav = 1.0 - 0.30 * sc - 0.24 * pit - 0.12 * ( 1.0 - k1 ) * ( 1.0 - k1 ) * kp;
  return vec2( h, clamp( cav, 0.5, 1.0 ) );
}
`;
const FS_H = /* glsl */`${COMMON}
void main() { vec2 r = relief( vUv ); gl_FragColor = vec4( r.y, r.x * 20.0 + 0.5, 0.0, 1.0 ); }`;
const FS_N = /* glsl */`${COMMON}
uniform float uK;
void main() {
  float e = 1.0 / ${N}.0, m = ${TILE_M};
  float hx = relief( vUv + vec2( e, 0.0 ) ).x - relief( vUv - vec2( e, 0.0 ) ).x;
  float hy = relief( vUv + vec2( 0.0, e ) ).x - relief( vUv - vec2( 0.0, e ) ).x;
  vec3 n = normalize( vec3( - hx / ( 2.0 * e * m ) * uK, - hy / ( 2.0 * e * m ) * uK, 1.0 ) );
  gl_FragColor = vec4( n * 0.5 + 0.5, 1.0 );
}`;

let CACHE = null;
/** Bake (once) and return { normalMap, cavityMap, tileM, strength, ms } or null. */
export function bakeRockRelief(renderer, strength = 1) {
  if (CACHE) return CACHE;
  const t0 = performance.now();
  const rt = new THREE.WebGLRenderTarget(N, N, { type: THREE.UnsignedByteType, format: THREE.RGBAFormat, depthBuffer: false, generateMipmaps: false });
  const scene = new THREE.Scene(), cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), null); quad.frustumCulled = false; scene.add(quad);
  const read = (fs, uniforms = {}) => {
    quad.material = new THREE.ShaderMaterial({ vertexShader: VS, fragmentShader: fs, uniforms, depthTest: false, depthWrite: false });
    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(rt); renderer.render(scene, cam); renderer.setRenderTarget(prev);
    const buf = new Uint8Array(N * N * 4); renderer.readRenderTargetPixels(rt, 0, 0, N, N, buf);
    quad.material.dispose();
    const t = new THREE.DataTexture(buf, N, N, THREE.RGBAFormat, THREE.UnsignedByteType);
    t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
    t.generateMipmaps = true; t.colorSpace = THREE.NoColorSpace; t.needsUpdate = true;
    return t;
  };
  try {
    const cavityMap = read(FS_H); cavityMap.name = 'contact_rock_cavity';
    const normalMap = read(FS_N, { uK: { value: strength } }); normalMap.name = 'contact_rock_relief_n';
    CACHE = { normalMap, cavityMap, tileM: TILE_M, strength, ms: Math.round(performance.now() - t0) };
  } catch (e) { console.warn('[contact] rock relief bake failed', e); CACHE = null; }
  finally { rt.dispose(); quad.geometry.dispose(); }
  return CACHE;
}
