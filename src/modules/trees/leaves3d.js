// TRUE LEAF GEOMETRY for every garden tree (r3b near paths -> r6: everywhere inside the walls, no leaf cards).
// Every leaf card of a garden tree (painted spray of up to ~56 leaves) is replaced by a 3-D spray built at its place:
// twigs fanning from the card base (tapered tubes ending in a bud at the last leaf), side shoots, leaves along them with
// petioles, alternate / opposite phyllotaxy, tip rosettes (loquat, magnolia), ginkgo spurs, black-pine needle brushes;
// blades oriented toward the light, folded, curled, cupped, twisted; per-leaf hue / value / age (young tips, dark inner
// leaves, aged spotted ones, a few dead brown ones). r6: the willow whips (painted ribbons) are real hanging shoots with
// alternate lanceolate leaves; podocarpus pads get sprays; litter under every tree; rain drops at exposed leaf tips.
// r6 PACKED instances (TL_LAYOUT) -> g7: one RGBA32UI data texture of 64-byte records in 2.5 m blocks, drawn by five
// paged meshes for the whole garden (one per LOD template + shadow caster + drops: trees.js, tree_mats.js 'true leaves').
import * as THREE from 'three';
import { clamp, lerp, smoothstep, rng, distToPolyline } from '../../core/util.js';
import { LEAF_SP } from './atlas_paint.js';
import { BLADE } from './leaf_atlas.js';
import { branchOf, gridAO } from './mesh.js';
import { SPECIES_CFG } from './species.js';

// atlas card cell -> blade species key (leaf shape, size, phyllotaxy, colours)
export const CELL2SP = {
  hackberry: 'hackberry', hackberry2: 'hackberry', zelkova: 'zelkova', camphor: 'camphor', camphor2: 'camphor', ginkgo: 'ginkgo',
  wingnut: 'wingnut', magnolia: 'magnolia', loquat: 'loquat', osmanthus: 'osmanthus', mapleRed: 'mapleRed', mapleRed2: 'mapleRed',
  mapleGreen: 'mapleGreen', mapleOrange: 'mapleOrange', plum: 'plum', crape: 'crape', crabapple: 'crabapple', pomegranateA: 'pomegranateA',
  pomegranateB: 'pomegranateA', wintersweet: 'wintersweet', willowSpray: 'willowSpray', podocarpus: 'podocarpus',
  pineTop: 'pineNeedle', pineSide: 'pineNeedle',   // r5: pine pad cards -> needle tufts
};
const TL_AMP = 0.1;   // wind amp of the true-leaf material; per-instance weights carry species amp / TL_AMP
export const CHUNK = 8;   // m: build bucket of the sprays (cards are processed chunk by chunk)
// r6 g7 paged instances (see the assembly at the end of buildTrueLeaves)
export const BLOCK = 2.5;          // m: spatial block (frustum culling + LOD band lists, per frame)
export const PAGE = 64;            // instances per page (per-frame page lists address the data texture in pages)
export const TL_WORDS = 16;        // u32 words per instance record (4 RGBA32UI texels)
export const TL_LAYER_SHIFT = 18;  // instances per data-texture layer = 2^18 (4096 x 256 texels, 16 MB)
// record (u32 words): 0-3 tlP f32 | 4 tlB u8x4 | 5 tlA u8x4 | 6 tlS u8x4 | 7 tlC u8x4 | 8-9 tlQ i16x4 | 10 tlD u8x4 | 11 - |
// 12-15 tlBr f32 (TL_LAYOUT gives the meaning of each field)

// ------------------------------------------------------------------------------------------- packed instances
export const TL_LAYOUT = [
  ['tlP', Float32Array, 4, false], ['tlQ', Int16Array, 4, true], ['tlBr', Float32Array, 4, false], ['tlA', Uint8Array, 4, true],
  ['tlS', Uint8Array, 4, true], ['tlB', Uint8Array, 4, false], ['tlC', Uint8Array, 4, true], ['tlD', Uint8Array, 4, false],
];
export const TL_TREES = 256;   // fix1: tree / crown uniform table size (tlD.y is a u8)
export const TINT_K = 3;   // tint is stored / 3 (u8n): the shader multiplies by 3
const u8 = (v) => (v <= 0 ? 0 : v >= 1 ? 255 : (v * 255 + 0.5) | 0);
function writeInst(A, i, I) {
  const j = i * 4;
  const P = A.tlP; P[j] = I.o.x; P[j + 1] = I.o.y; P[j + 2] = I.o.z; P[j + 3] = I.L;
  const Q = A.tlQ, q = I.q; Q[j] = Math.round(q.x * 32767); Q[j + 1] = Math.round(q.y * 32767); Q[j + 2] = Math.round(q.z * 32767); Q[j + 3] = Math.round(q.w * 32767);
  const B = A.tlBr, br = I.br; B[j] = br[0]; B[j + 1] = br[1]; B[j + 2] = br[2]; B[j + 3] = br[3];
  const a = I.a, s = I.s, TA = A.tlA, TS = A.tlS;
  TA[j] = u8(a[0]); TA[j + 1] = u8(a[1]); TA[j + 2] = u8(a[2]); TA[j + 3] = u8(a[3]);
  TS[j] = u8(s[0] / 1.5); TS[j + 1] = u8(s[1] / 1.5); TS[j + 2] = u8(s[2] / 1.5); TS[j + 3] = u8(s[3] / 1.5);
  const TB = A.tlB; TB[j] = I.kind * 64 + Math.min(63, Math.round(I.pet / 0.45 * 63)); TB[j + 1] = I.cell * 2 + (I.mir ? 1 : 0); TB[j + 2] = I.rank; TB[j + 3] = I.flag | 0;   // fix1: flags (bit 0 = pad needle / leaf, bit 1 = background-grove sprig)
  const t = I.tint, TC = A.tlC; TC[j] = u8(t[0] / TINT_K); TC[j + 1] = u8(t[1] / TINT_K); TC[j + 2] = u8(t[2] / TINT_K); TC[j + 3] = u8(I.ao);
  const TD = A.tlD; TD[j] = I.prm; TD[j + 1] = I.tree; TD[j + 2] = Math.min(255, Math.max(0, Math.round(I.wind * 100))); TD[j + 3] = 0;
}
export class Pack {
  constructor(cap = 2048) { this.n = 0; this.cap = cap; this.a = {}; for (const [k, T, s] of TL_LAYOUT) this.a[k] = new T(cap * s); }
  grow() { this.cap *= 2; for (const [k, T, s] of TL_LAYOUT) { const b = new T(this.cap * s); b.set(this.a[k]); this.a[k] = b; } }
  push(I) { if (this.n >= this.cap) this.grow(); const i = this.n++; writeInst(this.a, i, I); return i; }
  /** exact-size copies (the build over-allocates by up to 2x) */
  trim() { for (const [k, T, s] of TL_LAYOUT) { const b = new T(this.n * s); b.set(this.a[k].subarray(0, this.n * s)); this.a[k] = b; } this.cap = this.n; return this; }
}
// r6: the chunk instances are collected in fixed 16 k segments (no doubling copies of 100 MB+ arrays during the build:
// that external-memory churn cost ~1 s full GCs in the loaded full scene) and assembled ONCE into global arrays
const SEG = 16384;
class SegPack {
  constructor() { this.n = 0; this.segs = []; this.cur = null; this.ci = SEG; }
  push(I) {
    if (this.ci >= SEG) { const a = {}; for (const [k, T, s] of TL_LAYOUT) a[k] = new T(SEG * s); this.cur = a; this.segs.push(a); this.ci = 0; }
    writeInst(this.cur, this.ci++, I); return this.n++;
  }
}
const _m4 = new THREE.Matrix4();
const NO_BR = [0, 0, 0, -1];
function newI() { return { o: new THREE.Vector3(), L: 0, q: new THREE.Quaternion(), br: NO_BR, a: [0, 0, 0, 0], s: [0, 0, 0, 0], kind: 0, pet: 0, cell: 0, mir: 0, rank: 0, tint: [1, 1, 1], ao: 1, prm: 0, tree: 0, wind: 0, flag: 0 }; }
function setBasis(I, x, y, z) { _m4.makeBasis(x, y, z); I.q.setFromRotationMatrix(_m4); }

const UP = new THREE.Vector3(0, 1, 0);
const _x = new THREE.Vector3(), _y = new THREE.Vector3(), _z = new THREE.Vector3();
// small tint multiplier from hue (+ = warmer / yellower), saturation and value offsets around 1
const tintMul = (dh, ds, dl) => [clamp(1 + dl + dh * 0.5 - ds * 0.2, 0.3, 1.8), clamp(1 + dl + ds * 0.1, 0.3, 1.8), clamp(1 + dl - dh * 0.8 - ds * 0.4, 0.3, 1.8)];
const TWIG_TEX = [0.194, 0.162, 0.127];   // linear mean of the blade atlas twig cell (rgb 122,112,100)
const twigTintOf = (hsl) => { const k = new THREE.Color().setHSL(hsl[0] / 360, hsl[1] / 100, hsl[2] / 100, THREE.SRGBColorSpace); return [k.r / TWIG_TEX[0], k.g / TWIG_TEX[1], k.b / TWIG_TEX[2]].map((v) => clamp(v, 0.2, 2.9)); };
const padOK = (lf) => !lf.pad || CELL2SP[lf.cell] === 'pineNeedle' || CELL2SP[lf.cell] === 'podocarpus';

/**
 * r6: every leaf card of a garden tree with a blade species gets true leaves (lf.tl = 1). Call BEFORE appendLeaves
 * (which then records the card frame on lf and skips its card geometry). Returns counts.
 */
export function markTrueLeaves(trees) {
  let n = 0, all = 0;
  for (const T of trees) for (const lf of T.leaves) { all++; if (CELL2SP[lf.cell] && padOK(lf)) { lf.tl = 1; n++; } }
  return { selected: n, cards: all };
}

/**
 * Mark de-perfection on grown trees (call BEFORE appendBark / appendLeaves / selection):
 *  - asymmetric damage: 1-3 broken limbs (snapped, splintered end, the twigs beyond the break gone, the leaves left on
 *    the stub dead and brown), a few dead bare twigs inside the lower crown (grey, no leaves), dead leaf clusters;
 *  - bark wounds on old trunks / limbs (exposed wood with a rolled callus lip), pruning cuts are capped (mesh.js).
 */
export function deperfectTree(T, seed) {
  const r = rng(seed);
  const stems = T.stems.filter((s) => !s.isRoot && !s.noRender);
  const H = T.H;
  const crownY0 = T.env ? T.env.c.y - T.env.ryB : T.base.y + H * 0.4;
  const lvl = (s) => s.lvl;
  // broken limbs: medium side branches (not leaders), lower half of the crown
  const cand = stems.filter((s) => !s.added && (lvl(s) === 2 || (lvl(s) === 1 && H < 6)) && !s.isLeader && s.len > 0.6 && s.rad[0] >= Math.max(0.012, T.minBarkR) && s.rad[0] < 0.06 && s.pts[0].y < crownY0 + H * 0.35);
  // fix1 (V3a): cloud-pruned pad trees (罗汉松 / 黑松) are kept immaculate by the gardener: no snapped limbs (the podocarpus
  // showed a bare limb ending in a splintered spike) and no dead bare twigs
  const padTree = !!(T.pads && T.pads.length);
  const nBreak = padTree ? 0 : Math.min(cand.length, H > 8 ? 1 + (r() < 0.5 ? 1 : 0) : (r() < 0.6 ? 1 : 0));
  const broken = [];
  for (let k = 0; k < nBreak; k++) {
    const s = cand.splice(Math.floor(r() * cand.length), 1)[0]; if (!s) break;
    s.len0 = s.len;
    const cutLen = s.len * lerp(0.35, 0.7, r());
    let i = 1; while (i < s.cum.length - 1 && s.cum[i] < cutLen) i++;
    s.pts = s.pts.slice(0, i + 1); s.rad = s.rad.slice(0, i + 1); s.finish();
    s.broken = true; broken.push(s);
  }
  const brokenSet = new Set(broken);
  // children grown beyond the break (and their whole subtrees) are gone; stems are stored parents-first
  const gone = new Set();
  for (const s of T.stems) {
    const p = s.parent; if (!p) continue;
    if (gone.has(p) || (brokenSet.has(p) && s.pl0 - p.pl0 > p.len + 0.01)) { gone.add(s); s.noRender = true; }
  }
  const under = (s) => { for (let a = s; a; a = a.parent) if (brokenSet.has(a)) return a; return null; };
  const deadTint = () => { const v = 0.95 + r() * 0.15; return [1.25 * v, 0.78 * v, 0.42 * v]; };
  T.leaves = T.leaves.filter((lf) => {
    const st = lf.stem; if (!st) return true;
    if (gone.has(st)) return false;
    if (brokenSet.has(st) && lf.t * st.len0 > st.len) return false;
    if (!under(st)) return true;
    if (lf.added) return false;                        // fix2: shoots grown on a bare tail (no random draw: picks unchanged)
    if (r() < 0.95) return false;                      // the leaves of a broken limb have fallen (a few dry ones hang on)
    lf.dead = true; lf.deadTint = deadTint(); lf.droop = (lf.droop || 0.08) + 0.25;
    return true;
  });
  // dead bare twigs inside the lower crown (shaded out): grey, leafless
  const twigs = stems.filter((s) => !s.added && lvl(s) >= 3 && s.len > 0.25 && s.rad[0] >= T.minBarkR && !s.noRender && s.pts[0].y < crownY0 + H * 0.25 && !under(s));
  const nDead = padTree ? 0 : Math.min(twigs.length, Math.round(H * 0.9));
  const deadSet = new Set();
  for (let k = 0; k < nDead; k++) { const s = twigs[Math.floor(r() * twigs.length)]; if (s) { s.dead = true; deadSet.add(s); } }
  T.leaves = T.leaves.filter((lf) => { let a = lf.stem; while (a) { if (deadSet.has(a)) return false; a = a.parent; } return true; });
  // a few dead / dried leaf clusters scattered in the crown
  for (const lf of T.leaves) if (!lf.added && !lf.dead && r() < 0.004) { lf.dead = true; lf.deadTint = deadTint(); }
  // bark wounds on the trunk and big limbs (old trees): 0-3
  T.scars = [];
  const trunks = T.stems.filter((s) => (s.lvl === 0 || (s.lvl === 1 && s.rad[0] > 0.08)) && !s.noRender && !s.isRoot && s.len > 1.2);
  const nScar = H > 8 ? 2 + Math.floor(r() * 2) : H > 4.5 ? Math.floor(r() * 2.2) : (r() < 0.4 ? 1 : 0);
  for (let k = 0; k < nScar && trunks.length; k++) {
    const s = trunks[Math.floor(r() * trunks.length)];
    const rad = s.rad[0];
    const sAt = lerp(0.5, Math.min(s.len - 0.4, 2.8), r()), t = sAt / s.len;
    const c = s.at(t), ax3 = s.tan(t), rr = s.radAt(t) * (s.trunk ? 1 + (s.trunk.flare || 0) * Math.exp(-Math.max(0, sAt - 0.3) / 0.35) : 1);
    const a = r() * Math.PI * 2;   // outward direction around the stem (world)
    const out = new THREE.Vector3(Math.cos(a), 0, Math.sin(a)); out.addScaledVector(ax3, -out.dot(ax3)).normalize();
    T.scars.push({ stem: s, c: c.clone().addScaledVector(out, rr * 0.92), ax: ax3.clone(), out, h: lerp(0.14, 0.4, r()) * (s.lvl ? 0.75 : 1), w: Math.max(0.035, rr * lerp(0.3, 0.6, r())), s: sAt });
  }
  const spears = SPEAR_ON ? showSpearTwigs(T) : 0;   // r7 (R2): after every random pick above (no draws)
  return { broken: broken.length, deadTwigs: deadSet.size, scars: T.scars.length, spears };
}

/**
 * r7 (R2, verifier V3 hack_up): a drawn limb whose only children are the HIDDEN leaf twigs (noRender, below minBarkR) shows
 * no side shoot at all: hackberry@5.8,17.2 stems 987 / 994 (lvl 2, 1.6 m, r 3.5 cm -> 4 mm) rose through the crown as a
 * smooth needle-tipped spear while their leaves floated around it (fix2 clotheBareTails counted the hidden twigs as cover).
 * For every drawn, live, not leader-continued stem whose tip radius is < 9.5 mm and whose VISIBLE bare length (beyond its
 * last drawn child / own leaf) is > 1 m, its hidden children that carry leaves (noRender leaf twigs, or side shoots
 * thinner than minBarkR, e.g. the crape myrtle's outer limbs) are drawn as thin bark (showTwig; mesh.js accepts them
 * below minBarkR), so the limb ramifies into the twigs that hold its leaves. Pad trees and willows are left
 * alone (as clotheBareTails). No random draws, no leaf changes. ?treeSpear=0 = round-6 behaviour. Returns twigs shown.
 */
const SPEAR_ON = !(typeof location !== 'undefined' && new URLSearchParams(location.search).get('treeSpear') === '0');
export function showSpearTwigs(T) {
  if ((T.pads && T.pads.length) || (T.ribbons && T.ribbons.length)) return 0;
  const drawn = (st) => !st.isRoot && !st.noRender && st.rad[0] >= T.minBarkR && st.pts.length >= 2;
  const vis = new Map(), nLf = new Map(), kids = new Map();
  for (const lf of T.leaves) {
    const st = lf.stem; if (!st) continue;
    nLf.set(st, (nLf.get(st) || 0) + 1);
    if (lf.t != null && drawn(st)) vis.set(st, Math.max(vis.get(st) ?? 0, lf.t));
  }
  for (const c of T.stems) {
    const p = c.parent; if (!p) continue;
    if (drawn(c)) vis.set(p, Math.max(vis.get(p) ?? 0, c.tParent ?? 0));
    if (!kids.has(p)) kids.set(p, []);
    kids.get(p).push(c);
  }
  const subLf = new Map(nLf);   // leaves carried by a stem's whole subtree (stems are stored parents-first)
  for (let i = T.stems.length - 1; i >= 0; i--) { const c = T.stems[i], p = c.parent; if (p && subLf.get(c)) subLf.set(p, (subLf.get(p) || 0) + subLf.get(c)); }
  let n = 0;
  T.spearStems = [];
  for (const s of T.stems) {
    if (!drawn(s) || s.broken || s.dead || s.hasLeader) continue;
    const tv = vis.get(s) ?? 0;
    if ((1 - tv) * s.len <= 1.0 || s.rad[s.rad.length - 1] >= 0.0095) continue;
    let k = 0;
    for (const c of kids.get(s) || []) {
      // hidden = a noRender leaf twig, or a side shoot thinner than minBarkR (crape myrtle limbs) that carries leaves
      if (c.isRoot || c.dead || c.broken || (c.tParent ?? 0) < tv || c.pts.length < 2 || drawn(c) || !(subLf.get(c) > 0)) continue;
      c.noRender = false; c.showTwig = true; k++;
    }
    if (k) { n += k; T.spearStems.push(s); s.spearTip = true; }   // mesh.js: softer end taper (it ends among its twigs)
  }
  return n;
}

/**
 * Build the packed true-leaf instances of all marked cards (lf.tl with lf.cardC from appendLeaves) + willow whips +
 * litter + tip drops, in 8 m chunks. Returns { chunks: [{ key, pack, drops, c, r, n }], tables, stats }.
 */
export async function buildTrueLeaves(ctx, trees, blades, grid, o = {}) {
  const { layout } = ctx;
  const st = { blades: 0, twigs: 0, petioles: 0, litter: 0, drops: 0, cards: 0, whips: 0, whipLeaves: 0, per: {} };
  // ------------------------------------------------------------ uniform tables
  const cellTab = new Array(80).fill(null);
  for (const arr of Object.values(blades.cells)) for (const c of arr) if (c) cellTab[c.idx] = [(c.x0 + c.ox) / blades.W, (c.y0 + c.oy) / blades.H, c.Lpx / blades.W, c.Lpx / blades.H];
  const tw = blades.twig;
  const twigUV = [(tw.x0 + BLADE.CELL / 2) / blades.W, (tw.y0 + BLADE.CELL - 8) / blades.H, BLADE.CELL * 0.4 / blades.W, (BLADE.CELL - 16) / blades.H];
  const params = [], prmIdx = new Map();
  const prmOf = (arr) => { const k = arr.map((v) => v.toFixed(3)).join(','); let i = prmIdx.get(k); if (i === undefined) { i = params.length; params.push(arr.slice()); prmIdx.set(k, i); } return i; };
  const LITTER = prmOf([0.15, 0.1, 0.78, 0.9]);
  const treeTab = [], crownTab = [];
  trees.forEach((T, i) => {
    T._tli = Math.min(TL_TREES - 1, i);   // fix1: 256 entries (garden + background groves)
    treeTab.push([T.base.x, T.base.y, T.base.z, 0]);
    const c = T.env ? T.env.c : new THREE.Vector3(T.base.x, T.base.y + T.H * 0.6, T.base.z);
    const R = T.env ? Math.max(T.env.rx, T.env.rz, (T.env.ryT + T.env.ryB) * 0.5) : T.H * 0.35;
    crownTab.push([c.x, c.y, c.z, R]);
  });
  // ------------------------------------------------------------ chunks
  const chunks = new Map();
  const chunkAt = (x, z) => {
    const k = Math.floor(x / CHUNK) + ',' + Math.floor(z / CHUNK);
    let c = chunks.get(k);
    if (!c) chunks.set(k, (c = { key: k, pack: new SegPack(), drops: new Pack(512) }));
    return c;
  };
  let pk = null, dk = null;
  const use = (x, z) => { const c = chunkAt(x, z); pk = c.pack; dk = c.drops; };

  const I = newI();
  const maxPerCard = o.maxPerCard ?? 56;
  // fix2: leaves grown by clotheBareTails (lf.added) draw from their own stream: every pre-existing leaf keeps its shape
  const rMain = rng(o.seed ?? 4242), rAdd = rng((((o.seed ?? 4242) * 31) + 977) >>> 0);
  let r = rMain;
  const P_ = new THREE.Vector3(), D_ = new THREE.Vector3(), Q = new THREE.Vector3(), Tq = new THREE.Vector3(), S_ = new THREE.Vector3();
  const pn = new THREE.Vector3(), side = new THREE.Vector3(), pd = new THREE.Vector3(), ax = new THREE.Vector3(), nr = new THREE.Vector3(), tg = new THREE.Vector3();
  let tY = performance.now();
  st.maxSlice = 0; st.maxSliceAt = '';
  const breathe = async (where = '') => { const now = performance.now(); if (o.yieldFn && now - tY > 45) { if (now - tY > st.maxSlice) { st.maxSlice = Math.round(now - tY); st.maxSliceAt = where; } await o.yieldFn(); tY = performance.now(); } };

  // tube segment from a to b (world), full widths in metres; bud = 1: the segment ends in a rounded terminal bud
  const pushTwig = (a, b, w0, w1, col, bud, wind, br, tree) => {
    D_.subVectors(b, a); const L = D_.length(); if (L < 1e-4) return;
    _y.copy(D_).divideScalar(L);
    _x.crossVectors(_y, Math.abs(_y.y) < 0.95 ? UP : _z.set(1, 0, 0)).normalize(); _z.crossVectors(_x, _y);
    I.o.copy(a); I.L = L; setBasis(I, _x, _y, _z); I.br = br;
    I.a[0] = w0 / 0.012; I.a[1] = w1 / 0.012; I.a[2] = bud ? 1 : 0; I.a[3] = 0;
    I.s[0] = I.s[1] = I.s[2] = I.s[3] = 0;
    I.kind = 1; I.pet = 0; I.cell = 0; I.mir = 0; I.rank = (r() * 256) | 0; I.flag = 0;
    I.tint = col; I.tree = tree; I.wind = wind;
    pk.push(I); st.twigs++;
  };
  // a blade instance: origin, frame (x across, y axis, z normal), length, shape cell, bend params
  const pushBlade = (q, bx, by, bz, Lm, cell, wf, mirror, bend, pet, kind, tint, ao, wind, br, prm, tree) => {
    I.o.copy(q); I.L = Lm; setBasis(I, bx, by, bz); I.br = br;
    I.a[0] = bend[0] / 1.2; I.a[1] = (bend[1] + 0.1) / 0.6; I.a[2] = bend[2]; I.a[3] = (bend[3] + 1) * 0.5;
    for (let k = 0; k < 4; k++) I.s[k] = cell.hw[k] / cell.Lpx * wf;
    I.kind = kind; I.pet = pet; I.cell = cell.idx; I.mir = mirror < 0 ? 1 : 0; I.rank = (r() * 256) | 0;
    I.tint = tint; I.ao = ao; I.wind = wind; I.prm = prm; I.tree = tree; I.flag = FLAG;
    return pk.push(I);
  };
  let FLAG = 0;   // fix1: flag byte of the next blades (1 = pad needles / podocarpus leaves)
  const pushDrop = () => { I.kind = 3; I.flag = 0; I.pet = 0; I.rank = (r() * 256) | 0; I.tint = [1, 1, 1]; dk.push(I); st.drops++; };

  // r5 black pine: brush-like shoots stand up out of the cushion (the card's normal side), each a tapered 4-6 mm twig
  // ending in a pale candle bud, with fascicle fans (blade cells of ~26 needles) all round its last two thirds, splayed
  // forward 25-50 deg, plus a terminal brush. Older (inner, lower) fans are yellower, dead pads keep brown fans.
  // r6: no cushion card under the brushes any more (denser brushes instead: 7-13 shoots per pad card)
  const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), rd = new THREE.Vector3(), sv = new THREE.Vector3();
  const ptAt = (pts, t, out) => { const n = pts.length - 1, f = clamp(t, 0, 1) * n, i = Math.min(n - 1, Math.floor(f)); return out.lerpVectors(pts[i], pts[i + 1], f - i); };
  // fix2 (I8): brush-scale structure of the cloud pads. From 20-35 m (overview) the fix-1 pads still read as even
  // dark-green velvet domes: every card spread its 7-13 brushes uniformly over the pad shell. Now the brushes gather in
  // ROSETTES (shoot clusters ~0.38 m across: a jittered 3-D cell field, hashed from the brush base, so the shared random
  // stream is untouched). Each rosette is a small dome (centre ~5 cm proud, edge ~9 cm sunk) whose top brushes are
  // lighter with yellow-green candle tips; the brushes in a ~10 cm band between rosettes are LEFT OUT on the pad's top
  // and flanks (the dark pad interior / ground shows through, the outline is scalloped) and their neighbours take the
  // gap shadow. Value only (albedo / occlusion): no added sheen.
  const ROS = { e: 1, core: 1, h: 0.5, gap: 1, dome: 1, cx: 0, cy: 0, cz: 0 };
  const PULL = new THREE.Vector3();
  // pull a point toward its rosette centre, in the pad's tangent plane: opens the gap between rosettes without removing
  // foliage (the brush count / random stream stay as they were)
  const pullToRosette = (p, rs, nrm, S, k) => {
    const amt = S * k * (1 - smoothstep(0.0, 0.42, rs.gap));
    if (amt <= 1e-4) return;
    PULL.set(rs.cx - p.x, rs.cy - p.y, rs.cz - p.z); PULL.addScaledVector(nrm, -PULL.dot(nrm));
    const l = PULL.length(); if (l < 1e-4) return;
    p.addScaledVector(PULL, Math.min(amt, l * 0.8) / l);
  };
  const ROS_DEAD = { e: 1, core: 0.5, h: 0.5, gap: 1, dome: 0.6 };
  const hash3 = (x, y, z) => { let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(z | 0, 1103515245); h = Math.imul(h ^ (h >>> 13), 1274126177); h ^= h >>> 16; return (h >>> 0) / 4294967296; };
  const rosetteField = (p, S) => {
    const x = p.x / S, y = p.y / S * 1.35, z = p.z / S;   // flattened cells: rosettes wider than tall
    const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
    let f1 = 9, f2 = 9, h1 = 0.5, bx = 0, by = 0, bz = 0;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      const cx = ix + dx, cy = iy + dy, cz = iz + dz;
      const fx = cx + 0.12 + 0.76 * hash3(cx, cy, cz), fy = cy + 0.12 + 0.76 * hash3(cy + 17, cz, cx), fz = cz + 0.12 + 0.76 * hash3(cz + 31, cx, cy);
      const dd = Math.hypot(x - fx, y - fy, z - fz);
      if (dd < f1) { f2 = f1; f1 = dd; h1 = hash3(cx + 7, cy + 3, cz + 11); bx = fx; by = fy; bz = fz; } else if (dd < f2) f2 = dd;
    }
    ROS.cx = bx * S; ROS.cy = by * S / 1.35; ROS.cz = bz * S;   // the rosette centre (world)
    ROS.gap = f2 - f1; ROS.e = smoothstep(0.02, 0.34, f2 - f1); ROS.core = 1 - smoothstep(0.12, 0.62, f1); ROS.h = h1;
    ROS.dome = clamp(1 - (f1 / 0.78) * (f1 / 0.78), 0, 1) * smoothstep(0.0, 0.45, f2 - f1);
    return ROS;
  };
  const PN = new THREE.Vector3(), LP2 = new THREE.Vector3();
  const padNormal = (pd, p, out) => { out.subVectors(p, pd.c); const lx = out.dot(pd.ax), lz = out.dot(pd.az), ly = out.y; out.copy(pd.ax).multiplyScalar(lx / (pd.rx * pd.rx)).addScaledVector(pd.az, lz / (pd.rz * pd.rz)); out.y += ly / (pd.ry * pd.ry); return out.normalize(); };
  const ROS_ON = !(ctx.params && ctx.params.get && ctx.params.get('treePadRos') === '0');   // ?treePadRos=0: fix-1 pads (A/B)
  let ghost = false;   // a left-out brush still draws its random numbers (every other tree keeps its exact leaves)
  const pushTwigG = (a, b, w0, w1, col, bud, wind, br, tree) => { if (ghost) { r(); return; } pushTwig(a, b, w0, w1, col, bud, wind, br, tree); };
  const pineTufts = (lf, P, bc, twigTint, H, Wd, A, B, N, aoC, ccol, wBase, ampK, br, prm, tree) => {
    let nb = 0;
    const nSh = clamp(Math.round(H * Wd / 0.022), 7, 13);
    const inner = 1 - aoC;
    const pdc = lf.pad;   // pad ellipsoid normal at the card (rim = the pad's flanks)
    if (pdc) padNormal(pdc, lf.p, PN); else PN.copy(N);
    const rim = pdc ? 1 - smoothstep(0.2, 0.62, PN.y) : 0;
    for (let k = 0; k < nSh; k++) {
      const u = (r() - 0.5) * 0.9, v = (r() - 0.5) * 0.85;
      P_.copy(lf.p).addScaledVector(A, H * (0.5 + v * 0.8)).addScaledVector(B, u * Wd).addScaledVector(N, -0.03 - r() * 0.05);
      const rs = lf.dead || !ROS_ON ? ROS_DEAD : rosetteField(P_, 0.38);
      const rE = rs.e, rC = rs.core, rH = rs.h, dome = rs.dome;
      ghost = ROS_ON && !!pdc && rim > 0.4 && rs.gap < 0.1 * rim;   // the flanks: a scalloped outline
      if (ROS_ON) {
        if (pdc && !lf.dead) pullToRosette(P_, rs, PN, 0.38, 0.2);   // the gaps between rosettes (top + flanks)
        P_.addScaledVector(PN, lerp(-0.09, 0.05, dome) * (0.5 + 0.5 * (1 - inner)));   // rosette dome relief
      }
      D_.copy(N).multiplyScalar(0.5).addScaledVector(UP, 0.55).addScaledVector(A, 0.3 + (r() - 0.5) * 0.3).addScaledVector(B, (r() - 0.5) * 0.6).normalize();
      if (lf.dead) D_.addScaledVector(UP, -0.6).normalize();
      // fix1 (I8): per-brush value (position hash: the shared random stream stays untouched) so the brushes read as
      // separate tufts from above instead of an even dark velvet (fix2: halved; the rosette carries most of the value)
      const bV = (Math.abs(Math.sin(P_.x * 12.9898 + P_.y * 78.233 + P_.z * 37.719) * 43758.5453) % 1 - 0.5) * (ROS_ON ? 0.25 : 0.5) + (ROS_ON ? (rH - 0.5) * 0.28 : 0);
      const len = lerp(0.11, 0.22, r()) * (ROS_ON ? lerp(0.8, 1.1, dome) : 1);
      const pts = [P_.clone()]; const d = D_.clone();
      for (let i = 1; i <= 3; i++) { d.addScaledVector(UP, 0.1).addScaledVector(B, (r() - 0.5) * 0.15).normalize(); pts.push(pts[i - 1].clone().addScaledVector(d, len / 3)); }
      const gapAO = ROS_ON ? lerp(0.58, 1.12, dome) : 1;   // gap shadow between rosettes .. open rosette top
      I.ao = ROS_ON ? clamp(aoC * gapAO, 0.12, 1) : aoC;
      for (let sI = 0; sI < 3; sI++) {
        const wa = lerp(0.0062, 0.0042, sI / 3), wb = lerp(0.0062, 0.0042, (sI + 1) / 3);
        const col = twigTint.map((x, c) => x * [0.86, 0.8, 0.76][c] * (sI === 2 ? [1.3, 1.15, 1.0][c] : 1));
        pushTwigG(pts[sI], pts[sI + 1], wa, wb, col, sI === 2 ? 1 : 0, wBase * ampK, br, tree);
      }
      const fan = (q, tq, phi, al, scale, along) => {
        e1.crossVectors(tq, Math.abs(tq.y) < 0.9 ? UP : _z.set(1, 0, 0)).normalize(); e2.crossVectors(tq, e1);
        rd.copy(e1).multiplyScalar(Math.cos(phi)).addScaledVector(e2, Math.sin(phi));
        ax.copy(tq).multiplyScalar(Math.cos(al)).addScaledVector(rd, Math.sin(al)).addScaledVector(UP, -0.06).normalize();
        sv.crossVectors(tq, rd).normalize();
        nr.crossVectors(sv, ax).normalize();
        tg.crossVectors(ax, nr).normalize();
        const roll = r();
        const variant = lf.dead ? 3 : roll < 0.01 ? 3 : roll < 0.1 + 0.12 * inner + 0.1 * (1 - along) ? 2 : roll < 0.55 ? 0 : 1;
        const cell = bc[variant] || bc[0];
        const dv = (r() - 0.5) * 0.2 - inner * 0.1 + along * 0.06 + bV;
        // fix1 (I8): needles 25 % lighter (the pads were the darkest thing in the overview), candle-tip fans yellow-green
        // fix2: the rosette cores' upper fans and candle tips carry the light value (~1.6-2x the gap fans, by albedo and
        // occlusion); border fans are a little darker
        const tipK = ROS_ON ? smoothstep(0.5, 1.0, along) * dome : 0;
        const tint = tintMul((r() - 0.5) * 0.06, (r() - 0.5) * 0.12, dv).map((x, i) => x * (variant >= 2 ? 1 : ccol[i] * 1.25 * (ROS_ON ? lerp(1.0, 1.62, dome) : 1) * (along > 0.95 ? [1.12, 1.16, 0.94][i] : 1) * (1 + tipK * [0.42, 0.48, 0.06][i])));
        const Lm = lerp(P.L[0], P.L[1], r()) * scale * (ROS_ON ? lerp(0.92, 1.2, dome) : 1);   // fix2: fuller fans on the rosette tops
        const wLeaf = wBase + 0.1 * along;
        const leafAO = clamp(aoC * (ROS_ON ? 0.86 + 0.3 * along : 0.72 + 0.42 * along) * gapAO, ROS_ON ? 0.12 : 0.16, 1);   // fix1: brush tips lit, bases in the brush's shade
        const twist = lerp(0.05, 0.3, r()) * (r() < 0.5 ? -1 : 1);
        const wf = 0.9 + r() * 0.2, mir = r() < 0.5 ? -1 : 1, bnd = lerp(0.02, 0.07, r());
        if (ghost) r(); else { pushBlade(q, tg, ax, nr, Lm, cell, wf, mir, [0, bnd, 0, twist], 0, 0, tint, leafAO, wLeaf * ampK, br, prm, tree); st.blades++; nb++; }
        if (o.drops !== false && variant <= 2 && ax.y < 0.3 && r() < 0.04) { if (ghost) r(); else pushDrop(); }
      };
      const nPos = 3;
      for (let i = 0; i < nPos; i++) {
        const t = lerp(0.38, 0.9, (i + r() * 0.7) / nPos);
        ptAt(pts, t, Q); Tq.subVectors(pts[Math.min(3, Math.floor(t * 3) + 1)], pts[Math.min(2, Math.floor(t * 3))]).normalize();
        const ph = r() * 6.283;
        for (let j = 0; j < 3; j++) fan(Q, Tq, ph + j * 2.094 + (r() - 0.5) * 0.5, lerp(0.45, 0.85, r()), 1, t);
      }
      Tq.subVectors(pts[3], pts[2]).normalize();
      const ph = r() * 6.283;
      for (let j = 0; j < 3; j++) fan(pts[3], Tq, ph + j * 2.094, lerp(0.12, 0.3, r()), 0.82, 1);   // terminal brush round the bud
    }
    ghost = false;
    return nb;
  };

  // ------------------------------------------------------------ fix1: background groves (借景 beyond the walls)
  // were 2.4 m painted clump cards (flat colour patches with straight cut edges against the sky): now TRUE LEAVES on
  // the same paged path. Each crown clump (T.bgClumps, trees/background.js) gets leaf clusters on its shell (buried
  // points skipped) plus a sparse darker inner layer that gives the crown depth; a cluster is 2-4 crossed SPRIGS (blade
  // cell 'bgSprig': 7-8 painted leaf silhouettes on a shoot, atlas_paint.js paintSprigCell, 28-45 cm) - seen from
  // 25-110 m a sprig is 8-20 px, so this is the leaf-level detail at a sixth of the single-leaf instance count. Drawn as
  // band-2 quads (band 1 bends them the same way as leaves). No twigs, no drops, no litter.
  const OUT = new THREE.Vector3(), CA = new THREE.Vector3(), TT = new THREE.Vector3(), TB2 = new THREE.Vector3();
  const bgCrown = async (T, tree, prm, ampK) => {
    const bc = blades.cells.bgSprig, vIdx = { camphor: 0, hackberry: 1, zelkova: 2 }[T.bgKey] ?? 1;
    const cell = bc && (bc[vIdx] || bc[0]);
    if (!cell) return 0;
    const K = (T.bgLeafK || 1.3) / 1.4, Ls0 = 0.3 * K, Ls1 = 0.42 * K;
    const sprA = 0.3 * ((Ls0 + Ls1) * 0.5) ** 2;   // leaf area of one sprig (~35 % of its quad)
    const dens = T.bgDens ?? 1.0;                    // leaf area per m2 of clump shell
    const cls = T.bgClumps, H = T.H, y0 = T.base.y;
    let n = 0;
    for (const cl of cls) {
      const cr = cl.cr, sy = cl.sy ?? 0.8, c = cl.c;
      const area = 4 * Math.PI * cr * cr * (0.55 + 0.45 * sy);
      const nCl = Math.round(area * dens / sprA / 3);
      // branch-end masses: clusters gather round sub-clump centres on the shell (bulging out, lit on top, shaded under,
      // each with its own value), so the crown reads as lumpy foliage masses with gaps, not an even speckle
      const nSub = Math.max(4, Math.round(area / 5)), subs = [];
      for (let k = 0; k < nSub; k++) {
        const sy0 = lerp(-0.7, 1, Math.pow(r(), 0.75)), sp0 = r() * Math.PI * 2, sh0 = Math.sqrt(Math.max(0, 1 - sy0 * sy0));
        subs.push({ x: Math.cos(sp0) * sh0, y: sy0, z: Math.sin(sp0) * sh0, dl: (r() - 0.5) * 0.2, dh: (r() - 0.5) * 0.06 });
      }
      for (let i = 0; i < nCl; i++) {
        const inner = r() < 0.18;
        const sb = subs[Math.floor(r() * nSub)], so = Math.sqrt(r()) * 0.42, sa = r() * Math.PI * 2;
        TT.set(sb.x, sb.y, sb.z); TB2.crossVectors(TT, Math.abs(TT.y) < 0.95 ? UP : _z.set(1, 0, 0)).normalize(); CA.crossVectors(TT, TB2);
        TT.addScaledVector(TB2, Math.cos(sa) * so).addScaledVector(CA, Math.sin(sa) * so).normalize();
        let y = TT.y;
        const ph = Math.atan2(TT.z, TT.x), hr = Math.sqrt(Math.max(0, 1 - y * y));
        const subK = smoothstep(-0.22, 0.22, y - sb.y);   // upper / lower half of the mass
        const dep = inner ? lerp(0.4, 0.72, r()) : lerp(0.8, 0.96, r()) + 0.14 * (1 - so / 0.42);
        Q.set(c.x + Math.cos(ph) * hr * cr * dep, c.y + y * cr * sy * dep, c.z + Math.sin(ph) * hr * cr * dep);
        if (Q.y < y0 + 0.6) continue;
        // seen only from the garden: the far side of the crown (and the part under the wall / eave line) gets few sprigs
        if (T.bgFace) {
          const fd = (Math.cos(ph) * T.bgFace[0] + Math.sin(ph) * T.bgFace[1]) * hr;
          if (fd < -0.25 && r() > 0.22) continue;
          if (Q.y < T.bgWallY && r() > 0.45) continue;
        }
        let buried = false;
        if (!inner) for (const q2 of cls) {
          if (q2 === cl) continue;
          const e = Math.hypot((Q.x - q2.c.x) / q2.cr, (Q.y - q2.c.y) / (q2.cr * (q2.sy ?? 0.8)), (Q.z - q2.c.z) / q2.cr);
          if (e < 0.8) { buried = true; break; }
        }
        if (buried && r() < 0.85) continue;
        OUT.set(Math.cos(ph) * hr / cr, y / (cr * sy), Math.sin(ph) * hr / cr).normalize();
        // clump shading baked per cluster: bottom and inner clusters darker, the crown's top / sunny shoulder lighter
        const hK = clamp((Q.y - y0) / Math.max(H, 1), 0, 1);
        const ao0 = clamp((0.4 + 0.6 * smoothstep(-0.75, 0.85, OUT.y)) * (inner ? 0.6 : lerp(0.8, 1.0, (dep - 0.8) / 0.24)) * lerp(0.82, 1.04, hK) * lerp(0.72, 1.08, inner ? 0.3 : subK), 0.16, 1);
        CA.copy(OUT).addScaledVector(UP, 0.4); CA.normalize();
        const dh0 = (r() - 0.5) * 0.05 + sb.dh, dl0 = (r() - 0.5) * 0.1 + sb.dl + 0.06 * subK;
        const ct = cl.tint || [1, 1, 1];
        const nS = 2 + Math.floor(r() * 3);   // 2-4 crossed sprigs from one point (a small leafy branch end)
        for (let k = 0; k < nS; k++) {
          ax.copy(CA); ax.x += (r() - 0.5) * 1.3; ax.y += (r() - 0.5) * 0.9 - 0.1; ax.z += (r() - 0.5) * 1.3; ax.normalize();
          const Lm = lerp(Ls0, Ls1, r());
          S_.copy(Q).addScaledVector(ax, -Lm * 0.3);
          tg.copy(OUT).multiplyScalar(0.5).addScaledVector(UP, 0.45); tg.x += (r() - 0.5) * 1.0; tg.y += (r() - 0.5) * 0.6; tg.z += (r() - 0.5) * 1.0;
          nr.copy(tg).addScaledVector(ax, -tg.dot(ax)); if (nr.lengthSq() < 1e-6) nr.copy(OUT).addScaledVector(ax, -OUT.dot(ax)); nr.normalize();
          _x.crossVectors(ax, nr).normalize();
          const tint = tintMul(dh0 + (r() - 0.5) * 0.05, (r() - 0.5) * 0.1, dl0 + (r() - 0.5) * 0.12 - (inner ? 0.08 : 0)).map((v, ci) => v * ct[ci]);
          const leafAO = clamp(ao0 * lerp(0.9, 1.05, r()), 0.16, 1);
          pushBlade(S_, _x, ax, nr, Lm, cell, 1, r() < 0.5 ? -1 : 1, [lerp(0.05, 0.2, r()), lerp(0.02, 0.1, r()), 0.04 * r(), (r() - 0.5) * 0.3], 0, 0, tint, leafAO, (0.45 + 0.35 * hK + 0.15 * r()) * ampK, NO_BR, prm, tree);
          n++;
        }
        if ((i & 63) === 63) await breathe('bg');
      }
    }
    st.blades += n; st.bgSprigs = (st.bgSprigs || 0) + n;
    return n;
  };

  // ------------------------------------------------------------ sprays (one per marked card)
  for (const T of trees) {
    if (T.bgClumps) {   // fix1: background grove tree (true leaves on its clump shells)
      FLAG = 2;   // tlB.w bit 1: background grove (photo mode: out-of-walls haze)
      const pc = T.bgPrm || [0.4, 0.1, 0.62, 0.8];
      use(T.base.x, T.base.z);
      st.per.background = (st.per.background || 0) + await bgCrown(T, T._tli, prmOf(pc), (T.bgAmp ?? 0.12) / TL_AMP);
      continue;
    }
    const cfg = SPECIES_CFG[T.sp];
    if (!cfg) continue;
    const tree = T._tli;
    const ampK = (cfg.wind?.amp ?? 0.1) / TL_AMP;
    const L0 = cfg.leaf || {};
    const prm = prmOf([L0.transl ?? 0.55, L0.under ?? 0.16, L0.roughness ?? 0.55, L0.sheen ?? 1]);
    let perTree = 0;
    for (const lf of T.leaves) {
      r = lf.added ? rAdd : rMain;
      if (!lf.tl || !lf.cardC) continue;
      const key = CELL2SP[lf.cell]; const P = LEAF_SP[key]; const bc = blades.cells[key];
      if (!P || !bc) continue;
      FLAG = key === 'pineNeedle' || key === 'podocarpus' ? 1 : 0;   // fix1 (I8): pad foliage gets the sky-bent shading normal
      st.cards++;
      use(lf.cardC[0], lf.cardC[2]);
      I.prm = prm;
      const H = lf.h, Wd = lf.w, A = lf.ax, B = lf.bF, N = lf.nF, cN = lf.cN;
      const br = branchOf(lf.stem);
      const wBase = (lf.wind ?? (lf.stem ? T.windAt(lf.stem, lf.t * lf.stem.len) : 0.5)) + 0.04;
      const aoC = lf.aoC ?? 0.8;
      const ccol = lf.tint || [1, 1, 1];
      // fix2 (I8, 罗汉松 pads): the same rosette field per CARD (a card = one shoot cluster): border clusters sink ~6 cm
      // into the pad and take the gap shadow, cores stand proud and a little lighter, and on the pad flanks the border
      // clusters are left out (scalloped edge). Applied to positions / occlusion / value only, after every random draw
      // (control flow and the shared stream unchanged).
      let lp = lf.p, gapK = 1, valK = 1;
      ghost = false;
      if (ROS_ON && lf.pad && key === 'podocarpus' && !lf.dead) {
        padNormal(lf.pad, lf.p, PN);
        const rs = rosetteField(lf.p, 0.34), rimP = 1 - smoothstep(0.2, 0.62, PN.y);
        ghost = rimP > 0.4 && rs.gap < 0.1 * rimP;
        lp = LP2.copy(lf.p); pullToRosette(lp, rs, PN, 0.34, 0.2); lp.addScaledVector(PN, lerp(-0.07, 0.04, rs.dome));
        gapK = lerp(0.48, 1.1, rs.dome); valK = lerp(0.88, 1.12, rs.dome) * (1 + (rs.h - 0.5) * 0.25);
      }
      const twigCol = P.twigCol, twigTint = twigTintOf(twigCol);
      if (P.shape === 'needles') {   // r5 黑松: real needle tufts instead of a flat painted cushion card
        perTree += pineTufts(lf, P, bc, twigTint, H, Wd, A, B, N, aoC, ccol, wBase, ampK, br, prm, tree);
        await breathe('pine');
        continue;
      }
      // spray structure (cf. atlas_paint cluster(), fewer twigs: depth comes from real 3-D placement).
      // r5: twigs are emitted AFTER the leaves are thinned, each cut back to its last leaf (no bare rods), tapered to
      // 1.1-3 mm (thicker only on the stout rosette species) and ending in a rounded bud; P.tl.dens = spray density
      const dens = P.tl?.dens ?? 1;
      const nTw = clamp(Math.round(P.twigs * (P.custom ? 0.6 : 0.26) * dens), 2, dens > 1 ? 5 : 4);
      const shoots = [];
      const tw0 = P.custom ? clamp(P.twigW * 1.1, 0.002, 0.012) : clamp(P.twigW * 0.85, 0.0016, 0.003);   // base width (m)
      for (let k = 0; k < nTw; k++) {
        const u = nTw === 1 ? 0 : k / (nTw - 1) - 0.5;
        P_.copy(lp).addScaledVector(B, u * Wd * 0.3).addScaledVector(N, (r() - 0.5) * 0.1 * H).addScaledVector(A, Math.abs(u) * H * 0.08);
        D_.copy(A).addScaledVector(B, u * 2 * P.spread * 0.85 + (r() - 0.5) * 0.25).addScaledVector(N, (r() - 0.5) * 0.55).normalize();
        const len = H * lerp((P.tlLen || P.len)[0], (P.tlLen || P.len)[1], r()) * (1 - 0.25 * Math.abs(u) * 2) * 0.86;   // r6 h8: tlLen = shorter true-leaf shoots (podocarpus pads)
        const pts = [P_.clone()]; const d = D_.clone();
        const nSeg = 3, curve = (r() - 0.5) * (P.curve ?? 0.5);
        for (let i = 1; i <= nSeg; i++) {
          d.addScaledVector(B, curve / nSeg).addScaledVector(UP, -(lf.droop || 0.08) * 0.9 / nSeg).addScaledVector(N, (r() - 0.5) * 0.12).normalize();
          pts.push(pts[i - 1].clone().addScaledVector(d, len / nSeg));
        }
        const mi = shoots.length;
        shoots.push({ pts, len, scale: 1, t0: P.t0 ?? 0.14, main: true, w0: tw0, w1: Math.max(0.0011, tw0 * 0.45), parent: -1, at: 0 });
        const ns = Math.max(0, Math.round(lerp(P.side[0], P.side[1], r()) * 0.4 * dens));
        for (let s2 = 0; s2 < ns; s2++) {
          const tt = lerp(0.2, 0.7, (s2 + r()) / Math.max(1, ns));
          const fi = tt * nSeg, i0 = Math.min(nSeg - 1, Math.floor(fi));
          Q.lerpVectors(pts[i0], pts[i0 + 1], fi - i0); Tq.subVectors(pts[i0 + 1], pts[i0]).normalize();
          const sg = (s2 % 2 ? 1 : -1) * (u < 0 ? -1 : 1);
          const sa = lerp(P.sideAng?.[0] ?? 0.45, P.sideAng?.[1] ?? 0.95, r());
          pn.copy(N).addScaledVector(Tq, -N.dot(Tq)).normalize(); side.crossVectors(pn, Tq).normalize();
          const dd = Tq.clone().multiplyScalar(Math.cos(sa)).addScaledVector(side, Math.sin(sa) * sg).addScaledVector(pn, (r() - 0.5) * 0.4).normalize();
          const sl = len * (1 - tt) * lerp(0.5, 0.85, r());
          const sp2 = [Q.clone()];
          for (let i = 1; i <= 2; i++) { dd.addScaledVector(UP, -(lf.droop || 0.08) * 0.5 / 2).normalize(); sp2.push(sp2[i - 1].clone().addScaledVector(dd, sl / 2)); }
          const wAt = lerp(tw0, Math.max(0.0011, tw0 * 0.45), tt);
          shoots.push({ pts: sp2, len: sl, scale: P.sideScale ?? 0.9, t0: 0.08, w0: Math.max(0.0011, wAt * 0.8), w1: 0.0011, parent: mi, at: tt });
        }
      }
      // leaves along the shoots
      const leaves = [];
      const atShoot = (sh, t, outP, outT) => {
        const n = sh.pts.length - 1, f = clamp(t, 0, 1) * n, i = Math.min(n - 1, Math.floor(f));
        outP.lerpVectors(sh.pts[i], sh.pts[i + 1], f - i); outT.subVectors(sh.pts[i + 1], sh.pts[i]).normalize();
      };
      let curSi = 0;
      const addLeaf = (q, tq, sg, t, scale, terminal, spread) => {
        pn.copy(N).addScaledVector(tq, -N.dot(tq)).normalize(); side.crossVectors(pn, tq).normalize();
        const ang = terminal ? (r() - 0.5) * 0.3 : sg * lerp(P.ang[0], P.ang[1], r()) * (spread ?? 1);
        // 3-D phyllotaxy: leaves leave the spray plane a little; r6 podocarpus: leaves spiral all round the shoot
        const roll = P.spiral ? (r() - 0.5) * 2 * Math.PI : (r() - 0.5) * 0.9;
        S_.copy(side).multiplyScalar(Math.cos(roll)).addScaledVector(pn, Math.sin(roll) * Math.sign(sg || 1));
        pd.copy(tq).multiplyScalar(Math.cos(ang)).addScaledVector(S_, Math.sin(ang)).normalize();
        const pet = Math.max(0.0015, (P.pet || 0.002) * lerp(0.7, 1.3, r()));
        const qe = q.clone().addScaledVector(pd, pet);
        const taper = t > 0.82 ? lerp(1, P.tipScale ?? 0.6, (t - 0.82) / 0.18) : t < 0.25 ? lerp(P.baseScale ?? 0.8, 1, t / 0.25) : 1;
        const Lm = lerp(P.L[0], P.L[1], r()) * 1.06 * (P.tl?.scale ?? 1) * scale * taper * (terminal ? 0.65 : 1);
        leaves.push({ q: q.clone(), qe, pd: pd.clone(), Lm, t, pet, terminal, si: curSi });
      };
      for (let si = 0; si < shoots.length; si++) {
        const sh = shoots[si]; curSi = si;
        if (key === 'ginkgo') { // spurs bearing 3-5 fans on long petioles
          const n = Math.max(1, Math.floor(sh.len / (P.spacing * 1.25)));
          for (let i = 0; i < n; i++) {
            const t = 0.15 + 0.85 * (i + 0.5) / n; atShoot(sh, t, Q, Tq);
            const kf = 3 + Math.floor(r() * 3);
            for (let j = 0; j < kf; j++) addLeaf(Q, Tq, (j / (kf - 1) - 0.5) * 2, t, sh.scale, false, 1.1);
          }
          continue;
        }
        const rosette = !!P.rosette;
        const spacing = P.spacing * (rosette ? 1.0 : 1.35);
        const t0 = rosette ? Math.max(sh.t0, 0.35) : sh.t0;
        const nN = Math.max(1, Math.floor(sh.len * (1 - t0) / spacing));
        let sgA = r() < 0.5 ? 1 : -1;
        for (let i = 0; i < nN; i++) {
          if (rosette && r() > 0.5) continue;
          const t = t0 + (1 - t0) * ((i + 0.5 + (r() - 0.5) * 0.3) / nN);
          atShoot(sh, t, Q, Tq);
          const pair = P.phyllo === 'opposite' ? [-1, 1] : [sgA]; sgA = -sgA;
          for (const sg of pair) if (r() < (P.fill ?? 0.96)) addLeaf(Q, Tq, sg, t, sh.scale, false);
        }
        atShoot(sh, 1, Q, Tq);
        if (rosette) { const k = Math.round(lerp(P.rosette[0], P.rosette[1], r())); for (let j = 0; j < k; j++) addLeaf(Q, Tq, (j / Math.max(1, k - 1) - 0.5) * 2, 1, sh.scale * (Math.abs(j / Math.max(1, k - 1) - 0.5) > 0.4 ? 0.8 : 1), false, (P.rosetteSpan ?? 2.7) / 2.2); }
        else if (P.terminal !== false) addLeaf(Q, Tq, 0, 1, sh.scale, true);
      }
      // thin to the per-card budget: about the painted card's leaf area (coverage x card area / mean leaf area)
      let keep = leaves;
      const Lmean = (P.L[0] + P.L[1]) * 0.5, leafArea = Lmean * Lmean * (P.shape === 'palmate' || P.shape === 'fan' ? 0.55 : P.ar * 0.68);
      const cov = o.coverage?.[lf.cell] ?? 0.45;
      const budget = Math.round(clamp(cov * H * Wd * 1.15 / Math.max(leafArea, 1e-4), 10, maxPerCard * (P.tl?.capK ?? 1)));
      if (keep.length > budget) { for (let i = keep.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [keep[i], keep[j]] = [keep[j], keep[i]]; } keep = keep.slice(0, budget); }
      { // twigs: each shoot ends at its last kept leaf (+ a 3-6 mm bud); leafless side shoots are not drawn; older wood darker
        const tEnd = shoots.map(() => -1);
        for (const L of keep) tEnd[L.si] = Math.max(tEnd[L.si], L.t);
        for (let i = 0; i < shoots.length; i++) { const sh = shoots[i]; if (sh.parent >= 0 && tEnd[i] >= 0) tEnd[sh.parent] = Math.max(tEnd[sh.parent], sh.at); }
        const tBase = twigTint.map((v) => v * 0.82), tTip = twigTint.map((v, c) => v * [1.04, 1.06, 0.96][c]);
        I.ao = clamp(aoC * gapK, 0.12, 1);
        for (let i = 0; i < shoots.length; i++) {
          const sh = shoots[i]; if (tEnd[i] < 0) continue;
          const te = clamp(tEnd[i] + (0.004 + 0.003 * r()) / Math.max(sh.len, 0.01), 0.02, 1);
          const n = sh.pts.length - 1, nUse = Math.max(1, Math.ceil(te * n - 1e-6));
          for (let s = 0; s < nUse; s++) {
            const ta = s / n, tb = Math.min(te, (s + 1) / n), last = s === nUse - 1;
            ptAt(sh.pts, ta, Q); ptAt(sh.pts, tb, Tq);
            const wa = lerp(sh.w0, sh.w1, ta), wb = lerp(sh.w0, sh.w1, tb);
            const col = tBase.map((v, c) => lerp(v, tTip[c], (ta + tb) * 0.5));
            I.prm = prm;
            pushTwigG(Q, Tq, wa, wb, col, last ? 1 : 0, wBase * ampK, br, tree);
          }
        }
      }
      for (const L of keep) {
        // blade orientation: axis = petiole direction drooping a little; blade faces the light / out of the crown
        ax.copy(L.pd).addScaledVector(UP, P.tl?.lift != null && !lf.dead ? P.tl.lift + (r() - 0.5) * 0.2 : -0.18 - (lf.dead ? 0.6 : 0) - r() * 0.15).normalize();   // r6 h8: stiff species (tl.lift) hold their leaves up
        tg.copy(cN).multiplyScalar(0.35).addScaledVector(UP, 0.55).addScaledVector(N, 0.25);
        tg.x += (r() - 0.5) * 0.5; tg.y += (r() - 0.5) * 0.3; tg.z += (r() - 0.5) * 0.5;
        if (lf.dead) tg.set(r() - 0.5, r() - 0.3, r() - 0.5);
        nr.copy(tg).addScaledVector(ax, -tg.dot(ax));
        if (nr.lengthSq() < 1e-6) nr.copy(N).addScaledVector(ax, -N.dot(ax));
        nr.normalize();
        _x.crossVectors(ax, nr).normalize();
        // age / health: dead clusters, aged inner leaves, young tips
        const inner = 1 - aoC;
        const roll = r();
        const variant = lf.dead ? (roll < 0.8 ? 3 : 2) : roll < 0.01 + 0.015 * inner ? 3 : roll < 0.1 + 0.08 * inner ? 2 : roll < 0.58 ? 0 : 1;
        const young = smoothstep(0.75, 1.0, L.t) * (variant <= 1 ? 1 : 0);
        const ycells = P.youngCell && blades.cells[P.youngCell];   // r5: red new growth at the shoot tips (summer maples)
        const cell = (ycells && young > 0.8 && r() < 0.4 ? ycells[variant] : bc[variant]) || bc[0];
        const dv = (r() - 0.5) * 0.18 - inner * 0.12 + young * 0.1;
        const dh = (r() - 0.5) * 0.08 + young * 0.12;
        const tint = tintMul(dh, (r() - 0.5) * 0.15, dv).map((v, i) => v * (variant >= 2 ? 1 : ccol[i] * valK) * (young ? (P.youngTint || [1.03, 1.06, 0.88])[i] : 1));
        const TLP = P.tl || {};
        const fold = (TLP.fold ?? P.leaf?.fold ?? 0.22) * lerp(0.6, 1.4, r()) + (variant === 3 ? 0.35 : 0);
        const curl = lerp(0.04, 0.16, r()) * (L.Lm > 0.12 ? 1.4 : 1) * (TLP.curl ?? 1) + (variant === 3 ? 0.12 : 0);
        const cup = Math.min(0.95, (TLP.cup ?? (P.shape === 'palmate' || P.shape === 'fan' ? 0.12 : 0.05)) * lerp(0.3, 1, r()));
        const twist = clamp((TLP.twist ?? 0.12) * lerp(0.4, 1.2, r()), 0, 1) * (r() < 0.5 ? -1 : 1);
        const along = clamp(L.q.distanceTo(lp) / H, 0, 1);
        const wLeaf = wBase + 0.12 * along;
        // r6 h8 (a5-art#3): every spray is a small clump: its upper leaves catch the sky, the ones under it sit in its own
        // shade (gives the mid-distance crowns lit tops / dark undersides per spray instead of an even leafy texture)
        const upK = lerp(0.7, 1.08, smoothstep(-0.32, 0.28, (L.q.y - lp.y) / Math.max(H, 0.05)));
        const leafAO = clamp(aoC * (0.85 + 0.3 * along) * upK * gapK, gapK < 1 ? 0.12 : 0.14, 1);
        const petL = clamp(L.pet / L.Lm, 0, 0.45);   // petiole drawn by the blade instance itself (rows behind the base)
        const wf = 0.9 + r() * 0.2, mir = r() < 0.5 ? -1 : 1;
        if (ghost) r(); else {
          pushBlade(L.qe, _x, ax, nr, L.Lm, cell, wf, mir, [fold, curl, cup, twist], petL, 0, tint, leafAO, wLeaf * ampK, br, prm, tree);
          st.blades++; perTree++;
          if (L.pet > 0.004) st.petioles++;
        }
        // rain drops at the tips of exposed, downward-pointing leaves
        if (o.drops !== false && variant <= 2 && ax.y < 0.25 && r() < 0.09 * (0.3 + aoC)) { if (ghost) r(); else pushDrop(); }
      }
      await breathe(T.sp);
    }
    r = rMain; ghost = false;
    // r6 willow whips: the long hanging shoots (were painted ribbons) -> a tapered 2.6 -> 1.2 mm shoot with alternate
    // lanceolate leaves every ~1.8 cm, splayed 15-35 deg from the shoot, facing out of the curtain, smaller at both ends
    FLAG = 0;
    if (T.ribbons?.length && blades.cells.willowSpray) {
      const P = LEAF_SP.willowSpray, bc = blades.cells.willowSpray, twigTint = twigTintOf(P.twigCol);
      const cum = [];
      I.prm = prm;
      for (const rb of T.ribbons) {
        const pts = rb.pts, n = pts.length; if (n < 2) continue;
        st.whips++;
        cum.length = 0; cum.push(0);
        for (let i = 1; i < n; i++) cum.push(cum[i - 1] + pts[i].distanceTo(pts[i - 1]));
        const total = cum[n - 1];
        const mid = pts[n >> 1]; use(mid.x, mid.z);
        const ccol = rb.tint || [1, 1, 1];
        const out = rb.out;
        const windAt = (s) => (rb.w0 + rb.wk * Math.pow(s, 1.25)) * ampK;
        for (let i = 0; i < n - 1; i++) {
          const ta = cum[i] / total, tb = cum[i + 1] / total;
          I.ao = clamp(gridAO(grid, pts[i].x, pts[i].y, pts[i].z) * (rb.ao ?? 1), 0.2, 1);
          const col = twigTint.map((v, c) => v * lerp(0.82, 1.05, ta) * [1, 1.02, 0.94][c]);
          pushTwig(pts[i], pts[i + 1], lerp(0.0026, 0.0012, ta), lerp(0.0026, 0.0012, tb), col, i === n - 2 ? 1 : 0, windAt(cum[i]), NO_BR, tree);
        }
        let sg = r() < 0.5 ? 1 : -1, seg = 0;
        for (let s = 0.1 + r() * 0.03; s < total - 0.01; s += P.spacing * 1.5 * lerp(0.75, 1.25, r())) {
          while (seg < n - 2 && cum[seg + 1] < s) seg++;
          const f = clamp((s - cum[seg]) / Math.max(1e-5, cum[seg + 1] - cum[seg]), 0, 1);
          Q.lerpVectors(pts[seg], pts[seg + 1], f); Tq.subVectors(pts[seg + 1], pts[seg]).normalize();
          side.crossVectors(Tq, out); if (side.lengthSq() < 1e-6) side.set(1, 0, 0); side.normalize();
          const a = lerp(0.25, 0.6, r());
          ax.copy(Tq).multiplyScalar(Math.cos(a)).addScaledVector(side, Math.sin(a) * sg).addScaledVector(out, 0.12 + r() * 0.15).normalize();
          sg = -sg;
          tg.copy(out).multiplyScalar(0.8).addScaledVector(UP, 0.25); tg.x += (r() - 0.5) * 0.7; tg.y += (r() - 0.5) * 0.4; tg.z += (r() - 0.5) * 0.7;
          nr.copy(tg).addScaledVector(ax, -tg.dot(ax)); if (nr.lengthSq() < 1e-6) nr.copy(side); nr.normalize();
          _x.crossVectors(ax, nr).normalize();
          const t = s / total;
          const taper = t < 0.08 ? lerp(0.6, 1, t / 0.08) : t > 0.85 ? lerp(1, 0.55, (t - 0.85) / 0.15) : 1;
          const Lm = lerp(P.L[0], P.L[1], r()) * taper;
          const aoC = clamp(gridAO(grid, Q.x, Q.y, Q.z) * (rb.ao ?? 1), 0.2, 1);
          const roll = r();
          const variant = roll < 0.008 ? 3 : roll < 0.08 ? 2 : roll < 0.55 ? 0 : 1;
          const cell = bc[variant] || bc[0];
          const tint = tintMul((r() - 0.5) * 0.06 + (t > 0.85 ? 0.08 : 0), (r() - 0.5) * 0.12, (r() - 0.5) * 0.16 + (t > 0.85 ? 0.06 : 0)).map((v, i) => v * (variant >= 2 ? 1 : ccol[i]));
          const twist = lerp(0.1, 0.4, r()) * (r() < 0.5 ? -1 : 1);
          pushBlade(Q, _x, ax, nr, Lm, cell, 0.9 + r() * 0.2, r() < 0.5 ? -1 : 1, [lerp(0.15, 0.35, r()), lerp(0.04, 0.14, r()), lerp(0.02, 0.08, r()), twist], 0.025, 0, tint, aoC, windAt(s) + 0.05 * ampK, NO_BR, prm, tree);
          st.blades++; st.whipLeaves++; perTree++;
          if (o.drops !== false && variant <= 2 && ax.y < 0.25 && r() < 0.05 * (0.3 + aoC)) pushDrop();
        }
        await breathe();
      }
    }
    st.per[T.sp] = (st.per[T.sp] || 0) + perTree;
  }

  // ------------------------------------------------------------ litter: fallen leaves under the crowns
  FLAG = 0;
  if (o.litter !== false) {
    const wl = Math.hypot(0.8, 0.45), WD = [0.8 / wl, 0.45 / wl];   // core env.js prevailing wind direction (xz)
    const lines = layout.PATHS.map((p) => ({ pts: p.pts, w: p.width / 2 + 0.05 }));
    const rl = rng(777);
    for (const T of trees) {
      const key = (() => { for (const lf of T.leaves) { const k = CELL2SP[lf.cell]; if (k) return k; } return T.ribbons?.length ? 'willowSpray' : null; })();
      if (!key || !blades.cells[key]) continue;
      const P = LEAF_SP[key], bc = blades.cells[key];
      const c = T.env ? T.env.c : T.base;
      const R = T.env ? Math.max(T.env.rx, T.env.rz) * 1.1 : T.H * 0.35;
      const area = Math.PI * R * R;
      const n = Math.round(clamp(area * (o.litterDensity ?? 9) * (P.L[1] > 0.12 ? 0.5 : 1), 30, 1400));
      for (let i = 0; i < n; i++) {
        // denser toward the trunk foot; the wind piles leaves on the lee side
        const rr = R * Math.pow(rl(), 0.75), a = rl() * Math.PI * 2;
        let x = c.x + Math.cos(a) * rr, z = c.z + Math.sin(a) * rr;
        x += WD[0] * R * 0.18 * rl(); z += WD[1] * R * 0.18 * rl();   // the prevailing wind carries them downwind
        if (rl() < 0.3) { const a2 = rl() * Math.PI * 2, r2 = (T.trunkR || 0.1) + rl() * 0.7; x = T.base.x + Math.cos(a2) * r2; z = T.base.z + Math.sin(a2) * r2; }
        if (layout.isInPond(x, z) || !layout.isClear(x, z, 0.02, { paths: true })) continue;
        if (layout.isClear(x, z, 0.45, { paths: true }) && rl() < 0.35) continue;   // they collect against kerbs, rocks and walls
        let onPath = false;
        for (const L of lines) if (distToPolyline(x, z, L.pts) < L.w) { onPath = true; break; }
        if (onPath && rl() > 0.12) continue;                         // swept paths keep only a few strays
        if (Math.hypot(x - T.base.x, z - T.base.z) < (T.trunkR || 0.1) * 0.9) continue;
        const y = layout.groundHeight(x, z) + 0.004 + rl() * 0.01;
        const roll = rl();
        const variant = roll < 0.68 ? 3 : roll < 0.93 ? 2 : (roll < 0.97 ? 0 : 1);
        const cell = bc[variant] || bc[0];
        const Lm = lerp(P.L[0], P.L[1], rl()) * 0.95;
        const yaw = rl() * Math.PI * 2;
        ax.set(Math.cos(yaw), (rl() - 0.5) * 0.25, Math.sin(yaw)).normalize();
        nr.set((rl() - 0.5) * 0.5, 1, (rl() - 0.5) * 0.5); if (rl() < 0.22) nr.y = -1;   // some lie upside down
        nr.addScaledVector(ax, -nr.dot(ax)).normalize();
        _x.crossVectors(ax, nr).normalize();
        const dv = (rl() - 0.5) * 0.3;
        Q.set(x, y, z); use(x, z);
        pushBlade(Q, _x, ax, nr, Lm, cell, 0.95 + rl() * 0.1, 1, [0.25 + rl() * 0.5, -0.08 + rl() * 0.12, 0.06 * rl(), 0], 0, 2, [1 + dv, 1 + dv * 0.9, 1 + dv * 0.7], 0.62 + 0.25 * rl(), 0, NO_BR, LITTER, T._tli);
        st.litter++;
      }
      await breathe();
    }
  }
  // ------------------------------------------------------------ assembly (r6 g7): PAGED instances
  // Every instance is re-bucketed by its position into a 2.5 m BLOCK (drops in blocks of their own). Per block: the
  // twigs first, then the leaves (blades, needle fans, litter) SORTED BY THINNING RANK, each run padded to a whole
  // PAGE (64 instances; padding = collapsed twig records). All records live in ONE interleaved array (16 u32 words per
  // instance, see TL_WORDS) that becomes the RGBA32UI data texture of the shader. trees.js tlUpdate builds per-frame
  // PAGE LISTS per LOD template (frustum-culled blocks, front to back, rank prefix where the leaves thin out); the vertex
  // shader finds its instance as page * 64 + (gl_InstanceID & 63). No mesh runs over instances it cannot draw.
  await breathe('litter');
  const live = [...chunks.values()];
  const bmap = new Map(), blocks = [];
  const keyOf = (x, y, z, drop) => (((Math.floor(x / BLOCK) + 512) * 256 + (Math.floor(y / BLOCK) + 64)) * 1024 + (Math.floor(z / BLOCK) + 512)) * 2 + (drop ? 1 : 0);
  const blockOf = (key, drop) => {
    let b = bmap.get(key);
    if (b === undefined) { b = blocks.length; bmap.set(key, b); blocks.push({ key, drop, nTw: 0, nL: 0, cnt: drop ? null : new Uint32Array(257), x0: 1e9, y0: 1e9, z0: 1e9, x1: -1e9, y1: -1e9, z1: -1e9, Lmax: 0, Lx: 0 }); }
    return b;
  };
  // pass 1: block of every instance + per-block counts (twigs / leaves by rank)
  let nInst = 0;
  const bgFrom = o.bgFrom ?? 1e9;
  for (const c of live) {
    const sp = c.pack, n = sp.n;
    nInst += n;
    c._bi = new Int32Array(n);
    for (let si = 0; si < sp.segs.length; si++) {
      const S = sp.segs[si], m = Math.min(SEG, n - si * SEG), P = S.tlP, B = S.tlB, TD = S.tlD;
      for (let i = 0; i < m; i++) {
        const b = blockOf(keyOf(P[i * 4], P[i * 4 + 1], P[i * 4 + 2], false), false), bl = blocks[b];
        if ((B[i * 4] >> 6) === 1) bl.nTw++; else { bl.nL++; bl.cnt[B[i * 4 + 2] + 1]++; }
        if (TD[i * 4 + 1] >= bgFrom) bl.bg = true;   // fix1: a background-grove block (no shadow casting)
        c._bi[si * SEG + i] = b;
      }
    }
    const dp = c.drops, DP = dp.a.tlP;
    c._di = new Int32Array(dp.n);
    for (let i = 0; i < dp.n; i++) { const b = blockOf(keyOf(DP[i * 4], DP[i * 4 + 1], DP[i * 4 + 2], true), true); blocks[b].nL++; c._di[i] = b; }
    await breathe('blocks');
  }
  // pass 2: page-aligned layout (blocks in key order: neighbours stay close in the texture)
  const order = blocks.map((_, i) => i).sort((p, q) => blocks[p].key - blocks[q].key);
  let cur = 0;
  for (const b of order) {
    const bl = blocks[b];
    bl.start = cur;
    bl.nTwP = Math.ceil(bl.nTw / PAGE); bl.nLP = Math.ceil(bl.nL / PAGE);
    bl.lStart = cur + bl.nTwP * PAGE;
    if (bl.cnt) { for (let q = 1; q <= 256; q++) bl.cnt[q] += bl.cnt[q - 1]; bl.at = bl.cnt.slice(0, 256); for (let q = 0; q < 256; q++) bl.at[q] += bl.lStart; }
    bl.tw = cur; bl.dc = bl.lStart;
    cur += (bl.nTwP + bl.nLP) * PAGE;
  }
  const NT = cur, LAYER = 1 << TL_LAYER_SHIFT, layers = Math.max(1, Math.ceil(NT / LAYER));
  const buf = new ArrayBuffer(layers * LAYER * TL_WORDS * 4);
  const U = new Uint32Array(buf), F = new Float32Array(buf), B8 = new Uint8Array(buf), I16 = new Int16Array(buf);
  await breathe('alloc');
  // pass 3: write the records + block bounds
  const put = (S, s, gi, bl) => {
    const w = gi * TL_WORDS, j = s * 4, P = S.tlP;
    const x = P[j], y = P[j + 1], z = P[j + 2], L = P[j + 3];
    F[w] = x; F[w + 1] = y; F[w + 2] = z; F[w + 3] = L;
    let o = (w + 4) * 4;
    const TB = S.tlB, TA = S.tlA, TS = S.tlS, TC = S.tlC, TD = S.tlD, TQ = S.tlQ, BR = S.tlBr;
    B8[o] = TB[j]; B8[o + 1] = TB[j + 1]; B8[o + 2] = TB[j + 2]; B8[o + 3] = TB[j + 3]; o += 4;
    B8[o] = TA[j]; B8[o + 1] = TA[j + 1]; B8[o + 2] = TA[j + 2]; B8[o + 3] = TA[j + 3]; o += 4;
    B8[o] = TS[j]; B8[o + 1] = TS[j + 1]; B8[o + 2] = TS[j + 2]; B8[o + 3] = TS[j + 3]; o += 4;
    B8[o] = TC[j]; B8[o + 1] = TC[j + 1]; B8[o + 2] = TC[j + 2]; B8[o + 3] = TC[j + 3];
    const h = (w + 8) * 2; I16[h] = TQ[j]; I16[h + 1] = TQ[j + 1]; I16[h + 2] = TQ[j + 2]; I16[h + 3] = TQ[j + 3];
    o = (w + 10) * 4; B8[o] = TD[j]; B8[o + 1] = TD[j + 1]; B8[o + 2] = TD[j + 2]; B8[o + 3] = TD[j + 3];
    F[w + 12] = BR[j]; F[w + 13] = BR[j + 1]; F[w + 14] = BR[j + 2]; F[w + 15] = BR[j + 3];
    if (x < bl.x0) bl.x0 = x; if (x > bl.x1) bl.x1 = x; if (y < bl.y0) bl.y0 = y; if (y > bl.y1) bl.y1 = y; if (z < bl.z0) bl.z0 = z; if (z > bl.z1) bl.z1 = z;
    if (L > bl.Lx) bl.Lx = L;
    if ((TB[j] >> 6) !== 1 && L > bl.Lmax) bl.Lmax = L;
  };
  for (const c of live) {
    const sp = c.pack, n = sp.n;
    for (let si = 0; si < sp.segs.length; si++) {
      const S = sp.segs[si], m = Math.min(SEG, n - si * SEG), B = S.tlB, o0 = si * SEG;
      for (let i = 0; i < m; i++) {
        const bl = blocks[c._bi[o0 + i]];
        put(S, i, (B[i * 4] >> 6) === 1 ? bl.tw++ : bl.at[B[i * 4 + 2]]++, bl);
      }
      sp.segs[si] = null;
      await breathe('assemble');
    }
    const dp = c.drops;
    for (let i = 0; i < dp.n; i++) { const bl = blocks[c._di[i]]; put(dp.a, i, bl.dc++, bl); }
    c.pack = null; c.drops = null; c._bi = null; c._di = null;
    await breathe('assemble');
  }
  // padding records: kind 1 (twig) with zero widths -> collapsed by every template before any shaping work
  const pad = (a0, a1) => { for (let gi = a0; gi < a1; gi++) U[gi * TL_WORDS + 4] = 64; };
  const leaf = [], drop = [];
  let pages = 0;
  for (const b of order) {
    const bl = blocks[b];
    pad(bl.start + bl.nTw, bl.lStart); pad(bl.lStart + bl.nL, bl.lStart + bl.nLP * PAGE);
    bl.c = new THREE.Vector3((bl.x0 + bl.x1) / 2, (bl.y0 + bl.y1) / 2, (bl.z0 + bl.z1) / 2);
    bl.r = Math.hypot(bl.x1 - bl.x0, bl.y1 - bl.y0, bl.z1 - bl.z0) / 2 + Math.min(bl.Lx, 0.4) * 1.6 + 0.6;
    bl.p0 = bl.start / PAGE; bl.lp0 = bl.lStart / PAGE;   // first page, first leaf page
    bl.rankCum = bl.cnt; bl.cnt = null; bl.at = null; delete bl.tw; delete bl.dc;
    pages += bl.nTwP + bl.nLP;
    (bl.drop ? drop : leaf).push(bl);
  }
  st.instances = nInst; st.drops = drop.reduce((acc, bl) => acc + bl.nL, 0);
  st.bgBlocks = leaf.filter((bl) => bl.bg).length;
  st.blocks = leaf.length; st.dropBlocks = drop.length; st.pages = pages; st.records = NT; st.layers = layers;
  st.bytes = buf.byteLength;
  return { blocks: leaf, drops: drop, data: { buf, U, F, B8, I16, n: NT, layers }, stats: st, tables: { cells: cellTab, twigUV, params, trees: treeTab, crowns: crownTab } };
}

// ------------------------------------------------------------------------------------------- LOD templates + meshes
// position = (u, v, code): code 0 = band-0 blade 5 x 4 (+ code 3 petiole rows v = -1 / 0), 1 = band-1 3 x 4, 2 = band-2 quad
function grid(nc, code, petiole) {
  const pos = [], idx = [];
  for (let j = 0; j < 4; j++) for (let i = 0; i < nc; i++) pos.push(i / ((nc - 1) / 2) - 1, j / 3, code);
  for (let j = 0; j < 3; j++) for (let i = 0; i < nc - 1; i++) { const a = j * nc + i, b = a + 1, c = a + nc, d = c + 1; idx.push(a, b, d, a, d, c); }
  if (petiole) { const p0 = pos.length / 3; for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) pos.push(i * 2 - 1, j - 1, 3); idx.push(p0, p0 + 1, p0 + 3, p0, p0 + 3, p0 + 2); }
  return { pos, idx };
}
let TPL = null;
export function tlTemplates() {
  if (TPL) return TPL;
  const mk = ({ pos, idx }) => {
    const n = pos.length / 3;
    const g = { position: new THREE.Float32BufferAttribute(pos, 3), normal: new THREE.Float32BufferAttribute(new Array(n * 3).fill(0).map((_, k) => (k % 3 === 2 ? 1 : 0)), 3), uv: new THREE.Float32BufferAttribute(new Array(n * 2).fill(0), 2), index: new THREE.Uint16BufferAttribute(idx, 1) };
    return g;
  };
  const ico = new THREE.IcosahedronGeometry(1, 1);
  TPL = [mk(grid(5, 0, true)), mk(grid(3, 1, false)), mk({ pos: [-1, 0, 2, 1, 0, 2, -1, 1, 2, 1, 1, 2], idx: [0, 1, 3, 0, 3, 2] }),
    { position: ico.getAttribute('position'), normal: ico.getAttribute('normal'), uv: new THREE.Float32BufferAttribute(new Array(ico.getAttribute('position').count * 2).fill(0), 2), index: null }];
  return TPL;
}
/**
 * r6 g7: a plain Mesh drawing template t (0..3) for the instances listed page-wise in its own per-frame attribute
 * `tlPage` (divisor 64: instance i of the draw reads page tlPage[i >> 6], slot i & 63). Capacity in pages.
 */
export function makeTLPagedMesh(t, capPages, material, name) {
  const T = tlTemplates()[t];
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', T.position); g.setAttribute('normal', T.normal); g.setAttribute('uv', T.uv);
  if (T.index) g.setIndex(T.index);
  const pg = new THREE.InstancedBufferAttribute(new Float32Array(Math.max(1, capPages)), 1, false, PAGE);
  pg.setUsage(THREE.DynamicDrawUsage);
  g.setAttribute('tlPage', pg);
  g.instanceCount = 0;
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5); g.boundingBox = new THREE.Box3(new THREE.Vector3(-1e5, -1e5, -1e5), new THREE.Vector3(1e5, 1e5, 1e5));
  const m = new THREE.Mesh(g, material);
  m.name = name; m.frustumCulled = false;   // culled per block on the CPU (trees.js tlUpdate)
  return m;
}
/** the instance data texture: RGBA32UI array texture, 4096 x 256 texels (2^18 instances) per layer */
export function makeTLDataTexture(data) {
  const tex = new THREE.DataArrayTexture(data.U, 4096, (1 << TL_LAYER_SHIFT) / 1024, data.layers);
  tex.format = THREE.RGBAIntegerFormat; tex.type = THREE.UnsignedIntType; tex.internalFormat = 'RGBA32UI';
  tex.minFilter = tex.magFilter = THREE.NearestFilter; tex.generateMipmaps = false; tex.flipY = false; tex.unpackAlignment = 4;
  tex.name = 'trees_tlData';
  return tex;
}
