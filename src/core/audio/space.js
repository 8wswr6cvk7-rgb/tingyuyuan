// =============================================================================
//  audio/space.js — 声音 v7 (r7, ?sndv=7): the acoustic space around the listener, from the scene's own data:
//    walls(p)        distance to a BROAD obstacle (walking-collision BVH: walls, building faces, rock masses) in 8
//                    world directions at ear height: a direction counts only when a bundle of 4 rays (ear height and
//                    +0.7 m, +-0.35 m sideways) all hit, so thin rails / posts / a single column (weak reflectors) are
//                    skipped -> early reflections (courtyard walls, the moongate's faces, the hall's walls)
//    ceiling(p)      something solid overhead (rain-occlusion height map: a corridor / pavilion / hall roof) -> a
//                    ceiling reflection, the semi-open reverb
//    occlusion(a, b) share of 3 rays (ear height, +0.7 m, +1.4 m) from a to b that hit an obstacle (0 = clear .. 1)
//                    -> a source behind a wall is low-passed and quieter (its reverb is not)
//  ctx.collision.probe(origin, dir, maxDist) -> { distance } | null is the only scene call (the audio-only harness
//  provides the same API over a voxel dump). Results are cached on a 0.25 m grid.
// =============================================================================
const DIRS = Array.from({ length: 8 }, (_, k) => ({ a: k * Math.PI / 4, x: Math.cos(k * Math.PI / 4), z: Math.sin(k * Math.PI / 4) }));

export function createSpace(ctx) {
  const col = () => ctx.collision;
  const cache = new Map();
  const key = (p) => `${Math.round(p.x * 4)},${Math.round(p.y * 4)},${Math.round(p.z * 4)}`;
  function ray(o, d, max) {
    const c = col(); if (!c?.probe) return null;
    try { const h = c.probe(o, d, max); return h ? h.distance : null; } catch { return null; }
  }
  /** wall distances (m, Infinity = none within 24 m) in the 8 world directions DIRS[k].a (x = cos a, z = sin a) */
  function walls(p) {
    const k = 'w' + key(p);
    let w = cache.get(k);
    if (!w) {
      w = DIRS.map((D) => {
        let far = 0;
        for (const [s, h] of [[0, 0], [0.35, 0], [-0.35, 0], [0, 0.7]]) {   // sideways offset s (perpendicular), lift h
          const d = ray({ x: p.x - D.z * s, y: p.y + h, z: p.z + D.x * s }, { x: D.x, y: 0, z: D.z }, 24);
          if (d === null) return Infinity;
          far = Math.max(far, d);
        }
        return Math.max(0.3, far);   // the farthest hit of the bundle = the broad surface behind any post / rail
      });
      if (cache.size > 4000) cache.clear();
      cache.set(k, w);
    }
    return w;
  }
  /** height of something solid above the listener (m above the ear), Infinity when open sky */
  function ceiling(p) {
    const O = ctx.rainOcc; if (!O?.heightAt) return Infinity;
    const h = O.heightAt(p.x, p.z) - p.y;
    return h > 0.25 && h < 12 ? h : Infinity;
  }
  /** 0 (clear line of sight) .. 1 (blocked at ear height and above): 3 rays a -> b */
  function occlusion(a, b) {
    const dx = b.x - a.x, dz = b.z - a.z, dy = b.y - a.y, L = Math.hypot(dx, dy, dz);
    if (!(L > 1.2)) return 0;
    const k = 'o' + key(a) + '|' + key(b);
    const c0 = cache.get(k); if (c0 !== undefined) return c0;
    let blocked = 0;
    for (const lift of [0, 0.7, 1.4]) {
      const o = { x: a.x + dx / L * 0.4, y: a.y + lift * 0.5, z: a.z + dz / L * 0.4 };
      const e = { x: b.x, y: b.y + lift, z: b.z };
      const vx = e.x - o.x, vy = e.y - o.y, vz = e.z - o.z, l = Math.hypot(vx, vy, vz);
      const d = ray(o, { x: vx / l, y: vy / l, z: vz / l }, Math.max(0.1, l - 0.4));
      if (d !== null) blocked += lift === 0 ? 0.45 : lift < 1 ? 0.33 : 0.22;
    }
    if (cache.size > 4000) cache.clear();
    cache.set(k, blocked);
    return blocked;
  }
  /** summary for the mix: openness 0 (enclosed) .. 1 (open), mean wall distance, ceiling */
  function at(p) {
    const w = walls(p), c = ceiling(p);
    let open = 0, sum = 0, n = 0;
    for (const d of w) { if (d === Infinity) open++; else { sum += d; n++; } }
    return { walls: w, ceiling: c, open: open / w.length, meanWall: n ? sum / n : Infinity, sheltered: c !== Infinity };
  }
  return { walls, ceiling, occlusion, at, DIRS };
}
