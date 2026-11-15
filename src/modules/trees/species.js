// Species growth programs (botanical form) + visual configuration (bark, leaves, wind).
import * as THREE from 'three';
import { TreeBuilder, DEG } from './grow.js';
import { CELLS } from './atlas_paint.js';
import { clamp, lerp, smoothstep, rng } from '../../core/util.js';

const V = (x, y, z) => new THREE.Vector3(x, y, z);
/** true-scale card height range for an atlas cell (the atlas is painted at real leaf size) */
const SZ = (cell, a = 0.9, b = 1.1) => [CELLS[cell].m * a, CELLS[cell].m * b];

// ------------------------------------------------------------------ wind classes
// Trees of one class share a leaf material (and bark materials per bark type), so the whole garden draws in
// ~19 meshes. Per-species amplitude rides on the per-vertex wind weight (species amp / class amp).
export const WIND_CLASSES = {
  willow: { amp: 0.55, flutter: 0.03, freq: 0.7 },
  broad: { amp: 0.15, flutter: 0.02, freq: 0.52 },
  small: { amp: 0.09, flutter: 0.022, freq: 0.85 },
  stiff: { amp: 0.035, flutter: 0.007, freq: 0.58, specOcc: 0.45 },
};
const CLS = { willow: 'willow', hackberry: 'broad', zelkova: 'broad', camphor: 'broad', ginkgo: 'broad', wingnut: 'broad', pine: 'stiff', podocarpus: 'stiff', loquat: 'stiff' };
export const speciesClass = (sp) => CLS[sp] || 'small';

// ------------------------------------------------------------------ visual config per species
export const SPECIES_CFG = {
  willow:     { label: '垂柳', bark: 'willow',  barkColor: 0xd6cec2, moss: 0.55, lichen: 0.1, young: 0x4e4632, leaf: { transl: 1.2, roughness: 0.58 }, wind: { amp: 0.55, flutter: 0.03, freq: 0.7 }, barkWind: { amp: 0.4, freq: 0.7 } },
  maple:      { label: '鸡爪槭', bark: 'smooth', barkColor: 0xa8aaa0, moss: 0.4, lichen: 0.12, young: 0x6e2a22, leaf: { transl: 1.6, roughness: 0.55 }, wind: { amp: 0.11, flutter: 0.028, freq: 0.9 }, barkWind: { amp: 0.09, freq: 0.9 } },
  pine:       { label: '黑松', bark: 'plated',  barkColor: 0xffffff, moss: 0.15, lichen: 0.11, young: 0x6e4a34, leaf: { transl: 0.3, roughness: 0.66, under: 0.0, color: 0xffffff, sheen: 0.35, specOcc: 0.35 }, wind: { amp: 0.035, flutter: 0.006, freq: 0.55 }, barkWind: { amp: 0.03, freq: 0.55 } },
  magnolia:   { label: '白玉兰', bark: 'smooth', barkColor: 0xd2cec6, moss: 0.3, lichen: 0.12, young: 0x5e5a42, leaf: { transl: 0.9, roughness: 0.48 }, wind: { amp: 0.08, flutter: 0.015, freq: 0.7 }, barkWind: { amp: 0.06, freq: 0.7 } },
  osmanthus:  { label: '桂花', bark: 'smooth',   barkColor: 0xbab6ac, moss: 0.45, lichen: 0.24, young: 0x55583a, leaf: { transl: 0.45, roughness: 0.36, sheen: 1.2 }, wind: { amp: 0.05, flutter: 0.012, freq: 0.8 }, barkWind: { amp: 0.04, freq: 0.8 } },
  plum:       { label: '梅', bark: 'gnarled',    barkColor: 0xffffff, moss: 0.6, lichen: 0.36, young: 0x34482a, leaf: { transl: 1.1, roughness: 0.55 }, wind: { amp: 0.06, flutter: 0.02, freq: 0.85 }, barkWind: { amp: 0.06, freq: 0.85 } },
  crapemyrtle:{ label: '紫薇', bark: 'mottled',  barkColor: 0xffffff, moss: 0.06, lichen: 0.02, young: 0x7a5640, leaf: { transl: 1.0, roughness: 0.55 }, wind: { amp: 0.07, flutter: 0.022, freq: 0.9 }, barkWind: { amp: 0.06, freq: 0.9 } },
  hackberry:  { label: '朴树', bark: 'warty',   barkColor: 0xe6e2da, moss: 0.1, lichen: 0.12, young: 0x5a5040, leaf: { transl: 1.0, roughness: 0.6 }, wind: { amp: 0.15, flutter: 0.02, freq: 0.5 }, barkWind: { amp: 0.12, freq: 0.5 } },
  zelkova:    { label: '榉树', bark: 'mottled',  barkColor: 0x9c9a92, moss: 0.35, lichen: 0.06, young: 0x5a4a3a, leaf: { transl: 1.0, roughness: 0.6 }, wind: { amp: 0.15, flutter: 0.02, freq: 0.52 }, barkWind: { amp: 0.12, freq: 0.52 } },
  camphor:    { label: '香樟', bark: 'fine',     barkColor: 0xbcb0a4, moss: 0.3, lichen: 0.15, young: 0x4e5a30, leaf: { transl: 0.55, roughness: 0.38, sheen: 1.15 }, wind: { amp: 0.12, flutter: 0.016, freq: 0.5 }, barkWind: { amp: 0.1, freq: 0.5 } },
  ginkgo:     { label: '银杏', bark: 'fissured', barkColor: 0xd4ccc0, moss: 0.35, lichen: 0.15, young: 0x6a6048, leaf: { transl: 1.2, roughness: 0.55 }, wind: { amp: 0.1, flutter: 0.026, freq: 0.55 }, barkWind: { amp: 0.08, freq: 0.55 } },
  wingnut:    { label: '枫杨', bark: 'fissured', barkColor: 0xbab4ac, moss: 0.45, lichen: 0.12, young: 0x5a5a3a, leaf: { transl: 1.1, roughness: 0.58 }, wind: { amp: 0.16, flutter: 0.024, freq: 0.55 }, barkWind: { amp: 0.12, freq: 0.55 } },
  crabapple:  { label: '西府海棠', bark: 'fine', barkColor: 0xb4aaa0, moss: 0.35, lichen: 0.18, young: 0x5a3e30, leaf: { transl: 1.1, roughness: 0.55 }, wind: { amp: 0.07, flutter: 0.02, freq: 0.85 }, barkWind: { amp: 0.05, freq: 0.85 } },
  pomegranate:{ label: '石榴', bark: 'strips', barkColor: 0xb8b8b4, moss: 0.25, lichen: 0.14, young: 0x6a4a34, leaf: { transl: 0.9, roughness: 0.42 }, wind: { amp: 0.06, flutter: 0.022, freq: 0.9 }, barkWind: { amp: 0.05, freq: 0.9 } },
  loquat:     { label: '枇杷', bark: 'smooth', barkColor: 0x9a8f84, moss: 0.4, lichen: 0.2, young: 0x6a5238, leaf: { transl: 0.3, roughness: 0.35, sheen: 1.3, under: 0.05 }, wind: { amp: 0.04, flutter: 0.008, freq: 0.6 }, barkWind: { amp: 0.035, freq: 0.6 } },
  wintersweet:{ label: '蜡梅', bark: 'smooth', barkColor: 0x8e8478, moss: 0.4, lichen: 0.22, young: 0x5a5034, leaf: { transl: 1.0, roughness: 0.6 }, wind: { amp: 0.07, flutter: 0.022, freq: 0.85 }, barkWind: { amp: 0.06, freq: 0.85 } },
  podocarpus: { label: '罗汉松', bark: 'strips', barkColor: 0xffffff, moss: 0.35, lichen: 0.12, young: 0x6a4a30, leaf: { transl: 0.3, roughness: 0.62, under: 0.0, color: 0xd8d8d8, sheen: 0.4, specOcc: 0.35 }, wind: { amp: 0.03, flutter: 0.008, freq: 0.6 }, barkWind: { amp: 0.025, freq: 0.6 } },
};

// ------------------------------------------------------------------ helpers
const tintFn = (vr = 0.16, hue = 0.06, base = 1) => (r) => {
  const v = base * (1 - vr / 2 + r() * vr), h = (r() - 0.5) * hue;
  return [v * (1 + h), v, v * (1 - h * 0.6)];
};
function makeTrunk(T, o) {
  const start = (o.start || T.base).clone(); start.y -= 0.3;
  const st = T.grow({ start, dir: o.dir, len: o.len + 0.3, r0: o.r0, r1: o.r1, lvl: 0, seg: o.seg ?? 0.18, gnarl: o.gnarl, gnarlF: o.gnarlF, trop: o.trop, tropRamp: o.tropRamp, taper: o.taper ?? 0.8, lean: o.lean, attract: o.attract });
  st.trunk = { flare: o.flare ?? 0.3, butt: o.butt ?? 0.2, roots: o.roots ?? 5, phase: T.r() * 6.28, bump: o.bump ?? 0.05, flute: o.flute || 0, fluteN: o.fluteN || 5, twist: o.twist || 0, hollow: o.hollow || null, flareH: o.flareH, buttH: o.buttH };
  if (!o.multi) T.trunkR = Math.max(T.trunkR, o.r0 * (1 + (o.flare ?? 0.3) * 0.25));
  return st;
}
function surfaceRoots(T, tr, n, len, r) {
  const b = T.base;
  for (let i = 0; i < n; i++) {
    const a = (i / n + T.r() * 0.15) * Math.PI * 2 + tr.trunk.phase / (tr.trunk.roots || 5);
    const dir = V(Math.cos(a), -0.22 - T.r() * 0.12, Math.sin(a));
    const s = V(b.x + Math.cos(a) * tr.rad[0] * 0.4, b.y + 0.08, b.z + Math.sin(a) * tr.rad[0] * 0.4);
    const st = T.grow({ start: s, dir, len: len * (0.7 + T.r() * 0.6), r0: r * (0.8 + T.r() * 0.4), r1: r * 0.25, lvl: 1, parent: tr, seg: 0.12, gnarl: 0.8, gnarlF: 1.2, taper: 0.6 });
    st.isRoot = true;
  }
}
function leafAll(T, levels, o) { for (const s of T.stems) if (!s.isRoot && !s.whip && levels.includes(s.lvl)) T.sprays(s, o); }
function multiDir(T, i, n, tiltMin, tiltMax) {
  const a = (i / n) * Math.PI * 2 + T.r() * 0.8;
  const tilt = T.r.range(tiltMin, tiltMax) * DEG;
  return V(Math.cos(a) * Math.sin(tilt), Math.cos(tilt), Math.sin(a) * Math.sin(tilt));
}

// ------------------------------------------------------------------ big broadleaf crowns
function bigCrown(T, P) {
  const H = T.H, b = T.base, L = T.leanDir, la = T.leanAmt;
  T.setEnv({ c: [b.x + L.x * la * H * P.shift, b.y + H * P.cy, b.z + L.z * la * H * P.shift], rx: H * P.rx, rz: H * (P.rz ?? P.rx * 0.92), ryT: H * P.ryT, ryB: H * P.ryB, lump: P.lump ?? 0.22 });
  T.minBarkR = P.minBarkR ?? 0.009;   // r3b: thinner limbs drawn (no bare spikes where twigs continued invisibly)
  const tdir = V(L.x * la * (P.trunkLean ?? 0.3) + (T.r() - 0.5) * 0.14, 1, L.z * la * (P.trunkLean ?? 0.3) + (T.r() - 0.5) * 0.14).normalize();
  const trunkLen = H * P.fork;
  const tr = makeTrunk(T, { dir: tdir, len: trunkLen, r0: P.r0, r1: P.r0 * (P.r1k ?? 0.72), gnarl: P.gnarl ?? 0.18, gnarlF: 0.4, flare: P.flare ?? 0.45, butt: P.butt ?? 0.35, roots: P.roots ?? 5, bump: P.bump ?? 0.1,
    flute: P.flute, fluteN: P.fluteN, twist: P.twist, flareH: P.flareH, buttH: P.buttH });
  if (P.surfaceRoots) surfaceRoots(T, tr, P.surfaceRoots, H * 0.1, P.r0 * 0.32);
  T.windStart = trunkLen * 0.9; T.windRange = H * 0.75;
  const l4 = { dens: P.twigDens ?? 3.6, t0: 0.12, t1: 1, ang: [30, 65], lenMode: 'abs', len: P.twigLen ?? [0.22, 0.5], r: 0.5, r1: 0.002, trop: P.twigTrop ?? 0.1, seg: 0.12, noRender: true, stopOut: 1.12, gnarl: 0.4 };
  const l3 = { dens: P.l3Dens ?? 2.9, t0: 0.12, t1: 0.98, ang: [30, 66], lenMode: 'env', len: [0.4, 0.85], maxLen: P.l3Max ?? 1.6, minLen: 0.3, r: 0.5, r1: 0.004, trop: P.l3Trop ?? 0.14, gnarl: 0.55, gnarlF: 0.9, seg: 0.16, steer: 0.8, stopOut: 1.06, inward: -0.45, next: l4 };
  const l2 = { dens: P.l2Dens ?? 1.6, t0: 0.12, t1: 0.96, ang: [35, 72], lenMode: 'env', len: [0.55, 0.92], maxLen: H * 0.36, r: 0.62, r1: 0.01, trop: P.l2Trop ?? 0.08, tropRamp: !!P.l2Arch, gnarl: 0.45, gnarlF: 0.7, seg: 0.2, out: 0.3, inward: -0.3, steer: 0.6, stopOut: 1.07, taper: 0.75, onChild: (c) => { c.clump = c.at(0.72); }, next: l3 };
  T.branch(tr, { leader: true, n: P.scaff, t0: P.scaffT0 ?? 0.72, t1: 1.0, ang: P.scaffAng, rot: 140, lenMode: 'env', len: [0.78, 0.97], r: 0.8, rPow: 0.1, rMax: 0.82, r1: 0.025, trop: P.scaffTrop ?? 0.05, gnarl: P.scaffGnarl ?? 0.32, gnarlF: 0.45, seg: 0.26, out: P.scaffOut ?? 0.25, leanBias: 0.5, steer: 0.4, stopOut: 1.08, taper: 0.68, onChild: (c) => { c.clump = c.tip(); }, next: l2 });
  if (P.lowBranches) T.branch(tr, { n: P.lowBranches, t0: 0.55, t1: 0.8, ang: [55, 80], lenMode: 'env', len: [0.6, 0.85], r: 0.45, r1: 0.01, trop: 0.05, gnarl: 0.4, seg: 0.22, out: 0.4, steer: 0.5, stopOut: 1.06, taper: 0.75, onChild: (c) => { c.clump = c.at(0.75); }, next: l3 });
  return tr;
}

const BUILDERS = {
  hackberry(T) {
    const H = T.H;
    // r5: old 朴树 trunk: buttressed root flare that runs up ~1 m, shallow fluting with a slight spiral, burls, a lean,
    // and a visible taper (no straight cylinder at 1-1.5 m)
    bigCrown(T, { shift: 0.12, cy: 0.6, rx: 0.48, ryT: 0.42, ryB: 0.3, lump: 0.26, fork: 0.27, r0: H * 0.03, r1k: 0.66, scaff: [3, 5], scaffAng: [22, 50], surfaceRoots: 5, lowBranches: 2, l2Arch: true, l2Trop: -0.05,
      flare: 0.62, flareH: 0.55, butt: 0.55, buttH: 1.05, roots: 5, flute: 0.05, fluteN: 7, twist: 0.45, bump: 0.13, gnarl: 0.26, trunkLean: 0.6 });
    leafAll(T, [3, 4], { t0: 0.08, t1: 1, spacing: 0.13, prob: 0.96, size: SZ('hackberry'), cells: ['hackberry', 'hackberry2'], mode: 'spray', ang: [30, 70], terminal: true, tint: tintFn(0.16, 0.06, 0.95), droop: 0.1, cup: 0.12 });
  },
  zelkova(T) {
    const H = T.H;
    bigCrown(T, { shift: 0.1, cy: 0.62, rx: 0.4, ryT: 0.42, ryB: 0.32, lump: 0.22, fork: 0.22, r0: H * 0.027, scaff: [4, 6], scaffAng: [16, 32], scaffOut: 0.1, surfaceRoots: 4, l2Trop: 0.18, l3Trop: 0.2 });
    leafAll(T, [3, 4], { t0: 0.08, t1: 1, spacing: 0.13, prob: 0.96, size: SZ('zelkova'), cells: ['zelkova'], mode: 'spray', ang: [30, 70], terminal: true, tint: tintFn(0.16, 0.08, 0.9), droop: 0.1, cup: 0.12 });
  },
  camphor(T) {
    const H = T.H;
    bigCrown(T, { shift: 0.1, cy: 0.56, rx: 0.52, ryT: 0.42, ryB: 0.32, lump: 0.22, fork: 0.22, r0: H * 0.036, scaff: [4, 6], scaffAng: [30, 58], scaffOut: 0.35, surfaceRoots: 6, butt: 0.45, l2Dens: 1.7, l3Dens: 3.1, twigDens: 3.8, lowBranches: 2 });
    leafAll(T, [3, 4], { t0: 0.06, t1: 1, spacing: 0.12, prob: 0.97, size: SZ('camphor'), cells: ['camphor', 'camphor2'], mode: 'spray', ang: [30, 68], terminal: true, tint: tintFn(0.16, 0.05, 0.9), droop: 0.08, cup: 0.14 });
  },
  wingnut(T) {
    const H = T.H;
    bigCrown(T, { shift: 0.22, cy: 0.58, rx: 0.55, rz: 0.5, ryT: 0.36, ryB: 0.28, lump: 0.28, fork: 0.24, r0: H * 0.032, scaff: [3, 5], scaffAng: [30, 56], trunkLean: 0.45, surfaceRoots: 4, l2Dens: 2.3, l3Dens: 3.8, l3Max: 2.0, twigDens: 4.6, twigLen: [0.3, 0.6], l2Arch: true, l2Trop: -0.08, lowBranches: 1 });
    leafAll(T, [3, 4], { t0: 0.08, t1: 1, spacing: 0.16, prob: 0.95, size: SZ('wingnut'), cells: ['wingnut'], mode: 'spray', ang: [35, 80], terminal: true, tint: tintFn(0.16, 0.06), droop: 0.22, cup: 0.1 });
    for (const s of T.stems) if (s.lvl === 3 && !s.isRoot) T.sprays(s, { t0: 0.5, t1: 1, spacing: 0.7, prob: 0.4, size: SZ('wingnutFruit'), aspect: 0.5, cells: ['wingnutFruit'], mode: 'hang', ang: [0, 10], axisDown: 4, droop: 0, tint: tintFn(0.15, 0.04), bend: 0.4, cup: 0 });
  },
  ginkgo(T) {
    const H = T.H, b = T.base;
    T.setEnv({ c: [b.x, b.y + H * 0.57, b.z], rx: H * 0.29, rz: H * 0.27, ryT: H * 0.45, ryB: H * 0.37, lump: 0.22 });
    T.minBarkR = 0.01;
    const tr = makeTrunk(T, { dir: V((T.r() - 0.5) * 0.06, 1, (T.r() - 0.5) * 0.06), len: H * 0.97, r0: H * 0.027, r1: 0.025, gnarl: 0.06, gnarlF: 0.3, taper: 0.95, flare: 0.4, butt: 0.3, roots: 6, bump: 0.04 });
    surfaceRoots(T, tr, 5, 1.3, 0.1);
    T.windStart = 3; T.windRange = H * 0.85;
    T.branch(tr, { dens: 1.5, t0: 0.18, t1: 0.95, ang: [52, 74], angT: (t) => 1 - 0.3 * t, rot: 137.5, lenMode: 'env', len: [0.78, 1.0], r: 0.48, rPow: 0.4, r1: 0.008, trop: 0.16, gnarl: 0.18, seg: 0.25, steer: 0.5, stopOut: 1.06, taper: 0.8,
      onChild: (c) => { c.clump = c.at(0.6); },
      next: { dens: 3.0, t0: 0.12, t1: 0.95, ang: [38, 68], lenMode: 'env', len: [0.3, 0.6], maxLen: 1.9, minLen: 0.25, r: 0.5, r1: 0.003, trop: 0.25, gnarl: 0.35, seg: 0.16, stopOut: 1.05,
        next: { dens: 3.6, t0: 0.15, t1: 1, ang: [35, 60], lenMode: 'abs', len: [0.15, 0.4], r: 0.5, r1: 0.002, trop: 0.2, seg: 0.12, noRender: true } } });
    for (const s of T.stems) {
      if (s.isRoot || s.lvl === 0) continue;
      if (s.lvl === 1) T.sprays(s, { t0: 0.22, t1: 1, spacing: 0.2, prob: 0.92, size: SZ('ginkgo', 0.85, 1.0), cells: ['ginkgo'], mode: 'spray', ang: [40, 80], tint: tintFn(0.14, 0.05, 0.95), cup: 0.1 });
      else T.sprays(s, { t0: 0.06, t1: 1, spacing: 0.11, prob: 0.96, size: SZ('ginkgo'), cells: ['ginkgo'], mode: 'spray', ang: [30, 70], terminal: true, tint: tintFn(0.14, 0.05, 0.95), cup: 0.1 });
    }
  },
  magnolia(T) {
    const H = T.H, b = T.base;
    T.setEnv({ c: [b.x, b.y + H * 0.6, b.z], rx: H * 0.31, rz: H * 0.29, ryT: H * 0.4, ryB: H * 0.3, lump: 0.2 });
    T.minBarkR = 0.006;
    const tr = makeTrunk(T, { dir: V((T.r() - 0.5) * 0.15, 1, (T.r() - 0.5) * 0.15), len: H * 0.25, r0: 0.15, r1: 0.11, gnarl: 0.18, flare: 0.3, butt: 0.15, roots: 4, bump: 0.035 });
    T.windStart = H * 0.25; T.windRange = H * 0.8;
    T.branch(tr, { leader: true, n: [3, 4], t0: 0.72, t1: 1, ang: [16, 34], rot: 130, lenMode: 'env', len: [0.8, 0.98], r: 0.74, rPow: 0.1, r1: 0.02, trop: 0.22, gnarl: 0.3, seg: 0.22, steer: 0.5, stopOut: 1.06, out: 0.1, taper: 0.75,
      onChild: (c) => { c.clump = c.tip(); },
      next: { dens: 3.2, t0: 0.12, t1: 0.96, ang: [28, 55], lenMode: 'env', len: [0.45, 0.88], maxLen: 2.2, minLen: 0.3, r: 0.55, r1: 0.008, trop: 0.32, gnarl: 0.4, seg: 0.16, inward: -0.35, stopOut: 1.05, steer: 0.6,
        onChild: (c) => { c.clump = c.at(0.8); },
        next: { dens: 4.4, t0: 0.12, t1: 1, ang: [28, 58], lenMode: 'abs', len: [0.3, 0.7], r: 0.55, r1: 0.005, trop: 0.3, gnarl: 0.45, seg: 0.12, stopOut: 1.08,
          next: { dens: 4.0, t0: 0.2, t1: 1, ang: [30, 60], lenMode: 'abs', len: [0.15, 0.32], r: 0.5, r1: 0.003, trop: 0.3, seg: 0.1, noRender: true } } } });
    leafAll(T, [3, 4], { t0: 0.15, t1: 1, spacing: 0.12, prob: 0.96, size: SZ('magnolia'), cells: ['magnolia'], mode: 'spray', ang: [20, 55], terminal: true, cup: 0.16, tint: tintFn(0.15, 0.05, 0.9) });
    leafAll(T, [2], { t0: 0.5, t1: 1, spacing: 0.25, prob: 0.85, size: SZ('magnolia', 0.85, 1.0), cells: ['magnolia'], mode: 'spray', ang: [20, 55], cup: 0.16, tint: tintFn(0.15, 0.05, 0.9) });
  },
  osmanthus(T) {
    const H = T.H, b = T.base;
    T.setEnv({ c: [b.x, b.y + H * 0.52, b.z], rx: H * 0.46, rz: H * 0.43, ryT: H * 0.5, ryB: H * 0.46, lump: 0.14 });
    T.minBarkR = 0.006; T.bend = 0.7;
    T.windStart = 0.6; T.windRange = H;
    const k = T.r.int(4, 5);
    for (let i = 0; i < k; i++) {
      const d = multiDir(T, i, k, 10, 26);
      const st = makeTrunk(T, { start: V(b.x + d.x * 0.25, b.y, b.z + d.z * 0.25), dir: d, len: H * T.r.range(0.45, 0.62), r0: T.r.range(0.055, 0.08), r1: 0.03, gnarl: 0.3, flare: 0.15, butt: 0.08, roots: 3, bump: 0.06, multi: true });
      T.branch(st, { dens: 3.0, t0: 0.22, t1: 1, ang: [30, 62], lenMode: 'env', len: [0.6, 0.95], r: 0.6, r1: 0.006, trop: 0.18, gnarl: 0.4, out: 0.35, steer: 0.8, stopOut: 1.03, seg: 0.15,
        onChild: (c) => { c.clump = c.at(0.8); },
        next: { dens: 4.5, t0: 0.15, t1: 1, ang: [30, 60], lenMode: 'env', len: [0.35, 0.7], maxLen: 1.0, minLen: 0.2, r: 0.5, r1: 0.003, trop: 0.15, steer: 1.0, stopOut: 1.02, seg: 0.12, gnarl: 0.4,
          next: { dens: 4.0, t0: 0.15, t1: 1, ang: [30, 60], lenMode: 'abs', len: [0.15, 0.32], r: 0.5, r1: 0.002, seg: 0.1, noRender: true } } });
    }
    T.trunkR = 0.32;
    leafAll(T, [2, 3], { t0: 0.06, t1: 1, spacing: 0.09, prob: 0.97, size: SZ('osmanthus'), cells: ['osmanthus'], mode: 'spray', ang: [25, 65], terminal: true, cup: 0.14, tint: tintFn(0.15, 0.04, 0.9) });
    leafAll(T, [1], { t0: 0.45, t1: 1, spacing: 0.2, prob: 0.85, size: SZ('osmanthus', 0.8, 1.0), cells: ['osmanthus'], mode: 'spray', ang: [30, 70], cup: 0.14, tint: tintFn(0.15, 0.04, 0.9) });
  },
  maple(T, opts = {}) {
    const H = T.H, b = T.base, L = T.leanDir, la = T.leanAmt;
    T.setEnv({ c: [b.x + L.x * la * H * 0.4, b.y + H * 0.6, b.z + L.z * la * H * 0.4], rx: H * 0.56, rz: H * 0.5, ryT: H * 0.34, ryB: H * 0.3, lump: 0.26 });
    T.minBarkR = 0.005; T.bend = 0.5;
    const tr = makeTrunk(T, { dir: V(L.x * la * 0.9 + (T.r() - 0.5) * 0.2, 1, L.z * la * 0.9 + (T.r() - 0.5) * 0.2).normalize(), len: H * 0.22, r0: H * 0.022, r1: H * 0.016, gnarl: 0.4, gnarlF: 0.6, flare: 0.3, butt: 0.2, roots: 4, bump: 0.07 });
    T.windStart = H * 0.2; T.windRange = H * 0.7;
    const l4 = { dens: 5.5, t0: 0.15, t1: 1, ang: [40, 75], lenMode: 'abs', len: [0.12, 0.3], r: 0.5, r1: 0.0015, flat: 0.9, seg: 0.1, noRender: true };
    const l3 = { dens: 4.6, t0: 0.15, t1: 1, ang: [40, 72], lenMode: 'abs', len: [0.25, 0.6], r: 0.5, r1: 0.002, flat: 0.8, trop: 0.02, gnarl: 0.4, seg: 0.1, stopOut: 1.1, next: l4 };
    T.branch(tr, { leader: true, leaderAng: 28, n: [3, 5], t0: 0.7, t1: 1, ang: [28, 52], rot: 140, lenMode: 'env', len: [0.75, 0.95], r: 0.72, rPow: 0.1, r1: 0.012, trop: 0.04, gnarl: 0.55, gnarlF: 0.7, seg: 0.16, out: 0.4, leanBias: 0.6, steer: 0.5, stopOut: 1.06, taper: 0.75,
      onChild: (c) => { c.clump = c.tip(); },
      next: { dens: 3.0, t0: 0.15, t1: 0.95, ang: [45, 80], lenMode: 'env', len: [0.4, 0.85], maxLen: 1.9, minLen: 0.3, r: 0.55, r1: 0.004, trop: -0.04, flat: 0.6, gnarl: 0.5, out: 0.3, inward: -0.2, seg: 0.13, stopOut: 1.05,
        onChild: (c) => { c.clump = c.at(0.7); }, next: l3 } });
    const cells = opts.variant === 'red' ? ['mapleRed', 'mapleRed2'] : opts.variant === 'orange' ? ['mapleOrange'] : ['mapleGreen'];
    // r3: sprays tilted +-35 deg, cupped and twisted (seen from eye level they no longer collapse into horizontal streaks)
    leafAll(T, [3, 4], { t0: 0.08, t1: 1, spacing: 0.085, prob: 0.96, size: SZ('mapleRed'), cells, mode: 'flat', tilt: 1.5, twist: 1.1, ang: [40, 85], terminal: true, droop: 0.05, cup: 0.16, tint: tintFn(0.16, 0.05, 0.95) });
    leafAll(T, [2], { t0: 0.4, t1: 1, spacing: 0.16, prob: 0.85, size: SZ('mapleRed', 0.85, 1.0), cells, mode: 'flat', tilt: 1.5, twist: 1.1, ang: [40, 85], cup: 0.16, tint: tintFn(0.16, 0.05, 0.95) });
  },
  crapemyrtle(T) {
    const H = T.H, b = T.base;
    T.setEnv({ c: [b.x, b.y + H * 0.66, b.z], rx: H * 0.42, rz: H * 0.4, ryT: H * 0.3, ryB: H * 0.3, lump: 0.22 });
    T.minBarkR = 0.006;
    T.windStart = H * 0.4; T.windRange = H * 0.6;
    const k = 3;
    for (let i = 0; i < k; i++) {
      const d = multiDir(T, i, k, 12, 26);
      const st = makeTrunk(T, { start: V(b.x + d.x * 0.12, b.y, b.z + d.z * 0.12), dir: d, len: H * T.r.range(0.5, 0.62), r0: T.r.range(0.06, 0.08), r1: 0.035, gnarl: 0.45, gnarlF: 0.5, flute: 0.16, fluteN: 4, twist: 2.4, flare: 0.18, butt: 0.0, bump: 0.03, multi: true });
      T.branch(st, { dens: 3.6, t0: 0.4, t1: 1, ang: [22, 50], lenMode: 'env', len: [0.6, 0.95], r: 0.62, r1: 0.006, trop: 0.18, gnarl: 0.45, out: 0.4, steer: 0.6, stopOut: 1.05, seg: 0.14,
        onChild: (c) => { c.clump = c.at(0.8); },
        next: { dens: 5.5, t0: 0.12, t1: 1, ang: [28, 58], lenMode: 'env', len: [0.35, 0.75], maxLen: 1.1, minLen: 0.2, r: 0.5, r1: 0.003, trop: 0.25, stopOut: 1.04, seg: 0.12, gnarl: 0.4,
          next: { dens: 4.5, t0: 0.15, t1: 1, ang: [28, 55], lenMode: 'abs', len: [0.15, 0.35], r: 0.5, r1: 0.002, trop: 0.3, seg: 0.1, noRender: true } } });
    }
    T.trunkR = 0.25;
    leafAll(T, [2, 3], { t0: 0.1, t1: 1, spacing: 0.1, prob: 0.95, size: SZ('crape'), cells: ['crape'], mode: 'spray', ang: [30, 70], terminal: true, cup: 0.1, tint: tintFn(0.15, 0.05, 0.92) });
    for (const s of T.stems) if (s.lvl === 3) T.sprays(s, { t0: 1, t1: 1, spacing: 9, terminal: 0.3, size: SZ('crapeFlower'), aspect: 0.5, cells: ['crapeFlower'], mode: 'up', ang: [0, 10], axisUp: 1.6, droop: 0.04, tint: tintFn(0.12, 0.04), bend: 0.5, cup: 0 });
  },
  plum(T) {
    const H = T.H, b = T.base;
    const la = T.r() * Math.PI * 2;
    const lv = V(Math.cos(la), 0, Math.sin(la));
    T.setEnv({ c: [b.x + lv.x * 0.9, b.y + H * 0.56, b.z + lv.z * 0.9], rx: H * 0.6, rz: H * 0.52, ryT: H * 0.46, ryB: H * 0.42, lump: 0.32 });
    T.minBarkR = 0.003; T.bend = 0.5;
    T.windStart = H * 0.3; T.windRange = H * 0.7;
    // old trunk: thick, strongly leaning and twisting, burled; one side split off as a second stem
    // r3: spiral-twisted (fluted ridges winding up), strongly leaning, with an open hollow (枯洞) on the side away from the lean
    const tr = makeTrunk(T, { dir: V(lv.x * 1.25, 1, lv.z * 1.25).normalize(), len: H * 0.38, r0: 0.23, r1: 0.13, gnarl: 1.15, gnarlF: 1.2, flare: 0.45, butt: 0.4, roots: 4, bump: 0.3, seg: 0.07, trop: 0.25,
      flute: 0.16, fluteN: 3, twist: 3.2, hollow: { dir: [0.9, 0.44], w: 0.9, s0: 0.45, s1: 1.25, d: 0.62 } });   // hollow faces the visitor (east)
    const zig = { gnarl: 1.5, gnarlF: 1.6, seg: 0.09 };
    // r5: annual shoots (徒长枝) 5-7 mm thick at the base tapering to ~2 mm, a little sinuous, shorter (they used to read as
    // 3-4 cm green rods poking far out of the leaves)
    const shoots = { dens: 6.5, t0: 0.2, t1: 1, ang: [12, 38], lenMode: 'abs', len: [0.35, 1.0], r: 0.42, rMin: 0.0024, rAbs: 0.0032, r1: 0.001, trop: 2.0, gnarl: 0.12, gnarlF: 1.4, seg: 0.1, up: 0.6 };
    T.youngR = [0.003, 0.016];   // r5: only the current-year shoots are green; 2-3 year wood is already grey-brown
    const l2 = { dens: 4.4, t0: 0.12, t1: 0.95, ang: [35, 72], lenMode: 'env', len: [0.4, 0.85], maxLen: 1.4, minLen: 0.3, r: 0.5, r1: 0.006, ...zig, trop: 0.15, stopOut: 1.25, next: shoots };
    T.branch(tr, { leader: true, leaderAng: 62, maxLen: 2.2, n: [2, 4], t0: 0.5, t1: 1, ang: [50, 86], rot: 150, lenMode: 'env', len: [0.8, 1.0], r: 0.72, rPow: 0.1, r1: 0.025, ...zig, trop: 0.08, stopOut: 1.3, taper: 0.65,
      onChild: (c) => { c.clump = c.tip(); }, next: l2 });
    // a second, older stem splitting low from the base
    const st2 = T.grow({ start: tr.at(0.25), dir: V(-lv.x * 0.7 + (T.r() - 0.5) * 0.4, 1, -lv.z * 0.7 + (T.r() - 0.5) * 0.4), len: H * 0.42, r0: 0.11, r1: 0.05, lvl: 1, parent: tr, pl0: tr.len * 0.25, ...zig, gnarl: 1.2, trop: 0.3, taper: 0.7 });
    st2.clump = st2.tip();
    T.branch(st2, { ...l2, dens: 2.6, t0: 0.3, leader: true, leaderAng: 50 });
    leafAll(T, [3], { t0: 0.1, t1: 1, spacing: 0.1, prob: 0.9, size: SZ('plum'), cells: ['plum'], mode: 'spray', ang: [35, 70], terminal: true, cup: 0.1, tint: tintFn(0.15, 0.05, 0.92) });
    leafAll(T, [2], { t0: 0.2, t1: 1, spacing: 0.13, prob: 0.8, size: SZ('plum'), cells: ['plum'], mode: 'spray', ang: [35, 70], cup: 0.1, tint: tintFn(0.15, 0.05, 0.92) });
    leafAll(T, [1], { t0: 0.4, t1: 1, spacing: 0.22, prob: 0.6, size: SZ('plum'), cells: ['plum'], mode: 'spray', ang: [40, 80], cup: 0.1, tint: tintFn(0.15, 0.05, 0.92) });
  },
  willow(T) {
    const H = T.H, b = T.base, L = T.leanDir;
    const ground = T.ground, waterY = T.waterY;
    T.setEnv({ c: [b.x + L.x * 1.7, b.y + H * 0.62, b.z + L.z * 1.7], rx: H * 0.5, rz: H * 0.5, ryT: H * 0.34, ryB: H * 0.52, lump: 0.2 });
    T.minBarkR = 0.008; T.bend = 0.45; T.hueVar = 0.05;
    const tr = makeTrunk(T, { dir: V(L.x * 0.55, 1, L.z * 0.55).normalize(), len: H * 0.33, r0: 0.28, r1: 0.2, gnarl: 0.3, gnarlF: 0.4, flare: 0.38, butt: 0.3, roots: 5, bump: 0.15, seg: 0.14 });
    surfaceRoots(T, tr, 4, 0.9, 0.08);
    T.windStart = H * 0.3; T.windRange = H * 0.5;
    T.branch(tr, { leader: true, leaderAng: 34, n: [5, 7], t0: 0.62, t1: 1, ang: [30, 56], rot: 140, lenMode: 'env', len: [0.68, 0.92], maxLen: H * 0.55, r: 0.74, rPow: 0.1, rMax: 0.78, r1: 0.025, trop: -0.1, tropRamp: true, gnarl: 0.65, gnarlF: 0.55, seg: 0.16, out: 0.65, leanBias: 0.35, steer: 0.45, stopOut: 1.06, taper: 0.62,
      onChild: (c) => { c.clump = c.tip(); },
      next: { dens: 2.8, t0: 0.15, t1: 0.96, ang: [35, 70], lenMode: 'env', len: [0.45, 0.85], maxLen: 2.6, minLen: 0.5, r: 0.55, r1: 0.006, trop: -0.28, tropRamp: true, flatDir: 0.4, gnarl: 0.6, gnarlF: 0.9, seg: 0.14, out: 0.4, inward: -0.3, stopOut: 1.03, taper: 0.7,
        next: { dens: 3.4, t0: 0.2, t1: 1, ang: [30, 60], lenMode: 'abs', len: [0.3, 0.7], r: 0.5, r1: 0.002, trop: -0.5, seg: 0.1, noRender: true } } });
    // 柳丝: long pendulous whips (2-5.5 m) on gravity curves, ending 0.3-1 m above the water (head room over paths)
    const P = V(0, 0, 0), Tg = V(0, 0, 0), O = V(0, 0, 0), D = V(0, 0, 0);
    const parents = T.stems.filter((s) => (s.lvl === 1 || s.lvl === 2) && !s.isRoot);
    const CELLS4 = ['willowA', 'willowB', 'willowC', 'willowD'];
    const wtint = (r) => { const v = 0.84 + r() * 0.2, h = (r() - 0.5) * 0.08; return [v * (0.97 + h), v * 0.95, v * (1.0 - h * 0.6)]; };
    for (const ps of parents) {
      const n = Math.round(ps.len * (ps.lvl === 2 ? 11 : 5));
      for (let k = 0; k < n; k++) {
        const t = ps.lvl === 2 ? T.r.range(0.06, 1) : T.r.range(0.35, 1);
        ps.at(t, P); if (P.y - b.y < 2.6) continue;
        ps.tan(t, Tg); T.outward(P, O);
        D.copy(Tg).multiplyScalar(0.35).addScaledVector(O, 0.8); D.y = Math.max(D.y, 0) + T.r.range(0.05, 0.4);
        D.x += (T.r() - 0.5) * 0.5; D.z += (T.r() - 0.5) * 0.5; D.normalize();
        const rep = CELLS.willowA.m * T.r.range(0.92, 1.08), m = 4, step = rep / m;
        const endAbove = T.r.range(0.3, 1.0), maxLen = T.r() < 0.35 ? T.r.range(2.0, 3.6) : T.r.range(4.0, 5.6);   // layered curtain: some shorter whips
        const pts = [P.clone()], q = P.clone(), d = D.clone(), sd = T.r() * 100;
        let len = 0;
        for (let i = 0; i < 60; i++) {
          d.y -= step * 3.0;
          d.x += O.x * step * 0.06 + (T.r() - 0.5) * step * 0.25; d.z += O.z * step * 0.06 + (T.r() - 0.5) * step * 0.25;
          if (d.y < -0.2) { d.x *= 0.82; d.z *= 0.82; }   // hangs plumb once it falls
          d.normalize();
          q.addScaledVector(d, step); len += step;
          const over = T.isWater(q.x, q.z);
          const stopY = over ? waterY + endAbove : ground(q.x, q.z) + 2.25 + endAbove;
          if (T.blocked(q.x, q.y, q.z)) break;
          pts.push(q.clone());
          if (q.y <= stopY || len >= maxLen) break;
        }
        void sd;
        if (len < 1.2) continue;
        const w0 = T.windAt(ps, t * ps.len) + 0.05;
        T.ribbons.push({ pts, width: T.r.range(0.13, 0.19), cells: CELLS4, cellOff: T.r.int(0, 3), repeat: rep, perRep: m,
          twist0: T.r.range(-0.7, 0.7), twist: T.r.range(-0.35, 0.35), out: O.clone(), w0, wk: 0.15, tint: wtint(T.r) });
      }
    }
    // the arching upper shoots carry drooping leaf sprays (crown fill above the curtain)
    for (const s of T.stems) if (s.lvl === 3 && !s.isRoot) T.sprays(s, { t0: 0.1, t1: 1, spacing: 0.2, prob: 0.9, size: SZ('willowSpray'), cells: ['willowSpray'], mode: 'spray', ang: [10, 40], axisDown: 0.9, terminal: true, cup: 0.08, tint: tintFn(0.14, 0.05, 0.97), droop: 0.2 });
    T.customNormal = (lf, out) => {
      T.envNormal(lf.p, out);
      const O2 = T.outward(lf.p, V(0, 0, 0));
      out.multiplyScalar(0.45).addScaledVector(O2, 0.55); out.y += 0.15;
      return out.normalize();
    };
  },
  crabapple(T) {   // 西府海棠: narrow, upright vase of ascending limbs
    const H = T.H, b = T.base;
    T.setEnv({ c: [b.x, b.y + H * 0.6, b.z], rx: H * 0.28, rz: H * 0.26, ryT: H * 0.4, ryB: H * 0.36, lump: 0.2 });
    T.minBarkR = 0.005; T.bend = 0.6;
    const tr = makeTrunk(T, { dir: V((T.r() - 0.5) * 0.1, 1, (T.r() - 0.5) * 0.1), len: H * 0.2, r0: 0.11, r1: 0.085, gnarl: 0.25, flare: 0.25, butt: 0.15, roots: 4, bump: 0.05 });
    T.windStart = H * 0.25; T.windRange = H * 0.8;
    T.branch(tr, { leader: true, leaderAng: 10, n: [4, 6], t0: 0.75, t1: 1, ang: [12, 26], rot: 140, lenMode: 'env', len: [0.8, 0.98], r: 0.72, rPow: 0.1, r1: 0.012, trop: 0.25, gnarl: 0.3, seg: 0.18, steer: 0.6, stopOut: 1.05, out: 0.05, taper: 0.75,
      onChild: (c) => { c.clump = c.at(0.8); },
      next: { dens: 3.4, t0: 0.15, t1: 0.96, ang: [22, 45], lenMode: 'env', len: [0.35, 0.7], maxLen: 1.2, minLen: 0.25, r: 0.5, r1: 0.004, trop: 0.35, gnarl: 0.4, seg: 0.13, stopOut: 1.04, steer: 0.8,
        next: { dens: 4, t0: 0.15, t1: 1, ang: [25, 50], lenMode: 'abs', len: [0.15, 0.35], r: 0.5, r1: 0.002, trop: 0.3, seg: 0.1, noRender: true } } });
    leafAll(T, [2, 3], { t0: 0.1, t1: 1, spacing: 0.1, prob: 0.95, size: SZ('crabapple'), cells: ['crabapple'], mode: 'spray', ang: [20, 50], terminal: true, cup: 0.1, axisUp: 0.3, tint: tintFn(0.15, 0.05, 0.95) });
    leafAll(T, [1], { t0: 0.4, t1: 1, spacing: 0.22, prob: 0.8, size: SZ('crabapple', 0.85, 1.0), cells: ['crabapple'], mode: 'spray', ang: [20, 50], cup: 0.1, tint: tintFn(0.15, 0.05, 0.95) });
  },
  pomegranate(T) {   // 石榴: several twisted stems, rounded twiggy crown, orange-red flowers
    const H = T.H, b = T.base;
    T.setEnv({ c: [b.x, b.y + H * 0.58, b.z], rx: H * 0.42, rz: H * 0.4, ryT: H * 0.38, ryB: H * 0.36, lump: 0.25 });
    T.minBarkR = 0.005; T.bend = 0.6;
    T.windStart = H * 0.3; T.windRange = H * 0.7;
    const k = T.r.int(3, 4);
    for (let i = 0; i < k; i++) {
      const d = multiDir(T, i, k, 14, 30);
      const st = makeTrunk(T, { start: V(b.x + d.x * 0.1, b.y, b.z + d.z * 0.1), dir: d, len: H * T.r.range(0.42, 0.55), r0: T.r.range(0.045, 0.065), r1: 0.025, gnarl: 0.6, gnarlF: 0.7, flute: 0.14, fluteN: 3, twist: 3.0, flare: 0.15, butt: 0.0, bump: 0.08, multi: true });
      T.branch(st, { dens: 4.2, t0: 0.3, t1: 1, ang: [25, 55], lenMode: 'env', len: [0.55, 0.92], r: 0.6, r1: 0.005, trop: 0.12, gnarl: 0.55, out: 0.4, steer: 0.7, stopOut: 1.05, seg: 0.12,
        onChild: (c) => { c.clump = c.at(0.8); },
        next: { dens: 6, t0: 0.12, t1: 1, ang: [28, 60], lenMode: 'env', len: [0.3, 0.65], maxLen: 0.9, minLen: 0.18, r: 0.5, r1: 0.0025, trop: 0.1, stopOut: 1.04, seg: 0.1, gnarl: 0.5,
          next: { dens: 4.5, t0: 0.15, t1: 1, ang: [28, 55], lenMode: 'abs', len: [0.12, 0.3], r: 0.5, r1: 0.002, trop: 0.2, seg: 0.1, noRender: true } } });
    }
    T.trunkR = 0.2;
    leafAll(T, [2, 3], { t0: 0.1, t1: 1, spacing: 0.085, prob: 0.95, size: SZ('pomegranateA'), cells: ['pomegranateA', 'pomegranateB', 'pomegranateB'], mode: 'spray', ang: [30, 70], terminal: true, cup: 0.1, tint: tintFn(0.14, 0.05, 0.95) });
    leafAll(T, [1], { t0: 0.35, t1: 1, spacing: 0.18, prob: 0.8, size: SZ('pomegranateB', 0.85, 1.0), cells: ['pomegranateB'], mode: 'spray', ang: [30, 70], cup: 0.1, tint: tintFn(0.14, 0.05, 0.95) });
  },
  loquat(T) {   // 枇杷: stout tiered whorls, big leathery leaves crowded in terminal rosettes
    const H = T.H, b = T.base;
    T.setEnv({ c: [b.x, b.y + H * 0.55, b.z], rx: H * 0.44, rz: H * 0.42, ryT: H * 0.42, ryB: H * 0.4, lump: 0.18 });
    T.minBarkR = 0.008; T.bend = 0.65;
    const tr = makeTrunk(T, { dir: V((T.r() - 0.5) * 0.1, 1, (T.r() - 0.5) * 0.1), len: H * 0.22, r0: 0.16, r1: 0.12, gnarl: 0.2, flare: 0.3, butt: 0.2, roots: 4, bump: 0.05 });
    T.windStart = H * 0.2; T.windRange = H * 0.7;
    T.branch(tr, { n: [3, 4], t0: 0.5, t1: 0.75, ang: [50, 70], rot: 140, lenMode: 'env', len: [0.75, 0.95], r: 0.55, rPow: 0.1, r1: 0.015, trop: 0.25, gnarl: 0.25, seg: 0.2, steer: 0.5, stopOut: 1.05, out: 0.35, taper: 0.7,
      onChild: (c) => { c.clump = c.at(0.8); },
      next: { dens: 3.0, t0: 0.2, t1: 0.96, ang: [35, 62], lenMode: 'env', len: [0.4, 0.8], maxLen: 1.4, minLen: 0.3, r: 0.55, r1: 0.008, trop: 0.35, gnarl: 0.3, seg: 0.16, steer: 0.6, stopOut: 1.04,
        next: { dens: 3.4, t0: 0.25, t1: 1, ang: [30, 58], lenMode: 'abs', len: [0.2, 0.5], r: 0.6, r1: 0.006, trop: 0.4, seg: 0.12, stopOut: 1.08 } } });
    T.branch(tr, { leader: true, leaderAng: 8, n: [4, 5], t0: 0.85, t1: 1, ang: [35, 55], rot: 140, lenMode: 'env', len: [0.8, 0.98], r: 0.7, rPow: 0.1, r1: 0.02, trop: 0.2, gnarl: 0.25, seg: 0.2, steer: 0.5, stopOut: 1.05, out: 0.25, taper: 0.7,
      onChild: (c) => { c.clump = c.at(0.8); },
      next: { dens: 3.0, t0: 0.2, t1: 0.96, ang: [35, 62], lenMode: 'env', len: [0.4, 0.8], maxLen: 1.6, minLen: 0.3, r: 0.55, r1: 0.008, trop: 0.35, gnarl: 0.3, seg: 0.16, steer: 0.6, stopOut: 1.04,
        next: { dens: 3.4, t0: 0.25, t1: 1, ang: [30, 58], lenMode: 'abs', len: [0.2, 0.5], r: 0.6, r1: 0.006, trop: 0.4, seg: 0.12, stopOut: 1.08 } } });
    for (const s of T.stems) if (s.lvl >= 2 && !s.isRoot) T.sprays(s, { t0: 0.35, t1: 1, spacing: 0.17, prob: 0.92, size: SZ('loquat'), cells: ['loquat'], mode: 'spray', ang: [10, 50], terminal: true, cup: 0.12, axisUp: 0.4, tint: tintFn(0.12, 0.04, 0.95), droop: 0.12 });
  },
  wintersweet(T) {   // 蜡梅: multi-stemmed shrub-tree, ascending and arching
    const H = T.H, b = T.base;
    T.setEnv({ c: [b.x, b.y + H * 0.56, b.z], rx: H * 0.5, rz: H * 0.46, ryT: H * 0.44, ryB: H * 0.44, lump: 0.22 });
    T.minBarkR = 0.005; T.bend = 0.6;
    T.windStart = 0.5; T.windRange = H;
    const k = T.r.int(6, 9);
    for (let i = 0; i < k; i++) {
      const d = multiDir(T, i, k, 8, 32);
      const st = makeTrunk(T, { start: V(b.x + d.x * 0.15, b.y, b.z + d.z * 0.15), dir: d, len: H * T.r.range(0.55, 0.85), r0: T.r.range(0.025, 0.045), r1: 0.012, gnarl: 0.35, flare: 0.1, butt: 0.0, bump: 0.04, multi: true, trop: -0.05 });
      T.branch(st, { dens: 3.0, t0: 0.3, t1: 1, ang: [25, 55], lenMode: 'env', len: [0.4, 0.8], maxLen: 1.0, r: 0.55, r1: 0.003, trop: 0.05, gnarl: 0.4, out: 0.3, steer: 0.7, stopOut: 1.04, seg: 0.12,
        next: { dens: 4, t0: 0.15, t1: 1, ang: [28, 55], lenMode: 'abs', len: [0.12, 0.3], r: 0.5, r1: 0.002, trop: 0.1, seg: 0.1, noRender: true } });
    }
    T.trunkR = 0.22;
    leafAll(T, [1, 2], { t0: 0.15, t1: 1, spacing: 0.075, prob: 0.92, size: SZ('wintersweet'), cells: ['wintersweet'], mode: 'spray', ang: [30, 70], terminal: true, cup: 0.12, tint: tintFn(0.15, 0.05, 0.95) });
    leafAll(T, [0], { t0: 0.55, t1: 1, spacing: 0.2, prob: 0.7, size: SZ('wintersweet', 0.85, 1.0), cells: ['wintersweet'], mode: 'spray', ang: [30, 70], cup: 0.12, tint: tintFn(0.15, 0.05, 0.95) });
  },
  pine(T, opts = {}) { conifer(T, { ...opts, kind: 'pine' }); },
  podocarpus(T, opts = {}) { conifer(T, { ...opts, kind: 'podocarpus' }); },
};

// ------------------------------------------------------------------ cloud-pruned conifers (黑松 / 罗汉松)
// A pad is a small "cloud" of 2-4 overlapping flattened ellipsoid lobes; each lobe bends its own
// needle-card normals (soft billowing cushions), branchlets fan out underneath.
const hs0 = (p) => Math.abs(Math.sin(p.x * 12.9898 + p.y * 78.233 + p.z * 37.719) * 43758.5453) % 1;   // position hash
function addPad(T, parent, c, rx, ry, rz, ax, o) {
  const az = V(-ax.z, 0, ax.x);
  const lobes = [{ c: c.clone(), rx, ry, rz }];
  const nl = o.lobes ?? T.r.int(3, 5);
  for (let i = 0; i < nl; i++) {
    const a = T.r() * Math.PI * 2, d = T.r.range(0.38, 0.62), s = T.r.range(0.5, 0.74);
    lobes.push({ c: c.clone().addScaledVector(ax, Math.cos(a) * rx * d).addScaledVector(az, Math.sin(a) * rz * d).add(V(0, T.r.range(-0.25, 0.2) * ry, 0)), rx: rx * s, ry: ry * T.r.range(0.7, 0.95), rz: rz * s });
  }
  const pads = lobes.map((l) => ({ c: l.c, rx: l.rx, ry: l.ry, rz: l.rz, ax: ax.clone(), az, aoMul: o.aoMul ?? 1 }));
  T.pads.push(...pads);
  const tipW = T.windAt(parent, parent.len);
  if (o.podo) return addPadPodo(T, parent, pads, ax, az, tipW, o);
  const P0 = parent.tip(V(0, 0, 0));
  // branchlets fanning toward every lobe (visible structure under the cushion)
  for (const pd of pads) {
    const nb = o.branchlets ?? 3;
    for (let k = 0; k < nb; k++) {
      const tgt = pd.c.clone().addScaledVector(ax, (T.r() - 0.5) * pd.rx * 1.2).addScaledVector(az, (T.r() - 0.5) * pd.rz * 1.2);
      tgt.y = pd.c.y - pd.ry * 0.35;
      const dir = tgt.clone().sub(P0); const L = dir.length(); if (L < 0.1) continue; dir.normalize();
      const bl = T.grow({ start: P0.clone(), dir, len: L * T.r.range(...(o.blLen || [0.85, 1.1])), r0: Math.min(parent.rad[parent.rad.length - 2] * 0.55, o.blR ?? 0.025), r1: 0.005, lvl: parent.lvl + 1, parent, pl0: parent.pl0 + parent.len, seg: 0.1, gnarl: 0.7, gnarlF: 1.3 });
      // fix1 (V3a, black pine too): from below the pads showed long needle-sharp branchlet tips poking out of the cushion
      // (pavilion view). Reshaped AFTER growth (the tree's random stream is unchanged): cut back to ~78 % so the end
      // stays inside its lobe, and blunt (a pruned branch end, not a 5 mm point). (A staggered start was tried: the
      // re-routed branchlets crossed under the pads as long spikes - reverted.)
      if (!o.podo && bl.pts.length >= 2) {
        const keepL = bl.len * 0.78;
        let i = 1; while (i < bl.cum.length - 1 && bl.cum[i] < keepL) i++;
        bl.pts = bl.pts.slice(0, i + 1); bl.rad = bl.rad.slice(0, i + 1);
        const n = bl.pts.length, r0 = bl.rad[0];
        for (let k = 0; k < n; k++) bl.rad[k] = lerp(r0, Math.max(0.01, r0 * 0.55), k / Math.max(1, n - 1));
        bl.finish(); bl.capEnd = true;   // domed pruning-cut cap (mesh.js)
        // ... and the branchlet BEARS needle brushes along its outer half (a cut-back stub alone read as a bundle of sticks
        // from below); drawn from their own random stream so the pine's shape stays exactly as before
        const rs = T.r; T.r = rng(9000 + Math.floor(hs0(tgt) * 1e6));
        try { T.sprays(bl, { t0: 0.4, t1: 1, spacing: 0.11, prob: 0.92, size: o.sideSize, cells: o.sideCells, mode: 'up', ang: [35, 75], axisUp: 0.25, terminal: true, tint: o.tint, droop: 0.02, cup: o.fold ?? 0.04, pad: pd, wind: tipW + 0.05 }); } finally { T.r = rs; }
      }
      if (bl.pruned && bl.len < 0.3) T.stems.pop();
    }
  }
  // needle cards on lobe surfaces (dense on top, sparse below; skip points buried in other lobes)
  const P = V(0, 0, 0), A = V(0, 0, 0), NH = V(0, 0, 0);
  for (const pd of pads) {
    const area = Math.PI * pd.rx * pd.rz;
    const n = Math.round(area * (o.density ?? 40) + 6);
    for (let i = 0; i < n; i++) {
      let y = lerp(-0.6, 1, Math.pow(T.r(), 0.6));
      if (y < -0.1 && T.r() < 0.4) y = -y * 0.6;
      const ph = T.r() * Math.PI * 2, hr = Math.sqrt(Math.max(0, 1 - y * y));
      const k = T.r.range(0.82, 1.02);
      const lx = Math.cos(ph) * hr * k, lz = Math.sin(ph) * hr * k, ly = y * k;
      P.copy(pd.c).addScaledVector(ax, lx * pd.rx).addScaledVector(az, lz * pd.rz); P.y += ly * pd.ry;
      let buried = false;
      for (const q of pads) {
        if (q === pd) continue;
        const v = P.clone().sub(q.c);
        const e = Math.hypot(v.dot(ax) / q.rx, v.y / q.ry, v.dot(az) / q.rz);
        if (e < 0.86) { buried = true; break; }
      }
      if (buried && T.r() < 0.85) continue;
      NH.copy(ax).multiplyScalar(lx / pd.rx).addScaledVector(az, lz / pd.rz); NH.y += ly / pd.ry; NH.normalize();
      const NHc = NH.clone(); // tilt cards irregularly: tufts stand at all angles, the cushion gets depth
      NH.x += (T.r() - 0.5) * 0.9; NH.y += (T.r() - 0.5) * 0.5; NH.z += (T.r() - 0.5) * 0.9; NH.normalize();
      A.copy(ax).multiplyScalar(lx).addScaledVector(az, lz); A.y = 0;
      if (A.lengthSq() < 1e-4) A.set(T.r() - 0.5, 0, T.r() - 0.5);
      A.normalize(); A.addScaledVector(NH, -A.dot(NH)); A.y += 0.15; A.normalize();
      const top = NHc.y > 0.45 && T.r() < 0.8;
      const h = top ? T.r.range(o.topSize[0], o.topSize[1]) : T.r.range(o.sideSize[0], o.sideSize[1]);
      const start = P.clone().addScaledVector(A, -h * 0.5);
      T.addLeaf(start, A.clone(), { size: [h, h], cells: top ? o.topCells : o.sideCells, nh: NH, pad: pd, wind: tipW + 0.05, droop: 0.02, tint: o.tint, mode: 'normal', cup: o.fold ?? 0.04 }, null, 0);
    }
  }
  return pads;
}

// fix1 (V3a, 罗汉松): the pad foliage is BORNE ON the branchlets. Lobe-shell cards first (counted per lobe: blockFn
// drops the cards of lobes that run into a wall / path clearance); then ONE branchlet per lobe that kept its foliage,
// starting at staggered points along the limb end (no starburst of spikes from one node) and ending inside the lobe,
// clothed along its outer half with spray cards (true-leaf shoots). A pad that lost most of its cards returns null and
// the caller removes its limb (no bare limb ending in a spike).
function addPadPodo(T, parent, pads, ax, az, tipW, o) {
  const leaves0 = T.leaves.length;
  const P = V(0, 0, 0), A = V(0, 0, 0), NH = V(0, 0, 0);
  const kept = pads.map(() => 0), tried = pads.map(() => 0);
  pads.forEach((pd, pi) => {
    const area = Math.PI * pd.rx * pd.rz;
    const n = Math.round(area * (o.density ?? 40) + 6);
    for (let i = 0; i < n; i++) {
      let y = lerp(-0.6, 1, Math.pow(T.r(), 0.6));
      if (y < -0.1 && T.r() < 0.4) y = -y * 0.6;
      const ph = T.r() * Math.PI * 2, hr = Math.sqrt(Math.max(0, 1 - y * y));
      const k = T.r.range(0.82, 1.02);
      const lx = Math.cos(ph) * hr * k, lz = Math.sin(ph) * hr * k, ly = y * k;
      P.copy(pd.c).addScaledVector(ax, lx * pd.rx).addScaledVector(az, lz * pd.rz); P.y += ly * pd.ry;
      let buried = false;
      for (const q of pads) {
        if (q === pd) continue;
        const v = P.clone().sub(q.c);
        if (Math.hypot(v.dot(ax) / q.rx, v.y / q.ry, v.dot(az) / q.rz) < 0.86) { buried = true; break; }
      }
      if (buried && T.r() < 0.85) continue;
      NH.copy(ax).multiplyScalar(lx / pd.rx).addScaledVector(az, lz / pd.rz); NH.y += ly / pd.ry; NH.normalize();
      const NHc = NH.clone();
      NH.x += (T.r() - 0.5) * 0.9; NH.y += (T.r() - 0.5) * 0.5; NH.z += (T.r() - 0.5) * 0.9; NH.normalize();
      A.copy(ax).multiplyScalar(lx).addScaledVector(az, lz); A.y = 0;
      if (A.lengthSq() < 1e-4) A.set(T.r() - 0.5, 0, T.r() - 0.5);
      A.normalize(); A.addScaledVector(NH, -A.dot(NH)); A.y += 0.15; A.normalize();
      const top = NHc.y > 0.45 && T.r() < 0.8;
      const h = top ? T.r.range(o.topSize[0], o.topSize[1]) : T.r.range(o.sideSize[0], o.sideSize[1]);
      const start = P.clone().addScaledVector(A, -h * 0.5);
      const nb = T.leaves.length;
      T.addLeaf(start, A.clone(), { size: [h, h], cells: top ? o.topCells : o.sideCells, nh: NH, pad: pd, wind: tipW + 0.05, droop: 0.02, tint: o.tint, mode: 'normal', cup: o.fold ?? 0.04 }, null, 0);
      tried[pi]++; if (T.leaves.length > nb) kept[pi]++;
    }
  });
  const kAll = kept.reduce((a, b) => a + b, 0), tAll = tried.reduce((a, b) => a + b, 0);
  if (kAll < 0.3 * tAll) {   // pad mostly blocked: no pad, no bare structure
    T.leaves.length = leaves0;
    for (const pd of pads) { const i = T.pads.indexOf(pd); if (i >= 0) T.pads.splice(i, 1); }
    return null;
  }
  const Q = V(0, 0, 0);
  pads.forEach((pd, pi) => {
    if (kept[pi] < 0.4 * tried[pi] || kept[pi] < 3) return;
    const t = T.r.range(0.74, 0.97);
    const S0 = parent.at(t, V(0, 0, 0));
    Q.copy(pd.c).addScaledVector(ax, (T.r() - 0.5) * pd.rx * 0.6).addScaledVector(az, (T.r() - 0.5) * pd.rz * 0.6); Q.y = pd.c.y - pd.ry * 0.2;
    const dir = Q.clone().sub(S0); const L = dir.length(); if (L < 0.12) return; dir.normalize();
    const bl = T.grow({ start: S0, dir, len: L * T.r.range(0.6, 0.78), r0: Math.min(parent.radAt(t) * 0.5, o.blR ?? 0.009), r1: 0.0045, lvl: parent.lvl + 1, parent, pl0: parent.pl0 + t * parent.len, seg: 0.08, gnarl: 0.5, gnarlF: 1.3 });
    if (bl.pruned && bl.len < 0.12) { T.stems.pop(); return; }
    bl.tParent = t;
    T.sprays(bl, { t0: 0.42, t1: 1, spacing: 0.085, prob: 0.95, size: o.sideSize, cells: o.sideCells, mode: 'up', ang: [35, 75], axisUp: 0.25, terminal: true, tint: o.tint, droop: 0.02, cup: o.fold ?? 0.04, pad: pd, wind: tipW + 0.05 });
  });
  return pads;
}

function conifer(T, opts) {
  const isPine = opts.kind === 'pine';
  const H = T.H, b = T.base;
  const cliff = !!opts.cliff;
  T.minBarkR = 0.006; T.bend = 0.82;
  if (isPine) T.youngR = [0.012, 0.1];   // r5: the upper trunk and the limbs turn red-brown (thin flaking bark), the old base stays charcoal
  const L = T.leanDir, la = T.leanAmt;
  const s = H / (isPine ? 7 : 3);
  let tdir;
  if (cliff) tdir = V(L.x * 0.98, 0.14, L.z * 0.98).normalize();
  else tdir = V(L.x * la * 1.1 + (T.r() - 0.5) * 0.15, 1, L.z * la * 1.1 + (T.r() - 0.5) * 0.15).normalize();
  const tr = makeTrunk(T, {
    dir: tdir, len: cliff ? H * 1.3 : H * (isPine ? 0.88 : 0.85), r0: isPine ? (cliff ? 0.18 : 0.25) : 0.12, r1: isPine ? 0.06 : 0.035,
    gnarl: isPine ? (cliff ? 0.3 : 0.55) : 0.4, gnarlF: 0.3, trop: cliff ? 0.11 : (isPine ? -0.04 : 0.05), tropRamp: cliff, seg: 0.13, flare: 0.32, butt: 0.28, roots: 4, bump: isPine ? 0.16 : 0.09, taper: 0.8,
  });
  T.windStart = 1.0; T.windRange = H;
  const topCells = isPine ? ['pineTop'] : ['podocarpus'];
  const sideCells = isPine ? ['pineSide'] : ['podocarpus'];
  const padOpts = { topCells: isPine ? ['pineTop', 'pineTop', 'pineSide'] : topCells, sideCells: isPine ? ['pineTop', 'pineSide'] : sideCells, topSize: isPine ? SZ('pineTop', 0.85, 1.1) : SZ('podocarpus', 0.9, 1.1), sideSize: isPine ? SZ('pineSide', 0.85, 1.1) : SZ('podocarpus', 0.85, 1.05), density: isPine ? 70 : 80, tint: tintFn(0.26, 0.05, 1.0), blR: isPine ? 0.035 : 0.009, branchlets: isPine ? 3 : 2, fold: isPine ? 0 : 0.08, blLen: isPine ? null : [0.55, 0.8], podo: !isPine };   // r6 h8: podocarpus branchlets end INSIDE the pad (bare spikes poked out)
  const avoid = opts.avoid ? V(opts.avoid[0], 0, opts.avoid[1]) : null;
  // limbs in irregular tiers (lowest limbs longest, often drooping then turning up)
  const nL = cliff ? 5 : isPine ? 6 : 5;
  const ts = [];
  for (let i = 0; i < nL; i++) ts.push(lerp(opts.firstLimb ?? (cliff ? 0.28 : (isPine ? 0.26 : 0.3)), 0.9, (i + T.r() * 0.7) / nL));
  const az0 = T.r() * Math.PI * 2;
  const P = V(0, 0, 0), Tg = V(0, 0, 0);
  for (let i = 0; i < nL; i++) {
    const t = ts[i];
    tr.at(t, P); tr.tan(t, Tg);
    const az = az0 + i * 2.4 + (T.r() - 0.5) * 0.8;
    let dir = V(Math.cos(az), -0.25 + T.r() * 0.15, Math.sin(az));
    if (cliff) { // alternate left / right of the cantilevered trunk, nearly horizontal
      const side = V(-Tg.z, 0, Tg.x).normalize().multiplyScalar(i % 2 ? 1 : -1);
      dir = side.multiplyScalar(0.95).addScaledVector(V(L.x, 0, L.z), 0.35); dir.y = -0.12 + T.r() * 0.14;
    }
    dir.normalize();
    let len = lerp(isPine ? 2.4 : 0.95, isPine ? 0.9 : 0.4, t) * T.r.range(0.8, 1.2) * (isPine ? s : 1);
    if (cliff) len = lerp(1.7, 0.9, t) * T.r.range(0.85, 1.15);
    if (avoid) {
      const tip = P.clone().addScaledVector(dir, len);
      if (Math.hypot(tip.x - avoid.x, tip.z - avoid.z) < opts.avoidR) {
        dir.x = -dir.x; dir.z = -dir.z;
        if (Math.hypot(P.x + dir.x * len - avoid.x, P.z + dir.z * len - avoid.z) < opts.avoidR) len *= 0.45;
      }
    }
    const limb = T.grow({ start: P.clone(), dir, len, r0: tr.radAt(t) * 0.55, r1: isPine ? 0.035 : 0.018, lvl: 1, parent: tr, pl0: tr.pl0 + t * tr.len, seg: 0.1, gnarl: 0.65, gnarlF: 0.8, trop: 0.45, tropRamp: true, taper: 0.8 });
    if (limb.pruned && limb.len < 0.7) { T.stems.pop(); continue; }   // limb would run into a wall / building: leave it out
    const rx = (isPine ? lerp(1.45, 0.85, t) * s : lerp(0.7, 0.45, t)) * T.r.range(0.85, 1.15) * (cliff ? 0.9 : 1);
    const ry = isPine ? T.r.range(0.26, 0.36) : T.r.range(0.22, 0.3);
    const tip = limb.tip(V(0, 0, 0));
    const hd = V(dir.x, 0, dir.z).normalize();
    const padRes = addPad(T, limb, tip.clone().add(V(0, ry * 0.3, 0)), rx, ry, rx * T.r.range(0.72, 0.92), hd, { ...padOpts, aoMul: 0.78 + 0.22 * t });
    if (!padRes) { const li = T.stems.indexOf(limb); if (li >= 0) T.stems.splice(li, 1); continue; }   // fix1: pad blocked -> no bare limb
    if (isPine && T.r() < 0.6 && len > 1.0) {
      const t2 = T.r.range(0.42, 0.62);
      const p2 = limb.at(t2, V(0, 0, 0));
      const sd = V(-hd.z, 0, hd.x).multiplyScalar(T.r() < 0.5 ? 1 : -1).addScaledVector(hd, 0.5).normalize(); sd.y = -0.08;
      const l2 = T.grow({ start: p2, dir: sd, len: len * T.r.range(0.38, 0.55), r0: limb.radAt(t2) * 0.6, r1: 0.02, lvl: 2, parent: limb, pl0: limb.pl0 + t2 * limb.len, seg: 0.1, gnarl: 0.6, trop: 0.45, tropRamp: true });
      if (l2.pruned && l2.len < 0.5) { T.stems.pop(); } else {
      const rx2 = rx * T.r.range(0.55, 0.75);
      addPad(T, l2, l2.tip(V(0, 0, 0)).add(V(0, 0.1, 0)), rx2, ry * 0.85, rx2 * 0.85, V(sd.x, 0, sd.z).normalize(), { ...padOpts, aoMul: 0.74 + 0.2 * t, lobes: T.r.int(1, 2) });
      }
    }
  }
  const top = tr.tip(V(0, 0, 0));
  const tg = tr.tan(1, V(0, 0, 0)); const hd = V(tg.x, 0, tg.z); if (hd.lengthSq() < 1e-4) hd.set(1, 0, 0); hd.normalize();
  addPad(T, tr, top.add(V(0, isPine ? 0.15 : 0.1, 0)), isPine ? 0.95 * s : 0.46, isPine ? 0.55 : 0.36, isPine ? 0.85 * s : 0.42, hd, { ...padOpts, aoMul: 1 });
  let minY = 1e9, maxY = -1e9, cx = 0, cz = 0;
  for (const p of T.pads) { minY = Math.min(minY, p.c.y - p.ry); maxY = Math.max(maxY, p.c.y + p.ry); cx += p.c.x; cz += p.c.z; }
  cx /= T.pads.length; cz /= T.pads.length;
  T.setEnv({ c: [cx, (minY + maxY) / 2, cz], rx: isPine ? 2.6 * s : 1.1, ryT: (maxY - minY) / 2 + 0.4, ryB: (maxY - minY) / 2 + 0.4, lump: 0.1 });
  T.barkAO = (p) => {
    let ao = 1;
    for (const pd of T.pads) {
      const dx = p.x - pd.c.x, dz = p.z - pd.c.z, dy = p.y - pd.c.y;
      const hd2 = Math.hypot(dx, dz) / (Math.max(pd.rx, pd.rz) * 1.1);
      if (hd2 < 1 && dy < 0.2 && dy > -1.6) ao *= lerp(0.55, 1, smoothstep(0.2, 1.0, hd2) + smoothstep(-0.3, -1.6, dy) * 0.5);
    }
    return clamp(ao, 0.3, 1);
  };
}

// ------------------------------------------------------------------ public
/**
 * Build one tree skeleton. spec: { sp, pos:[x,z], height, lean, baseY, variant, cliff, avoid, avoidR, seed }
 */
export function growTree(ctx, spec, idx) {
  const { layout } = ctx;
  const [x, z] = spec.pos;
  const gy = spec.baseY ?? layout.groundHeight(x, z);
  const T = new TreeBuilder({
    sp: spec.sp, H: spec.height, seed: spec.seed ?? (1000 + idx * 7919 + Math.round(x * 31 + z * 17)), pos: [x, gy, z], lean: spec.lean,
    ground: (px, pz) => layout.groundHeight(px, pz), waterY: layout.WATER_Y, isWater: (px, pz) => layout.isInPond(px, pz),
  });
  if (spec.blockFn) T.blockFn = spec.blockFn;
  const fn = BUILDERS[spec.sp];
  if (!fn) throw new Error('unknown tree species ' + spec.sp);
  fn(T, spec);
  T.bareFixed = spec.noBareFix ? 0 : clotheBareTails(T);
  return T;
}

/**
 * fix2 (V3b): a limb whose last side shoot / leaf sits far below its tip ended in a bare, smooth, tapering spike (the
 * orange maple right of 留云亭: the top ~1 m of its leader, whose upper shoots had been skipped as 'inward' or pruned;
 * 169 such tails > 0.3 m in the garden, mostly limb ends of the big crowns). A live limb always ends in shoots and
 * leaves: grow the missing side shoots on every bare tail > 0.45 m with the stem's own branch options and its levels'
 * leaf options (recorded by TreeBuilder.branch / sprays), from a SEPARATE random stream so that every other stem and
 * leaf of the tree keeps its exact shape. Pad trees (pine / podocarpus) and willows (ribbons) are left alone; cut
 * (pruned), broken and dead stems keep their capped ends.
 */
function clotheBareTails(T) {
  if ((T.pads && T.pads.length) || (T.ribbons && T.ribbons.length) || !T._spr) return 0;
  const lastT = new Map();
  for (const lf of T.leaves) if (lf.stem && lf.t != null) lastT.set(lf.stem, Math.max(lastT.get(lf.stem) ?? 0, lf.t));
  for (const c of T.stems) if (c.parent) lastT.set(c.parent, Math.max(lastT.get(c.parent) ?? 0, c.tParent ?? 0));
  const cand = T.stems.filter((s) => s.lvl >= 1 && s._br && !s.isRoot && !s.noRender && !s.hasLeader && !s.pruned && !s.dead && !s.broken && !s.whip
    && s.rad[0] >= T.minBarkR && (1 - (lastT.get(s) ?? 0)) * s.len > 0.45);
  if (!cand.length) return 0;
  const rMain = T.r;
  T.r = rng(((T.seed * 2654435761) ^ 0x5bd1e995) >>> 0 || 7);
  const n0 = T.stems.length, nL0 = T.leaves.length;
  try {
    for (const s of cand) {
      const o = s._br, tl = lastT.get(s) ?? 0;
      const span0 = Math.max(0.3, ((o.t1 ?? 1) - (o.t0 ?? 0)) * s.len);
      const dens = o.dens ?? (Array.isArray(o.n) ? (o.n[0] + o.n[1]) / 2 : (o.n ?? 3)) / span0;
      const t0 = Math.min(0.9, tl + 0.5 / Math.max(0.5, dens) / s.len), t1 = Math.max(t0 + 0.02, Math.min(0.97, 1 - 0.12 / s.len));
      const n = clamp(Math.round((t1 - t0) * s.len * dens + 0.5), 1, 4);
      T.branch(s, { ...o, n, t0, t1, leader: false, inward: undefined, jit: 0.5 });
    }
    for (let i = n0; i < T.stems.length; i++) {
      const st = T.stems[i], so = T._spr.get(st.lvl);
      if (so && !st.isRoot && !st.whip) T.sprays(st, so);
    }
  } finally { T.r = rMain; }
  // flagged so that deperfectTree / buildTrueLeaves draw their random numbers for these from separate streams (the
  // de-perfection picks and every pre-existing leaf of every tree stay exactly as verified)
  for (let i = n0; i < T.stems.length; i++) T.stems[i].added = true;
  for (let i = nL0; i < T.leaves.length; i++) T.leaves[i].added = true;
  return T.stems.length - n0;
}
