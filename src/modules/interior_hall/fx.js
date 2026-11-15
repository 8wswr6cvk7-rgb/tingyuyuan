// interior_hall — candle flame geometry and quiet incense smoke filaments.
import * as THREE from 'three';

// (round 1's analytic candle patch and additive flame shader were retired: the candles are now a real lamp and
// the flames use the module's shared material, so they cost no extra shader programs)

/** Teardrop flame geometry (base at y=0, height h, radius r). */
export function flameGeometry(h = 0.032, r = 0.0062) {
  const pts = [];
  for (let i = 0; i <= 14; i++) {
    const t = i / 14;
    const rr = r * Math.sin(Math.PI * Math.pow(t, 0.62)) * (1 - 0.25 * t);
    pts.push(new THREE.Vector2(Math.max(rr, 0.00005), t * h));
  }
  return new THREE.LatheGeometry(pts, 12);
}

// ------------------------------------------------------------------ incense smoke
// r5 (art#17 / arch#13): real incense smoke is a few hair-thin filaments that rise LAMINAR for 15-25 cm, then a
// sinuous instability grows into curls and the filaments part, widen and dissolve into faint turbulent wisps — bluish
// grey (fine particles scatter blue), never denser than ~0.2, with no edge anywhere. Here: 3 primary filaments from
// the stick tip plus secondary wisps that only appear above the laminar height (they share its path, then diverge).
// Every ribbon faces the camera across its own tangent (no flat sheets where a curl turns), keeps >= 1.2 px width
// with alpha scaled down instead (no sub-pixel shimmer: it is in the TAA transient layer), and is eaten away by an
// upward-advected noise whose threshold rises with height, so the top dissolves instead of ending in a cut.
const SMOKE_VS = /* glsl */`
uniform float uTime, uH;
uniform vec4 uWind;
uniform vec2 uDepthResolution;
attribute float aStrand;    // strand id (0..2 primary, 3.. secondary)
attribute float aSide;      // -1 .. 1 across the ribbon
varying float vT; varying float vSide; varying float vStrand; varying float vTl; varying float vCov; varying float vW; varying vec3 vWP;
#include <common>
#include <fog_pars_vertex>
float hsh( float n ) { return fract( sin( n * 12.9898 + 1.3 ) * 43758.5453 ); }
// laminar height fraction: the secondaries leave the column where the primary they ride on (s - 3) turns over
float lamOf( float s ) { float p = s >= 3.0 ? mod( s - 3.0, 3.0 ) : s; return 0.17 + 0.08 * hsh( p * 1.9 + 0.4 ); }
vec3 cl( float t, float s ) {
  float h = t * uH;
  float p = s >= 3.0 ? mod( s - 3.0, 3.0 ) : s;        // the primary whose path a wisp shares low down
  float ph = hsh( s * 7.1 ) * 6.283, ph2 = hsh( s * 3.7 ) * 6.283, pp = hsh( p * 5.9 ) * 6.283;
  float tl = lamOf( s );
  float tr = smoothstep( tl, tl + 0.16, t );
  float u = max( t - tl, 0.0 );
  vec3 c = vec3( 0.0006 * sin( uTime * 0.7 + pp ) * t, h, 0.0006 * cos( uTime * 0.6 + pp ) * t );
  // travelling sinuous waves (the pattern rises with the plume) whose amplitude grows past the laminar height;
  // the first wave is the primary's own, so a wisp peels off its filament instead of starting elsewhere
  float amp = tr * ( 0.003 + 0.09 * pow( u, 1.1 ) );
  float k1 = 12.0 + 6.0 * hsh( p * 2.3 ), k2 = 23.0 + 9.0 * hsh( s * 4.1 );
  float h1 = h - 0.07 * uTime, h2 = h - 0.1 * uTime;
  c.x += amp * ( sin( k1 * h1 + pp ) + 0.45 * sin( k2 * h2 + ph2 ) );
  c.z += amp * ( cos( k1 * 0.83 * h1 + pp * 1.3 ) + 0.4 * sin( k2 * 1.13 * h2 + ph ) );
  // roll-up: a rising helix whose radius grows just past the transition — seen from the side the filament loops
  // back on itself (the curls), then the loops smear out as the wisp widens
  float rc = tr * ( 0.012 + 0.016 * hsh( s * 3.1 ) ) * smoothstep( 0.0, 0.12, u ) * ( 1.0 - 0.5 * smoothstep( 0.25, 0.6, u ) );
  float wr = 28.0 + 10.0 * hsh( s * 1.7 );
  c.x += rc * cos( wr * ( h - 0.06 * uTime ) + ph );
  c.z += rc * sin( wr * ( h - 0.06 * uTime ) + ph );
  // the filaments part: each wisp leaves the column its own way
  vec2 dv = vec2( hsh( s * 9.1 ) - 0.5, hsh( s * 6.7 ) - 0.5 ) * ( s >= 3.0 ? 1.0 : 0.55 );
  c.xz += dv * 0.2 * pow( u, 1.4 ) * tr;
  // slow room air + the garden wind leaking in through the open doors (very low)
  c.xz += t * t * ( vec2( 0.035 * sin( uTime * 0.05 + pp ), 0.025 * cos( uTime * 0.043 + pp ) ) + uWind.xy * uWind.z * 0.03 );
  return c;
}
void main() {
  float t = position.y, s = aStrand;
  float tl = lamOf( s );
  vec3 wc = ( modelMatrix * vec4( cl( t, s ), 1.0 ) ).xyz;
  vec3 wa = ( modelMatrix * vec4( cl( max( t - 0.006, 0.0 ), s ), 1.0 ) ).xyz;
  vec3 wb = ( modelMatrix * vec4( cl( min( t + 0.006, 1.0 ), s ), 1.0 ) ).xyz;
  vec3 T = normalize( wb - wa + vec3( 0.0, 1e-5, 0.0 ) );
  vec3 toCam = cameraPosition - wc;
  float dist = length( toCam );
  vec3 side = cross( T, toCam / max( dist, 1e-4 ) );
  side = length( side ) > 1e-3 ? normalize( side ) : vec3( 1.0, 0.0, 0.0 );
  // width: a hair near the stick; the wisps widen as they part (secondaries more)
  // width: a hair near the stick; past the transition the filament opens into a soft veil (wisps at once)
  float tr = smoothstep( tl, tl + 0.14, t );
  float w = 0.0007 + tr * ( ( s >= 3.0 ? 0.007 : 0.0025 ) + ( 0.018 + 0.022 * hsh( s * 8.3 ) ) * smoothstep( tl + 0.04, 1.0, t ) );
  float vh = uDepthResolution.y > 100.0 ? uDepthResolution.y : 900.0;
  float px = 2.0 * dist / ( projectionMatrix[ 1 ][ 1 ] * vh );
  float wE = max( w, 1.2 * px );
  vec3 wp = wc + side * aSide * wE;
  vT = t; vSide = aSide; vStrand = s; vTl = tl; vCov = w / wE; vW = w; vWP = wp;
  vec4 mvPosition = viewMatrix * vec4( wp, 1.0 );
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;
const SMOKE_FS = /* glsl */`
uniform float uTime, uDay, uLamps, uH;
uniform vec3 uLampPos;
varying float vT; varying float vSide; varying float vStrand; varying float vTl; varying float vCov; varying float vW; varying vec3 vWP;
#include <common>
#include <fog_pars_fragment>
float hs2( vec2 p ) { return fract( sin( dot( p, vec2( 127.1, 311.7 ) ) ) * 43758.5453 ); }
float vn( vec2 p ) { vec2 i = floor( p ), f = fract( p ); vec2 u = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( hs2( i ), hs2( i + vec2( 1, 0 ) ), u.x ), mix( hs2( i + vec2( 0, 1 ) ), hs2( i + vec2( 1, 1 ) ), u.x ), u.y ); }
void main() {
  float sec = step( 3.0, vStrand );
  float across = exp( - vSide * vSide * 2.2 );
  float h = vT * uH;
  // dissolve: noise advected up with the plume (~8 cm/s); its threshold rises with height => breaks, then gone
  float xs = vSide * ( 0.9 + 140.0 * vW );     // broad veils break up across their width too
  float n = vn( vec2( h * 38.0 - uTime * 3.0, vStrand * 5.3 + xs ) ) * 0.65 + vn( vec2( h * 95.0 - uTime * 7.5, vStrand * 2.1 - xs * 1.9 ) ) * 0.35;
  float past = smoothstep( vTl, 1.0, vT );
  float thr = past * 0.78;
  float keep = smoothstep( thr, thr + 0.22, n );
  float fade = smoothstep( 0.0, 0.03, vT ) * ( 1.0 - smoothstep( 0.28, 0.88, vT ) );
  float appear = mix( 1.0, smoothstep( vTl + 0.02, vTl + 0.18, vT ), sec );
  // the same smoke spread over a wider veil is fainter (density ~ 1 / width), never below a whisper
  float dens = mix( 0.13, 0.05, sec ) * clamp( 0.0016 / vW, 0.22, 1.0 );
  float a = min( across * fade * appear * keep * dens * vCov, 0.25 );
  // light: bluish grey by day (fine particles scatter blue), warm lantern glow by night
  // (the smoke is indoors: lit by the room's daylight, a fraction of the sky's — it must not glow like a lamp)
  vec3 day = vec3( 0.17, 0.19, 0.225 ) * uDay;
  float d = length( uLampPos - vWP );
  vec3 lamp = vec3( 0.9, 0.58, 0.32 ) * uLamps * 1.4 / ( 1.0 + d * d * 0.9 );
  vec3 col = day + lamp + vec3( 0.015, 0.017, 0.02 );
  gl_FragColor = vec4( col * a, a );
  #include <fog_fragment>
}`;
/** Incense smoke rising from origin; height H metres; 3 primary filaments + (strands - 3) secondary wisps. */
export function makeSmoke(ctx, H = 0.95, strands = 7, segs = 140) {
  const pos = [], strand = [], side = [], idx = [];
  for (let s = 0; s < strands; s++) {
    const base = pos.length / 3;
    for (let i = 0; i <= segs; i++) {
      const t = Math.pow(i / segs, 1.15);          // a little denser near the stick (the thin laminar part)
      for (const sd of [-1, 1]) { pos.push(0, t, 0); strand.push(s); side.push(sd); }
    }
    for (let i = 0; i < segs; i++) { const a = base + i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aStrand', new THREE.Float32BufferAttribute(strand, 1));
  g.setAttribute('aSide', new THREE.Float32BufferAttribute(side, 1));
  g.setIndex(idx);
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, H / 2, 0), H);
  const U = ctx.env.uniforms;
  const m = new THREE.ShaderMaterial({
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { uH: { value: H }, uLampPos: { value: new THREE.Vector3() } }]),
    vertexShader: SMOKE_VS, fragmentShader: SMOKE_FS,
    transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: true,
    blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
  });
  m.name = 'ih_incense_smoke';
  m.uniforms.uTime = U.uTime; m.uniforms.uDay = U.uDay; m.uniforms.uLamps = U.uLamps;
  m.uniforms.uWind = U.uWind || { value: new THREE.Vector4() };
  m.uniforms.uDepthResolution = U.uDepthResolution || { value: new THREE.Vector2(1600, 900) };
  const mesh = new THREE.Mesh(g, m);
  mesh.frustumCulled = false;
  mesh.renderOrder = 5;
  return mesh;
}
