// =============================================================================
//  cinecam/ui.js — DOM side of the 运镜 mode (r4): shot list + transport, 2.39:1 letterbox, frozen-frame
//  dissolves, shot captions, keyboard (C toggle, Space pause, ← → previous / next, Esc exit), idle auto-hide.
//  Built by ctx.cinecam.initUI() (never in ?shot=1 pages). Styles are injected here (index.html only carries
//  the 运镜 button in #bar).
// =============================================================================
import { SCOPE } from './path.js';
import { createTourMap } from './tourmap.js';   // r8: 入园游览 route map in the letterbox band

// r8: the tour has 21 shots (was: up to 十二)
const NUM = Array.from({ length: 40 }, (_, i) => { const d = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九'], n = i + 1; return n < 10 ? d[n] : n === 10 ? '十' : n < 20 ? '十' + d[n - 10] : d[Math.floor(n / 10)] + '十' + d[n % 10]; });
const CSS = `
#cineFade { position: fixed; inset: 0; width: 100%; height: 100%; z-index: 5; pointer-events: none; opacity: 0; display: block; }
#cineLB { position: fixed; inset: 0; z-index: 6; pointer-events: none; }
#cineLB i { position: absolute; background: #040404; transition: height .9s cubic-bezier(.45,0,.2,1), width .9s cubic-bezier(.45,0,.2,1); }
#cineLB .t { left: 0; right: 0; top: 0; height: 0; } #cineLB .b { left: 0; right: 0; bottom: 0; height: 0; }
#cineLB .l { top: 0; bottom: 0; left: 0; width: 0; } #cineLB .r { top: 0; bottom: 0; right: 0; width: 0; }
#cineCap { position: fixed; z-index: 7; left: 34px; top: 22px; pointer-events: none; color: rgba(236,230,216,.92); opacity: 0;
  transition: opacity 1.4s ease; text-shadow: 0 1px 10px rgba(0,0,0,.45); font-family: var(--serif); }
#cineCap.show { opacity: 1; }
#cineCap .n { font-family: var(--kai); font-size: 26px; letter-spacing: .35em; }
#cineCap .d { font-size: 12px; letter-spacing: .22em; opacity: .72; margin-top: 6px; }
#cine { left: 0; right: 0; margin: 0 auto; width: max-content; max-width: calc(100vw - 32px); bottom: 78px; display: none; flex-direction: row; flex-wrap: wrap;
  justify-content: center; align-items: center; gap: 2px 10px; position: fixed;
  background: var(--paper); border: 1px solid var(--line); border-radius: 12px; padding: 4px 6px 6px; backdrop-filter: blur(8px); }
/* r5: docked inside the bottom letterbox band (dark glass, no paper card over the picture) */
#cine.docked { background: rgba(18,17,15,.55); border-color: rgba(255,255,255,.08); backdrop-filter: none; }
#cine.docked .btn { color: rgba(236,230,216,.86); background: transparent; border-color: rgba(255,255,255,.12); }
#cine.docked .btn.on { color: #1b1a17; background: rgba(236,230,216,.86); }
#cine.docked .chip b { color: rgba(236,230,216,.5); }
#cine.docked .prog { background: rgba(255,255,255,.1); }
#cine .row { display: flex; gap: 3px; flex-wrap: wrap; justify-content: center; align-items: center; }
#cine .btn { font-size: 13px; padding: 5px 10px; }
#cine .chip { font-size: 12.5px; padding: 5px 9px; letter-spacing: .08em; }
#cine .chip b { font-weight: 400; font-family: var(--kai); color: var(--muted); margin-right: 4px; }
#cine .chip.on b { color: inherit; }
#cine .prog { position: absolute; left: 12px; right: 12px; bottom: 2px; height: 2px; background: rgba(0,0,0,.08); border-radius: 2px; overflow: hidden; }
#cine .prog i { display: block; height: 100%; width: 0; background: var(--accent); }
#cine .sep { height: 16px; }
.ui { transition: opacity .6s ease; }
body.cine #title { opacity: 0; }
body.cine #bar { opacity: 0 !important; pointer-events: none !important; visibility: hidden; }   /* r5: main bar out while
   in 运镜 (the docked shot list sits where it was). r6 (a5-reqs#2): FULLY hidden (visibility: no ghost 环视 / 漫游
   under the shot list); the panel carries its own 环视 / 漫游 exits -> cinecam.exit({ to }) */
body.cine.cine-idle .ui { opacity: 0 !important; pointer-events: none !important; }
body.cine.cine-idle { cursor: none; }
`;

export function createCineUI(ctx, api) {
  const P = api.state;
  const EDIT = ctx.params?.get?.('cinedit') === '1';
  const el = (tag, attrs = {}, parent = document.body) => { const e = document.createElement(tag); Object.assign(e, attrs); parent.appendChild(e); return e; };
  el('style', { textContent: CSS }, document.head);

  // ---------------------------------------------------------------- dissolve overlay (frozen last frame)
  const fade = el('canvas', { id: 'cineFade' });
  const fctx = fade.getContext('2d', { alpha: false });
  const F = { t: 0, D: 0, on: false };
  function capture(src) {
    if (fade.width !== src.width || fade.height !== src.height) { fade.width = src.width; fade.height = src.height; }
    fctx.drawImage(src, 0, 0);
  }
  function dissolveStart(D) { F.t = 0; F.D = Math.max(0.05, D); F.on = true; fade.style.opacity = '1'; }
  function dissolveStop() { F.on = false; fade.style.opacity = '0'; }

  // ---------------------------------------------------------------- letterbox
  const lb = el('div', { id: 'cineLB' });
  const bars = { t: el('i', { className: 't' }, lb), b: el('i', { className: 'b' }, lb), l: el('i', { className: 'l' }, lb), r: el('i', { className: 'r' }, lb) };
  function layoutBars() {
    const on = P.active && P.letterbox, W = innerWidth, H = innerHeight;
    let h = 0, w = 0;
    if (on) { if (W / H < SCOPE) h = Math.max(0, (H - W / SCOPE) / 2); else w = Math.max(0, (W - H * SCOPE) / 2); }
    bars.t.style.height = bars.b.style.height = `${h.toFixed(1)}px`;
    bars.l.style.width = bars.r.style.width = `${w.toFixed(1)}px`;
    cap.style.top = `${Math.max(14, h * 0.5 - 24).toFixed(0)}px`;
    cap.style.left = `${(w + 34).toFixed(0)}px`;
    map?.layout({ top: h, side: w });
    // r5: the shot list sits inside the bottom band when it fits (else above the bar, auto-hidden while playing)
    const ph = panel.offsetHeight || 36;
    const docked = on && h >= ph + 8;
    panel.classList.toggle('docked', docked);
    panel.style.bottom = docked ? `${((h - ph) / 2).toFixed(1)}px` : '';
  }
  addEventListener('resize', layoutBars);

  // ---------------------------------------------------------------- caption
  const cap = el('div', { id: 'cineCap' });
  // r8: route map (tour sequence; ?tourmap=0 off, ?tourmap=1 also for the film sequence)
  const tm = ctx.params?.get?.('tourmap');
  let map = null;
  if (tm !== '0' && (api.sequenceName === 'tour' || tm === '1')) { try { map = createTourMap(ctx, api); } catch (e) { console.warn('[cinecam] tour map', e); } }
  let capTimer = 0;
  function onShot(item, def) {
    const i = item ? item.index : 0;
    const f = Array.isArray(def.focal) ? `${def.focal[0][1]}–${def.focal[def.focal.length - 1][1]}` : def.focal;
    const N = Array.isArray(def.fstop) ? def.fstop[0][1] : def.fstop;
    const lens = EDIT ? `　·　${f}mm　T${N}` : '';   // r5: lens / stop line only for authoring (?cinedit=1)
    cap.innerHTML = `<div class="n">${i < 0 ? '试' : (NUM[i] || i + 1)}　${def.title}</div><div class="d">${def.note}${lens}</div>`;
    cap.classList.add('show'); capTimer = 4.2;
    map?.onShot(item);
    refresh();
  }

  // ---------------------------------------------------------------- panel
  const panel = el('div', { id: 'cine', className: 'ui' });
  const rowShots = el('div', { className: 'row' }, panel);
  const rowCtl = el('div', { className: 'row' }, panel);
  const prog = el('div', { className: 'prog' }, panel); const progBar = el('i', {}, prog);
  const chips = api.sequence.items.map((it) => {
    const d = api.shots.find((s) => s.id === it.shotId);
    const b = el('button', { className: 'btn chip', title: `${d.note}（${it.duration} 秒）` }, rowShots);
    b.innerHTML = `<b>${NUM[it.index] || it.index + 1}</b>${d.title}`;
    b.onclick = () => { b.blur(); api.playShot(it.shotId); };
    return b;
  });
  const mk = (label, title, fn) => { const b = el('button', { className: 'btn', title, textContent: label }, rowCtl); b.onclick = () => { b.blur(); fn(); }; return b; };
  const bPrev = mk('上一镜', '上一镜 (←)', () => api.prev());
  const bPlay = mk('暂停', '播放 / 暂停 (空格)', () => api.togglePlay());
  const bNext = mk('下一镜', '下一镜 (→)', () => api.next());
  el('div', { className: 'sep' }, rowCtl);
  const bAuto = mk('连播', '连播：一镜接一镜（关：单镜循环）', () => api.setAuto(!P.auto));
  const bLB = mk('遮幅', '2.39:1 遮幅', () => api.setLetterbox(!P.letterbox));
  const bHH = mk('手持', '手持微晃', () => api.setHandheld(!P.handheld));
  el('div', { className: 'sep' }, rowCtl);
  // r6 (a5-reqs#2): the main bar's 环视 / 漫游 live here while 运镜 runs (the bar itself is hidden); C / Esc still
  // return to the mode the visitor came from
  mk('环视', '退出运镜，回到环视', () => api.exit({ to: 'orbit' })).classList.add('exit');
  mk('漫游', '退出运镜，入园漫游 (V)', () => api.exit({ to: 'fp' })).classList.add('exit');
  void bPrev; void bNext;

  function refresh() {
    const cur = api.currentShotId;
    chips.forEach((b, i) => b.classList.toggle('on', api.sequence.items[i].shotId === cur));
    bPlay.textContent = P.playing ? '暂停' : '播放';
    bAuto.classList.toggle('on', P.auto); bLB.classList.toggle('on', P.letterbox); bHH.classList.toggle('on', P.handheld);
    document.body.classList.toggle('cine-playing', !!(P.active && P.playing));
    layoutBars();
  }

  // ---------------------------------------------------------------- idle auto-hide while the film runs
  let idle = 0;
  const wake = () => { idle = 0; document.body.classList.remove('cine-idle'); };
  addEventListener('pointermove', wake, { passive: true });
  addEventListener('pointerdown', wake, { passive: true });

  function setActive(on) {
    document.body.classList.toggle('cine', on);
    panel.style.display = on ? 'flex' : 'none';
    if (!on) { cap.classList.remove('show'); document.body.classList.remove('cine-idle', 'cine-playing'); }
    map?.setActive(on);
    wake();
    refresh();
  }

  // ---------------------------------------------------------------- keyboard
  addEventListener('keydown', (e) => {
    const tg = e.target, tag = tg?.tagName;
    const isRange = tag === 'INPUT' && tg.type === 'range';
    if (tag === 'TEXTAREA' || (tag === 'INPUT' && !isRange) || tg?.isContentEditable) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.code === 'KeyC') { if (!e.repeat) api.toggle(); return; }
    if (!api.active) return;
    wake();
    if (isRange && (e.code.startsWith('Arrow') || e.code === 'Space')) { tg.blur(); }
    if (e.code === 'Space') { e.preventDefault(); if (!e.repeat) api.togglePlay(); }
    else if (e.code === 'ArrowRight') { e.preventDefault(); if (!e.repeat) api.next(); }
    else if (e.code === 'ArrowLeft') { e.preventDefault(); if (!e.repeat) api.prev(); }
    else if (e.code === 'Escape') api.exit();
  });

  // ---------------------------------------------------------------- per frame (from cinecam.beforeFrame)
  let refreshT = 0;
  function frame(step) {
    if (F.on) {
      F.t += step;
      const x = Math.min(1, F.t / F.D), w = 1 - x * x * (3 - 2 * x);
      fade.style.opacity = w.toFixed(4);
      if (x >= 1) dissolveStop();
    }
    if (!P.active) return;
    if (capTimer > 0) { capTimer -= step; if (capTimer <= 0) cap.classList.remove('show'); }
    map?.frame(step);
    idle += step;
    if (idle > 2.8 && P.playing && !document.body.classList.contains('cine-idle')) document.body.classList.add('cine-idle');
    const id = api.currentShotId;
    if (id) progBar.style.width = `${Math.min(100, (P.t / api.duration(id)) * 100).toFixed(2)}%`;
    if ((refreshT -= step) <= 0) { refreshT = 0.25; refresh(); }
  }

  layoutBars();
  return { setActive, refresh, frame, capture, dissolveStart, dissolveStop, onShot, map, elements: { panel, fade, lb, cap, map: map?.el || null } };
}
