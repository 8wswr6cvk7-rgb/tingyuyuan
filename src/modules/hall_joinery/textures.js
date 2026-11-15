// Canvas-generated textures for hall_joinery:
//  1) Paper atlases. Every papered field (each leaf / sash gets its own region) is painted twice into
//     two canvases that share one layout (normalised UVs are identical, the condition canvas is half-res):
//       inside  — what the paper looks like from the room by day: glowing paper, the lattice (which sits
//                 outside the paper) showing through as soft dark lines, re-papered panes brighter, double-
//                 layered patches darker, aged panes warmer. emissiveMap (uv1) of the inward-facing paper.
//       cond    — the outside paper's condition (linear data): R = albedo multiplier (new panes whiter, old ones
//                 greyer, dust along the bars and the frame, splash stains low down), G = yellowing, B = light
//                 transmission (patched / doubled paper passes less lamplight at night, new paper more).
//  2) Gauze atlas for the interior 纱槅: silk mounted in the lattice with calligraphy (public-domain
//     Tang/Song poems on rain) in TRADITIONAL characters, written character by character with a brush-ink
//     model (ink load decreasing between reloads, wet bleed into the silk, dry-brush 飛白 when the brush runs
//     dry, per-stroke density jitter), plus seals and inscriptions.
import * as THREE from 'three';
import { rng } from '../../core/util.js';

class Shelf {
  constructor(SW, SH, ppm, name, pad = 8) { this.SW = SW; this.SH = SH; this.ppm = ppm; this.pad = pad; this.x = pad; this.y = pad; this.rowH = 0; this.name = name; }
  alloc(Wm, Hm, ppm = this.ppm) {
    const w = Math.ceil(Wm * ppm), h = Math.ceil(Hm * ppm);
    if (this.x + w + this.pad > this.SW) { this.x = this.pad; this.y += this.rowH + this.pad; this.rowH = 0; }
    if (this.y + h + this.pad > this.SH) { console.warn(`[hall_joinery] ${this.name} atlas full`); return null; }
    const r = { x: this.x, y: this.y, w, h, Wm, Hm, SW: this.SW, SH: this.SH };
    this.x += w + this.pad; this.rowH = Math.max(this.rowH, h);
    // field coords (0..Wm, 0..Hm, y up) -> uv (flipY texture)
    r.uv = (fx, fy) => [(r.x + (fx / Wm) * r.w) / r.SW, 1 - (r.y + (1 - fy / Hm) * r.h) / r.SH];
    r.px = (fx, fy) => [r.x + (fx / Wm) * r.w, r.y + (1 - fy / Hm) * r.h];
    return r;
  }
}

function makeCanvas(SW, SH = SW) {
  const c = document.createElement('canvas'); c.width = SW; c.height = SH;
  return c;
}

// ------------------------------------------------------------------------------------ paper
export function createPaperAtlas() {
  const SW = 4096, SH = 4096, ppm = 480;   // r3 s4: 2.1 mm/px (was 340 ppm, 2:1): fibres / paste lines / repairs hold at 0.7 m
  const inside = makeCanvas(SW, SH), cond = makeCanvas(SW, SH);   // r3 s4: cond full-res (fibres / paste / tears at 1 m)
  const g = inside.getContext('2d'), c = cond.getContext('2d');
  g.fillStyle = '#e8e2d4'; g.fillRect(0, 0, SW, SH);
  c.fillStyle = 'rgb(204,60,217)'; c.fillRect(0, 0, SW, SH);
  const shelf = new Shelf(SW, SH, ppm, 'paper');
  const mk = (cv, ch) => {
    const t = new THREE.CanvasTexture(cv);
    t.colorSpace = ch === 'inside' ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.channel = 1; t.anisotropy = 8; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter;
    return t;
  };
  const tex = mk(inside, 'inside'), condTex = mk(cond, 'cond');
  const api = {
    texture: tex, condTexture: condTex,
    /**
     * Register a paper field of size W x H (metres) whose lattice = {bars, cells} placed inside a
     * border of width bw (仔边). Returns uv mapper (fx,fy)->[u,v] over the whole field.
     * o: { warm 0..1 (overall age), age 0..1 }
     */
    ms: 0,
    add(W, H, bw, pat, seed = 1, o = {}) {
      const t0 = performance.now();
      const r = shelf.alloc(W, H); if (!r) return () => [0, 0];
      const R = rng(seed);
      const age = o.age ?? R();
      const warm = o.warm ?? age;
      // ---------------------------------------------------------------- inside view (backlit)
      const grd = g.createLinearGradient(0, r.y, 0, r.y + r.h);           // sky above -> brighter top
      grd.addColorStop(0, `rgb(252,${249 - warm * 7},${240 - warm * 18})`);
      grd.addColorStop(1, `rgb(226,${219 - warm * 8},${202 - warm * 20})`);
      g.fillStyle = grd; g.fillRect(r.x, r.y, r.w, r.h);
      // ---------------------------------------------------------------- outside condition (front lit)
      const k0 = 0.80 - age * 0.08;
      const C = (alb, yel, tr, a = 1) => `rgba(${Math.round(255 * alb)},${Math.round(255 * yel)},${Math.round(255 * tr)},${a})`;
      c.fillStyle = C(k0, 0.12 + warm * 0.45, 0.86 - age * 0.12); c.fillRect(r.x, r.y, r.w, r.h);
      // formation clouds (thicker / thinner paper): darker backlit where thick, slightly lighter front-lit
      for (let i = 0; i < 26; i++) {
        const x = r.x + R() * r.w, y = r.y + R() * r.h, rad = 10 + R() * 46;
        const a = 0.02 + R() * 0.04, thick = R() < 0.5;
        const gg = g.createRadialGradient(x, y, 0, x, y, rad);
        gg.addColorStop(0, thick ? `rgba(120,100,70,${a})` : `rgba(255,255,250,${a})`); gg.addColorStop(1, 'rgba(0,0,0,0)');
        g.fillStyle = gg; g.fillRect(x - rad, y - rad, rad * 2, rad * 2);
      }
      // r3 s4: long bast fibres seen in transmission (2-4.5 cm, thicker bundles block light), batched per style
      // (one path per style = fast), plus small fibre clumps / thin spots varying the translucency
      {
        const nF = Math.round(W * H * 1500);
        const styles = [
          { s: 'rgba(98,78,52,0.16)', w: 1.15, p: 0.34 }, { s: 'rgba(110,90,62,0.09)', w: 0.8, p: 0.42 },
          { s: 'rgba(255,251,240,0.13)', w: 0.9, p: 0.24 },
        ];
        g.save(); g.beginPath(); g.rect(r.x, r.y, r.w, r.h); g.clip(); g.lineCap = 'round';
        for (const st of styles) {
          g.beginPath();
          const n = Math.round(nF * st.p);
          for (let i = 0; i < n; i++) {
            const x = r.x + R() * r.w, y = r.y + R() * r.h;
            const L = (0.02 + R() * 0.025) * ppm, an = (R() - 0.5) * Math.PI * (R() < 0.6 ? 0.55 : 2);   // weak flow direction
            const dx = Math.cos(an) * L, dy = Math.sin(an) * L, bend = (R() - 0.5) * 0.5 * L;
            g.moveTo(x, y); g.quadraticCurveTo(x + dx / 2 - (dy / L) * bend, y + dy / 2 + (dx / L) * bend, x + dx, y + dy);
          }
          g.strokeStyle = st.s; g.lineWidth = st.w; g.stroke();
        }
        // ... and on the outside face: pale glossy bast strands and darker bark-stained ones (they also pass less lamplight)
        c.save(); c.beginPath(); c.rect(r.x, r.y, r.w, r.h); c.clip(); c.lineCap = 'round';
        for (const [st, p, lw] of [[C(0.98, 0.08, 0.92, 0.3), 0.3, 1.1], [C(0.5, 0.45, 0.55, 0.22), 0.16, 1.0]]) {
          c.beginPath();
          for (let i = 0, n = Math.round(nF * p); i < n; i++) {
            const x = r.x + R() * r.w, y = r.y + R() * r.h;
            const L = (0.02 + R() * 0.03) * ppm, an = (R() - 0.5) * Math.PI * (R() < 0.6 ? 0.55 : 2);
            const dx = Math.cos(an) * L, dy = Math.sin(an) * L, bend = (R() - 0.5) * 0.5 * L;
            c.moveTo(x, y); c.quadraticCurveTo(x + dx / 2 - (dy / L) * bend, y + dy / 2 + (dx / L) * bend, x + dx, y + dy);
          }
          c.strokeStyle = st; c.lineWidth = lw; c.stroke();
        }
        c.restore();
        for (let i = 0; i < Math.round(W * H * 90); i++) {          // clumps (darker) and thin spots (lighter)
          const x = r.x + R() * r.w, y = r.y + R() * r.h, rad = 4 + R() * 14, thick = R() < 0.6, al = 0.04 + R() * 0.07;
          const gg = g.createRadialGradient(x, y, 0, x, y, rad);
          gg.addColorStop(0, thick ? `rgba(110,90,60,${al})` : `rgba(255,253,245,${al})`); gg.addColorStop(1, 'rgba(0,0,0,0)');
          g.fillStyle = gg; g.fillRect(x - rad, y - rad, rad * 2, rad * 2);
          if (thick) { c.fillStyle = C(0.8, 0.2, 0.62, al * 2.5); c.beginPath(); c.arc(x, y, rad * 0.8, 0, Math.PI * 2); c.fill(); }
        }
        g.restore();
      }
      const inner = (fx, fy) => r.px(bw + fx, bw + fy);
      // re-papered / aged panes (a pane re-papered between its bars: the edges hide under the bar silhouettes)
      for (const cl of pat.cells) {
        const q = R();
        const [ax, ay] = inner(cl[0], cl[3]), [bx, by] = inner(cl[2], cl[1]);
        if (q < 0.1) {            // re-papered recently: whiter, more translucent
          g.fillStyle = 'rgba(255,253,246,0.38)'; g.fillRect(ax, ay, bx - ax, by - ay);
          c.fillStyle = C(0.93, 0.02, 1.0, 0.6); c.fillRect(ax, ay, bx - ax, by - ay);
        } else if (q > 0.95) {     // old, yellowed, grimy
          g.fillStyle = 'rgba(196,170,120,0.15)'; g.fillRect(ax, ay, bx - ax, by - ay);
          c.fillStyle = C(0.66, 0.85, 0.72, 0.45); c.fillRect(ax, ay, bx - ax, by - ay);
        }
      }
      // torn-edged polygon (patches): ellipse with jittered radius, slightly rotated
      const blob = (cx, cy, rx, ry, n = 12) => {
        const rot = (R() - 0.5) * 0.5, pts = [];
        for (let i = 0; i < n; i++) {
          const a = (i / n) * Math.PI * 2, k = 0.8 + R() * 0.36;
          const x = Math.cos(a) * rx * k, y = Math.sin(a) * ry * k;
          pts.push([cx + x * Math.cos(rot) - y * Math.sin(rot), cy + x * Math.sin(rot) + y * Math.cos(rot)]);
        }
        return pts;
      };
      const path = (cx2, pts) => { cx2.beginPath(); pts.forEach(([x, y], i) => (i ? cx2.lineTo(x, y) : cx2.moveTo(x, y))); cx2.closePath(); };
      // 1-2 lived-in repairs per field: irregular torn-edged patches pasted over a hole (doubled paper: darker against
      // the light, a paste rim), and open slits / L-shaped tears (light leaks through by day; lamplight at night)
      const bigCells = pat.cells.filter((cl) => cl[2] - cl[0] > 0.05 && cl[3] - cl[1] > 0.05);
      const pickCell = () => (bigCells.length ? bigCells[Math.floor(R() * bigCells.length)] : [0.05, 0.05, Math.max(0.06, W - bw * 2 - 0.05), Math.max(0.06, H - bw * 2 - 0.05)]);
      const nPatch = W * H > 0.25 ? 1 + (R() < 0.45 ? 1 : 0) : (R() < 0.5 ? 1 : 0);
      for (let k = 0; k < nPatch; k++) {
        // pasted on the room side over a hole, so it may run across bars: 3-7 cm, anywhere in the field
        const rx = (0.015 + R() * 0.02) * ppm, ry = (0.013 + R() * 0.018) * ppm;
        const cx = r.x + rx + R() * Math.max(1, r.w - 2 * rx), cy = r.y + ry + R() * Math.max(1, r.h * 0.85 - 2 * ry);
        const pts = blob(cx, cy, rx, ry);
        g.save(); g.filter = 'blur(0.7px)';
        path(g, pts); g.fillStyle = 'rgba(150,128,96,0.24)'; g.fill();
        g.lineWidth = 2.2; g.strokeStyle = 'rgba(128,100,62,0.22)'; g.stroke();
        g.restore();
        c.save(); path(c, pts); c.fillStyle = C(0.97, 0.05, 0.5, 0.8); c.fill(); c.lineWidth = 3; c.strokeStyle = C(0.82, 0.55, 0.55, 0.5); c.stroke(); c.restore();
      }
      const nTear = W * H > 0.2 ? (R() < 0.7 ? 1 : 0) + (R() < 0.25 ? 1 : 0) : (R() < 0.3 ? 1 : 0);
      for (let k = 0; k < nTear; k++) {
        const cl = pickCell();
        const [ax, ay] = inner(cl[0], cl[3]), [bx, by] = inner(cl[2], cl[1]);
        let x = ax + (0.2 + R() * 0.6) * (bx - ax), y = ay + (0.2 + R() * 0.6) * (by - ay);
        const pts = [[x, y]];
        let an = R() * Math.PI * 2;
        const segs = 5 + Math.floor(R() * 4), stepL = (0.007 + R() * 0.006) * ppm;
        for (let i = 0; i < segs; i++) {
          if (i === Math.floor(segs / 2) && R() < 0.5) an += (R() < 0.5 ? 1 : -1) * (1.2 + R() * 0.5);   // L-shaped
          an += (R() - 0.5) * 0.7;
          x = Math.min(bx - 2, Math.max(ax + 2, x + Math.cos(an) * stepL)); y = Math.min(by - 2, Math.max(ay + 2, y + Math.sin(an) * stepL));
          pts.push([x, y]);
        }
        const line = (cx2) => { cx2.beginPath(); pts.forEach(([px, py], i) => (i ? cx2.lineTo(px, py) : cx2.moveTo(px, py))); };
        g.save(); g.lineJoin = 'round'; g.lineCap = 'round';
        line(g); g.lineWidth = 3.2; g.strokeStyle = 'rgba(105,82,55,0.35)'; g.stroke();          // curled, frayed lips
        line(g); g.lineWidth = 1.1; g.strokeStyle = 'rgba(255,252,242,0.95)'; g.stroke();          // the slit: direct light
        g.restore();
        c.save(); c.lineJoin = 'round';
        line(c); c.lineWidth = 4; c.strokeStyle = C(0.75, 0.5, 0.75, 0.6); c.stroke();
        line(c); c.lineWidth = 1.6; c.strokeStyle = C(0.12, 0.3, 1.0, 1); c.stroke();                // a dark hole into the room
        c.restore();
      }
      // splash / damp stains along the bottom of the field (outside face only), soft and irregular
      for (let i = 0; i < 5; i++) {
        const x = r.x + R() * r.w, y = r.y + r.h * (0.82 + R() * 0.2), rad = 14 + R() * 40;
        const gg = c.createRadialGradient(x, y, 0, x, y, rad);
        gg.addColorStop(0, C(0.5, 0.75, 0.78, 0.25 + R() * 0.3)); gg.addColorStop(0.7, C(0.6, 0.6, 0.8, 0.12 + R() * 0.1)); gg.addColorStop(1, C(0.6, 0.6, 0.8, 0));
        c.fillStyle = gg; c.fillRect(x - rad, y - rad, rad * 2, rad * 2);
      }
      // dust gradient: dust settles on the outside face and thickens toward the bottom rail (greyer outside, a little
      // less light through it inside)
      {
        const y0 = r.y + r.h * 0.45;
        const gi = g.createLinearGradient(0, y0, 0, r.y + r.h); gi.addColorStop(0, 'rgba(120,104,80,0)'); gi.addColorStop(1, 'rgba(120,104,80,0.16)');
        g.fillStyle = gi; g.fillRect(r.x, y0, r.w, r.y + r.h - y0);
        const gc = c.createLinearGradient(0, y0, 0, r.y + r.h); gc.addColorStop(0, C(0.5, 0.42, 0.78, 0)); gc.addColorStop(1, C(0.5, 0.42, 0.78, 0.6));
        c.fillStyle = gc; c.fillRect(r.x, y0, r.w, r.y + r.h - y0);
      }
      // paste lines: the paper is pasted onto the back of every bar; the paste soaks a few mm past the bar edges
      // (yellower, denser paper = a darker halo just outside each silhouette), and dust lodges on top of the
      // horizontal bars (a soft dark band on the paper just above each)
      g.save(); g.beginPath(); g.rect(r.x, r.y, r.w, r.h); g.clip();
      c.save(); c.beginPath(); c.rect(r.x, r.y, r.w, r.h); c.clip();
      g.filter = 'blur(1.1px)'; g.lineCap = 'butt'; c.lineCap = 'butt';
      g.strokeStyle = 'rgba(150,115,62,0.26)'; c.strokeStyle = C(0.68, 0.75, 0.66, 0.6);
      for (const b of pat.bars) {
        const [ax, ay] = inner(b.x0, b.y0), [bx, by] = inner(b.x1, b.y1);
        g.lineWidth = b.w * ppm + 3.2; g.beginPath(); g.moveTo(ax, ay); g.lineTo(bx, by); g.stroke();
        c.lineWidth = b.w * ppm + 4; c.beginPath(); c.moveTo(ax, ay); c.lineTo(bx, by); c.stroke();
      }
      g.filter = 'none';
      for (const b of pat.bars) {
        if (Math.abs(b.y1 - b.y0) > 1e-4) continue;
        const [ax, ay] = inner(b.x0, b.y0), [bx] = inner(b.x1, b.y1);
        const top = ay - (b.w * ppm) / 2, dh = 0.012 * ppm;
        const gd = c.createLinearGradient(0, top - dh, 0, top); gd.addColorStop(0, C(0.5, 0.5, 0.8, 0)); gd.addColorStop(1, C(0.5, 0.5, 0.8, 0.55));
        c.fillStyle = gd; c.fillRect(Math.min(ax, bx), top - dh, Math.abs(bx - ax), dh);
        const gg2 = g.createLinearGradient(0, top - dh, 0, top); gg2.addColorStop(0, 'rgba(110,95,70,0)'); gg2.addColorStop(1, 'rgba(110,95,70,0.1)');
        g.fillStyle = gg2; g.fillRect(Math.min(ax, bx), top - dh, Math.abs(bx - ax), dh);
      }
      g.restore(); c.restore();
      // lattice: inside = soft silhouette (bars are a couple of cm outside the paper);
      //          outside = dust and shadow collecting in the corner between bar and paper
      g.save(); g.beginPath(); g.rect(r.x, r.y, r.w, r.h); g.clip();
      c.save(); c.beginPath(); c.rect(r.x, r.y, r.w, r.h); c.clip();
      g.filter = 'blur(0.9px)'; c.filter = 'blur(4px)';
      g.strokeStyle = 'rgba(38,28,20,0.93)'; g.lineCap = 'square';
      c.strokeStyle = C(0.45, 0.55, 0.8, 0.5); c.lineCap = 'square';
      for (const b of pat.bars) {
        const [ax, ay] = inner(b.x0, b.y0), [bx, by] = inner(b.x1, b.y1);
        g.lineWidth = Math.max(2, b.w * ppm);
        g.beginPath(); g.moveTo(ax, ay); g.lineTo(bx, by); g.stroke();
        c.lineWidth = Math.max(3, b.w * ppm * 1.9);
        c.beginPath(); c.moveTo(ax, ay); c.lineTo(bx, by); c.stroke();
      }
      // border 仔边 + frame shadow at the edges; glue margin
      g.lineWidth = bw * ppm * 2; g.strokeStyle = 'rgba(46,36,28,0.92)'; g.strokeRect(r.x, r.y, r.w, r.h);
      c.lineWidth = bw * ppm * 3.2; c.strokeStyle = C(0.5, 0.6, 0.55, 0.6); c.strokeRect(r.x, r.y, r.w, r.h);
      g.filter = 'none'; c.filter = 'none';
      g.restore(); c.restore();
      tex.needsUpdate = true; condTex.needsUpdate = true;
      api.ms += performance.now() - t0;
      return r.uv;
    },
  };
  return api;
}

// ------------------------------------------------------------------------------------ gauze
const POEM_EAST = { // 李商隱《宿駱氏亭寄懷崔雍崔袞》(Tang, public domain)
  lines: ['竹塢無塵水檻清', '相思迢遞隔重城', '秋陰不散霜飛晚', '留得枯荷聽雨聲'],
  title: '李義山句', seal: '聽雨',
};
const POEM_WEST = { // 陸游《臨安春雨初霽》(Song, public domain)
  lines: ['世味年來薄似紗', '誰令騎馬客京華', '小樓一夜聽春雨', '深巷明朝賣杏花', '矮紙斜行閒作草', '晴窗細乳戲分茶', '素衣莫起風塵歎', '猶及清明可到家'],
  title: '放翁臨安春雨初霽', seal: '園主',
};
const BACK_COUPLETS = [ // 杜甫《春夜喜雨》(Tang, public domain)
  ['好雨知時節', '當春乃發生'], ['隨風潛入夜', '潤物細無聲'], ['野徑雲俱黑', '江船火獨明'], ['曉看紅濕處', '花重錦官城'],
];
const FONT = '"STXingkai","華文行楷","华文行楷","STKaiti","KaiTi","楷体",serif';
const FONT_K = '"STKaiti","KaiTi","楷体",serif';

function silk(g, r, R, tone = 0) {
  const base = [215 - tone * 8, 204 - tone * 10, 177 - tone * 14];
  g.fillStyle = `rgb(${base[0]},${base[1]},${base[2]})`; g.fillRect(r.x, r.y, r.w, r.h);
  // weave: very fine cross lines
  g.globalAlpha = 0.06;
  g.strokeStyle = '#5a4a32'; g.lineWidth = 1;
  for (let y = r.y; y < r.y + r.h; y += 3) { g.beginPath(); g.moveTo(r.x, y + 0.5); g.lineTo(r.x + r.w, y + 0.5); g.stroke(); }
  g.globalAlpha = 0.04;
  for (let x = r.x; x < r.x + r.w; x += 3) { g.beginPath(); g.moveTo(x + 0.5, r.y); g.lineTo(x + 0.5, r.y + r.h); g.stroke(); }
  g.globalAlpha = 1;
  // slubs in the weft
  for (let i = 0; i < 40; i++) {
    const y = r.y + R() * r.h, x = r.x + R() * r.w, L = 10 + R() * 60;
    g.strokeStyle = `rgba(${R() < 0.5 ? '255,250,235' : '120,100,70'},${0.05 + R() * 0.06})`; g.lineWidth = 1 + R();
    g.beginPath(); g.moveTo(x, y); g.lineTo(x + L, y + (R() - 0.5) * 2); g.stroke();
  }
  // age: foxing spots + darker edges + a faint yellowing toward the top (lamp smoke)
  for (let i = 0; i < 12; i++) {
    const x = r.x + R() * r.w, y = r.y + R() * r.h, rad = 3 + R() * 22;
    const gg = g.createRadialGradient(x, y, 0, x, y, rad);
    gg.addColorStop(0, `rgba(140,105,60,${0.04 + R() * 0.07})`); gg.addColorStop(1, 'rgba(140,105,60,0)');
    g.fillStyle = gg; g.fillRect(x - rad, y - rad, rad * 2, rad * 2);
  }
  const eg = g.createLinearGradient(r.x, 0, r.x + r.w, 0);
  eg.addColorStop(0, 'rgba(110,85,50,0.12)'); eg.addColorStop(0.15, 'rgba(0,0,0,0)'); eg.addColorStop(0.85, 'rgba(0,0,0,0)'); eg.addColorStop(1, 'rgba(110,85,50,0.12)');
  g.fillStyle = eg; g.fillRect(r.x, r.y, r.w, r.h);
  const vg = g.createLinearGradient(0, r.y, 0, r.y + r.h);
  vg.addColorStop(0, 'rgba(120,90,50,0.10)'); vg.addColorStop(0.35, 'rgba(0,0,0,0)');
  g.fillStyle = vg; g.fillRect(r.x, r.y, r.w, r.h);
}

function seal(g, x, y, s, text, R) {
  g.save();
  g.translate(x, y); g.rotate((R() - 0.5) * 0.05);
  g.fillStyle = `rgba(${150 + R() * 20},${28 + R() * 10},${22},0.84)`;
  g.fillRect(-s / 2, -s / 2, s, s);
  g.globalCompositeOperation = 'destination-out';
  g.fillStyle = 'rgba(0,0,0,0.9)';
  g.font = `${Math.round(s * 0.42)}px ${FONT_K}`; g.textAlign = 'center'; g.textBaseline = 'middle';
  const ch = [...text];
  if (ch.length >= 2) { g.fillText(ch[0], s * 0.2, -s * 0.2); g.fillText(ch[1], s * 0.2, s * 0.22); if (ch[2]) g.fillText(ch[2], -s * 0.2, -s * 0.2); if (ch[3]) g.fillText(ch[3], -s * 0.2, s * 0.22); }
  else g.fillText(text, 0, 0);
  // worn edges and uneven paste of the seal
  for (let i = 0; i < 18; i++) { g.globalAlpha = 0.3 + R() * 0.7; g.beginPath(); g.arc((R() - 0.5) * s, (R() - 0.5) * s, R() * s * 0.06, 0, 6.28); g.fill(); }
  g.restore();
}

// ---------------------------------------------------------------------- brush-ink character model
let _scratch = null, _dry = null, _halo = null;
/** dry-brush streak mask (飛白): white = ink stays, transparent streaks = bare silk */
function dryMask(R) {
  if (_dry) return _dry;
  const S = 256; _dry = makeCanvas(S); const d = _dry.getContext('2d');
  d.clearRect(0, 0, S, S);
  for (let i = 0; i < 260; i++) {
    const y = R() * S * 1.4 - S * 0.2, x = R() * S;
    d.strokeStyle = `rgba(0,0,0,${0.25 + R() * 0.75})`; d.lineWidth = 0.6 + R() * 2.2;
    d.beginPath(); d.moveTo(x - S * 0.5, y + S * 0.18); d.quadraticCurveTo(x, y + (R() - 0.5) * 20, x + S * 0.5, y - S * 0.22); d.stroke();
  }
  return _dry;
}
/**
 * One brush-written character. load 0..1 = ink left on the brush (1 just after dipping).
 * Wet ink bleeds into the silk (soft halo), dense ink pools at stroke ends, a drying brush leaves
 * 飛白 streaks, and the density varies across the character.
 */
function brushChar(g, ch, x, y, size, R, load) {
  const S = Math.ceil(size * 1.5);
  if (!_scratch || _scratch.width < S) { _scratch = makeCanvas(Math.max(S, 256)); }
  const sc = _scratch, s = sc.getContext('2d');
  s.setTransform(1, 0, 0, 1, 0, 0); s.globalCompositeOperation = 'source-over'; s.filter = 'none'; s.globalAlpha = 1;
  s.clearRect(0, 0, sc.width, sc.height);
  const fs = Math.round(size * (0.92 + R() * 0.12));
  s.save();
  s.translate(S / 2 + (R() - 0.5) * size * 0.05, S / 2);
  s.rotate((R() - 0.5) * 0.07);
  s.transform(1, 0, (R() - 0.5) * 0.08, 1, 0, 0);             // a hint of slant
  s.font = `${fs}px ${FONT}`; s.textAlign = 'center'; s.textBaseline = 'middle';
  s.fillStyle = '#000';
  s.fillText(ch, 0, 0);
  // slightly heavier pressure: second pass offset a hair down-right
  s.globalAlpha = 0.55; s.fillText(ch, size * 0.012, size * 0.01);
  s.restore();
  // density variation across the glyph: a broad gradient (ink runs out along the writing direction)
  s.globalCompositeOperation = 'destination-out';
  const gx = s.createLinearGradient(0, 0, S * (0.6 + R() * 0.6), S);
  const fade = (1 - load) * 0.55;
  gx.addColorStop(0, `rgba(0,0,0,${fade * 0.3})`); gx.addColorStop(1, `rgba(0,0,0,${Math.min(0.8, fade + 0.1 * R())})`);
  s.fillStyle = gx; s.fillRect(0, 0, S, S);
  // blotchy density (silk absorbs unevenly)
  for (let i = 0; i < 6; i++) {
    const bx = R() * S, by = R() * S, br = S * (0.08 + R() * 0.2);
    const gb = s.createRadialGradient(bx, by, 0, bx, by, br);
    gb.addColorStop(0, `rgba(0,0,0,${0.08 + R() * 0.14})`); gb.addColorStop(1, 'rgba(0,0,0,0)');
    s.fillStyle = gb; s.fillRect(bx - br, by - br, br * 2, br * 2);
  }
  // dry brush
  if (load < 0.62) {
    s.globalAlpha = Math.min(1, (0.62 - load) * 2.6);
    s.save(); s.translate(S / 2, S / 2); s.rotate((R() - 0.5) * 1.2); s.drawImage(dryMask(R), -S * 0.75, -S * 0.75, S * 1.5, S * 1.5); s.restore();
    s.globalAlpha = 1;
  }
  s.globalCompositeOperation = 'source-over';
  // composite onto the silk: wet bleed halo first (cheap blur: down- then up-sample), then the core
  const ink = 0.55 + 0.45 * load;
  const tone = 14 + (1 - load) * 26;
  const hs = Math.max(8, Math.round(S / (3.2 - load * 0.8)));
  if (!_halo || _halo.width < hs) _halo = makeCanvas(Math.max(hs, 96));
  const h = _halo.getContext('2d');
  h.setTransform(1, 0, 0, 1, 0, 0); h.clearRect(0, 0, _halo.width, _halo.height);
  h.imageSmoothingQuality = 'high';
  h.drawImage(sc, 0, 0, S, S, 0, 0, hs, hs);
  g.save();
  g.globalCompositeOperation = 'multiply';
  g.imageSmoothingQuality = 'high';
  g.globalAlpha = 0.26 * ink;
  g.drawImage(_halo, 0, 0, hs, hs, x - S / 2 - 1, y - S / 2 - 1, S + 2, S + 2);
  g.globalCompositeOperation = 'source-over';
  // tint the core: draw glyph alpha as warm-black ink
  s.globalCompositeOperation = 'source-in';
  s.fillStyle = `rgb(${tone + 4},${tone},${tone - 4})`;
  s.fillRect(0, 0, S, S);
  s.globalCompositeOperation = 'source-over';
  g.globalAlpha = 0.9 * ink + 0.08;
  g.drawImage(sc, 0, 0, S, S, x - S / 2, y - S / 2, S, S);
  g.restore();
}

/** Brush-written column. state.load carries the ink load across characters (reloads every 3-5 chars). */
function inkColumn(g, chars, x, y0, size, R, step = 1.0, state = { load: 1, left: 4 }) {
  let y = y0;
  for (const ch of chars) {
    if (state.left <= 0) { state.load = 0.95 + R() * 0.05; state.left = 3 + Math.floor(R() * 3); }
    brushChar(g, ch, x + (R() - 0.5) * size * 0.06, y + size / 2, size, R, state.load);
    state.load = Math.max(0.3, state.load - (0.1 + R() * 0.08)); state.left--;
    y += size * step * (0.97 + R() * 0.06);
  }
  return y;
}

export function createGauzeAtlas() {
  const SW = 3072, SH = 2048, ppm = 500;
  const canvas = makeCanvas(SW, SH); const g = canvas.getContext('2d');
  g.fillStyle = '#e6dfca'; g.fillRect(0, 0, SW, SH);
  const shelf = new Shelf(SW, SH, ppm, 'gauze');
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
  const R = rng(4711);
  const api = {
    texture: tex,
    /**
     * kind: 'plain' | {poem:'east'|'west', idx} | {couplet: i}
     * clear: [x0,y0,x1,y1] clear centre area (field coords) where the writing goes.
     */
    ms: 0,
    add(W, H, kind, clear) {
      const t0 = performance.now();
      const r = shelf.alloc(W, H); if (!r) return () => [0, 0];
      silk(g, r, R, kind === 'plain' ? 0.3 : 0);
      api.silkMs = (api.silkMs || 0) + performance.now() - t0;
      const [cx0, cy0, cx1, cy1] = clear || [0, 0, W, H];
      const [px0, py0] = r.px(cx0, cy1), [px1, py1] = r.px(cx1, cy0);
      const cw = px1 - px0, ch = py1 - py0;
      if (kind && kind.poem) {
        const P = kind.poem === 'east' ? POEM_EAST : POEM_WEST;
        const line = [...P.lines[kind.idx]];
        const last = kind.idx === P.lines.length - 1;
        const size = Math.min(cw * 0.62, (ch * (last ? 0.80 : 0.9)) / line.length);
        const x = px0 + cw * (last ? 0.62 : 0.5);
        const y0 = py0 + (ch - size * line.length) * (last ? 0.18 : 0.42);
        inkColumn(g, line, x, y0, size, R, 1.0, { load: 0.9 + R() * 0.1, left: 2 + Math.floor(R() * 3) });
        if (last) { // inscription column + seal
          const s2 = size * 0.36;
          const yEnd = inkColumn(g, [...P.title], px0 + cw * 0.24, y0 + size * 1.2, s2, R, 1.02, { load: 0.85, left: 5 });
          seal(g, px0 + cw * 0.24, yEnd + s2 * 0.9, s2 * 1.2, P.seal, R);
        }
        if (kind.idx === 0) seal(g, px0 + cw * 0.5, y0 - size * 0.55, size * 0.38, '雨', R); // 引首章
      } else if (kind && kind.couplet !== undefined) {
        const C = BACK_COUPLETS[kind.couplet % BACK_COUPLETS.length];
        const n = [...C[0]].length;
        const size = Math.min(cw * 0.36, (ch * 0.8) / n);
        const y0 = py0 + (ch - size * n) * 0.4;
        const st = { load: 1, left: 3 };
        inkColumn(g, [...C[0]], px0 + cw * 0.70, y0, size, R, 1.0, st);
        inkColumn(g, [...C[1]], px0 + cw * 0.30, y0 + size * 0.3, size, R, 1.0, st);
        seal(g, px0 + cw * 0.30, y0 + size * (n + 0.3) + size * 0.45, size * 0.34, '少陵', R);
      }
      tex.needsUpdate = true;
      api.ms += performance.now() - t0;
      return r.uv;
    },
  };
  return api;
}
