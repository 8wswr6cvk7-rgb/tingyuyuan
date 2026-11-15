// Ripple field: a tileable 4 m x 4 m patch rendered every frame into a 2-target half-float RT.
//   target 0: rgba = rain-ring slope (dh/dx, dh/dz), wind-wave slope (dh/dx, dh/dz)
//   target 1: rgba = |rain slope|^2, |wind slope|^2, rain height, 1
// Mipmapped: averaging target 1 gives E[s^2]; with E[s]^2 from target 0 the water shader recovers the
// sub-pixel slope variance it lost to filtering -> distant rain reads as a frosted/softened reflection
// instead of disappearing (LEAN-style). Rain rings: three drop-size layers in jittered cells (3x3
// neighbourhood, wrapped for tiling), physically sized capillary rings with dispersion & decay.
// Wind: 24 short-crested gravity-capillary waves on the tile lattice (deep-water dispersion).
import * as THREE from 'three';

export const TILE = 4.0;           // metres per tile

const VS = /* glsl */`
out vec2 vUv;
void main() { vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }`;

const FS = /* glsl */`
precision highp float;
uniform float uTime, uRain, uTile;
uniform vec4 uWaves[ 24 ];          // k.x, k.z (rad/m), slope amplitude, omega
in vec2 vUv;
layout( location = 0 ) out highp vec4 oSlope;
layout( location = 1 ) out highp vec4 oVar;

vec3 hash32( vec2 p ) {
  vec3 p3 = fract( vec3( p.xyx ) * vec3( 0.1031, 0.1030, 0.0973 ) );
  p3 += dot( p3, p3.yxz + 33.33 );
  return fract( ( p3.xxy + p3.yzz ) * p3.zyx );
}
float hash12( vec2 p ) { vec3 p3 = fract( vec3( p.xyx ) * 0.1031 ); p3 += dot( p3, p3.yzx + 33.33 ); return fract( ( p3.x + p3.y ) * p3.z ); }

// one layer of rain drops. N = cells per tile (integer => tileable)
void layer( vec2 q, float N, float period, float speed, float lam0, float life, float amp, float density, float seed,
            inout vec2 slope, inout float hgt ) {
  float c = uTile / N;
  vec2 g = q / c;
  vec2 gi = floor( g );
  for ( int j = -1; j <= 1; j ++ ) for ( int i = -1; i <= 1; i ++ ) {
    vec2 cell = gi + vec2( float( i ), float( j ) );
    vec2 wc = mod( cell, N );
    float ph = hash12( wc * 1.37 + seed * 11.7 );
    float tt = uTime / period + ph;
    float cyc = floor( tt );
    float age = fract( tt ) * period * ( 0.85 + 0.3 * hash12( wc + seed ) );
    if ( age > life ) continue;
    vec3 rnd = hash32( wc * 0.917 + vec2( cyc * 7.13, cyc * 3.71 ) + seed * 3.3 );
    if ( rnd.z > density ) continue;
    vec2 ctr = ( cell + 0.15 + 0.7 * rnd.xy ) * c;
    vec2 d = q - ctr;
    float r = length( d ) + 1e-5;
    float size = 0.55 + 0.45 * fract( rnd.z * 13.7 + rnd.x * 3.1 );
    float a = age / life;
    float lam = lam0 * ( 0.8 + 0.4 * size ) * ( 1.0 + 1.3 * a );   // rings spread out (dispersion)
    float k = 6.2831853 / lam;
    float R = speed * ( 0.75 + 0.35 * size ) * age;
    float x = r - R;
    float w = x < 0.0 ? 1.7 * lam : 0.55 * lam;
    float s = x / w;
    float env = exp( - s * s );
    float A = amp * size * smoothstep( 0.0, 0.07, age ) * pow( 1.0 - a, 1.7 ) / k;   // height (m); slope ~ amp
    float cs = cos( k * x ), sn = sin( k * x );
    float dhdr = A * env * ( - 2.0 * s / w * cs - k * sn );
    // impact rebound: small central bump during the first ~0.15 s
    float rc = lam * 0.9;
    float ab = A * 1.6 * ( 1.0 - smoothstep( 0.0, 0.16, age ) );
    float eb = exp( - r * r / ( rc * rc ) );
    dhdr += ab * eb * ( - 2.0 * r / ( rc * rc ) );
    slope += dhdr * d / r;
    hgt += A * env * cs + ab * eb;
  }
}

void main() {
  vec2 q = vUv * uTile;
  vec2 rs = vec2( 0.0 ); float rh = 0.0;
  float rain = clamp( uRain, 0.0, 1.0 );
  //     q   N     period speed  lambda life  amp   density                     seed
  layer( q, 22.0, 1.55, 0.17, 0.014, 0.85, 0.17, 0.80 * rain,                  1.0, rs, rh );
  layer( q, 12.0, 2.10, 0.20, 0.019, 1.10, 0.24, 0.025 + 0.42 * rain,          2.0, rs, rh );
  layer( q, 6.0,  2.90, 0.22, 0.026, 1.55, 0.24, 0.06 + 0.16 * rain,           3.0, rs, rh );
  vec2 ws = vec2( 0.0 );
  for ( int i = 0; i < 24; i ++ ) {
    vec4 w = uWaves[ i ];
    float ph = dot( w.xy, q ) - w.w * uTime + float( i ) * 2.39996;
    ws += w.z * normalize( w.xy ) * cos( ph );
  }
  oSlope = vec4( rs, ws );
  oVar = vec4( dot( rs, rs ), dot( ws, ws ), rh * 400.0, 1.0 );
}`;

export function createRippleField(ctx, { size = 1024 } = {}) {
  const { renderer } = ctx;
  const rt = new THREE.WebGLRenderTarget(size, size, {
    count: 2, type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false, stencilBuffer: false,
    wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping,
    minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: true,
  });
  const aniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  for (const t of rt.textures) {
    t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = aniso;
    t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = true;
  }

  // wind waves on the tile lattice, spread around the prevailing wind direction
  const r = ctx.rand(9137);
  const w = ctx.env.uniforms.uWind.value;
  const windAng = Math.atan2(w.y, w.x);
  const waves = [];
  const used = new Set();
  for (let i = 0; waves.length < 24 && i < 400; i++) {
    const n = waves.length;
    // 6 long gentle waves (0.25-0.9 m), 18 short capillary-gravity ripples (2-12 cm)
    const lam = n < 6 ? 0.25 * Math.pow(3.6, r()) : 0.02 * Math.pow(6, r());
    const ang = windAng + r.gauss() * (n < 6 ? 0.35 : 0.65) + (r() < 0.06 ? Math.PI : 0);
    const kk = TILE / lam;
    const a = Math.round(kk * Math.cos(ang)), b = Math.round(kk * Math.sin(ang));
    if (a === 0 && b === 0) continue;
    const key = a + ',' + b; if (used.has(key)) continue; used.add(key);
    const kx = 2 * Math.PI * a / TILE, kz = 2 * Math.PI * b / TILE;
    const k = Math.hypot(kx, kz);
    const omega = Math.sqrt(9.81 * k + 7.28e-5 * k * k * k);
    const amp = n < 6 ? 0.010 + 0.010 * r() : 0.022 + 0.026 * r() * (0.6 + 0.4 * Math.min(1, 60 / k));
    waves.push(new THREE.Vector4(kx, kz, amp, omega));
  }
  while (waves.length < 24) waves.push(new THREE.Vector4(1, 0, 0, 0));

  const mat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, vertexShader: VS, fragmentShader: FS,
    uniforms: {
      uTime: ctx.env.uniforms.uTime, uRain: ctx.env.uniforms.uRain, uTile: { value: TILE },
      uWaves: { value: waves },
    },
    depthTest: false, depthWrite: false,
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
  quad.frustumCulled = false;
  const scene = new THREE.Scene(); scene.add(quad);
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  return {
    rt, slopeTex: rt.textures[0], varTex: rt.textures[1], tile: TILE, size,
    waves,                                           // r7 s3 W1: the wave set, for the photo-mode tile (photomode/water.js)
    compile() {
      const prev = renderer.getRenderTarget();
      renderer.setRenderTarget(rt);
      try { return renderer.compileAsync(scene, cam); } finally { renderer.setRenderTarget(prev); }
    },
    update() {
      const prev = renderer.getRenderTarget();
      const prevAuto = renderer.autoClear;
      renderer.autoClear = false;
      renderer.setRenderTarget(rt);
      renderer.render(scene, cam);
      renderer.setRenderTarget(prev);
      renderer.autoClear = prevAuto;
    },
  };
}

/**
 * Ring buffer of world-space ripple impulses (drips, koi), read by the water shader.
 * add() overwrites the oldest entry; pack(now) compacts the live ones (age < life) to the front of the
 * uniform array once per frame and publishes their count, so the shader loops only over live rings.
 */
export function createImpulses(n = 96, life = 2.6) {
  const ring = Array.from({ length: n }, () => ({ x: 0, z: 0, t: -1e9, s: 0 }));
  const data = Array.from({ length: n }, () => new THREE.Vector4(0, 0, -1000, 0));
  const count = { value: 0 };
  let head = 0, added = 0;
  return {
    data, count, n, life,
    get added() { return added; },
    add(x, z, t, strength) {
      const r = ring[head]; r.x = x; r.z = z; r.t = t; r.s = strength;
      head = (head + 1) % n; added++;
    },
    pack(now) {
      let k = 0;
      for (let i = 0; i < n; i++) {
        const r = ring[i], age = now - r.t;
        if (age >= 0 && age < life) data[k++].set(r.x, r.z, r.t, r.s);
      }
      for (let i = k; i < n; i++) data[i].set(0, 0, -1000, 0);
      count.value = k;
      return k;
    },
  };
}

// r7 s3 W1 (photo mode, photomode/water.js): the same field shader renders the traced pond's normal tile
export { VS as RIPPLE_VS, FS as RIPPLE_FS };
