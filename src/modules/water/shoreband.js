// Shore band (round 4 de-perfection): the dark wet band where banks, rocks, piers and stems meet the pond.
// Stone and earth just above still water are darker for 5-16 cm (capillary rise, ripple wash, slight level changes),
// greenish-black at the very bottom (biofilm). The bank surfaces belong to other modules (terrain, rockery,
// pavilions, plants), so this is a SCREEN-SPACE DECAL drawn by the water module: one full-screen triangle in the
// opaque list (renderOrder 9: after every opaque mesh, before the pond body at 10) that reconstructs the opaque
// surface behind each pixel from the core prepass depth (uSceneDepth) and MULTIPLIES its colour inside the band:
//   * band zone in plan = the contact field (terrain waterline + rocks at the water level, 4 cm) within ~0.7 m on the
//     land / rock side, plus any steep face standing in open water (piers, posts, stems); flat floating things
//     (lily pads, duckweed) are excluded via the reconstructed normal; flat beaches get a weaker band (terrain has its
//     own wet shore shading);
//   * band height = 5-16 cm above WATER_Y, noise-broken top edge, fog-faded.
// Main camera only (other cameras -- GI / reflection probes, planar mirrors -- get nothing: guarded in
// onBeforeRender, tagged noReflect). The geometry is a degenerate triangle (the VS builds the full-screen triangle
// from gl_VertexID), so passes that render the scene with an override material draw nothing.
import * as THREE from 'three';

const VS = /* glsl */`
varying vec2 vUv;
#include <fog_pars_vertex>
void main() {
  vec2 p = vec2( gl_VertexID == 1 ? 3.0 : - 1.0, gl_VertexID == 2 ? 3.0 : - 1.0 );
  vUv = p * 0.5 + 0.5;
  gl_Position = vec4( p, 0.0, 1.0 );
  #ifdef USE_FOG
    vFogDepth = 1.0; vFogWorldPos = vec3( 0.0 );
  #endif
}`;

const FS = /* glsl */`
#include <common>
#include <fog_pars_fragment>
uniform sampler2D uSceneDepth; uniform mat4 uInvProj, uCamWorld; uniform float uActive, uWaterY, uStrength;
uniform sampler2D tContact, tField, tNoise; uniform vec4 uFieldBounds; uniform float uContactOK, uDebug;
varying vec2 vUv;
void main() {
  if ( uActive < 0.5 ) discard;
  float zb = texture2D( uSceneDepth, vUv ).x;
  vec4 vp = uInvProj * vec4( vUv * 2.0 - 1.0, zb * 2.0 - 1.0, 1.0 );
  vec3 P = ( uCamWorld * vec4( vp.xyz / vp.w, 1.0 ) ).xyz;
  // surface orientation from the reconstructed positions (before any data-dependent discard)
  vec3 Nn = cross( dFdx( P ), dFdy( P ) );
  float nl = length( Nn );
  float ny = nl > 1e-12 ? abs( Nn.y ) / nl : 1.0;
  if ( zb >= 0.99999 ) discard;
  float h = P.y - uWaterY;
  vec2 fuv = ( P.xz - uFieldBounds.xy ) / uFieldBounds.zw;
  if ( h < - 0.04 || h > 0.3 || fuv.x < 0.0 || fuv.y < 0.0 || fuv.x > 1.0 || fuv.y > 1.0 ) discard;
  vec4 fld = texture2D( tField, fuv );
  float cd = uContactOK > 0.5 ? texture2D( tContact, fuv ).r : fld.a;     // + over water, - land / rock
  float dep = fld.r;                                                    // terrain water depth under P
  float steep = 1.0 - smoothstep( 0.55, 0.85, ny );
  // where: bank and rock surfaces near the contact, steep faces standing in the water (piers, posts, stems)
  float zone = cd <= 0.0 ? 1.0 - smoothstep( 0.25, 0.7, - cd ) : 1.0 - smoothstep( 0.04, 0.22, cd );
  zone = max( zone, steep * step( 0.02, dep ) );
  // flat things floating on open water (pads, duckweed) are not wetted from the side
  zone *= 1.0 - ( 1.0 - steep ) * step( 0.025, cd ) * step( 0.02, dep );
  // band height: 5-16 cm, varying along the shore, noise-broken upper edge
  float n1 = texture2D( tNoise, P.xz * 0.55 + P.y * 0.25 ).g;
  float n2 = texture2D( tNoise, P.xz * 2.1 + vec2( P.y * 1.9, 0.3 ) ).a;
  float top = ( 0.08 + 0.12 * n1 ) * ( 0.8 + 0.4 * n2 );
  float w = 1.0 - smoothstep( top * 0.55, top, h );
  w *= 0.8 + 0.2 * ( 1.0 - smoothstep( 0.0, top * 0.5, h ) );          // soaked foot, damp top
  float wet = w * zone * mix( 0.45, 1.0, steep ) * uStrength;
  // biofilm: a narrow greenish-black foot right at the water
  float foot = ( 1.0 - smoothstep( 0.0, 0.025 + 0.02 * n2, h ) ) * zone * steep * uStrength;
  vec3 k = mix( vec3( 1.0 ), vec3( 0.52, 0.55, 0.50 ), wet );
  k *= mix( vec3( 1.0 ), vec3( 0.80, 0.86, 0.76 ), foot );
  #ifdef SHORE_R5
  {
    // r5 (art#23, the court revetment waterline read clean and new): masonry / rock faces only (steep).
    // (1) algae: a continuous olive-green band growing up from the waterline, wavy top 2-7 cm with a few taller
    //     tongues where splash keeps it wet, denser and darker right at the contact, fuzzy (grainy) upper edge.
    float along = dot( P.xz, vec2( 0.7071 ) ) + 0.37 * dot( P.xz, vec2( -0.7071, 0.7071 ) );
    float w1 = texture2D( tNoise, vec2( along * 0.23, 0.17 ) ).r;                 // ~1 m waves
    float w2 = texture2D( tNoise, vec2( along * 0.61, 0.53 ) ).g;                 // ~25 cm waves
    float aTop = 0.022 + 0.035 * w1 + 0.022 * w2 + 0.035 * pow( smoothstep( 0.55, 0.9, w2 * w1 * 1.6 ), 2.0 );
    float grain = texture2D( tNoise, vec2( along, P.y ) * 3.7 ).a;               // mm-cm fuzz of the edge
    float hA = h + 0.012 * ( grain - 0.5 );
    float dens = 0.65 + 0.35 * texture2D( tNoise, vec2( along * 0.9, P.y * 0.9 + 0.31 ) ).b;
    float algae = ( 1.0 - smoothstep( aTop * 0.55, aTop, hA ) ) * dens * zone * steep * uStrength;
    float core = 1.0 - smoothstep( 0.0, 0.012 + 0.01 * grain, h );                // filaments right at the contact
    k *= mix( vec3( 1.0 ), vec3( 0.55, 0.80, 0.38 ), algae * 0.9 );                 // wet granite 0.15 -> algae ~(0.08, 0.12, 0.05)
    k *= mix( vec3( 1.0 ), vec3( 0.72, 0.80, 0.62 ), core * zone * steep * uStrength );
    // (2) tide line: the high-water mark a few cm above the wet band, a faint pale lime / dried-scum line, broken
    float tl = top + 0.03 + 0.02 * w1;
    float line = ( 1.0 - smoothstep( 0.0, 0.006 + 0.005 * grain, abs( h - tl ) ) ) * smoothstep( 0.35, 0.6, texture2D( tNoise, vec2( along * 1.7, 0.71 ) ).r );
    k *= mix( vec3( 1.0 ), vec3( 1.09, 1.08, 1.04 ), line * zone * steep * uStrength );
    wet = max( wet, algae );
  }
  #endif
  #ifdef USE_FOG
    k = mix( k, vec3( 1.0 ), heightFogAmount( P ) );
  #endif
  if ( uDebug > 0.5 ) k = vec3( 1.0 - wet, 1.0 - zone, 1.0 - foot );
  gl_FragColor = vec4( k, 1.0 );
}`;

export function createShoreBand(ctx, root, { field, waterY, contactUniforms, catalog }) {
  const U = ctx.env.uniforms;
  const P = ctx.params;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));   // degenerate: VS builds the triangle
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, -1000, 0), 0);
  const uniforms = THREE.UniformsUtils.clone(THREE.UniformsLib.fog);
  Object.assign(uniforms, {
    uSceneDepth: U.uSceneDepth || { value: null },
    uInvProj: { value: new THREE.Matrix4() }, uCamWorld: { value: new THREE.Matrix4() },
    uActive: { value: 0 }, uWaterY: { value: waterY },
    uStrength: { value: P.get('watershoreband') === '0' ? 0 : 1 },
    uDebug: { value: P.get('waterdebug') === '8' ? 1 : 0 },
    tContact: contactUniforms.tContact, uContactOK: contactUniforms.uContactOK,
    tField: { value: field.texture }, uFieldBounds: { value: field.bounds }, tNoise: { value: ctx.noiseTexture },
  });
  const mat = new THREE.ShaderMaterial({
    name: 'pond-shore-band', uniforms, vertexShader: VS, fragmentShader: FS, fog: true,
    defines: P.get('watershore5') === '0' ? {} : { SHORE_R5: 1 },   // r5 algae / runnels / tide line (?watershore5=0 A/B)
    transparent: false, depthTest: false, depthWrite: false,
    blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
    blendSrc: THREE.DstColorFactor, blendDst: THREE.ZeroFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'pond-shore-band';
  mesh.renderOrder = 9;
  mesh.frustumCulled = false;
  mesh.userData.taaLayer = false;
  ctx.tag(mesh, { noAO: true, noRainOcc: true, noShadow: true, noCastShadow: true, noReceiveShadow: true, noReflect: true });
  catalog?.addOwn(mesh);
  root.add(mesh);
  const mainCam = ctx.camera;
  mesh.onBeforeRender = (renderer, scene, camera) => {
    // the prepass depth belongs to the main camera's current frame: any other camera gets nothing
    const ok = camera === mainCam && !!uniforms.uSceneDepth.value && uniforms.uStrength.value > 0;
    uniforms.uActive.value = ok ? 1 : 0;
    if (ok) { uniforms.uInvProj.value.copy(camera.projectionMatrixInverse); uniforms.uCamWorld.value.copy(camera.matrixWorld); }
  };
  // visible only while the pond's shore region (bounds +-1 m, band height) can be on screen
  const box = new THREE.Box3(new THREE.Vector3(field.minX - 1, waterY - 0.05, field.minZ - 1), new THREE.Vector3(field.maxX + 1, waterY + 0.32, field.maxZ + 1));
  const frustum = new THREE.Frustum(), pm = new THREE.Matrix4();
  function update(camera) {
    pm.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    frustum.setFromProjectionMatrix(pm);
    mesh.visible = uniforms.uStrength.value > 0 && frustum.intersectsBox(box);
  }
  return { mesh, update, material: mat };
}
