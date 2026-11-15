// Rain splashes: tiny short-lived crowns on exposed surfaces near the camera. Each instance
// re-seeds its position every cycle (hash of instance id + cycle), lands on the top surface from
// the rain-occlusion map (water surface over the pond), so sheltered ground never gets splashes.
// r5 (audit detail#17: two crowns on the hall steps, one fleck on the pebble court at 0.6-2 m): a second, dense
// near-field layer (the first uNearCount instances) covers a 6 x 6 m square around the ground point the camera
// looks at, and every crown is about twice as large (extent ~ uSizeK, droplet speeds ~ sqrt) and lives 1.6x
// longer. Light rain (~400 drops / m² / s) really splashes 10+ times per m² in any 1/48 s frame.
// r5 cycle 4: the near layer had ~2 visible crowns per m² (1600 instances, a crown's droplets are airborne for only
// ~0.15 s of its ~1 s cycle), so a 1 m² patch at the visitor's feet was often empty: 4000 near instances now
// (~8 visible per m²), each impact starts with a small crown cup (the corona wall, ~30 ms), and where water stands
// (the hall apron 散水, the pebble court 花街铺地, the terrace) the same impact also leaves a capillary ring:
// ring instances [uRingStart, +uRingCount) mirror near instances [0, uRingCount) (same hash, same cycle) and are
// drawn as horizontal quads in the same draw call / program.
import * as THREE from 'three';
// r6 (a5 steps_14: white 'hair' specks and stamped rings on the treads): splash droplets use the clear-water model
// (body capped at 0.8x the sky, x0.7 alpha), standing-water rings only modulate the film (dark trough + faint crest).
import { HASH_GLSL, LIGHT_GLSL, OCC_GLSL, CAP_GLSL, GUST_GLSL, WATER_GLSL, quadGeometry, particleMaterial, tagParticles } from './common.js';
import { COURTYARD } from '../../layout.js';

const VS = /* glsl */`
${HASH_GLSL}
${LIGHT_GLSL}
${OCC_GLSL}
${GUST_GLSL}
${WATER_GLSL}
attribute vec4 aRnd;    // x phase, y period rnd, z life rnd, w size rnd
uniform vec3 uCenter, uCenterN;
uniform float uRadius, uRadiusN, uNearCount, uSizeK, uLifeK, uT, uDensity, uPixelAngle, uAlpha;
uniform float uRingStart, uRingAlpha, uRingK;
uniform vec4 uWetRect[ 3 ];   // xz boxes (minX, maxX, minZ, maxZ) where rain water stands on flat paving
uniform vec3 uDryCirc[ 4 ];   // x, z, r: lawn / planter / feature-stone beds inside them (no standing water)
varying vec2 vQ;
varying vec4 vInfo;     // age01, seed, size, onWater
varying vec3 vCol, vRight, vSpec;
varying float vA, vPix, vAge, vRing;
#include <fog_pars_vertex>
// 0 dry, 1 apron / terrace (water film on flat slabs), 0.5 pebble court (water only in the hollows between pebbles)
float wetK( vec2 p ) {
  for ( int i = 0; i < 4; i ++ ) if ( length( p - uDryCirc[ i ].xy ) < uDryCirc[ i ].z ) return 0.0;
  for ( int i = 0; i < 3; i ++ ) {
    vec4 r = uWetRect[ i ];
    if ( p.x > r.x && p.x < r.y && p.y > r.z && p.y < r.w ) return i == 1 ? 0.5 : 1.0;
  }
  return 0.0;
}
void main() {
  // r5: ring instances re-evaluate the impact of their partner near instance (aRnd is copied in JS)
  bool ring = float( gl_InstanceID ) >= uRingStart;
  int pid = ring ? gl_InstanceID - int( uRingStart ) : gl_InstanceID;
  float period = mix( 0.5, 1.5, aRnd.y );
  float life = mix( 0.14, 0.24, aRnd.z ) * uLifeK;
  float c = uT / period + aRnd.x;
  int k = int( floor( c ) );
  float age = fract( c ) * period;
  uint id = uint( pid ) * 7919u + 13u;
  float hx = hk( id, k, 11u ), hz = hk( id, k, 12u ), hv = hk( id, k, 13u );
  bool nearL = float( pid ) < uNearCount;
  // stable cell anchor (snapped) so a live splash never slides with the camera
  vec2 anchor = nearL ? floor( uCenterN.xz ) + 0.5 : floor( uCenter.xz / 3.0 ) * 3.0 + 1.5;
  vec2 rq = vec2( hx, hz ) * 2.0 - 1.0;
  // far layer: denser close to the eye (sqrt-ish radial distribution); near layer: uniform square
  vec2 xz = nearL ? anchor + rq * uRadiusN : anchor + rq * abs( rq ) * uRadius * 0.55 + rq * uRadius * 0.45;
  float occ = occNearest( xz );
  float y = max( occ, WATER_Y );
  float water = step( occ, WATER_Y - 0.01 );
  // r3b: the gust sheets that sweep the rain also sweep the splashes
  float on = step( hv, min( uDensity * gustDensity( gustField( xz ) ), 1.0 ) ) * step( -99.0, occ );
  vec3 center = vec3( xz.x, y, xz.y );
  vec3 toCam = cameraPosition - center;
  float dist = length( toCam ); toCam /= max( dist, 1e-4 );
  float pix = dist * uPixelAngle;
  vec3 up = vec3( 0.0, 1.0, 0.0 );
  vec3 right = normalize( cross( up, toCam ) + vec3( 1e-5, 0.0, 0.0 ) );
  float sz = mix( 0.7, 1.25, aRnd.w ) * ( water > 0.5 ? 0.7 : 1.0 ) * uSizeK;
  vec2 ea = abs( xz - anchor );
  float fade = nearL ? smoothstep( 0.3, 0.8, dist ) * ( 1.0 - smoothstep( uRadiusN * 0.75, uRadiusN, max( ea.x, ea.y ) ) )
                     : smoothstep( 0.4, 1.0, dist ) * ( 1.0 - smoothstep( uRadius * 0.6, uRadius, dist ) );
  vec3 wp;
  vec3 sky = skyAmbient();
  if ( ring ) {
    // capillary ring on standing water: only on flat paving inside the wet zones (a kerb / step edge drains)
    float lifeR = min( 0.55, period * 0.95 );
    float d = 0.05;
    float flt = step( abs( occNearest( xz + vec2( d, 0.0 ) ) - occ ), 0.01 ) * step( abs( occNearest( xz - vec2( d, 0.0 ) ) - occ ), 0.01 )
               * step( abs( occNearest( xz + vec2( 0.0, d ) ) - occ ), 0.01 ) * step( abs( occNearest( xz - vec2( 0.0, d ) ) - occ ), 0.01 );
    float vis = on * step( age, lifeR ) * flt * step( hk( id, k, 17u ), wetK( xz ) ) * ( 1.0 - water ) * step( occ, 0.08 );   // ground-level paving only (the hall steps drain)
    float Rmax = 0.015 * sz * uRingK * ( 0.65 + 0.7 * hk( id, k, 18u ) );
    float hw = Rmax * 1.3 + pix * 2.0;
    wp = center + vec3( position.x * hw, 0.004, position.y * hw );
    vQ = position.xy * hw;
    vA = uAlpha * uRingAlpha * vis * fade;
    vInfo = vec4( age / lifeR, Rmax, sz, lifeR );
    // the crest mirrors the brighter sky higher up (a tilted water surface), the trough the dark surroundings
    vCol = sky * ( 0.8 + 0.4 * uNight ) + uFogColor * 0.8 * uNight;
    vSpec = sky * 1.6 + uFogColor * uNight + capLamp( lampLight( center, - toCam, 0.0, 1.0 ), 1.5 ) * 1.2;
  } else {
    float vis = on * step( age, life );
    float hw = 0.1 * sz + pix * 2.0;
    float hgt = 0.045 * sz + pix * 2.0;
    wp = center + right * ( position.x * hw ) + up * ( ( position.y * 0.5 + 0.5 ) * hgt ) + toCam * 0.015;
    vQ = vec2( position.x * hw, ( position.y * 0.5 + 0.5 ) * hgt );
    vA = uAlpha * vis * fade;
    vInfo = vec4( age / life, hv * 91.7, sz, water );
    // r3b: splash droplets are tiny lenses like the falling drops (refracted surroundings: darker than the
    // sky, not white specks), lamp light forward-scattered through them
    vec3 lamp = capLamp( dropLamp( center, - toCam ) * 4.0, 2.5 );
    vCol = capSky( dropEnv() * 1.1, 0.8 ) + lamp * ( 1.0 - 0.8 * uDay );
    vSpec = capSky( skyMean() * 0.9, 1.3 ) + lamp * ( 1.0 - 0.8 * uDay );
  }
  vec4 mvPosition = viewMatrix * vec4( wp, 1.0 );
  gl_Position = projectionMatrix * mvPosition;
  if ( vA < 0.002 ) gl_Position = vec4( 2.0, 2.0, 2.0, 1.0 );
  vRight = right;
  vPix = pix;
  vAge = age;
  vRing = ring ? 1.0 : 0.0;
  #include <fog_vertex>
}`;

const FS = /* glsl */`
${CAP_GLSL}
uniform float uShutter;
varying vec2 vQ;
varying vec4 vInfo;
varying vec3 vCol, vRight, vSpec;
varying float vA, vPix, vAge, vRing;
#include <fog_pars_fragment>
float h11( float x ) { return fract( sin( x * 127.1 ) * 43758.5453 ); }
void main() {
  vec3 col; float a;
  if ( vRing > 0.5 ) {
    // r5: an expanding capillary crest (mirrors the brighter sky) with a darker trough inside, damped fast
    float t = vInfo.x, age = vAge, Rmax = vInfo.y;
    float R = Rmax * ( 1.0 - exp( - age * 7.0 ) );
    float d = length( vQ );
    float w0 = Rmax * ( 0.06 + 0.16 * t );
    float wdt = max( w0, vPix * 1.1 );
    float x = ( d - R ) / wdt;
    float crest = exp( - x * x );
    float xt = ( d - R + 1.4 * wdt ) / ( wdt * 1.3 );
    float trough = exp( - xt * xt );
    float x2 = ( d - R * 0.5 ) / wdt;
    float crest2 = exp( - x2 * x2 ) * 0.35 * smoothstep( 0.15, 0.45, t );
    float lf = ( 1.0 - t ) * ( 1.0 - t ) * min( 1.0, w0 / wdt ) * smoothstep( 0.0, 0.06, t );
    float cr = ( crest + crest2 ) * lf, tr = trough * lf;
    // r6: the ripple only modulates the film: the trough darkens it, the crest adds a faint sky / lamp line
    a = ( tr * 0.18 + cr * 0.05 ) * vA;
    vec3 Lp = cr * 0.05 * vA * vSpec * 0.6;
    if ( a < 0.002 ) discard;
    gl_FragColor = vec4( capColor( Lp / a, a ), a );
    #include <fog_fragment>
    return;
  }
  float u = vInfo.x, sd = vInfo.y, sz = vInfo.z;
  // r5: real seconds (life x uLifeK); droplet speeds ~ sqrt( sz ) so the crown's extent scales with sz
  float t = vAge;
  float kv = sqrt( max( sz, 0.05 ) );
  float r0 = 0.0009 * kv;   // r6: 1.27 -> 0.9 mm x kv (drizzle splash droplets are sub-mm: specks, not white flecks)
  float rd = max( r0, vPix * 0.6 );
  float cov = min( 1.0, pow( r0 / rd, 2.0 ) * 2.0 );
  // r6 (dusk steps: a glitter carpet of droplet specks on the dark treads): drizzle drops (0.6-1.5 mm at 2.6-4.6 m/s)
  // sit around the thin-film splashing threshold (We Oh^-0.4 ~ 2100), so only the larger ~45 % of impacts throw
  // secondary droplets, and those throw 4-9 of them; the rest only leave the cup / ring
  float spl = step( h11( sd * 3.17 + 0.71 ), 0.45 );
  float nDrop = spl * ( 4.0 + floor( 6.0 * h11( sd * 5.9 + 0.3 ) ) );
  a = 0.0;
  for ( int j = 0; j < 9; j ++ ) {
    float fj = float( j );
    if ( fj >= nDrop ) break;
    float ang = fj * 0.6981 + sd + ( h11( fj + sd ) - 0.5 ) * 0.8;
    float hs = kv * ( 0.22 + 0.35 * h11( fj * 3.7 + sd * 1.3 ) );
    float vs = kv * ( 0.4 + 0.5 * h11( fj * 5.3 + sd * 2.1 ) );
    vec3 o = vec3( cos( ang ) * hs * t, vs * t - 4.9 * t * t, sin( ang ) * hs * t );
    if ( o.y < -0.001 ) continue;
    // r3b: exposed for the shutter -> a short faint dash along the droplet's flight
    float t0 = max( t - uShutter, 0.0 );
    vec3 o0 = vec3( cos( ang ) * hs * t0, vs * t0 - 4.9 * t0 * t0, sin( ang ) * hs * t0 );
    vec2 b2 = vec2( dot( o, vRight ), o.y ), a2 = vec2( dot( o0, vRight ), max( o0.y, 0.0 ) );
    vec2 ab = b2 - a2;
    float l2 = dot( ab, ab );
    float hh = l2 > 1e-12 ? clamp( dot( vQ - a2, ab ) / l2, 0.0, 1.0 ) : 1.0;
    float d = length( vQ - a2 - ab * hh );
    // r5: perceptual spread (sqrt with the same floor as the falling drips) so a droplet's dash registers in a still
    // r5 c9: x0.8 -> x0.42 (c7: a carpet of bright white 'hair' bursts on the steps at 1-2 m)
    a += smoothstep( rd, rd * 0.3, d ) * cov * sqrt( ( 2.0 * rd ) / ( 2.0 * rd + sqrt( l2 ) ) ) * ( 0.55 + 0.45 * hh ) * 0.3;   // r6: 0.42 -> 0.3
  }
  // r5: the crown cup (the corona wall) of the first ~30 ms: a thin rim (never a filled disc), only its rolled top
  // catches the sky; ~1.5 cm across for a drizzle drop (x uSizeK)
  float ct = 0.03;
  float cr = sz * 0.0085 * smoothstep( 0.0, 0.01, t ) * ( 1.0 + 3.0 * t );
  float ch = sz * 0.0065 * sin( 3.1416 * clamp( t / ct, 0.0, 1.0 ) );
  vec2 cq = vec2( vQ.x / max( cr, 1e-4 ), ( vQ.y - ch * 0.5 ) / max( ch * 0.6 + vPix, 1e-4 ) );
  float cl = length( cq );
  float wall = smoothstep( 0.5, 0.85, cl ) * smoothstep( 1.1, 0.85, cl );
  float cup = wall * step( t, ct ) * min( 1.0, cr / max( vPix * 1.5, 1e-5 ) ) * ( 1.0 - vInfo.w ) * mix( 0.25, 1.0, spl );
  float rimTop = smoothstep( 0.2, 0.9, cq.y ) * cup;
  // tiny central jet on water, small sheet on stone
  // r6 (dusk steps: 3 x 7 px white pegs on the treads): a Worthington jet only rises from deep water (the pond), never
  // from a wet slab; ~1 mm thick, tapering to its tip, sub-pixel jets cover their line partially
  float jw = 0.0006 * sz;
  float jh = 0.02 * sz * smoothstep( 0.0, 0.25, u );
  float jet = smoothstep( 0.5, 0.0, u ) * smoothstep( jw + vPix * 0.7, 0.0, abs( vQ.x ) ) * ( 1.0 - smoothstep( jh * 0.5, jh, vQ.y ) ) * step( 0.5, vInfo.w );
  jet *= min( 1.0, jw / max( vPix, 1e-5 ) );
  // r6 (dusk treads: the cup read as bright white 'O' decals, 100-128 sRGB on a 15-30 tread): the corona wall is a thin,
  // mostly transparent water sheet; ~10 % of it shows (Fresnel + its refracted surroundings), its rolled top a faint sky line
  a = min( a + jet * 0.3 + cup * 0.12, 1.0 ) * ( 1.0 - smoothstep( 0.6, 1.0, u ) ) * vA;
  if ( a < 0.002 ) discard;
  // each droplet also mirrors a speck of the overcast sky (r5: a little lighter than the lens' mean tone)
  // (r5 c9: the speck 0.12 -> 0.05: droplets are lenses, darker than the sky, not white flecks)
  col = vCol + vSpec * ( 0.05 + 0.25 * rimTop );
  gl_FragColor = vec4( capColor( col, a ), a );
  #include <fog_fragment>
}`;

export function buildSplashes(ctx, root, shared, opts = {}) {
  const P = ctx.params;
  const num = (k, d) => (P.has(k) ? Number(P.get(k)) : d);
  const nearCount = Math.round(opts.nearCount ?? num('wxsn', 4000));
  const ringCount = Math.min(nearCount, Math.round(opts.ringCount ?? num('wxsrc', 3000)));
  const base = (opts.count ?? 3600) + nearCount;
  const count = base + ringCount;
  const r = ctx.rand(5151);
  const g = quadGeometry(true);
  const rnd = new Float32Array(count * 4);
  for (let i = 0; i < base * 4; i++) rnd[i] = r();
  // ring instance j mirrors near instance j (same phase, period, size)
  for (let j = 0; j < ringCount; j++) for (let c = 0; c < 4; c++) rnd[(base + j) * 4 + c] = rnd[j * 4 + c];
  g.setAttribute('aRnd', new THREE.InstancedBufferAttribute(rnd, 4));
  g.instanceCount = count;
  // wet zones where rain water stands on flat paving: the hall apron (散水 strip under the drip line), the pebble
  // court (water between the pebbles) and the waterside terrace (bounding boxes; the flatness test trims kerbs)
  const bbox = (pts) => { let a = 1e9, b = -1e9, c = 1e9, d = -1e9; for (const [x, z] of pts) { a = Math.min(a, x); b = Math.max(b, x); c = Math.min(c, z); d = Math.max(d, z); } return new THREE.Vector4(a, b, c, d); };
  const wet = [
    COURTYARD?.apron ? new THREE.Vector4(...COURTYARD.apron) : new THREE.Vector4(0, 0, 0, 0),
    COURTYARD?.poly ? bbox(COURTYARD.poly) : new THREE.Vector4(0, 0, 0, 0),
    COURTYARD?.terrace ? bbox(COURTYARD.terrace) : new THREE.Vector4(0, 0, 0, 0),
  ];
  const dry = [];
  const fs = ctx.layout.ROCKS?.featureStone;
  if (fs?.pos) dry.push(new THREE.Vector3(fs.pos[0], fs.pos[1], 1.05));
  for (const p of ctx.layout.ROCKS?.planters || []) if (dry.length < 4 && p.pos) dry.push(new THREE.Vector3(p.pos[0], p.pos[1], (p.radius ?? 1) + 0.12));
  while (dry.length < 4) dry.push(new THREE.Vector3(1e4, 1e4, 0));
  const uniforms = {
    ...shared,
    uCenter: { value: new THREE.Vector3() }, uRadius: { value: 11 }, uDensity: { value: 0.5 }, uAlpha: { value: 0.9 },
    // r5 near-field layer + crown scale (?wxsn= near count, ?wxss= size, ?wxsl= life)
    uCenterN: { value: new THREE.Vector3() }, uRadiusN: { value: 3.0 }, uNearCount: { value: nearCount },
    uSizeK: { value: num('wxss', 1.8) }, uLifeK: { value: num('wxsl', 1.6) },
    // r5 rain rings on standing water (?wxsrc= ring instances, ?wxsra= alpha, ?wxsrk= size)
    uRingStart: { value: base }, uRingAlpha: { value: num('wxsra', 1) }, uRingK: { value: num('wxsrk', 1) },
    uWetRect: { value: wet },
    uDryCirc: { value: dry },
  };
  const m = particleMaterial(THREE, { uniforms, vertexShader: VS, fragmentShader: FS });
  const mesh = new THREE.Mesh(g, m);
  mesh.name = 'rainSplashes';
  mesh.renderOrder = 41;
  tagParticles(ctx, mesh, true);
  root.add(mesh);
  const fwd = new THREE.Vector3();
  return {
    mesh, nearCount, ringCount,
    update(dt, t, env) {
      const cam = ctx.camera;
      cam.getWorldDirection(fwd);
      const fh = Math.hypot(fwd.x, fwd.z) || 1;
      // splashes only matter close to the eye; model view (high camera) gets none
      const hAbove = cam.position.y - Math.max(0, ctx.layout.groundHeight(cam.position.x, cam.position.z));
      const nearGround = 1 - THREE.MathUtils.smoothstep(hAbove, 5, 12);
      const dens = env.rain <= 0.002 ? 0 : Math.min(1, Math.pow(env.rain, 0.8) * 1.1) * nearGround;
      uniforms.uDensity.value = dens;
      mesh.visible = dens > 0.001;
      uniforms.uCenter.value.set(cam.position.x + fwd.x / fh * 5, 0, cam.position.z + fwd.z / fh * 5);
      // r5 near layer: around the ground point the camera looks at (0.8-6 m ahead), else 3 m ahead
      const gy = Math.max(0, ctx.layout.groundHeight(cam.position.x, cam.position.z));
      const tg = fwd.y < -0.05 ? Math.min(Math.max((cam.position.y - gy) / -fwd.y, 0.8), 6) : 0;
      if (tg > 0) uniforms.uCenterN.value.set(cam.position.x + fwd.x * tg, 0, cam.position.z + fwd.z * tg);
      else uniforms.uCenterN.value.set(cam.position.x + fwd.x / fh * 3, 0, cam.position.z + fwd.z / fh * 3);
    },
  };
}
