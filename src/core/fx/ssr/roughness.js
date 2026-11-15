// Effective specular roughness per material for the SSR prepass (material.userData.avgRoughness).
// Library and module materials mostly keep roughness in an ORM map (G) with material.roughness used as a
// multiplier (values 1.2-1.7 occur), so the scalar alone is meaningless: we measure the mean of every
// roughness map on the GPU once (64x64 samples per map, one read-back for all maps) and fall back to a
// name table (catalog names and module prefixes) where no map exists (triplanar rocks, plain colours).
import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { VERT, AVG } from './shaders.js';

// [pattern, roughness] — first match wins. Values = typical average of the polished/used surface.
export const TABLE = [
  [/lacquer|lacblack|lacred|_qin\b|qin$/i, 0.15],
  [/celadon|bluewhite|ceramic|porcelain|ir_white$/i, 0.1],
  [/jade/i, 0.22],
  [/bronze|brass/i, 0.35],
  [/iron/i, 0.55],
  [/mirror|miscmetal/i, 0.18],
  [/zitan|huanghuali|hhl|jumu/i, 0.35],
  [/floor_tile|square_tiles/i, 0.3],
  [/wood_floor/i, 0.4],
  [/wood_lattice|wood_panel|wood_frame|wood_rafter/i, 0.5],
  [/wood_exterior|bark/i, 0.8],
  [/granite|bluestone|paver|lane/i, 0.6],
  [/taihu|stone_yellow|yellow_rk/i, 0.75],
  [/brick|zhuan|tile/i, 0.7],
  [/mosaic|pebble|gravel/i, 0.7],
  [/plaster|canvas|paper|scroll|calligraphy|hengpi|silk|gauze|brocade|fabric|cloth|quilt|pillow|robe|towel|mattress|embroidery|throw|sachet|book/i, 0.9],
  [/soil|ground|moss|mud|leaves|leaf/i, 0.9],
  [/water/i, 0.05],
  [/candle/i, 0.5],
];

export function tableRoughness(name) {
  if (!name) return null;
  for (const [re, r] of TABLE) if (re.test(name)) return r;
  return null;
}

/**
 * Mean of roughness (G), roughness^2, metal (B) and AO (R) of each texture.
 * @returns Map<Texture, {g, g2, b, r}>
 */
export function measureMaps(renderer, textures) {
  const out = new Map();
  const list = [...new Set(textures)].filter(Boolean);
  if (!list.length) return out;
  const TILE = 16, COLS = 16;
  const rows = Math.ceil(list.length / COLS);
  const rt = new THREE.WebGLRenderTarget(TILE * COLS, TILE * rows, { type: THREE.FloatType, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
  const mat = new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: AVG, uniforms: { tMap: { value: null }, uTile: { value: new THREE.Vector2() } }, depthTest: false, depthWrite: false });
  const quad = new FullScreenQuad(mat);
  const prevRT = renderer.getRenderTarget();
  const prevVp = new THREE.Vector4(); renderer.getViewport(prevVp);
  const prevSc = renderer.getScissorTest();
  renderer.setRenderTarget(rt);
  renderer.setScissorTest(true);
  list.forEach((t, i) => {
    const x = (i % COLS) * TILE, y = Math.floor(i / COLS) * TILE;
    rt.viewport.set(x, y, TILE, TILE); rt.scissor.set(x, y, TILE, TILE); rt.scissorTest = true;
    renderer.setRenderTarget(rt);
    mat.uniforms.tMap.value = t; mat.uniforms.uTile.value.set(x, y);
    quad.render(renderer);
  });
  const buf = new Float32Array(rt.width * rt.height * 4);
  renderer.readRenderTargetPixels(rt, 0, 0, rt.width, rt.height, buf);
  list.forEach((t, i) => {
    const x0 = (i % COLS) * TILE, y0 = Math.floor(i / COLS) * TILE;
    let g = 0, g2 = 0, b = 0, r = 0;
    for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) {
      const k = ((y0 + y) * rt.width + x0 + x) * 4;
      g += buf[k]; g2 += buf[k + 1]; b += buf[k + 2]; r += buf[k + 3];
    }
    const n = TILE * TILE;
    out.set(t, { g: g / n, g2: g2 / n, b: b / n, r: r / n });
  });
  rt.scissorTest = false;
  renderer.setScissorTest(prevSc);
  renderer.setRenderTarget(prevRT);
  renderer.setViewport(prevVp);
  quad.dispose(); mat.dispose(); rt.dispose();
  return out;
}
