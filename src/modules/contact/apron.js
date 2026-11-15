// 散水 DRIP TRENCH of the hill pavilion 留云亭 (r7 s3 contact, M5). DEFAULT OFF (?ctapron).
// Before: a 3-row on-edge brick apron (apothem 2.12-2.55) closed by level kerb blocks at 2.44-2.55, right UNDER the eave drip
// line (eave edge apothem 2.45 + corner upturn): the roof water landed on the kerb and splashed onto bare soil, and the kerb
// stood proud of the slope with one hard line. Designed (Song / Ming garden practice: brick 散水 with a pebble 滴水 strip
// where the eave water lands, a low kerb, soil graded up to it):
//   apothem 2.12-2.38   on-edge brick apron, 2 rows                                  (hexpavilion.js, ?ctapron)
//           (v8: brick 2.12-2.30, trench 2.30-2.64, kerb 2.64-2.75: clear of the rim stones)
//           2.38-2.80   pebble DRIP TRENCH: a dished bed of dark wet grit, loose river pebbles (washed, muted), moss at the
//                       damp edges - centred under the drip line                     (this file)
//           2.80-2.91   level granite kerb blocks, gap in front of the side step     (hexpavilion.js)
//           2.91-3.30   soil BERM graded from just under the kerb top down into the slope, the ground's own colour, moss
//                       along the shaded kerb foot                                    (this file)
// Pebbles / bed / berm use the shared rock program (kind 6 pebbles = instance colour, kind 10 soil tinted toward the ground's
// albedo on ?ctrock pages): geometry, so the path tracer gets it as is. In-page: window.__contact.set({ apron: 0 | 1 })
// toggles the trench / berm group only (the brick / kerb layout is a page switch: compare pages).
import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { rng, noise } from '../../core/util.js';
import { moundGeometry } from './rubble.js';

const PARAMS = typeof location !== 'undefined' ? new URLSearchParams(location.search) : new URLSearchParams('');
// 11-05 CLIENT DECISION ('都按建议来'): DEFAULT ON; '=0' restores the old default (all off: ?ctfield=0&ctrock=0&ctrubble=0&ctapron=0&ctpavgy=0&ctpocket=0)
const ON = PARAMS.get('ctapron') !== '0';
const COS30 = Math.cos(Math.PI / 6);
/** apothems (m from the pavilion centre to the flat sides); null when off */
export const CT_APRON = ON ? { brick: 2.30, trench: 2.64, kerb: 2.75, berm: 2.95, brickR: 2.30 / COS30, kerbR: 2.75 / COS30, stepGap: 0.8 } : null;   // v8: pulled in, clear of the rim stones (3.0-3.4 m)
export const CT_PAVGY = PARAMS.get('ctpavgy') !== '0';

const ENTR = 5, OPEN = 3;   // hexpavilion.js: side 5 faces north (entrance, stair arrives), side 3 faces the hillDown stair (step)

function pebbleGeometry() {
  const g0 = new THREE.IcosahedronGeometry(1, 1);
  g0.deleteAttribute('normal'); g0.deleteAttribute('uv');
  const g = mergeVertices(g0, 1e-4);
  const pp = g.attributes.position, pn = new Float32Array(pp.count * 3), rk = new Float32Array(pp.count * 4), uv = new Float32Array(pp.count * 2);
  for (let i = 0; i < pp.count; i++) {
    const x = pp.getX(i), y = pp.getY(i), z = pp.getZ(i);
    const f = 1 + 0.08 * noise.noise3(x * 1.7, y * 1.7, z * 1.7);
    pp.setXYZ(i, x * f, y * f * 0.62, z * f);
    const L = Math.hypot(x, y / 0.62, z) || 1; pn[i * 3] = x / L; pn[i * 3 + 1] = y / 0.62 / L; pn[i * 3 + 2] = z / L;
    rk[i * 4] = 0.55 + 0.45 * Math.min(1, (y + 0.6) / 1.0); rk[i * 4 + 1] = 0.6; rk[i * 4 + 2] = 6.75; rk[i * 4 + 3] = 0;   // 6.75: contact pebble (matte, material.js)
    uv[i * 2] = x * 0.05; uv[i * 2 + 1] = z * 0.05;
  }
  g.setAttribute('normal', new THREE.BufferAttribute(pn, 3));
  g.setAttribute('aRock', new THREE.BufferAttribute(rk, 4));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return g;
}

/** Trench bed + berm (soil, kind 10 contact soil) and the trench pebbles. Called by rockery.js (it owns the rock materials). */
export function buildPavilionTrench(ctx, root, mats) {
  if (!ON) return null;
  const { layout } = ctx;
  const PV = layout.PAVILION, [cx, cz] = PV.center, gY = PV.groundY;
  const heightAt = ctx.registry.terrain?.heightAt || layout.groundHeight;
  const gh = (x, z) => layout.groundHeight(x, z);                       // hexpavilion.js lays its apron / kerbs on this datum
  const gTop = (x, z) => Math.max(gh(x, z), gY - 0.05) + 0.022;          // brick top level
  const colAng = [...Array(6)].map((_, k) => (-60 + 60 * k) * Math.PI / 180);
  const V = (A, k) => { const a = colAng[k % 6], R = A / COS30; return [cx + Math.cos(a) * R, cz + Math.sin(a) * R]; };
  const P = (A, k, t) => { const a = V(A, k), b = V(A, k + 1); return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]; };
  const C = CT_APRON, r = rng(4242);
  const S = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
  // fade toward the open north side (no kerb / trench there): the berm and bed sink into the slope over the last 0.5 m
  const endFade = (k, t, len) => {
    let f = 1;
    if ((k + 1) % 6 === ENTR) f = Math.min(f, S(0, 0.5, (1 - t) * len));
    if ((k + 5) % 6 === ENTR) f = Math.min(f, S(0, 0.5, t * len));
    return f;
  };
  const stepZone = (k, t, len) => (k === OPEN ? Math.abs(t - 0.5) * len < C.stepGap : false);
  const pos = [], idx = [], rkA = [], uvA = [];
  const ring = (A0, A1, rows, yFn, wFn) => {
    for (let k = 0; k < 6; k++) {
      if (k === ENTR) continue;
      const segs = 44, base = pos.length / 3;
      const len = Math.hypot(...[0, 1].map((i) => V(A1, k + 1)[i] - V(A1, k)[i]));
      for (let i = 0; i <= segs; i++) {
        const t = i / segs;
        for (let j = 0; j <= rows; j++) {
          const u = j / rows, A = A0 + (A1 - A0) * u;
          const [x, z] = P(A, k, t);
          const y = yFn(x, z, u, k, t, len);
          pos.push(x, y, z); uvA.push(x, z);
          rkA.push(0.85, 0.2, 10.5, wFn(u, x, z));
        }
      }
      for (let i = 0; i < segs; i++) for (let j = 0; j < rows; j++) {
        const a = base + i * (rows + 1) + j, b = a + rows + 1;
        idx.push(a, a + 1, b, a + 1, b + 1, b);
      }
    }
  };
  const nz = (x, z, f, a) => a * noise.noise2(x * f + 3.3, z * f - 1.9);
  // trench bed: dished 2-4.5 cm below the brick top, edges at -2 cm (the brick edge and the kerb face stand above it)
  ring(C.brick - 0.01, C.trench + 0.01, 8, (x, z, u, k, t, len) => {
    const top = gTop(x, z), dish = 0.02 + 0.025 * Math.sin(Math.PI * u);
    const y = top - dish + nz(x, z, 9, 0.004);
    const f = endFade(k, t, len);
    return f < 1 ? Math.min(y, heightAt(x, z) - 0.01 * (1 - f)) * f + (heightAt(x, z) - 0.012) * (1 - f) : y;
  }, (u) => 0.45 * (1 - S(0, 0.25, u)) + 0.25 * S(0.8, 1, u));
  // (r7 s3 contact v6: the continuous berm ring read as a smooth stained sheet at 2 m - replaced by soil mounds below)
  if (false) ring(C.kerb - 0.012, C.berm, 9, (x, z, u, k, t, len) => {
    const [kx, kz] = P(C.kerb, k, t);
    let gk = -1e9; for (const dt of [-0.06, 0, 0.06]) { const [qx, qz] = P(C.kerb - 0.06, k, Math.min(1, Math.max(0, t + dt))); gk = Math.max(gk, gh(qx, qz)); }
    const yIn = Math.max(gk, gY - 0.05) + 0.012 - 0.012, yOut = heightAt(x, z) - 0.014;   // just under the kerb top (kerb 1.2 cm proud, ?ctapron)
    let y = yIn + (yOut - yIn) * Math.pow(S(0, 1, u), 0.75) + nz(x, z, 7, 0.005) * (1 - S(0.85, 1, u));
    y = Math.min(y, yIn);
    const f = endFade(k, t, len) * (stepZone(k, t, len) ? 0 : 1);
    void kx; void kz;
    return y * f + yOut * (1 - f);
  }, (u, x, z) => 0.55 * (1 - S(0, 0.45, u)) * (0.6 + 0.4 * (noise.noise2(x * 3.1, z * 3.1) * 0.5 + 0.5)));
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvA, 2));
  g.setAttribute('aRock', new THREE.Float32BufferAttribute(rkA, 4));
  g.setIndex(idx); g.computeVertexNormals();
  const group = new THREE.Group(); group.name = 'contact_apron'; root.add(group);
  ctx.tag(group, { noRainOcc: true });
  // the rock program is compiled for instancing: a single-instance InstancedMesh shares it (rockery.js massMesh pattern)
  const soilI = new THREE.InstancedMesh(g, mats.taihu, 1);
  soilI.setMatrixAt(0, new THREE.Matrix4()); soilI.setColorAt(0, new THREE.Color(1, 1, 1));
  soilI.computeBoundingBox(); soilI.computeBoundingSphere();
  soilI.name = 'contact_trench_bed'; soilI.userData.pmNoJunction = true; ctx.tag(soilI, { noCastShadow: true, noPointShadow: true, noRainOcc: true });
  group.add(soilI);
  // pebbles in the trench: loose river cobbles 1.8-4 cm, washed under the drip line, a few dark and brownish ones
  const peb = pebbleGeometry();
  const list = [];
  for (let k = 0; k < 6; k++) {
    if (k === ENTR) continue;
    const len = Math.hypot(...[0, 1].map((i) => V(C.trench, k + 1)[i] - V(C.trench, k)[i]));
    const n = Math.round(len * (C.trench - C.brick) * 380);   // packed: neighbours touch, the bed shows only in the gaps (PT vertex diet)
    for (let i = 0; i < n; i++) {
      const t = r(), u = 0.06 + 0.88 * r();
      if (endFade(k, t, len) < 0.6) continue;
      const A = C.brick + (C.trench - C.brick) * u;
      const [x, z] = P(A, k, t);
      const sz = (0.015 + 0.02 * r()) * (r() < 0.08 ? 1.45 : 1);
      list.push({ x, z, u, sz });
    }
  }
  const im = new THREE.InstancedMesh(peb, mats.taihu, list.length);
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), s = new THREE.Vector3(), p = new THREE.Vector3(), col = new THREE.Color();
  const cc = new Float32Array(list.length * 3);   // pebble colour -> aCtCol (material.js CT_PC): instanceColor was lost in PT (white pebbles)
  list.forEach((o, i) => {
    const top = gTop(o.x, o.z), bed = top - 0.02 - 0.025 * Math.sin(Math.PI * o.u);
    const fy = r() < 0.5 ? 0.5 + 0.2 * r() : 0.7 + 0.35 * r();
    p.set(o.x, bed + o.sz * 0.62 * fy * (0.3 + 0.35 * r()), o.z);
    e.set((r() - 0.5) * 0.4, r() * 6.28, (r() - 0.5) * 0.4); q.setFromEuler(e);
    s.set(o.sz * (1.05 + 0.5 * r()), o.sz * fy, o.sz * (0.8 + 0.35 * r()));
    m4.compose(p, q, s); im.setMatrixAt(i, m4);
    const t = r(), under = Math.exp(-((o.u - 0.3) ** 2) / 0.06);   // drip line ~ a third out: washed cleaner / paler
    let v;
    if (t < 0.1) { v = 0.07; col.setRGB(v, v, v * 1.04); }
    else if (t < 0.2) { v = 0.15 + 0.05 * r(); col.setRGB(v * 1.1, v, v * 0.82); }
    else { v = (0.13 + 0.12 * r()) * (1 + 0.12 * under); const w = r() * 0.06; col.setRGB(v * (1 + w), v, v * (1.02 - w)); }
    cc[i * 3] = col.r; cc[i * 3 + 1] = col.g; cc[i * 3 + 2] = col.b;
  });
  peb.setAttribute('aCtCol', new THREE.InstancedBufferAttribute(cc, 3));
  im.instanceMatrix.needsUpdate = true; im.computeBoundingBox(); im.computeBoundingSphere();
  im.name = 'contact_trench_pebbles'; im.userData.pmNoJunction = true; ctx.tag(im, { noCastShadow: true, noPointShadow: true, noRainOcc: true });
  group.add(im);
  // soil graded up to the kerb: overlapping low mounds (14-30 cm, tilted to the slope) against the kerb's outer face, heights
  // so the mound top reaches ~1 cm under the kerb top; broken, ground-coloured contact soil (planting grows over them)
  const mounds = [], UP = new THREE.Vector3(0, 1, 0), gN = new THREE.Vector3(), qT = new THREE.Quaternion();
  for (let k = 0; k < 6; k++) {
    if (k === ENTR) continue;
    const len = Math.hypot(...[0, 1].map((i) => V(C.kerb, k + 1)[i] - V(C.kerb, k)[i]));
    const out = [Math.cos(colAng[k] + Math.PI / 6), Math.sin(colAng[k] + Math.PI / 6)];
    for (let d = 0.04; d < len - 0.04; d += 0.085 + 0.04 * r()) {
      const t = d / len;
      if (endFade(k, t, len) < 0.5 || stepZone(k, t, len)) continue;
      const [kx, kz] = P(C.kerb, k, t);
      let gk = -1e9; for (const dt of [-0.05, 0, 0.05]) { const [qx, qz] = P(C.kerb - 0.06, k, Math.min(1, Math.max(0, t + dt / len))); gk = Math.max(gk, gh(qx, qz)); }
      const top = Math.max(gk, gY - 0.05) + 0.012 - 0.01;
      const w = 0.12 + 0.1 * r(), off = w * (0.15 + 0.15 * r());
      const x = kx + out[0] * off, z = kz + out[1] * off, g = heightAt(x, z);
      const h = Math.max(0.012, top - g + 0.004);
      if (h > 0.16) continue;
      mounds.push({ x, z, g, w, h, yaw: Math.atan2(out[0], out[1]) });
    }
  }
  // v9: OFF - at 2 m the mounds read as a row of dark sandbags on the kerb; the kerb is only 1.2 cm proud now and the soil
  // transition outside it is the terrain hook's built-contact ring (field G -> ground.js damp / grit / heap)
  if (mounds.length && PARAMS.get('ctkerbsoil') === '1') {
    const mg = moundGeometry();
    const mi = new THREE.InstancedMesh(mg, mats.taihu, mounds.length);
    mounds.forEach((o, i) => {
      const e2 = 0.12, gx = (heightAt(o.x + e2, o.z) - heightAt(o.x - e2, o.z)) / (2 * e2), gz = (heightAt(o.x, o.z + e2) - heightAt(o.x, o.z - e2)) / (2 * e2);
      gN.set(-gx, 1, -gz).normalize(); qT.setFromUnitVectors(UP, gN);
      p.set(o.x, o.g - o.h * 0.25, o.z);
      e.set((r() - 0.5) * 0.1, o.yaw + (r() - 0.5) * 0.3, (r() - 0.5) * 0.1, 'YXZ'); q.setFromEuler(e); q.premultiply(qT);
      s.set(o.w * (1.2 + 0.5 * r()), o.h * 1.25, o.w * (0.8 + 0.25 * r()));
      m4.compose(p, q, s); mi.setMatrixAt(i, m4); mi.setColorAt(i, col.setRGB(1, 1, 1));
    });
    mi.instanceMatrix.needsUpdate = true; mi.instanceColor.needsUpdate = true; mi.computeBoundingBox(); mi.computeBoundingSphere();
    mi.name = 'contact_kerb_soil'; mi.userData.pmNoJunction = true; ctx.tag(mi, { noCastShadow: true, noPointShadow: true, noRainOcc: true });
    group.add(mi);
  }
  const stats = { bedVerts: pos.length / 3, pebbles: list.length, pebbleVerts: list.length * peb.attributes.position.count, kerbSoil: mounds.length };
  console.log('[contact] apron ' + JSON.stringify(stats));
  return { group, stats };
}
