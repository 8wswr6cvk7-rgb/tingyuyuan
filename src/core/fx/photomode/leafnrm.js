// photomode/leafnrm.js — r7 s3 parity #10 (r7_s3_parity, ?pmleafnrm, DEFAULT ON since 2026-11-09 08:32Z (pure improvement, t4 A/B; client rule 11-05); ?pmleafnrm=0 = old): the tree leaves' NORMAL ATLAS for the tracer.
//
// The live tree leaves (trees/tree_mats.js, uLeafNrm; atlas built in trees/leaf_atlas.js) tilt every leaf and raise its veins from a
// custom atlas: xy = tangent-space normal (x 2 - 1), z = TRANSLUCENCY MASK (not the normal's z), read in the fragment shader with a
// screen-derivative TBN. It is a uniform, not material.normalMap, so the stand-in had no normal map at all: traced crowns are flat-faceted
// cards with no per-leaf tilt or vein relief (parity VEG-06, crop P17). leafNormalMap(tex) returns a derived, standard tangent-space
// normal map of the same atlas (rgb = n x 0.5 + 0.5 with z = sqrt(max(1 - x^2 - y^2, .04)) as the live shader rebuilds it, alpha 255,
// same mip chain), cached per source texture. The stand-in binds it as p.normalMap (normalScale = the live uNrmScale) and its handler
// asks for tangents (true-leaf proxies carry them: trees/pm_proxy.js). The translucency mask (z) is not used here.
import * as THREE from 'three';

const CACHE = new WeakMap();

/** ?pmleafnrm=1 */
export function leafNrmOn(P) { return (P?.get?.('pmleafnrm') ?? '1') !== '0'; }

/** derived standard normal map of a leaf normal atlas DataTexture (uLeafNrm.value) or null */
export function leafNormalMap(src) {
  if (!src) return null;
  if (CACHE.has(src)) return CACHE.get(src);
  const levels = src.mipmaps && src.mipmaps.length ? src.mipmaps : (src.image?.data ? [src.image] : null);
  if (!levels || !levels[0]?.data) { CACHE.set(src, null); return null; }
  const mips = levels.map((L) => {
    const d = L.data, o = new Uint8Array(d.length);
    for (let i = 0; i < d.length; i += 4) {
      const x = d[i] / 127.5 - 1, y = d[i + 1] / 127.5 - 1;
      const z = Math.sqrt(Math.max(1 - x * x - y * y, 0.04));
      o[i] = d[i]; o[i + 1] = d[i + 1]; o[i + 2] = Math.round((z * 0.5 + 0.5) * 255); o[i + 3] = 255;
    }
    return { data: o, width: L.width, height: L.height };
  });
  const t = new THREE.DataTexture(mips[0].data, mips[0].width, mips[0].height, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.mipmaps = mips; t.generateMipmaps = false;
  t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
  t.colorSpace = THREE.NoColorSpace; t.flipY = false; t.wrapS = src.wrapS; t.wrapT = src.wrapT;
  t.name = (src.name || 'leafNormal') + ':pmStd'; t.needsUpdate = true;
  CACHE.set(src, t);
  return t;
}
