// DEBUG-ONLY material board (owned by the materials module). Enabled with ?matboard=1.
// Lays out sample objects for every catalog material on its own flat ground at x=70..100, z=-10..10.
// Cell i: col = i % 8, row = floor(i / 8); centre cx = 72 + 3.4*col, cz = -9 + 3.6*row. Strip of furniture woods /
// floors side by side at x = 79..86.5, z = 13 (camera e.g. --cam 83,1.5,16.2 --look 83,0.4,12.8).
//   ?matdry=1   force dry (library wetness scale 0)        ?matonly=a,b   only these materials
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export const meta = { name: 'matboard', label: '材质板', order: 15 };

export async function build(ctx, root) {
  if (!ctx.params.has('matboard') || globalThis.__matboardBuilt) return;
  globalThis.__matboardBuilt = true;
  const { THREE, mats } = ctx;
  if (ctx.params.has('matdry') && mats._debug) mats._debug.wetGlobal.value = 0;
  const only = ctx.params.get('matonly')?.split(',').filter(Boolean);

  // ------------------------------------------------------------------ helpers
  function scaleBoxUV(g, w, h, d) { // BoxGeometry face order +x,-x,+y,-y,+z,-z (4 verts each when 1 segment)
    const uv = g.attributes.uv; const per = uv.count / 6;
    const dims = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];
    for (let f = 0; f < 6; f++) for (let i = 0; i < per; i++) { const k = f * per + i; uv.setXY(k, uv.getX(k) * dims[f][0], uv.getY(k) * dims[f][1]); }
    return g;
  }
  const box = (w, h, d) => scaleBoxUV(new THREE.BoxGeometry(w, h, d), w, h, d);
  const rbox = (w, h, d, r) => scaleBoxUV(new RoundedBoxGeometry(w, h, d, 4, r), w, h, d);
  function sphere(r) {
    const g = new THREE.SphereGeometry(r, 64, 40); const uv = g.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 2 * Math.PI * r, uv.getY(i) * Math.PI * r);
    return g;
  }
  function column(r, h) { // U along the length (grain), V around
    const g = new THREE.CylinderGeometry(r, r * 1.04, h, 48, 1, true); const uv = g.attributes.uv;
    for (let i = 0; i < uv.count; i++) { const u = uv.getX(i), v = uv.getY(i); uv.setXY(i, v * h, u * 2 * Math.PI * r); }
    return g;
  }
  function vase(normalized) {
    const pts = [];
    const prof = [[0.0, 0.0], [0.07, 0.0], [0.075, 0.012], [0.07, 0.03], [0.1, 0.09], [0.13, 0.17], [0.128, 0.22], [0.1, 0.26], [0.06, 0.29], [0.045, 0.31], [0.05, 0.335], [0.056, 0.34]];
    const curve = new THREE.CatmullRomCurve3(prof.map(([x, y]) => new THREE.Vector3(x, y, 0)));
    for (const p of curve.getPoints(80)) pts.push(new THREE.Vector2(Math.max(p.x, 0.0005), p.y));
    const g = new THREE.LatheGeometry(pts, 96);
    if (!normalized) { const uv = g.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 2 * Math.PI * 0.12, uv.getY(i) * 0.4); }
    return g;
  }
  function cloth(w, h) {
    const g = new THREE.PlaneGeometry(w, h, 60, 40); const p = g.attributes.position; const uv = g.attributes.uv;
    for (let i = 0; i < p.count; i++) { const x = p.getX(i), y = p.getY(i); p.setZ(i, 0.05 * Math.sin(x * 9.0) * (0.6 + 0.4 * (0.5 - y / h))); uv.setXY(i, uv.getX(i) * w, uv.getY(i) * h); }
    g.computeVertexNormals(); return g;
  }
  function roofSheet(lanes, len) { // corrugated: U across (0 = cover crest), V down-slope (metres)
    const W = lanes * 0.24, nu = Math.round(W / 0.004), nv = 8;
    const prof = (u) => {
      const l = ((u / 0.24) % 1 + 1) % 1, dc = Math.min(l, 1 - l) * 0.24;
      return dc < 0.072 ? 0.03 + 0.038 * Math.sqrt(Math.max(0, 1 - (dc / 0.072) ** 2)) : -0.02 + 0.05 * ((0.12 - dc) / 0.048) ** 2;
    };
    const pos = [], uvs = [], idx = [];
    for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) {
      const u = (i / nu) * W - W / 2, v = (j / nv) * len;
      pos.push(u, prof(u), v); uvs.push(u + W / 2, v);
    }
    for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) { const a = j * (nu + 1) + i, b = a + 1, c = a + nu + 1, d = c + 1; idx.push(a, c, b, b, c, d); }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    g.setIndex(idx); g.computeVertexNormals();
    return g;
  }
  function rock(seed, r) {
    const g = new THREE.IcosahedronGeometry(r, 5); const p = g.attributes.position; const v = new THREE.Vector3();
    const rr = ctx.rand(seed); const k = [rr.range(1.2, 2.2), rr.range(2.5, 4), rr.range(6, 9)]; const ph = [rr() * 10, rr() * 10, rr() * 10];
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i).normalize();
      const n = 0.22 * Math.sin(v.x * k[0] + ph[0]) * Math.cos(v.y * k[0] * 1.3 + ph[1]) + 0.1 * Math.sin(v.z * k[1] + v.x * 2 + ph[2]) + 0.04 * Math.sin(v.y * k[2] + v.z * k[2]);
      v.multiplyScalar(r * (1 + n)); v.y *= 1.25; p.setXYZ(i, v.x, v.y, v.z);
    }
    g.computeVertexNormals(); return g;
  }
  function label(text) {
    const c = document.createElement('canvas'); c.width = 1024; c.height = 128;
    const g = c.getContext('2d'); g.fillStyle = '#1b1b1a'; g.fillRect(0, 0, 1024, 128);
    g.fillStyle = '#efe9da'; g.font = '600 64px "Microsoft YaHei", "SimHei", sans-serif'; g.textBaseline = 'middle'; g.fillText(text, 24, 66);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
    const m = new THREE.MeshBasicMaterial({ map: t, fog: false });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1.8, 0.225), m);
    ctx.tag(mesh, { noShadow: true, noAO: true });
    return mesh;
  }
  const add = (g, m, x, y, z, ry = 0) => { const o = new THREE.Mesh(g, m); o.position.set(x, y, z); o.rotation.y = ry; root.add(o); return o; };

  // ------------------------------------------------------------------ ground (generic applyWetness test)
  const gm = new THREE.MeshStandardMaterial({ color: 0x4a4a46, roughness: 0.85, name: 'matboard_ground' });
  mats.applyWetness(gm, { puddles: true, porosity: 0.5 });
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(60, 40).rotateX(-Math.PI / 2), gm);
  ground.position.set(86, -0.001, 0); root.add(ground);
  ctx.collision.addWalkable(ground);

  // ------------------------------------------------------------------ samples
  const names = mats.names.filter((n) => !only || only.includes(n));
  const G = {
    slab: box(2.0, 0.04, 1.7), wall: box(1.7, 1.8, 0.14), sph: sphere(0.28), rb: rbox(0.62, 0.32, 0.32, 0.03), col: column(0.11, 1.5),
    vaseN: vase(true), vaseW: vase(false), cloth: cloth(1.3, 1.5), roof: roofSheet(6, 1.3), rockA: rock(3, 0.42), rockB: rock(9, 0.3),
  };
  mats.names.forEach((n, i) => {
    if (only && !only.includes(n)) return;
    const col = i % 8, row = Math.floor(i / 8);
    const cx = 72 + 3.4 * col, cz = -9 + 3.6 * row;
    const m = mats.get(n);
    const lb = label(`${n}`); lb.position.set(cx, 0.03, cz + 1.25); lb.rotation.x = -Math.PI / 2 + 0.35; root.add(lb);
    if (/^(paper_|silk_|fabric_)/.test(n)) {
      add(G.slab, mats.get('wood_floor'), cx, 0.02, cz + 0.15);
      add(G.cloth, m, cx, 0.95, cz - 0.4);
      add(G.rb, m, cx + 0.5, 0.2, cz + 0.45);
      return;
    }
    if (/^ceramic_/.test(n)) {
      add(G.slab, mats.get('wood_zitan'), cx, 0.02, cz + 0.15);
      add(n === 'ceramic_bluewhite' ? G.vaseN : G.vaseW, m, cx - 0.35, 0.04, cz + 0.2);
      add(G.sph, m, cx + 0.45, 0.32, cz + 0.3);
      add(G.wall, mats.get('plaster_interior'), cx, 0.9, cz - 0.75);
      return;
    }
    add(G.slab, m, cx, 0.02, cz + 0.15);
    if (n === 'roof_tile') {
      const s = add(G.roof, m, cx, 0.95, cz - 0.95); s.rotation.x = 0.5; s.position.y = 1.2;
    } else if (n === 'stone_taihu' || n === 'stone_yellow') {
      add(G.rockA, m, cx - 0.3, 0.45, cz - 0.45, 0.4);
      add(G.rockB, m, cx + 0.55, 0.3, cz - 0.1, 1.2);
    } else {
      add(G.wall, m, cx, 0.9, cz - 0.75);
    }
    add(G.sph, m, cx - 0.55, 0.32, cz + 0.45);
    add(G.rb, m, cx + 0.45, 0.2, cz + 0.45);
    if (/^wood_/.test(n)) add(G.col, m, cx + 0.75, 0.79, cz - 0.3);
  });

  // side-by-side strip (z = 13): furniture woods + floors must read as clearly different species in daylight
  const strip = ['wood_huanghuali', 'wood_zitan', 'wood_jumu', 'wood_floor', 'floor_tile', 'wood_frame'];
  strip.forEach((n, i) => {
    if (only && !only.includes(n)) return;
    const cx = 79 + 1.5 * i, cz = 13;
    const m = mats.get(n);
    add(G.rb, m, cx, 0.16, cz + 0.35);
    add(G.sph, m, cx, 0.6, cz - 0.15);
    const leg = add(G.col, m, cx + 0.5, 0.75, cz - 0.2); leg.scale.set(0.35, 1, 0.35);
    const lb = label(n.replace('wood_', '')); lb.scale.setScalar(0.6); lb.position.set(cx, 0.02, cz + 0.85); lb.rotation.x = -Math.PI / 2 + 0.35; root.add(lb);
  });

  // r3 API demo (x 90..97, z 13): how MODULE materials opt in (mats.upgrade) + per-slab variation (userData.slabVar)
  if (!only && mats.upgrade) {
    // 1) leaf card: a plain module material made translucent (thin sheet: back-lit sun / sky / gi through the blade)
    const leaf = new THREE.MeshStandardMaterial({ name: 'demo_leaf', color: 0x4f7a2c, roughness: 0.55, side: THREE.DoubleSide });
    mats.upgrade(leaf, { sss: { mode: 'sheet', color: 0xd8f090, strength: 1.0, forward: 0.5, power: 4 }, detail: 'fabric' });
    const lg = new THREE.PlaneGeometry(0.5, 1.1, 8, 16);
    const lp = lg.attributes.position;
    for (let i = 0; i < lp.count; i++) { const x = lp.getX(i), y = lp.getY(i); lp.setZ(i, 0.12 * x * x * 4 - 0.05 * Math.sin(y * 3)); }
    lg.computeVertexNormals();
    const lm = add(lg, leaf, 90.5, 0.75, 13); lm.rotation.y = 0.3;
    // 2) module box with the library brick textures + parallax + micro detail via upgrade (UVs in metres)
    const bt = mats.textures('brick_grey');
    const bm = new THREE.MeshStandardMaterial({ name: 'demo_brick', map: bt.map, normalMap: bt.normalMap, roughnessMap: bt.roughnessMap });
    mats.upgrade(bm, { pom: { depth: 0.012 }, detail: 'brick' });
    add(box(0.9, 0.9, 0.2), bm, 92.2, 0.45, 12.9);
    // 3) per-slab variation: four bluestone slabs share ONE material, geometry attribute mlSlab = 0..1 per slab
    const sm = mats.clone('stone_bluestone', { userData: { slabVar: 0.12 } });
    const parts = [];
    for (let k = 0; k < 4; k++) {
      const g = box(0.58, 0.05, 0.9); g.translate(93.6 + 0.6 * k, 0.025, 13.0);
      g.setAttribute('mlSlab', new THREE.Float32BufferAttribute(new Array(g.attributes.position.count).fill((k * 0.37 + 0.11) % 1), 1));
      parts.push(g);
    }
    add(mergeGeometries(parts), sm, 0, 0, 0);
    // 4) pewter sample (new r3 entry) next to the brass for a direct comparison
    add(G.sph, mats.get('pewter'), 96.6, 0.3, 13.2);
    add(G.sph, mats.get('brass'), 96.6, 0.3, 12.5);
  }

  // r4 de-perfection demo (z ~ 17.5, x 79..97): each pair = LEFT plain hard-edged boxes, RIGHT the same boxes through
  // mats.edges() (bevel highlight, worn / chipped arrises, crease dirt) + deperf.jitter / sag. Same shared materials.
  // GRIME is world-space from the rain-occlusion map, which does not cover the board (x > 32): check it in the garden.
  if (!only && mats.edges && mats.deperf) {
    const D = mats.deperf;
    const pair = (build, x0, dx) => {
      for (const side of [0, 1]) {
        const geos = build();
        for (const [g, m] of geos) {
          let gg = g;
          if (side) { if (gg.userData.jit) D.jitter(gg, gg.userData.jit); gg = mats.edges(gg); }
          gg.translate(x0 + side * dx, 0, 0);
          const o = new THREE.Mesh(gg, m); root.add(o);
        }
      }
      const lb = label(`plain | mats.edges()`); lb.scale.setScalar(0.5); lb.position.set(x0 + dx / 2, 0.02, 18.75); lb.rotation.x = -Math.PI / 2 + 0.35; root.add(lb);
    };
    const bx = (w, h, d, x, y, z, jit) => { const g = box(w, h, d); g.translate(x, y, z); if (jit) g.userData.jit = jit; return g; };
    // 1) granite steps (阶沿石) with a bluestone landing
    pair(() => [
      [bx(1.0, 0.15, 0.36, 0, 0.075, 17.9, { amp: 0.003, scale: 0.3, seed: 3 }), mats.get('stone_granite')],
      [bx(1.0, 0.15, 0.36, 0, 0.225, 17.55, { amp: 0.003, scale: 0.3, seed: 4 }), mats.get('stone_granite')],
      [bx(1.0, 0.15, 0.5, 0, 0.375, 17.12, { amp: 0.003, scale: 0.3, seed: 5 }), mats.get('stone_granite')],
    ], 79.6, 1.25);
    // 2) plaster wall with a brick coping and a granite plinth
    pair(() => [
      [bx(1.0, 1.3, 0.3, 0, 0.85, 17.3, { amp: 0.004, scale: 0.6, seed: 7 }), mats.get('plaster_white')],
      [bx(1.0, 0.2, 0.36, 0, 0.1, 17.3, { amp: 0.002, scale: 0.4, seed: 8 }), mats.get('stone_granite')],
      [bx(1.16, 0.1, 0.46, 0, 1.55, 17.3, { amp: 0.003, scale: 0.3, seed: 9 }), mats.get('brick_grey')],
    ], 82.6, 1.35);
    // 3) post + beam (wood_frame), the beam sags 8 mm
    pair(() => {
      const beam = bx(1.2, 0.18, 0.14, 0, 1.55, 17.3); beam.userData.jit = { amp: 0.002, scale: 0.5, seed: 11 };
      return [[bx(0.2, 1.46, 0.2, -0.45, 0.73, 17.3, { amp: 0.002, scale: 0.5, seed: 10 }), mats.get('wood_frame')], [beam, mats.get('wood_frame')]];
    }, 85.9, 1.45);
    // 4) 黄花梨 table (top + legs + apron: concave creases where they meet)
    pair(() => {
      const hm = mats.get('wood_huanghuali'), out = [[bx(0.8, 0.04, 0.45, 0, 0.78, 17.4), hm], [bx(0.72, 0.06, 0.02, 0, 0.73, 17.2), hm]];
      for (const [x, z] of [[-0.36, 17.2], [0.36, 17.2], [-0.36, 17.6], [0.36, 17.6]]) out.push([bx(0.04, 0.76, 0.04, x, 0.38, z), hm]);
      return out;
    }, 89.0, 1.1);
    // 5) 金砖 floor tiles + a lacquer box
    pair(() => {
      const out = [];
      for (let i = 0; i < 2; i++) for (let k = 0; k < 2; k++) out.push([bx(0.398, 0.05, 0.398, -0.2 + 0.4 * i, 0.025, 17.25 + 0.4 * k, { amp: 0.0015, scale: 0.2, seed: 20 + i * 2 + k }), mats.get('floor_tile')]);
      out.push([bx(0.3, 0.14, 0.2, 0.0, 0.12, 17.45), mats.get('lacquer_red')]);
      return out;
    }, 91.6, 1.05);
    ctx.lights.addLamp({ position: [86, 2.2, 19.6], intensity: 6, distance: 9, color: 0xffb070, name: 'matboard-deperf' });
  }

  // lamps for night checks
  for (const [x, z] of [[78, -6], [92, -6], [78, 6], [92, 6], [99, 0]]) ctx.lights.addLamp({ position: [x, 2.4, z], intensity: 8, distance: 10, color: 0xffb070, name: 'matboard' });
}
