// =============================================================================
//  cinecam/tourmap.js — r8: the 入园游览 route map. A small ink plan of the garden (drawn from src/layout.js, no
//  assets) in the letterbox band: walls, pond, hill contours, buildings, bridges, paths; the route walked so far in
//  cinnabar, the current camera position as a red dot. It sits in the black band (top right) so it never covers the
//  picture; without a band it floats over the top-right corner and fades out a few seconds into every shot.
//  Built by cinecam/ui.js (never in ?shot=1 pages, never in video frames: DOM only). On for the tour sequence;
//  ?tourmap=0 off, ?tourmap=1 also for the film sequence.
//  drawPlan(g, layout, W, H, opts) is shared with the route-plan tool (shots/r8/tour: route.png).
// =============================================================================

const INK = (a) => `rgba(236,230,216,${a})`;
const CINNABAR = (a) => `rgba(206,64,44,${a})`;

/** plan transform: garden x [-28, 28] -> [pad, W - pad], z [-22, 22] -> [pad, H - pad] (north = -z up) */
export function planXform(layout, W, H, pad = 0) {
  const G = layout.GARDEN, gw = G.maxX - G.minX, gh = G.maxZ - G.minZ;
  const s = Math.min((W - 2 * pad) / gw, (H - 2 * pad) / gh);
  const ox = (W - gw * s) / 2 - G.minX * s, oz = (H - gh * s) / 2 - G.minZ * s;
  return { s, X: (x) => ox + x * s, Y: (z) => oz + z * s };
}

function poly(g, T, pts, close) {
  g.beginPath();
  pts.forEach((p, i) => (i ? g.lineTo(T.X(p[0]), T.Y(p[1])) : g.moveTo(T.X(p[0]), T.Y(p[1]))));
  if (close) g.closePath();
}
function rect(g, T, x0, x1, z0, z1) { g.beginPath(); g.rect(T.X(x0), T.Y(z0), (x1 - x0) * T.s, (z1 - z0) * T.s); }

/**
 * Draw the garden plan. opts: { lw (base line width px), ink (alpha scale), labels (bool: names, for the route plan),
 * font (css family), routes: [[ [x, z], ... ], ...] (walked segments), current: [x, z] | null, jumps (bool: dashed
 * links between consecutive routes), pulse (0..1), numbers: [{ at: [x, z], text }] }
 */
export function drawPlan(g, L, W, H, o = {}) {
  const T = o.T || planXform(L, W, H, o.pad ?? 4);
  const lw = o.lw ?? 1, k = o.ink ?? 1;
  g.save();
  g.lineJoin = 'round'; g.lineCap = 'round';
  // pond: a faint wash + a double outline (brush: one firm, one soft and offset)
  const pond = L.POND;
  g.fillStyle = `rgba(160,186,192,${0.27 * k})`; poly(g, T, pond, true); g.fill();
  g.strokeStyle = INK(0.55 * k); g.lineWidth = 1.1 * lw; poly(g, T, pond, true); g.stroke();
  g.save(); g.translate(0.6 * lw, 0.5 * lw); g.strokeStyle = INK(0.16 * k); g.lineWidth = 2.2 * lw; poly(g, T, pond, true); g.stroke(); g.restore();
  // lotus bed: a few short arcs
  if (L.AQUATIC?.lotus) { g.strokeStyle = INK(0.18 * k); g.lineWidth = 0.8 * lw; poly(g, T, L.AQUATIC.lotus, true); g.setLineDash([1.5 * lw, 2.5 * lw]); g.stroke(); g.setLineDash([]); }
  // hill: irregular contours round the summit
  const H0 = L.HILL;
  if (H0) {
    for (const [r, a] of [[H0.footR * 0.92, 0.18], [H0.footR * 0.62, 0.26], [H0.plateauR * 1.05, 0.34]]) {
      g.beginPath();
      for (let i = 0; i <= 48; i++) {
        const t = (i / 48) * Math.PI * 2, w = 1 + 0.10 * Math.sin(3 * t + r) + 0.06 * Math.sin(7 * t + 2 * r);
        const x = H0.center[0] + Math.cos(t) * r * w, z = H0.center[1] + Math.sin(t) * r * w * 0.92;
        if (i) g.lineTo(T.X(x), T.Y(z)); else g.moveTo(T.X(x), T.Y(z));
      }
      g.strokeStyle = INK(a * k); g.lineWidth = 0.9 * lw; g.stroke();
    }
  }
  // paths: faint dotted lines
  g.strokeStyle = INK(0.22 * k); g.lineWidth = 0.8 * lw; g.setLineDash([1.2 * lw, 2.4 * lw]);
  for (const p of L.PATHS || []) { poly(g, T, p.pts, false); g.stroke(); }
  g.setLineDash([]);
  // bridges
  g.strokeStyle = INK(0.6 * k); g.lineWidth = 1.6 * lw;
  for (const b of Object.values(L.BRIDGES || {})) { poly(g, T, b.path, false); g.stroke(); }
  // walls: boundary (firm) + inner cloud wall
  g.strokeStyle = INK(0.55 * k); g.lineWidth = 1.3 * lw; poly(g, T, L.WALLS.boundary, true); g.stroke();
  g.lineWidth = 1.2 * lw; poly(g, T, L.WALLS.inner.path, false); g.stroke();
  // buildings: solid ink blocks
  g.fillStyle = INK(0.62 * k);
  const Hl = L.HALL, hp = Hl.platform;
  rect(g, T, Hl.center[0] + hp.minXr, Hl.center[0] + hp.maxXr, Hl.center[1] + hp.minZr, Hl.center[1] + hp.maxZr); g.fill();
  const WP = L.WATER_PAVILION; rect(g, T, WP.minX, WP.maxX, WP.minZ, WP.maxZ); g.fill();
  const HP = L.WALL_PAVILION; rect(g, T, HP.minX, HP.maxX, HP.minZ, HP.maxZ); g.fill();
  const PV = L.PAVILION; g.beginPath();
  for (let i = 0; i < 6; i++) { const t = (i / 6) * Math.PI * 2, x = PV.center[0] + Math.cos(t) * PV.columnRadius * 1.25, z = PV.center[1] + Math.sin(t) * PV.columnRadius * 1.25; if (i) g.lineTo(T.X(x), T.Y(z)); else g.moveTo(T.X(x), T.Y(z)); }
  g.closePath(); g.fill();
  // corridor: a band
  g.strokeStyle = INK(0.5 * k); g.lineWidth = Math.max(1, L.CORRIDOR.width * T.s * 0.8); poly(g, T, L.CORRIDOR.path, false); g.stroke();
  // moon gate: a small ring
  const MG = L.WALLS.inner.moonGate; g.strokeStyle = INK(0.75 * k); g.lineWidth = 1 * lw;
  g.beginPath(); g.arc(T.X(MG.center[0]), T.Y(MG.center[1]), Math.max(1.5, MG.diameter * 0.5 * T.s), 0, Math.PI * 2); g.stroke();
  // labels (route plan only)
  if (o.labels) {
    g.fillStyle = INK(0.85 * k); g.font = `${o.labelPx || 14}px ${o.font || 'serif'}`; g.textAlign = 'center'; g.textBaseline = 'middle';
    const lab = (t, x, z, dy = 0) => g.fillText(t, T.X(x), T.Y(z) + dy);
    lab(Hl.name, Hl.center[0], Hl.center[1]); lab(WP.name, (WP.minX + WP.maxX) / 2, WP.maxZ + 1.6); lab(PV.name, PV.center[0] + 4.8, PV.center[1] - 1.5);
    lab(HP.name, (HP.minX + HP.maxX) / 2, HP.maxZ + 1.5); lab('西院', -24.8, -13.5); lab('月洞', MG.center[0] - 1.6, MG.center[1] + 2.0);
    lab('游廊', L.CORRIDOR.path[2][0] + 1.8, L.CORRIDOR.path[2][1]); lab('曲桥', -8.6, 4.6); lab('平桥', 12.0, -4.4); lab('假山', H0.center[0] + 1, H0.center[1] + 4.8);
    lab('南门', L.WALLS.southDoor.center[0], L.WALLS.southDoor.center[1] - 1.4); lab('池', 2.5, 1.0);
  }
  drawRoute(g, T, o);
  g.restore();
  return T;
}

/** the walked route, shot numbers and the current-position dot (over a drawPlan) */
export function drawRoute(g, T, o = {}) {
  const lw = o.lw ?? 1;
  g.save();
  g.lineJoin = 'round'; g.lineCap = 'round';
  if (o.routes?.length) {
    g.strokeStyle = CINNABAR(0.95); g.lineWidth = (o.routeW ?? 2.4) * lw;
    let prevEnd = null;
    for (const r of o.routes) {
      if (!r.length) continue;
      if (o.jumps !== false && prevEnd) {   // the walk between two shots (cut): a dotted link
        g.save(); g.setLineDash([1.6 * lw, 2.6 * lw]); g.strokeStyle = CINNABAR(0.42); g.lineWidth = 1 * lw;
        g.beginPath(); g.moveTo(T.X(prevEnd[0]), T.Y(prevEnd[1])); g.lineTo(T.X(r[0][0]), T.Y(r[0][1])); g.stroke(); g.restore();
      }
      poly(g, T, r, false); g.stroke();
      prevEnd = r[r.length - 1];
    }
  }
  if (o.numbers?.length) {
    g.font = `${o.numberPx || 13}px ${o.font || 'serif'}`; g.textAlign = 'center'; g.textBaseline = 'middle';
    for (const n of o.numbers) {
      const x = T.X(n.at[0]), y = T.Y(n.at[1]), r = (o.numberPx || 13) * 0.82;
      g.fillStyle = 'rgba(24,22,20,.82)'; g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
      g.strokeStyle = CINNABAR(0.95); g.lineWidth = 1.2 * lw; g.stroke();
      g.fillStyle = 'rgba(245,238,226,.96)'; g.fillText(n.text, x, y + 0.5);
    }
  }
  if (o.current) {
    const x = T.X(o.current[0]), y = T.Y(o.current[1]), p = o.pulse ?? 0;
    g.fillStyle = CINNABAR(0.28 * (1 - p)); g.beginPath(); g.arc(x, y, (3.2 + 5 * p) * lw, 0, Math.PI * 2); g.fill();
    g.fillStyle = 'rgba(255,236,220,.95)'; g.beginPath(); g.arc(x, y, 3.1 * lw, 0, Math.PI * 2); g.fill();
    g.fillStyle = CINNABAR(1); g.beginPath(); g.arc(x, y, 2.3 * lw, 0, Math.PI * 2); g.fill();
  }
  g.restore();
}

/** ground tracks [x, z] of every sequence item (pure: cinecam.evaluate, no handheld), sampled every `dt` s */
export function sequenceTracks(api, dt = 0.25) {
  return api.sequence.items.map((it) => {
    const out = [], n = Math.max(2, Math.ceil(it.duration / dt));
    for (let i = 0; i <= n; i++) { const p = api.evaluate(it.shotId, (i / n) * it.duration, { handheld: false }).position; out.push([p.x, p.z]); }
    return out;
  });
}

export function createTourMap(ctx, api, o = {}) {
  const L = ctx.layout, P = api.state;
  const cv = document.createElement('canvas');
  cv.id = 'cineMap';
  cv.style.cssText = 'position:fixed;z-index:7;pointer-events:none;opacity:0;transition:opacity 1.2s ease;';
  document.body.appendChild(cv);
  const g = cv.getContext('2d');
  let tracks = null, mode = 'band', shown = 0, wantVis = 0, pulseT = 0, cw = 0, ch = 0, dpr = 1, base = null;
  const getTracks = () => (tracks ||= sequenceTracks(api));
  /** place the map: in the top band (right) when there is one, else the right band, else over the picture's corner */
  function layout(bars) {
    const W = innerWidth, Hh = innerHeight;
    let h = 0, x = 0, y = 0, w = 0;
    if (bars.top >= 64) { h = Math.min(130, bars.top - 14); w = Math.round(h * 1.3); x = W - bars.side - w - 26; y = Math.round((bars.top - h) / 2); mode = 'band'; }
    else if (bars.side >= 120) { w = Math.min(170, bars.side - 20); h = Math.round(w / 1.3); x = W - bars.side + Math.round((bars.side - w) / 2); y = Math.round(bars.top + 22); mode = 'band'; }
    else { h = Math.round(Math.min(118, Hh * 0.16)); w = Math.round(h * 1.3); x = W - w - 20; y = Math.round(bars.top + 16); mode = 'over'; }
    dpr = Math.min(2, devicePixelRatio || 1);
    if (w !== cw || h !== ch) { cw = w; ch = h; cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); base = null; }
    cv.style.left = `${x}px`; cv.style.top = `${y}px`; cv.style.width = `${w}px`; cv.style.height = `${h}px`;
    cv.style.background = mode === 'over' ? 'radial-gradient(ellipse at center, rgba(12,12,12,.55), rgba(12,12,12,.0) 72%)' : 'none';
  }
  function draw() {
    if (!cw) return;
    const W = cv.width, H = cv.height, s = dpr * Math.max(0.8, ch / 110);
    // the plan itself is static: cached once per size
    if (!base) {
      base = document.createElement('canvas'); base.width = W; base.height = H;
      drawPlan(base.getContext('2d'), L, W, H, { lw: s, ink: 0.95, pad: 3 * dpr });
    }
    g.clearRect(0, 0, W, H); g.drawImage(base, 0, 0);
    const T = planXform(L, W, H, 3 * dpr);
    const tr = getTracks(), i = P.index, its = api.sequence.items;
    const routes = [];
    for (let k = 0; k < i && k < tr.length; k++) routes.push(tr[k]);
    let cur = null;
    if (its[i] && api.currentShotId === its[i].shotId) {
      const n = tr[i].length - 1, f = Math.min(1, Math.max(0, P.t / its[i].duration)) * n, j = Math.floor(f);
      const part = tr[i].slice(0, j + 1);
      const a = tr[i][Math.min(j, n)], b = tr[i][Math.min(j + 1, n)], u = f - j;
      cur = [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
      part.push(cur); routes.push(part);
    }
    const pulse = 0.5 - 0.5 * Math.cos(pulseT * Math.PI * 2 / 2.4);
    drawRoute(g, T, { lw: s, routes, current: cur, pulse });
  }
  return {
    el: cv, layout,
    setActive(on) { if (!on) { wantVis = 0; cv.style.opacity = '0'; } },
    onShot(item) {
      if (!item || item.index < 0) { wantVis = 0; cv.style.opacity = '0'; return; }
      shown = 0; wantVis = 1; cv.style.opacity = '1';
    },
    frame(step) {
      if (!P.active || !wantVis) return;
      shown += step; pulseT += step;
      // in the band it stays (dimmer after the caption); over the picture it leaves after the caption
      const target = mode === 'band' ? (shown < 6 ? 1 : 0.62) : (shown < 6 ? 0.92 : 0);
      if (cv.style.opacity !== String(target)) cv.style.opacity = String(target);
      draw();
    },
  };
}
