// photomode/textures.js — the tracer's material textures as THREE sRGB8 texture arrays (hardware sRGB decode
// keeps dark-albedo precision at 4 B/texel): one 1024² array for ordinary maps and two 2048² arrays for large
// source maps and the terrain capture tiles. ANGLE/D3D11 fails to allocate a single array much above ~1 GB,
// so every array is capped at ~1 GB (60 x 2048², 240 x 1024²). Order in the tracer's index space:
// [small | big A | big B]; the patched shader picks the array from the index (pmSplit, pmSplit2).
import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { groundPtOn } from './groundpt.js';   // 2026-11-09 GROUND step 2 (parity): noise layer + optional input tiles

const BUDGET = 1.0e9;

class CopyMaterial extends THREE.ShaderMaterial {
  constructor() {
    super({
      uniforms: { map: { value: null } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }',
      fragmentShader: 'uniform sampler2D map; varying vec2 vUv; void main(){ gl_FragColor = texture2D( map, vUv ); }',
      depthTest: false, depthWrite: false, blending: THREE.NoBlending,
    });
  }
}

// r7 P5 (r7_s1_pt_surf, client '荷叶有白边锯齿' / light 箬竹 margins): the arrays have no mip chain, so the tracer sees the leaf
// atlases at full resolution at every distance: the painted light margin bands (箬竹 'bleached margin', lotus / pad rims, shrub
// edges) stay at full contrast, while real time samples a mip whose texels near the outline average the band with the leaf
// body and the push-pull fill, under alpha-to-coverage. Measured offline on the live atlases (shots/r7/s1/surf/tools/rimsim2.py,
// mip 1-3 = the poses' leaf scales): traced outline luma +2..+14 levels above real time. Alpha-tested leaf maps (materials.js
// sets material.userData.pmRim) are copied with their outline texels pulled toward the local mean colour (81-tap tent, radius
// 8 texels, linear RGB incl. the fill), weight = 3 x the transparent share around the texel: interior texels unchanged, alpha
// untouched (the alpha test reads the same layer). Outline luma then within ~0-4 levels of real time, leaf body <= -2 levels.
// ?pmrim=0 = plain copy.
class RimCopyMaterial extends THREE.ShaderMaterial {
  constructor() {
    super({
      uniforms: { map: { value: null }, uStep: { value: new THREE.Vector2() }, uLod: { value: 0 }, uGain: { value: 3 } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }',
      fragmentShader: /* glsl */`
        uniform sampler2D map; uniform vec2 uStep; uniform float uLod, uGain; varying vec2 vUv;
        void main() {
          vec4 c0 = texture2D( map, vUv );
          vec4 acc = vec4( 0.0 ); float ws = 0.0;
          for ( int i = - 4; i <= 4; i ++ ) for ( int j = - 4; j <= 4; j ++ ) {
            float w = ( 1.0 - abs( float( i ) ) / 5.0 ) * ( 1.0 - abs( float( j ) ) / 5.0 );
            acc += w * textureLod( map, vUv + vec2( float( i ), float( j ) ) * uStep, uLod ); ws += w;
          }
          acc /= ws;
          float e = clamp( ( 1.0 - acc.a ) * uGain, 0.0, 1.0 );
          gl_FragColor = vec4( mix( c0.rgb, acc.rgb, e ), c0.a );
        }`,
      depthTest: false, depthWrite: false, blending: THREE.NoBlending,
    });
  }
}

// r7 fix1 (r7_s1_pt_surf, BARK AO, materials.js aoBaked): the tracer has no aoMap. Derived textures (userData.pmAOBake =
// { map, ao, k, mode }) are copied from the material's map and its AO map (same UV space): mode 0 = albedo x AO^k (alpha =
// map alpha), mode 1 = specular-occlusion layer (alpha = AO^k, read as specularIntensityMap .a). Never uploaded themselves.
class AOBakeMaterial extends THREE.ShaderMaterial {
  constructor() {
    super({
      uniforms: { map: { value: null }, ao: { value: null }, uK: { value: 1 }, uMode: { value: 0 } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }',
      fragmentShader: /* glsl */`
        uniform sampler2D map, ao; uniform float uK, uMode; varying vec2 vUv;
        void main() {
          float a = pow( clamp( texture2D( ao, vUv ).r, 1e-3, 1.0 ), uK );
          if ( uMode < 0.5 ) { vec4 c = texture2D( map, vUv ); gl_FragColor = vec4( c.rgb * a, c.a ); }
          else gl_FragColor = vec4( vec3( a ), a );
        }`,
      depthTest: false, depthWrite: false, blending: THREE.NoBlending,
    });
  }
}

// r7 s3 M3 / M5 (wood look, materials.js woodBaked): DERIVED ORM layer of a library wood (userData.pmWoodBake = { orm, map, scale,
// hr, hasH, ks, kao, wav, seed }), same UV space and size class as the ORM it replaces in every wood variant:
//   G = the ORM's own G (exactly the plain copy: same sampler, same derivatives -> the study variant is unchanged)
//   A = AO^kao x (1 - ks x d): specular occlusion of grooves / latewood / pores / checks (specularIntensityMap .a; ptshader 33 also
//       makes them rougher), d = darkness of the albedo against its ~2.5 cm mean (x2.5) + depth of the relief below its local mean
//       (1 at 60 um)
//   R, B = 0.5 + 4 x tangent slopes (along U = the grain, across V) of the plane / adze waviness (periodic value noise, cells ~22 x 7 cm,
//       2 octaves) and a brush ripple (~9 mm across the grain, 30 cm streaks); ptshader 33 adds them to the normal-map normal x kW
class WoodBakeMaterial extends THREE.ShaderMaterial {
  constructor() {
    super({
      uniforms: { orm: { value: null }, map: { value: null }, uScale: { value: new THREE.Vector2(1, 1) }, uHr: { value: new THREE.Vector2(-0.005, 0.005) },
        uHasH: { value: 1 }, uKs: { value: 0 }, uKao: { value: 0 }, uWav: { value: 0 }, uSeed: { value: 1 }, uLodC: { value: 5 }, uLodH: { value: 5 } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }',
      fragmentShader: /* glsl */`
        uniform sampler2D orm, map; uniform vec2 uScale, uHr; uniform float uHasH, uKs, uKao, uWav, uSeed, uLodC, uLodH; varying vec2 vUv;
        float h21( vec2 p, float s ) { return fract( sin( dot( p, vec2( 127.1, 311.7 ) ) + s * 17.31 ) * 43758.5453 ); }
        // periodic value noise: x in cells, period per (cells)
        float pvn( vec2 x, vec2 per, float s ) {
          vec2 i = floor( x ), f = fract( x ), u = f * f * ( 3.0 - 2.0 * f );
          float a = h21( mod( i, per ), s ), b = h21( mod( i + vec2( 1.0, 0.0 ), per ), s );
          float c = h21( mod( i + vec2( 0.0, 1.0 ), per ), s ), d = h21( mod( i + vec2( 1.0, 1.0 ), per ), s );
          return mix( mix( a, b, u.x ), mix( c, d, u.x ), u.y );
        }
        // waviness height (m) at tile uv
        float wav( vec2 uv ) {
          vec2 c1 = max( vec2( 1.0 ), floor( uScale / vec2( 0.22, 0.07 ) + 0.5 ) );
          vec2 c2 = max( vec2( 1.0 ), floor( uScale / vec2( 0.11, 0.035 ) + 0.5 ) );
          vec2 cr = max( vec2( 1.0 ), floor( uScale / vec2( 0.3, 0.009 ) + 0.5 ) );
          // a light domain warp so the plane tracks wander (periodic: whole cycles per tile)
          vec2 w = uv + vec2( 0.0, 0.25 / c1.y ) * sin( 6.2831853 * ( uv.x * max( 1.0, floor( uScale.x / 0.6 + 0.5 ) ) + h21( vec2( uSeed ), 3.0 ) ) );
          float hp = 1.4e-3 * ( pvn( w * c1, c1, uSeed ) + 0.45 * pvn( w * c2, c2, uSeed + 1.0 ) );
          float hr = 1.0e-4 * pvn( uv * cr, cr, uSeed + 2.0 );
          return hp + hr;
        }
        void main() {
          vec4 o = texture2D( orm, vUv );
          vec4 oc = textureLod( orm, vUv, uLodH );
          vec3 c = texture2D( map, vUv ).rgb, cc = textureLod( map, vUv, uLodC ).rgb;
          const vec3 LW = vec3( 0.2126, 0.7152, 0.0722 );
          float L = dot( c, LW ), Lc = max( dot( cc, LW ), 1e-4 );
          float dA = clamp( ( 1.0 - L / Lc ) * 2.5, 0.0, 1.0 );
          float dH = uHasH > 0.5 ? clamp( ( oc.a - o.a ) * ( uHr.y - uHr.x ) / 6e-5, 0.0, 1.0 ) : 0.0;
          float d = clamp( 0.7 * dA + dH, 0.0, 1.0 );
          float A = uKs > 0.0 || uKao > 0.0 ? pow( clamp( o.r, 1e-3, 1.0 ), uKao ) * ( 1.0 - uKs * d ) : 1.0;
          vec2 sl = vec2( 0.0 );
          if ( uWav > 0.0 ) {
            vec2 e = 4e-4 / uScale;   // 0.4 mm in tile uv
            sl.x = ( wav( vUv + vec2( e.x, 0.0 ) ) - wav( vUv - vec2( e.x, 0.0 ) ) ) / 8e-4;
            sl.y = ( wav( vUv + vec2( 0.0, e.y ) ) - wav( vUv - vec2( 0.0, e.y ) ) ) / 8e-4;
            sl = clamp( sl * uWav, vec2( - 0.12 ), vec2( 0.12 ) );
          }
          gl_FragColor = vec4( 0.5 + 4.0 * sl.x, o.g, 0.5 + 4.0 * sl.y, A );
        }`,
      depthTest: false, depthWrite: false, blending: THREE.NoBlending,
    });
  }
}

// r7 s3 deperf #14 (?pmdphall, materials.js hallEncode; parity ARCH-08 / ARCH-16): the hall's RT TEXEL REMAPS as DERIVED layers (same
// UV space / size class / transform as the map they replace; never uploaded themselves). A white-map capture can only record
// multipliers, so the remap of the texel itself has to live in the map:
//   pmLacqBake = { map, grain, sat, craze, kind, uvm }: D = M8 x (M / M8)^grain (M8 = the map 8 mips down = RT's texture2D bias 8),
//     mix( L(D), D, sat ) x the lacquer crazing (kind 0 = hall_frame chestnutLacquer, hfmat.js WOOD_MAP: hq = uv x 2, rows x 38, + the
//     1-3 mm seasoning checks; kind 1 = hall_joinery lacquerJ: hq = uv x uvm, rows x 52). In texture space the patterns repeat once
//     per texture tile (RT continues them across tiles). The tint (HW_TINT / uHJLqT) stays in the captured vertex tint.
//   pmDespeckBake = { map, mode }: mode 0 = the 金砖 albedo clamped to +-9 % of its mip-3 mean (hall_joinery patchPolish despeck),
//     mode 1 = its normal map 1.5 mips softer (RT texture2D bias 1.5: the pits stop sparkling)
const HALL_PARS = /* glsl */`
  float hwH( float n ) { return fract( sin( n * 127.1 + 0.31 ) * 43758.5453 ); }
  float hwH2( vec2 p ) { return fract( sin( dot( p, vec2( 127.1, 311.7 ) ) ) * 43758.5453 ); }
  float hwN( float x ) { float i = floor( x ), f = fract( x ); f = f * f * ( 3.0 - 2.0 * f ); return mix( hwH( i ), hwH( i + 1.0 ), f ); }
`;
class LacqBakeMaterial extends THREE.ShaderMaterial {
  constructor() {
    super({
      uniforms: { map: { value: null }, uP: { value: new THREE.Vector4(0.45, 0.9, 0.1, 0) }, uUvm: { value: 2 }, uLod0: { value: 0 } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }',
      fragmentShader: /* glsl */`
        uniform sampler2D map; uniform vec4 uP; uniform float uUvm, uLod0; varying vec2 vUv;
        ${HALL_PARS}
        void main() {
          vec4 c = texture2D( map, vUv );
          vec3 M8 = max( textureLod( map, vUv, uLod0 + 8.0 ).rgb, vec3( 1e-4 ) );
          vec3 D = M8 * pow( max( c.rgb, vec3( 1e-5 ) ) / M8, vec3( uP.x ) );
          D = mix( vec3( dot( D, vec3( 0.2126, 0.7152, 0.0722 ) ) ), D, uP.y );
          float crz = 0.0, chk = 0.0;
          if ( uP.w < 0.5 ) {
            vec2 hq = vUv * 2.0;
            float hwB = hq.x * 38.0 + 0.6 * hwN( hq.y * 9.0 );
            float hwId = floor( hwB ), hwF = fract( hwB ), hwFw = fwidth( hwB );
            float hwSeg = step( 0.58, hwN( hq.y * 11.0 + hwId * 3.7 ) ) * step( 0.25, hwH( hwId * 1.37 ) );
            crz = ( 1.0 - smoothstep( 0.018, 0.018 + 1.2 * hwFw + 0.015, abs( hwF - 0.25 - 0.5 * hwH( hwId ) ) ) ) * hwSeg;
            crz *= smoothstep( 0.45, 0.72, hwN( hq.x * 1.3 + 3.0 * hwN( hq.y * 2.0 + 7.1 ) ) );
            float hwV = hq.y * 5.0 + 0.35 * hwN( hq.x * 2.3 );
            float hwI2 = floor( hwV ), hwSx = hq.x * 0.7 + hwH( hwI2 ) * 5.0;
            float hwTp = sin( 3.14159 * fract( hwSx ) );
            float hwW2 = ( 0.0025 + 0.005 * hwH( hwI2 + 3.1 ) ) * hwTp;
            float hwFw2 = fwidth( hwV );
            chk = step( 0.72, hwH2( vec2( hwI2, floor( hwSx ) ) ) ) * ( 1.0 - smoothstep( hwW2, hwW2 + hwFw2, abs( fract( hwV ) - 0.5 ) ) );
            chk *= smoothstep( 0.1, 0.35, hwTp );
          } else {
            vec2 hq = vUv * uUvm;
            float hjB = hq.x * 52.0 + 0.6 * hwN( hq.y * 13.0 );
            float hjId = floor( hjB ), hjF = fract( hjB ), hjFw = fwidth( hjB );
            float hjSeg = step( 0.55, hwN( hq.y * 17.0 + hjId * 3.7 ) ) * step( 0.3, hwH( hjId * 1.37 ) );
            crz = ( 1.0 - smoothstep( 0.02, 0.02 + 1.2 * hjFw + 0.015, abs( hjF - 0.25 - 0.5 * hwH( hjId ) ) ) ) * hjSeg;
            crz *= smoothstep( 0.5, 0.75, hwN( hq.x * 1.7 + 3.0 * hwN( hq.y * 2.3 + 7.1 ) ) );
          }
          gl_FragColor = vec4( D * ( 1.0 - uP.z * crz ) * ( 1.0 - 0.7 * chk ), c.a );
        }`,
      depthTest: false, depthWrite: false, blending: THREE.NoBlending,
    });
  }
}
// r7 s3 deperf ?pmfurn (client 11-05, materials.js furnEncode; DEFAULT OFF): FURNITURE COLOUR toward RT as a derived albedo layer.
//   pmFurnBake = { map, sat, tint }: map' = mix( L( tint x map ), tint x map, sat ) / tint (linear, clamped to 1): the luma-preserving
//   desaturation of the FINAL albedo (the capture carries the tint per vertex and multiplies the map texel), stored back as a texel.
class FurnBakeMaterial extends THREE.ShaderMaterial {
  constructor() {
    super({
      uniforms: { map: { value: null }, uSat: { value: 1 }, uTint: { value: new THREE.Vector3(1, 1, 1) } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }',
      fragmentShader: /* glsl */`
        uniform sampler2D map; uniform float uSat; uniform vec3 uTint; varying vec2 vUv;
        void main() {
          vec4 c = texture2D( map, vUv );
          vec3 t = max( uTint, vec3( 1e-3 ) ), a = c.rgb * t;
          vec3 d = mix( vec3( dot( a, vec3( 0.2126, 0.7152, 0.0722 ) ) ), a, uSat );
          gl_FragColor = vec4( clamp( d / t, 0.0, 1.0 ), c.a );
        }`,
      depthTest: false, depthWrite: false, blending: THREE.NoBlending,
    });
  }
}
// r7 s3 deperf (contact #7, ?ctrockpt, materials.js rockReliefEncode; DEFAULT OFF): the rock CAVITY folded into a derived albedo layer at
//   the library map's period: pmCavBake = { map, cav, k: [kx, ky], floor }: map x max( cav( uv x k ).r, floor ) (cav R = 1 open .. ~.55 deep;
//   the cavity tile = the library tile / k; the cavity texture repeats).
class CavBakeMaterial extends THREE.ShaderMaterial {
  constructor() {
    super({
      uniforms: { map: { value: null }, cav: { value: null }, uK: { value: new THREE.Vector2(1, 1) }, uFloor: { value: 0.55 } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }',
      fragmentShader: /* glsl */`
        uniform sampler2D map, cav; uniform vec2 uK; uniform float uFloor; varying vec2 vUv;
        void main() {
          vec4 c = texture2D( map, vUv );
          float o = max( texture2D( cav, vUv * uK ).r, uFloor );
          gl_FragColor = vec4( c.rgb * o, c.a );
        }`,
      depthTest: false, depthWrite: false, blending: THREE.NoBlending,
    });
  }
}
class DespeckBakeMaterial extends THREE.ShaderMaterial {
  constructor() {
    super({
      uniforms: { map: { value: null }, uMode: { value: 0 }, uLod0: { value: 0 } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }',
      fragmentShader: /* glsl */`
        uniform sampler2D map; uniform float uMode, uLod0; varying vec2 vUv;
        void main() {
          if ( uMode < 0.5 ) { vec4 c = texture2D( map, vUv ); vec3 b = textureLod( map, vUv, uLod0 + 3.0 ).rgb; gl_FragColor = vec4( clamp( c.rgb, b * 0.91, b * 1.09 ), c.a ); }
          else gl_FragColor = textureLod( map, vUv, uLod0 + 1.5 );
        }`,
      depthTest: false, depthWrite: false, blending: THREE.NoBlending,
    });
  }
}

// r7 s3 hook for r7_s3_matint (NOTES 11-03 19:55Z): ?pmhalf=1 = the two BIG arrays as RGBA16F linear (no 8-bit steps in the very dark
// granular-soil bake tiles; ~+2 GB VRAM, and each big array then is ~2 GB where ANGLE / D3D11 was seen failing above ~1 GB: test it);
// default off = sRGB8 as before. Read per upload from the live params (window.__ctx.params), else the page URL.
function halfBig() { const q = globalThis.__ctx?.params || new URLSearchParams(globalThis.location?.search || ''); return q?.get?.('pmhalf') === '1'; }
function makeArray(size, depth, half = false) {
  const rt = new THREE.WebGLArrayRenderTarget(size, size, Math.max(1, depth), {
    format: THREE.RGBAFormat, type: half ? THREE.HalfFloatType : THREE.UnsignedByteType, colorSpace: half ? THREE.NoColorSpace : THREE.SRGBColorSpace,
    minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping,
    generateMipmaps: false, depthBuffer: true,
  });
  const t = rt.texture;
  t.colorSpace = half ? THREE.NoColorSpace : THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.minFilter = t.magFilter = THREE.LinearFilter; t.generateMipmaps = false;
  return rt;
}

export class TextureArrays {
  constructor(renderer, { small = 1024, big = 2048 } = {}) {
    this.renderer = renderer; this.small = small; this.big = big;
    this.quad = new FullScreenQuad(new CopyMaterial());
    this.rimQuad = new FullScreenQuad(new RimCopyMaterial());
    this.aoQuad = new FullScreenQuad(new AOBakeMaterial());
    this.woodQuad = new FullScreenQuad(new WoodBakeMaterial());   // r7 s3 (wood look)
    this.lacqQuad = new FullScreenQuad(new LacqBakeMaterial());   // r7 s3 deperf #14 (?pmdphall)
    this.despeckQuad = new FullScreenQuad(new DespeckBakeMaterial());
    this.furnQuad = new FullScreenQuad(new FurnBakeMaterial());   // r7 s3 deperf ?pmfurn
    this.cavQuad = new FullScreenQuad(new CavBakeMaterial());   // r7 s3 deperf contact #7 ?ctrockpt
    this.rim = new Set();          // r7 P5: textures copied with the outline fix (alpha-tested leaf maps)
    this.rts = [null, null, null];
    this.groups = [[], [], []];
    this.list = []; this.split = 0; this.split2 = 0;
    this.stats = {};
  }

  /** materials -> ordered unique texture list (by source + colour space, like the tracer's hash) */
  collect(materials) {
    const KEYS = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'alphaMap', 'transmissionMap',
      'clearcoatMap', 'clearcoatRoughnessMap', 'clearcoatNormalMap', 'sheenColorMap', 'sheenRoughnessMap', 'specularColorMap', 'specularIntensityMap'];
    const seen = new Map();
    this.rim = new Set();
    for (const m of materials) for (const k of KEYS) {
      const t = m[k];
      if (!t || !t.isTexture) continue;
      const h = t.source.uuid + ':' + t.colorSpace;
      if (!seen.has(h)) seen.set(h, t);
      if (k === 'map' && m.userData?.pmRim) this.rim.add(seen.get(h));
    }
    const all = [...seen.values()];
    const px = (t) => { const img = t.image || {}; return (img.width || 0) * (img.height || 0); };
    // r7 s2 (r7_s2_pt_ground): capture tiles flagged pmSmall (fixed bake tiles no picture needs at full resolution, bake.js) are baked
    // at the small size into the small array; their big layers carry the camera tiles (the big-array tile count stays <= stage 1)
    const isBig = (t) => !t.userData.pmSmall && (t.userData.pmRender || t.userData.pmBig || Math.max(t.image?.width || 0, t.image?.height || 0) >= 1536);
    const capBig = Math.floor(BUDGET / (this.big * this.big * 4)), capSmall = Math.floor(BUDGET / (this.small * this.small * 4));
    // capture tiles first (they only exist at full size), then the largest source maps
    let big = all.filter(isBig).sort((a, b) => (b.userData.pmRender ? 1 : 0) - (a.userData.pmRender ? 1 : 0) || px(b) - px(a));
    let small = all.filter((t) => !isBig(t));
    // r7 s2: the big source maps stay exactly the stage-1 set (2 x capBig - the stage-1 tile layers, largest first) whatever the
    // tile count now is: freed tile layers are not refilled with promoted maps; maps flagged userData.pmBigReserve (new stage-2
    // 2048 maps of other units) take the room left after the tiles and the stage-1 maps
    const bi0 = all.find((t) => t.userData?.pmBakeInfo)?.userData.pmBakeInfo || null;
    let held = [], lowHeld = 0;
    const cap1Of = () => Math.max(0, 2 * capBig - 3 * (bi0.fine + bi0.coarse));
    if (bi0) {
      const tl = big.filter((t) => t.userData.pmRender), maps = big.filter((t) => !t.userData.pmRender);
      // diet.js pmLowPri: maps new to the set (only the W9 picture-gc rule keeps their meshes): after every other plain map
      const plain0 = maps.filter((t) => !t.userData.pmBigReserve), resv = maps.filter((t) => t.userData.pmBigReserve);
      const plain = plain0.filter((t) => !t.userData.pmLowPri), low = plain0.filter((t) => t.userData.pmLowPri);
      const cap1 = cap1Of();
      // low maps fill plain room left below cap1, then share the freed tile room after the reserved maps
      const lowIn = low.slice(0, Math.max(0, cap1 - plain.length)), lowRest = low.slice(lowIn.length);
      const room = Math.max(0, 2 * capBig - tl.length - Math.min(plain.length, cap1) - lowIn.length);
      const extra = resv.concat(lowRest);
      big = tl.concat(plain.slice(0, cap1), lowIn, extra.slice(0, room));
      held = plain.slice(cap1).concat(extra.slice(room));
      lowHeld = held.filter((t) => t.userData.pmLowPri).length;
    }
    const A = big.slice(0, capBig), B = big.slice(capBig, 2 * capBig);
    small = small.concat(big.slice(2 * capBig), held);
    // 2026-11-09 GROUND step 2 (parity NOTES 18:05Z): only when groundPtOn(): the live terrain noise rides ONE small layer (after the
    // shelter) and the ground INPUT tiles (userData.pmGroundIn) are OPTIONAL - dropped FIRST when the small array is full, never a source map
    const gOn = groundPtOn(), gNoise = gOn ? globalThis.__ctx?.registry?.terrainLayers?.noise || null : null;
    let gIn = [], gDrop = 0, gA = 0, gDropNames = [], oDropNames = [];
    if (gOn) {
      gIn = small.filter((t) => t.userData?.pmGroundIn); small = small.filter((t) => !t.userData?.pmGroundIn);
      // 11-10 GROUND V1 (parity J2): texArrays.extra = unreferenced layers (patch-rect ground colour / roughness, displaced height):
      // small array, optional like the input tiles (dropped first, after them); texArrays.layerOf(t) = global index
      const ex = (this.extra || []).filter((t) => t && t.isTexture && !small.includes(t) && !gIn.includes(t));
      // 11-10 (parity 15:2xZ, V1 page: 6 of 27 ground layers fitted): EXTRAS FIRST (the junction needs all of them: dropped last), then the
      // input tiles; the ground layers get their OWN allowance beyond the ~1 GB small budget: + min(count, 32) layers (<= +128 MB). The
      // ordinary maps keep their old cap (never displaced by ground layers). RISK: the small array then exceeds ~1 GB, where ANGLE / D3D11
      // was seen failing for the big arrays - watch the first page's console / allocation.
      gIn = ex.concat(gIn);
      gA = Math.min(gIn.length, 32);
      const capO = capSmall - 1 - (gNoise ? 1 : 0);
      const tn = (t) => t.name || t.userData?.pmName || (t.source?.uuid || t.uuid || '?').slice(0, 8);
      if (small.length > capO) { oDropNames = small.slice(capO).map(tn); console.warn('[photomode] SMALL TEXTURE ARRAY FULL: dropping', oDropNames.length, 'source maps:', oDropNames.join(', ')); small = small.slice(0, capO); }
      const room = Math.max(0, capO + gA - small.length);
      gDrop = Math.max(0, gIn.length - room); small = small.concat(gIn.slice(0, room));
      gDropNames = gIn.slice(room).map(tn);
      if (gDrop) console.warn('[photomode] SMALL TEXTURE ARRAY FULL: dropped', gDrop, 'of', gIn.length, 'ground layers (allowance', gA, '):', gDropNames.join(', '));
    }
    const capS = capSmall - 1 - (gNoise ? 1 : 0) + gA;
    if (small.length > capS) { console.warn('[photomode] too many textures, dropping', small.length - capS); small = small.slice(0, capS); }
    const demoted = Math.max(0, big.length - 2 * capBig) + held.length - lowHeld;   // r7 s2: new (pmLowPri) maps are not demotions
    // shelter layer (last of the small array): copy of the rain-occlusion height map, read by the fog (ptshader.js)
    this.shelterLayer = -1;
    if (this.shelter) { this.shelterLayer = small.length; small.push(this.shelter); }
    this.groundNoiseLayer = -1;   // GROUND step 2: global index of the live terrain noise layer (small array = index space start), -1 none
    if (gNoise) { this.groundNoiseLayer = small.length; small.push(gNoise); }
    this.groups = [small, A, B];
    this.list = small.concat(A, B);
    this.layerOf = (t) => (t ? this.list.indexOf(t) : -1);   // 11-10 GROUND V1 (J2): global layer index, -1 = dropped / absent
    this.split = small.length; this.split2 = small.length + A.length;
    const gInfo = gOn ? { layers: gIn.length - gDrop, dropped: gDrop, noise: this.groundNoiseLayer, allowance: gA, smallLayers: small.length, mb: Math.round(small.length * this.small * this.small * 4 / 1048576), droppedNames: gDropNames, droppedMaps: oDropNames } : null;
    this.stats = { rim: this.rim.size, aoBake: this.list.filter((t) => t.userData?.pmAOBake).length, small: small.length, bigA: A.length, bigB: B.length, mb: Math.round((small.length * this.small ** 2 * 4 + (A.length + B.length) * this.big ** 2 * 4) / 1048576) };
    if (gInfo) this.stats.groundIn = gInfo;
    // r7 s2: capture-tile layers per array, big source maps demoted to the small array, the bake plan (bake.js) and its render time
    const tileN = (g) => g.filter((t) => t.userData?.pmRender && t !== this.shelter).length;
    const bi = all.find((t) => t.userData?.pmBakeInfo)?.userData.pmBakeInfo || null;
    this.stats.tiles = { small: tileN(small), bigA: tileN(A), bigB: tileN(B) };
    this.stats.demoted = demoted; this.stats.lowHeld = lowHeld;
    // r7 s3 M6: which big source maps went to the 1024 array (names, at most 80)
    { const dn = big.slice(2 * capBig).concat(held).filter((t) => !t.userData.pmLowPri).map((t) => t.name || t.source?.uuid?.slice(0, 8) || '?'); this.stats.demotedNames = dn.slice(0, 80); }
    this.stats.wood = this.list.filter((t) => t.userData?.pmWoodBake).map((t) => t.name + (small.includes(t) ? '@small' : '@big'));
    this.stats.hall = this.list.filter((t) => t.userData?.pmLacqBake || t.userData?.pmDespeckBake || t.userData?.pmFurnBake || t.userData?.pmCavBake).map((t) => t.name + (small.includes(t) ? '@small' : '@big'));
    if (bi) this.stats.bake = { opts: bi.opts, cam: bi.cam, fine: bi.fine, fineSmall: bi.fineSmall, coarse: bi.coarse, stats: bi.stats };
    return this.list;
  }

  /** copy texture t into layer `layer` of array target rt (r7 P5: outline fix for alpha-tested leaf maps) */
  _copy(r, t, rt, size, layer) {
    const CB = t.userData?.pmCavBake;
    if (CB) {   // r7 s3 deperf contact #7 ?ctrockpt: rock cavity into the albedo (see CavBakeMaterial)
      const U = this.cavQuad.material.uniforms;
      U.map.value = CB.map; U.cav.value = CB.cav; U.uK.value.set(CB.k[0], CB.k[1]); U.uFloor.value = CB.floor;
      r.setRenderTarget(rt, layer);
      this.cavQuad.render(r);
      U.map.value = null; U.cav.value = null;
      return;
    }
    const FB = t.userData?.pmFurnBake;
    if (FB) {   // r7 s3 deperf ?pmfurn: furniture albedo toward RT (see FurnBakeMaterial)
      const U = this.furnQuad.material.uniforms;
      U.map.value = FB.map; U.uSat.value = FB.sat; U.uTint.value.set(FB.tint[0], FB.tint[1], FB.tint[2]);
      r.setRenderTarget(rt, layer);
      this.furnQuad.render(r);
      U.map.value = null;
      return;
    }
    const LQ = t.userData?.pmLacqBake, DS = t.userData?.pmDespeckBake;
    if (LQ || DS) {   // r7 s3 deperf #14 (?pmdphall): derived hall albedo / normal layers (see LacqBakeMaterial)
      const src = (LQ || DS).map, img = src.image || {};
      const lod0 = Math.max(0, Math.log2(Math.max(1, Math.max(img.width || size, img.height || size) / size)));
      const q = LQ ? this.lacqQuad : this.despeckQuad, U = q.material.uniforms;
      U.map.value = src; U.uLod0.value = lod0;
      if (LQ) { U.uP.value.set(LQ.grain, LQ.sat, LQ.craze, LQ.kind); U.uUvm.value = LQ.uvm; } else U.uMode.value = DS.mode;
      r.setRenderTarget(rt, layer);
      q.render(r);
      U.map.value = null;
      return;
    }
    const W = t.userData?.pmWoodBake;
    if (W) {
      const U = this.woodQuad.material.uniforms, img = W.orm.image || {};
      U.orm.value = W.orm; U.map.value = W.map; U.uScale.value.set(W.scale[0], W.scale[1]); U.uHr.value.set(W.hr[0], W.hr[1]);
      U.uHasH.value = W.hasH ? 1 : 0; U.uKs.value = W.ks; U.uKao.value = W.kao; U.uWav.value = W.wav; U.uSeed.value = W.seed;
      // coarse mean ~2.5 cm across the grain (V): mip whose texel spans it in the source map / ORM
      const txM = (img.height || size) / W.scale[1];
      U.uLodH.value = U.uLodC.value = Math.max(2, Math.min(8, Math.log2(Math.max(1, 0.025 * txM))));
      r.setRenderTarget(rt, layer);
      this.woodQuad.render(r);
      U.orm.value = null; U.map.value = null;
      return;
    }
    const B = t.userData?.pmAOBake;
    if (B) {
      const U = this.aoQuad.material.uniforms;
      U.map.value = B.map; U.ao.value = B.ao; U.uK.value = B.k; U.uMode.value = B.mode;
      r.setRenderTarget(rt, layer);
      this.aoQuad.render(r);
      U.map.value = null; U.ao.value = null;
      return;
    }
    if (this.rim.has(t)) {
      const U = this.rimQuad.material.uniforms, img = t.image || {};
      const sw = img.width || size, sh = img.height || size;
      // taps 2 texels apart in the coarser of source / layer texels; source mip matching the copy's minification
      U.uStep.value.set(2 / Math.min(sw, size), 2 / Math.min(sh, size));
      U.uLod.value = Math.max(0, Math.log2(Math.max(sw, sh) / size));
      U.map.value = t;
      r.setRenderTarget(rt, layer);
      this.rimQuad.render(r);
      U.map.value = null;
      return;
    }
    this.quad.material.uniforms.map.value = t;
    r.setRenderTarget(rt, layer);
    this.quad.render(r);
  }

  /** (re)allocate and fill all layers. */
  upload() {
    const r = this.renderer;
    const tU = performance.now();
    const sizes = [this.small, this.big, this.big];
    for (let g = 0; g < 3; g++) {
      const n = Math.max(1, this.groups[g].length);
      const half = g > 0 && halfBig();   // r7 s3 ?pmhalf (big arrays only)
      if (!this.rts[g] || this.rts[g].depth !== n || (this.rts[g].texture.type === THREE.HalfFloatType) !== half) { this.rts[g]?.dispose(); this.rts[g] = makeArray(sizes[g], n, half); }
    }
    const prevRT = r.getRenderTarget(), prevTM = r.toneMapping, prevAuto = r.autoClear;
    const prevCol = r.getClearColor(new THREE.Color()), prevA = r.getClearAlpha();
    r.toneMapping = THREE.NoToneMapping; r.autoClear = false;
    for (let g = 0; g < 3; g++) {
      const rt = this.rts[g];
      this.groups[g].forEach((t, layer) => {
        if (t.userData.pmRender) { t.userData.pmRender(r, rt, layer); return; }
        this._copy(r, t, rt, sizes[g], layer);
      });
    }
    this.quad.material.uniforms.map.value = null;
    r.setRenderTarget(prevRT); r.toneMapping = prevTM; r.autoClear = prevAuto; r.setClearColor(prevCol, prevA);
    this._uploadDone(tU);
  }

  /**
   * r6 (CONTRACT 11.9): same as upload(), in tasks of <= ~40 ms (a layer whose source is not on the GPU yet uploads
   * its image first: canvas / bitmap maps of 2048² take 10-60 ms each; one synchronous upload() was a 1.9 s task,
   * r6_video lk10_hallFront.json). The caller must await it before tracing.
   */
  async uploadAsync() {
    const r = this.renderer;
    const tU = performance.now();
    const sizes = [this.small, this.big, this.big];
    for (let g = 0; g < 3; g++) {
      const n = Math.max(1, this.groups[g].length);
      const half = g > 0 && halfBig();   // r7 s3 ?pmhalf (big arrays only)
      if (!this.rts[g] || this.rts[g].depth !== n || (this.rts[g].texture.type === THREE.HalfFloatType) !== half) { this.rts[g]?.dispose(); this.rts[g] = makeArray(sizes[g], n, half); }
    }
    const jobs = [];
    for (let g = 0; g < 3; g++) this.groups[g].forEach((t, layer) => jobs.push([g, t, layer]));
    let i = 0;
    while (i < jobs.length) {
      const t0 = performance.now();
      const prevRT = r.getRenderTarget(), prevTM = r.toneMapping, prevAuto = r.autoClear;
      r.toneMapping = THREE.NoToneMapping; r.autoClear = false;
      try {
        do {
          const [g, t, layer] = jobs[i++];
          const rt = this.rts[g];
          if (t.userData.pmRender) t.userData.pmRender(r, rt, layer);
          else this._copy(r, t, rt, sizes[g], layer);
        } while (i < jobs.length && performance.now() - t0 < 40);
      } finally {
        this.quad.material.uniforms.map.value = null;
        r.setRenderTarget(prevRT); r.toneMapping = prevTM; r.autoClear = prevAuto;
      }
      if (i < jobs.length) await new Promise((res) => setTimeout(res, 0));
    }
    this._uploadDone(tU);
  }

  /** r7 s2: bake render time (CPU submit ms of the capture-tile renders, bake.js) + the whole upload in stats.bake */
  _uploadDone(tU) {
    const B = this.stats?.bake;
    if (B) { B.renders = B.stats?.renders ?? null; B.renderMs = B.stats ? Math.round(B.stats.ms) : null; B.uploadMs = Math.round(performance.now() - tU); B.assign = B.stats?.assign ? { ...B.stats.assign } : null; delete B.stats; }   // fix1: + triangles per tile kind
  }

  /**
   * occ: ctx.rainOcc (top-down height of the highest solid surface, -100 = open sky). Stored as a normalised
   * height ((h - lo) / (hi - lo), sRGB-encoded 8 bit: finer near the ground) in a layer of the 1024² array.
   */
  setShelter(occ, lo = -3, hi = 21) {
    this.shelter = null; this.shelterInfo = null;
    if (!occ || !occ.texture) return;
    const mat = new THREE.ShaderMaterial({
      uniforms: { tOcc: { value: occ.texture }, uLo: { value: lo }, uHi: { value: hi } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }',
      fragmentShader: 'uniform sampler2D tOcc; uniform float uLo, uHi; varying vec2 vUv; void main(){ float h = texture2D( tOcc, vUv ).r - 100.0; gl_FragColor = vec4( vec3( clamp( ( h - uLo ) / ( uHi - uLo ), 0.0, 1.0 ) ), 1.0 ); }',
      depthTest: false, depthWrite: false, blending: THREE.NoBlending,
    });
    const quad = new FullScreenQuad(mat);
    const t = new THREE.Texture(); t.name = 'pm_shelter';
    t.userData.pmRender = (r, rt, layer) => { r.setRenderTarget(rt, layer); quad.render(r); };
    this.shelter = t;
    const b = occ.bounds;
    this.shelterInfo = { bounds: [b.minX, b.minZ, b.sizeX, b.sizeZ], range: [lo, hi] };
  }

  get textures() { return this.rts.map((rt) => rt.texture); }

  dispose() { for (const rt of this.rts) rt?.dispose(); this.rts = [null, null, null]; this.quad.dispose(); this.quad.material.dispose(); this.rimQuad.dispose(); this.rimQuad.material.dispose(); this.woodQuad.dispose(); this.woodQuad.material.dispose(); }
}
