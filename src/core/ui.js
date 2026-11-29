// HTML overlay: day/night, time slider, rain, view mode, POI chips, loading screen.
import { POIS } from '../layout.js';
import { shichen } from './env.js';
import { switchQualityTier } from './quality.js';

const $ = (id) => document.getElementById(id);
const fmt = (t) => { const h = Math.floor(t) % 24, m = Math.floor((t % 1) * 60); return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`; };

export class UI {
  constructor(ctx) {
    this.ctx = ctx;
    const env = ctx.env, rig = ctx.rig;
    $('bDay').onclick = () => { if (!env.isDay || env.transition) env.goTo(14.0); };
    $('bNight').onclick = () => { if (env.isDay || env.transition) env.goTo(20.5); };
    $('time').oninput = (e) => env.setTime(parseFloat(e.target.value));
    // round 3: the slider / buttons give the keyboard focus back once used (W A S D / arrows walk again)
    for (const ev of ['change', 'pointerup']) $('time').addEventListener(ev, (e) => e.target.blur());
    $('bRain').onclick = () => env.setRain(0.55);
    $('bAfter').onclick = () => env.setRain(0.0);
    $('bOrbit').onclick = () => rig.exitFP();
    $('bWalk').onclick = () => { rig.enterFP('courtyard'); rig.lockPointer?.(); };   // 11-13: mouse locked at once (FPS look)
    if ($('bCine')) $('bCine').onclick = () => ctx.cinecam?.toggle();   // r4 cinecam: 运镜 (C)
    if ($('qSel') && ctx.quality) {
      $('qSel').value = ctx.quality.id;
      $('qSel').onchange = (e) => { e.target.blur(); switchQualityTier(e.target.value); };
    }
    if ($('bDrs') && ctx.drs) {
      $('bDrs').classList.toggle('on', ctx.drs.enabled);
      $('bDrs').onclick = () => { ctx.drs.enabled = !ctx.drs.enabled; $('bDrs').classList.toggle('on', ctx.drs.enabled); };
    }
    // 11-13: one-click fullscreen (button 全屏 / key F); the button lights while fullscreen
    if ($('bFull')) {
      $('bFull').onclick = () => toggleFullscreen();
      document.addEventListener('fullscreenchange', () => $('bFull').classList.toggle('on', !!document.fullscreenElement));
    }
    $('bar').addEventListener('click', (e) => { if (e.target.closest?.('button')) e.target.closest('button').blur(); });
    addEventListener('keydown', (e) => {
      if (e.code === 'KeyN') env.toggleDayNight();
      if (e.code === 'KeyF' && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) toggleFullscreen();
      if (e.code === 'KeyV') { if (rig.mode === 'fp') rig.exitFP(); else { rig.enterFP('courtyard'); rig.lockPointer?.(); } }
      if (e.code === 'F8') { const s = $('stats'); s.style.display = s.style.display === 'block' ? 'none' : 'block'; }
    });
    const pois = $('pois');
    for (const [key, p] of Object.entries(POIS)) {
      if (p.mode !== 'fp') continue;
      const b = document.createElement('button'); b.className = 'btn'; b.textContent = p.label;
      b.onclick = () => { b.blur(); rig.enterFP(key); rig.lockPointer?.(); };
      pois.appendChild(b);
    }
    this.setMode('orbit');
    this._t = 0;
  }
  setMode(mode) {
    $('bOrbit').classList.toggle('on', mode === 'orbit');
    $('bWalk').classList.toggle('on', mode === 'fp');
    $('bCine')?.classList.toggle('on', mode === 'cine');   // r4 cinecam
    $('pois').style.display = mode === 'fp' ? 'flex' : 'none';
    this.setLocked(false);
  }
  setLocked(locked) {
    const fp = this.ctx.rig.mode === 'fp';
    $('cross').style.display = fp && locked ? 'block' : 'none';
    if (this.ctx.rig.mode === 'cine') { $('hint').innerHTML = '空格 暂停 · ← → 换镜<br>C 或 Esc 退出运镜'; return; }   // r4 cinecam
    $('hint').innerHTML = fp
      ? (locked ? 'W A S D 行走 · Shift 奔跑 · 鼠标 环顾<br>Esc 释放鼠标' : this.ctx.rig.lockBlocked
        ? '此窗口不允许锁定鼠标：请用 Chrome / Edge 直接打开文件<br>拖拽环顾 · W A S D 行走 · Esc 返回环视'
        : '点击画面 鼠标环顾<br>W A S D 行走 · Q E 转身 · Esc 返回环视')
      : '左键拖拽 旋转 · 右键 平移 · 滚轮 缩放<br>N 昼夜 · V 漫游 · C 运镜 · M 声音 · F 全屏';   // r4 sound: M
  }
  update(dt) {
    this._t -= dt; if (this._t > 0) return; this._t = 0.2;
    const env = this.ctx.env;
    $('clock').innerHTML = `<b>${shichen(env.time)}</b>${fmt(env.time)}`;
    const slider = $('time'); if (document.activeElement !== slider) slider.value = env.time.toFixed(2);
    $('bDay').classList.toggle('on', env.day >= 0.5);
    $('bNight').classList.toggle('on', env.day < 0.5);
    $('bRain').classList.toggle('on', env.rainTarget > 0.05);
    $('bAfter').classList.toggle('on', env.rainTarget <= 0.05);
    const fp = $('fpsPill');
    if (fp && window.__stats) {
      const f = Math.round(window.__stats.fps || 0);
      const pr = this.ctx.drs ? this.ctx.drs.currentPr : (this.ctx.quality?.pr || 1);
      fp.textContent = `${f} FPS${pr < 0.98 ? ' ' + Math.round(pr * 100) + '%' : ''}`;
    }
    const s = $('stats');
    if (s.style.display === 'block' && window.__stats) {
      const st = window.__stats;
      s.textContent = `fps ${st.fps?.toFixed(0)}  calls ${st.calls}  tris ${(st.triangles / 1e6).toFixed(2)}M\ngeo ${st.geometries} tex ${st.textures} prog ${st.programs}\n${env.hud().shichen} elev ${env.sunElev.toFixed(1)}° day ${env.day.toFixed(2)} lamps ${env.lamps.toFixed(2)}`;
    }
  }
}

/** 11-13: fullscreen on / off (must run inside a click / key press: browsers require a user gesture) */
export function toggleFullscreen(on = !document.fullscreenElement) {
  try {
    if (on && !document.fullscreenElement) return document.documentElement.requestFullscreen?.({ navigationUI: 'hide' })?.catch?.(() => {});
    if (!on && document.fullscreenElement) return document.exitFullscreen?.()?.catch?.(() => {});
  } catch (e) { /* not allowed here (embedded frame) */ }
}
window.__tyFullscreen = toggleFullscreen;

export const loading = {
  set(label, frac) {
    if (window.__tyLoad) { window.__tyLoad.set(label, frac); return; }   // 11-14: index.html progress (time-mapped, creeping)
    const el = document.querySelector('#loading .p'); if (el) el.textContent = label;
    const bar = document.querySelector('#loading .bar i'); if (bar && frac !== undefined) bar.style.width = `${Math.round(frac * 100)}%`;
  },
  done() {
    window.__tyLoad?.done();
    const l = $('loading'); if (!l) return; l.style.opacity = '0'; setTimeout(() => l.remove(), 1500);
  },
};

export function showError(msg) {
  const e = $('err'); if (!e) return;
  e.style.display = 'block'; e.textContent += msg + '\n';
}
