// SKY VISIBILITY VOLUME — "shade under the eaves" for every library material.
//
// Once the engine's rain-occlusion height map exists (top-down highest solid surface, see core/rainocc.js),
// a 3D texture is baked on the GPU over the garden (0.3 m x 0.3 m x 0.24 m voxels). Each voxel stores the
// L1 spherical-harmonic projection of the VISIBLE OVERCAST SKY seen from that point:
//     rgba = ( a0, a1.x, a1.y, a1.z ) = mean over 32 hemisphere rays of  L(elev) * T,  L * T * dir
// L = CIE-overcast luminance (1 + 2 sin e) / 3, dimmed below ~12 deg (the env map's dark surroundings band),
// T = ray transmittance through the height field:
//   * a ray that enters the top slab of a roof / rock / wall top (< SLAB below the surface) is blocked,
//   * a ray that rises through a continuing roof between two samples is blocked,
//   * a ray travelling UNDER a roof (porch, room) is attenuated with distance (exp(-d / LTRAV)), a stand-in
//     for the walls, partitions and furniture the height field cannot represent.
// Materials evaluate the cosine-convolved irradiance ratio  E_vis(n) / E_open(n)  (L1 SH: E ~ a0 + 2 a1.n)
// and scale the sky IBL diffuse term with it (lower hemisphere = ground bounce is left alone), plus a
// directional ratio (a0 + 3 a1.r) that tempers sky reflections. Outside the volume / before the bake: 1.
// Cost per fragment: one trilinear 3D-texture fetch. Bake: ~48 draws spread over the first frames.
import * as THREE from 'three';

const K = 32;                     // rays per voxel
const SLAB = 0.5;                 // m: thickness of the solid "skin" under every height-field surface
const LTRAV = 3.0;                // m: attenuation length for rays travelling under cover
const RADII = [0.12, 0.25, 0.4, 0.58, 0.8, 1.05, 1.35, 1.7, 2.1, 2.6, 3.2, 3.9, 4.8, 5.9, 7.2, 8.8];

export const SKYVOL = { minY: -1.6, sizeY: 11.52, cell: 0.3, ny: 48 };

function skyL(sy) { // sky luminance weight for a direction with sin(elevation) = sy
  const ring = 0.25 + 0.75 * smooth(Math.sin(6 * Math.PI / 180), Math.sin(16 * Math.PI / 180), sy);
  return ((1 + 2 * sy) / 3) * ring;
}
function smooth(a, b, x) { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); }

const VS = /* glsl */`
precision highp float;
in vec3 position;
void main() { gl_Position = vec4( position.xy, 0.0, 1.0 ); }`;

const FS = /* glsl */`
precision highp float;
precision highp sampler2D;
uniform sampler2D uOcc;
uniform vec4 uOccB;          // minX, minZ, sizeX, sizeZ of the height map
uniform vec3 uVolMin, uVolSize, uRes;
uniform float uLayer;
uniform vec4 uDirs[ ${K} ];  // xyz dir, w = sky luminance weight
uniform int uK1;             // always 1 (dynamic loop bound keeps the D3D compile fast)
out vec4 oC;
const float RAD[ ${RADII.length} ] = float[ ${RADII.length} ]( ${RADII.map((r) => r.toFixed(3)).join(', ')} );
float H( vec2 xz ) {
  vec2 uv = vec2( ( xz.x - uOccB.x ) / uOccB.z, 1.0 - ( xz.y - uOccB.y ) / uOccB.w );
  if ( any( lessThan( uv, vec2( 0.0 ) ) ) || any( greaterThan( uv, vec2( 1.0 ) ) ) ) return - 100.0;
  return textureLod( uOcc, uv, 0.0 ).r - 100.0;
}
void main() {
  vec3 p = uVolMin + vec3( gl_FragCoord.x / uRes.x, ( uLayer + 0.5 ) / uRes.z, gl_FragCoord.y / uRes.y ) * uVolSize.xyz;
  float h0 = H( p.xz );
  if ( h0 - p.y > - 0.02 && h0 - p.y < 0.45 ) p.y = h0 + 0.06;     // inside a surface skin: start on top of it
  h0 = H( p.xz );
  vec4 acc = vec4( 0.0 );
  for ( int k = 0; k < ${K} * uK1; k ++ ) {
    vec3 d = uDirs[ k ].xyz;
    float T = 1.0, rp = 0.0, dPrev = h0 - p.y, hPrev = h0;
    for ( int i = 0; i < ${RADII.length} * uK1; i ++ ) {
      float r = RAD[ i ];
      vec3 q = p + d * r;
      float h = H( q.xz );
      float dd = h - q.y;
      if ( dd > 0.0 ) {
        if ( dd < ${SLAB.toFixed(2)} ) { T = 0.0; break; }
        T *= exp( - ( r - rp ) / ${LTRAV.toFixed(2)} );
      } else if ( dPrev > 0.0 && h > hPrev - 0.45 ) { T = 0.0; break; }   // rose through a continuing roof
      dPrev = dd; hPrev = h; rp = r;
      if ( T < 0.02 ) { T = 0.0; break; }
    }
    float w = uDirs[ k ].w * T;
    acc += vec4( w, w * d );
  }
  oC = acc / float( ${K} );
}`;

/** Create the volume manager. Call .tick() every frame (cheap no-op once baked). */
export function createSkyVis(ctx) {
  const { renderer } = ctx;
  const env = ctx.env.uniforms;
  // hemisphere directions (Fibonacci, uniform in solid angle) + sky weights; open-sky reference SH
  const dirs = [];
  const open = new THREE.Vector4();
  const ga = Math.PI * (3 - Math.sqrt(5));
  for (let k = 0; k < K; k++) {
    const y = (k + 0.5) / K;                 // sin(elevation), uniform => uniform solid angle
    const r = Math.sqrt(1 - y * y), a = k * ga;
    const d = new THREE.Vector4(Math.cos(a) * r, y, Math.sin(a) * r, skyL(y));
    dirs.push(d);
    open.x += d.w; open.y += d.w * d.x; open.z += d.w * d.y; open.w += d.w * d.z;
  }
  open.multiplyScalar(1 / K);
  const uniforms = {
    mlSkyVol: { value: null },
    mlSkyVolMin: { value: new THREE.Vector4(0, 0, 0, 0) },   // xyz = volume min corner, w = valid (0/1)
    mlSkyVolInv: { value: new THREE.Vector4(1, 1, 1, 0) },   // xyz = 1 / size
    mlSkyOpen: { value: open },                              // open-sky reference (a0, a1)
  };
  let rt = null, mat = null, scene = null, cam = null, layer = 0, done = false;
  const PER_FRAME = 12;

  function setup() {
    const b = env.uRainOccBounds.value;   // minX, minZ, sizeX, sizeZ
    const nx = Math.round(b.z / SKYVOL.cell), nz = Math.round(b.w / SKYVOL.cell), ny = SKYVOL.ny;
    rt = new THREE.WebGL3DRenderTarget(nx, nz, ny, { type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false, stencilBuffer: false });
    const t = rt.texture;
    t.minFilter = t.magFilter = THREE.LinearFilter; t.generateMipmaps = false;
    t.wrapS = t.wrapT = t.wrapR = THREE.ClampToEdgeWrapping;
    mat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: VS, fragmentShader: FS, depthTest: false, depthWrite: false,
      uniforms: {
        uOcc: { value: env.uRainOccMap.value }, uOccB: { value: b.clone() },
        uVolMin: { value: new THREE.Vector3(b.x, SKYVOL.minY, b.y) }, uVolSize: { value: new THREE.Vector3(b.z, SKYVOL.sizeY, b.w) },
        uRes: { value: new THREE.Vector3(nx, nz, ny) }, uLayer: { value: 0 }, uDirs: { value: dirs }, uK1: { value: 1 },
      },
    });
    mat.name = 'bake:skyvis';
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    const q = new THREE.Mesh(g, mat); q.frustumCulled = false;
    scene = new THREE.Scene(); scene.add(q);
    cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    uniforms.mlSkyVolMin.value.set(b.x, SKYVOL.minY, b.y, 0);
    uniforms.mlSkyVolInv.value.set(1 / b.z, 1 / SKYVOL.sizeY, 1 / b.w, 0);
  }

  return {
    uniforms,
    get done() { return done; },
    /** bake a few layers per frame once the rain-occlusion map is ready */
    tick() {
      if (done || !env.uRainOccValid.value || !env.uRainOccMap.value) return;
      if (!rt) setup();
      const prev = renderer.getRenderTarget(), prevFace = renderer.getActiveCubeFace(), prevMip = renderer.getActiveMipmapLevel();
      const ac = renderer.autoClear; renderer.autoClear = false;
      const ny = SKYVOL.ny;
      for (let n = 0; n < PER_FRAME && layer < ny; n++, layer++) {
        mat.uniforms.uLayer.value = layer;
        renderer.setRenderTarget(rt, layer);
        renderer.render(scene, cam);
      }
      renderer.autoClear = ac;
      renderer.setRenderTarget(prev, prevFace, prevMip);
      if (layer >= ny) {
        done = true;
        uniforms.mlSkyVol.value = rt.texture;
        uniforms.mlSkyVolMin.value.w = 1;
        mat.dispose(); scene.children[0].geometry.dispose();   // frees the bake program
        mat = null; scene = null;
      }
    },
  };
}

// GLSL used by the material patch (requires the uniforms above).
export const SKYVIS_GLSL = /* glsl */`
uniform highp sampler3D mlSkyVol;
uniform vec4 mlSkyVolMin, mlSkyVolInv, mlSkyOpen;
// L1 SH of the visible sky at world point p (open sky outside the volume / before the bake)
vec4 mlSkySH( vec3 p ) {
  vec3 u = ( p - mlSkyVolMin.xyz ) * mlSkyVolInv.xyz;
  if ( mlSkyVolMin.w < 0.5 || u.x < 0.0 || u.z < 0.0 || u.x > 1.0 || u.z > 1.0 || u.y > 1.0 ) return mlSkyOpen;
  return texture( mlSkyVol, vec3( u.x, u.z, max( u.y, 0.0 ) ) );
}
// cosine-convolved sky irradiance ratio for normal n (world)
float mlSkyDiff( vec4 sh, vec3 n ) {
  float e = sh.x + 2.0 * dot( sh.yzw, n ), o = mlSkyOpen.x + 2.0 * dot( mlSkyOpen.yzw, n );
  return clamp( max( e, 0.0 ) / max( o, 0.06 * mlSkyOpen.x ), 0.0, 1.0 );
}
// directional (unconvolved) sky radiance ratio towards r (world)
float mlSkyDir( vec4 sh, vec3 r ) {
  float e = sh.x + 3.0 * dot( sh.yzw, r ), o = mlSkyOpen.x + 3.0 * dot( mlSkyOpen.yzw, r );
  return clamp( max( e, 0.0 ) / max( o, 0.06 * mlSkyOpen.x ), 0.0, 1.0 );
}
`;
