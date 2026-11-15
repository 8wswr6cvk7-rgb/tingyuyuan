// Falling drizzle: GPU-instanced thin motion-blurred streaks in camera-following, wrapping volumes.
// Two volumes: a dense near one around the eye (parallax, close streaks) and a large one placed
// along the view toward the ground the camera is looking at (so the model view also gets rain).
// Drops are killed below the rain-occlusion height map (no rain indoors / under eaves / below ground).
//
// Round 3 (audit: near drops rendered as thick opaque white sticks). A streak is the photograph of a
// ~1 mm drop moving through one shutter interval, so
//   * width is clamped to 1.2-1.5 px on screen; sub-pixel drops only cover a fraction of that line;
//   * a long (near) streak spreads the drop's light along its length: alpha ~ 1 / length in pixels;
//   * streaks fade out inside 1.5-4 m of the eye (out of focus, too fast to register) and never exceed
//     an alpha of ~0.22;
//   * colour = what the drop refracts (mean of its surroundings: dropEnv) + lamp glints in the forward
//     cone (dropLamp): darker than the sky by day, dark at night, warm only near lamps.
import * as THREE from 'three';
// r6 (a5-art#16: some near drops still read as solid white rods 4-5 px wide in bright day close-ups): the same clear-
// water model as the drips (common.js WATER_GLSL): the streak is drawn at most 2 px wide (a defocused near drop's light
// is spread over its blur area, so drawing it narrower only makes it fainter), the body tone is capped at 0.8x the
// sky by day, alpha stays <= 0.22, and lamp glints are a separate term with a display-referred cap (lamp-coloured,
// not a white dash, at the night exposure).
import { HASH_GLSL, LIGHT_GLSL, OCC_GLSL, CAP_GLSL, GUST_GLSL, WATER_GLSL, WATER_FS_GLSL, quadGeometry, particleMaterial, tagParticles } from './common.js';

const VS = /* glsl */`
${HASH_GLSL}
${LIGHT_GLSL}
${OCC_GLSL}
${GUST_GLSL}
${WATER_GLSL}
attribute vec3 aPos;     // [0,1)^3 lattice position in the volume
attribute vec4 aRnd;     // x speed/size, y size, z wind response, w density rank
uniform vec3 uCenter, uSize;
uniform float uT, uDensity, uShutter, uPixelAngle, uAlpha, uNear, uNearFull, uCoverFloor, uDiam, uLenRef, uAlphaMax;
uniform float uFocus, uAperture, uNearKeep, uDefocus, uLampGain;
uniform vec2 uWindOff;
uniform vec3 uWindVel;
varying vec2 vQ;
varying vec3 vCol, vGlint;
varying float vA;
varying vec3 vShape;     // x defocus 0..1, y end softness (fraction of the length), z bead phase / count
#include <fog_pars_vertex>
void main() {
  // drizzle: 0.6-1.5 mm drops fall at ~2.6-4.6 m/s (terminal velocity), bigger ones faster
  float sz01 = aRnd.x * 0.6 + aRnd.y * 0.4;
  float speed = mix( 2.6, 4.6, sz01 );
  float diam = uDiam * mix( 0.55, 1.35, sz01 );
  float kw = aRnd.z < 0.3333 ? 0.8 : ( aRnd.z < 0.6667 ? 1.0 : 1.2 );
  vec3 lo = uCenter - 0.5 * uSize;
  vec3 p = aPos * uSize + vec3( uWindOff.x * kw, - speed * uT, uWindOff.y * kw );
  p = lo + mod( p - lo, uSize );
  // r3b gusts: denser sheets of rain sweep downwind, and they lean further in the gust
  float g = gustField( p.xz );
  float gd = gustDensity( g );
  vec3 vel = vec3( uWindVel.x * kw, - speed, uWindVel.z * kw ) * vec3( 0.55 + 0.9 * g, 1.0, 0.55 + 0.9 * g );

  float vis = step( aRnd.w, min( uDensity * gd, 1.0 ) );
  float floorY = max( rainOccHeight( p.xz ), WATER_Y );
  vis *= step( floorY + 0.03, p.y );
  vec3 e = abs( p - uCenter ) / ( 0.5 * uSize );
  float edge = ( 1.0 - smoothstep( 0.72, 1.0, max( e.x, e.z ) ) ) * ( 1.0 - smoothstep( 0.8, 1.0, e.y ) );

  vec3 toCam = cameraPosition - p;
  float dist = length( toCam ); toCam /= max( dist, 1e-4 );
  vec3 axis = normalize( vel );
  vec3 side = cross( axis, toCam );
  float sl = length( side ); side = sl > 1e-4 ? side / sl : vec3( 1.0, 0.0, 0.0 );
  float pix = dist * uPixelAngle;
  // in focus: rendered width 1.2-1.5 px whatever the distance; a sub-pixel drop covers diam / w of that line
  float w0 = clamp( diam, pix * 1.2, pix * 1.5 );
  float cover = min( diam / w0, 1.0 );
  float L0 = max( length( vel ) * uShutter, w0 * 3.0 );
  // the drop's light is spread along the whole streak: long (near) streaks are fainter, not brighter
  float lenK = clamp( uLenRef * pix / L0, 0.25, 1.0 );
  float a0 = min( uAlpha * mix( cover, 1.0, uCoverFloor ) * lenK, uAlphaMax );
  // r3b depth layers: inside a few metres a drop is out of focus (thin lens, focus uFocus, aperture uAperture):
  // its streak widens and lengthens by the circle of confusion and its light spreads over that area, so near
  // streaks are larger but soft and faint, and only a sparse share of them is kept (no white rods)
  float coc = uDefocus * uAperture * abs( 1.0 / max( dist, 0.05 ) - 1.0 / uFocus ) * dist;   // metres at the drop
  float wU = w0 + coc, L = L0 + coc;
  float spread = ( w0 * L0 ) / ( wU * L );
  float w = min( wU, max( w0, pix * 2.0 ) );   // r6: drawn <= 2 px wide (the blur's light spread stays in a)
  float a = a0 * pow( spread, 0.62 );
  float near = 1.0 - smoothstep( uNear, uNearFull, dist );                   // inside the near zone
  float keep = step( fract( aRnd.w * 7.31 + aRnd.x * 3.17 ), uNearKeep );   // sparse near drops
  vis *= mix( 1.0, keep, near ) * smoothstep( 0.32, 0.7, dist );            // nothing on the lens itself
  a *= edge * vis;
  vec3 wp = p + side * ( position.x * 0.5 * w ) - axis * ( position.y * L );
  vec4 mvPosition = viewMatrix * vec4( wp, 1.0 );
  gl_Position = projectionMatrix * mvPosition;
  if ( a < 0.0012 ) gl_Position = vec4( 2.0, 2.0, 2.0, 1.0 );

  // refracted surroundings + forward-scattered lamp glints (soft-capped: no specks next to a lantern);
  // per drop +-25 % (size, orientation of the oscillating drop toward the bright sky)
  // r3b: a lantern's highlight is a point far brighter than the drop's mean tone and it is traced along the
  // whole streak, so lamp-lit rain reads as warm lines (physical mean x uLampGain, a photographic exposure of
  // the glint; softly capped). Defocused near drops by a lamp become soft warm streaks.
  vec3 lamp = capLamp( dropLamp( p, - toCam ) * uLampGain, 3.0 );
  float hb = fract( aRnd.y * 13.7 + aRnd.z * 5.3 );
  vCol = capSky( dropEnv() * mix( 0.78, 1.25, hb ), 0.8 );
  vGlint = ( lamp + dropGlow( p, - toCam ) * mix( 0.8, 1.2, hb ) ) * ( 1.0 - 0.8 * uDay );
  vA = a;
  vQ = position.xy;
  float def = clamp( coc / max( wU, 1e-6 ), 0.0, 1.0 );
  // an oscillating drop flashes its sky highlight a few times per exposure: a faint beaded streak
  vShape = vec3( def, clamp( max( coc, w0 ) / L, 0.04, 0.5 ), ( L / max( pix, 1e-6 ) > 18.0 ? 2.0 + floor( hb * 3.0 ) : 0.0 ) + fract( hb * 7.1 ) * 0.99 );
  #include <fog_vertex>
}`;

const FS = /* glsl */`
${CAP_GLSL}
${WATER_FS_GLSL}
varying vec2 vQ;
varying vec3 vCol, vGlint;
varying float vA;
varying vec3 vShape;
#include <fog_pars_fragment>
void main() {
  float def = vShape.x, e = vShape.y;
  // in focus: thin parabolic line, sharper head; defocused: a flat soft-edged band with rounded ends
  float ax = abs( vQ.x );
  float across = mix( 1.0 - ax * ax, 1.0 - smoothstep( 0.45, 1.0, ax ), def );
  float alongSharp = smoothstep( 0.0, 0.18, vQ.y ) * ( 1.0 - smoothstep( 0.5, 1.0, vQ.y ) );
  float alongSoft = smoothstep( 0.0, e * 1.6, vQ.y ) * ( 1.0 - smoothstep( 1.0 - e * 1.6, 1.0, vQ.y ) ) * mix( 1.0, 0.8, vQ.y );
  float along = mix( alongSharp, alongSoft, def );
  float nb = floor( vShape.z );
  if ( nb > 1.5 ) along *= 0.78 + 0.22 * cos( 6.2832 * ( vQ.y * nb + fract( vShape.z ) ) );
  float a = vA * across * along;
  if ( a < 0.001 ) discard;
  // r6: body (refracted surroundings) + lamp glint with a display-referred cap, as straight colour (Lp / a)
  vec3 Lp = vCol * a + glintDisp( vGlint * a, 0.7 );
  gl_FragColor = vec4( capColor( Lp / a, a ), a );
  #include <fog_fragment>
}`;

function makeVolume(ctx, shared, { count, size, seed, alpha, near, nearFull, coverFloor, diam, lenRef, alphaMax, nearKeep, defocus, lampGain = 1, name }) {
  const r = ctx.rand(seed);
  const g = quadGeometry(false);
  const pos = new Float32Array(count * 3), rnd = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    pos[i * 3] = r(); pos[i * 3 + 1] = r(); pos[i * 3 + 2] = r();
    rnd[i * 4] = r(); rnd[i * 4 + 1] = r(); rnd[i * 4 + 2] = r(); rnd[i * 4 + 3] = r();
  }
  g.setAttribute('aPos', new THREE.InstancedBufferAttribute(pos, 3));
  g.setAttribute('aRnd', new THREE.InstancedBufferAttribute(rnd, 4));
  g.instanceCount = count;
  const uniforms = {
    ...shared,
    uCenter: { value: new THREE.Vector3() }, uSize: { value: new THREE.Vector3(...size) },
    uDensity: { value: 0.5 }, uAlpha: { value: alpha }, uNear: { value: near },
    uNearFull: { value: nearFull }, uCoverFloor: { value: coverFloor }, uDiam: { value: diam },
    uLenRef: { value: lenRef }, uAlphaMax: { value: alphaMax },
    // r3b: near zone (dist < near..nearFull) keeps only nearKeep of its drops, defocused (thin lens: focus 8 m,
    // 9 mm aperture ~ a 25 mm lens at f/2.8); the far volume keeps none there (the near volume owns it)
    uNearKeep: { value: nearKeep }, uDefocus: { value: defocus }, uFocus: { value: 8.0 }, uAperture: { value: 0.009 },
    uLampGain: { value: lampGain },
  };
  const m = particleMaterial(THREE, { uniforms, vertexShader: VS, fragmentShader: FS });
  const mesh = new THREE.Mesh(g, m);
  mesh.name = name;
  tagParticles(ctx, mesh, true);
  return mesh;
}

export function buildRain(ctx, root, shared, opts = {}) {
  const P = ctx.params;
  const num = (k, d) => (P.has(k) ? Number(P.get(k)) : d);
  // shutter 1/48 s (180 deg at 24 fps): a 4 m/s drop draws a ~8 cm streak
  const near = makeVolume(ctx, shared, {
    count: 12000, size: [14, 11, 14], seed: 811, alpha: num('wxra', 0.75), near: 2.0, nearFull: 4.0, coverFloor: 0.06,
    diam: 0.0011, lenRef: num('wxrl', 14), alphaMax: 0.22, nearKeep: num('wxnk', 0.35), defocus: num('wxdef', 1), lampGain: num('wxlg', 5), name: 'rainNear',
  });
  const far = makeVolume(ctx, shared, {
    count: 44000, size: [40, 24, 40], seed: 812, alpha: num('wxrfa', 0.5), near: 6.0, nearFull: 10.0, coverFloor: 0.07,
    diam: 0.0011, lenRef: num('wxrl', 14), alphaMax: 0.15, nearKeep: 0, defocus: 0, lampGain: num('wxlg', 5), name: 'rainFar',
  });
  near.renderOrder = 40; far.renderOrder = 39;
  root.add(near, far);

  const fwd = new THREE.Vector3(), tmp = new THREE.Vector3();
  return {
    near, far,
    update(dt, t, env) {
      const cam = ctx.camera;
      cam.getWorldDirection(fwd);
      const cp = cam.position;
      // density: drizzle is sparse; fades out completely at rain 0
      const rain = env.rain;
      const dens = rain <= 0.002 ? 0 : Math.min(1, Math.pow(rain, 0.85) * 1.15);
      near.material.uniforms.uDensity.value = dens;
      far.material.uniforms.uDensity.value = dens;
      near.visible = far.visible = dens > 0;
      // near volume: ahead of the eye (its first 4 m fade in, so it starts just behind the camera)
      const fh = Math.hypot(fwd.x, fwd.z) || 1;
      near.material.uniforms.uCenter.value.set(cp.x + fwd.x / fh * 5.0, cp.y + 1.5, cp.z + fwd.z / fh * 5.0);
      // far volume: along the view toward where it meets the ground (model view), else ahead
      let dist = 16;
      if (fwd.y < -0.05) dist = Math.min(Math.max((cp.y - 0.0) / -fwd.y, 8), 60) * 0.72;
      tmp.copy(cp).addScaledVector(fwd, Math.min(dist, 34));
      const cy = Math.min(Math.max(tmp.y + 3, cp.y - 6), 10.8);
      far.material.uniforms.uCenter.value.set(tmp.x, cy, tmp.z);
    },
  };
}
