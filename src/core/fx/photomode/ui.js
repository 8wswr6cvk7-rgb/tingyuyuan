// photomode/ui.js — overlay for the photo mode: status line (build progress / samples), 保存图片, 返回.
// Styled like the engine's #bar (paper pill, serif); a transparent full-screen shield swallows pointer input
// so the camera rig cannot move while the frame develops.
const CSS = `
#pmShield { position: fixed; inset: 0; z-index: 20; cursor: default; background: transparent; }
#pmPanel { position: fixed; z-index: 21; left: 0; right: 0; margin: 0 auto; width: max-content; max-width: calc(100vw - 32px);
  bottom: 22px; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; justify-content: center;
  background: var(--paper, rgba(244,240,230,.86)); backdrop-filter: blur(10px) saturate(1.1); -webkit-backdrop-filter: blur(10px);
  border: 1px solid var(--line, rgba(40,38,34,.18)); border-radius: 999px; padding: 6px; box-shadow: 0 6px 30px rgba(0,0,0,.18);
  font-family: var(--serif, serif); color: var(--ink, #1e2020); user-select: none; }
#pmPanel .pmStatus { min-width: 220px; padding: 0 12px; font-size: 13px; letter-spacing: .08em; color: var(--muted, #6d6a62); text-align: center; font-variant-numeric: tabular-nums; }
#pmPanel .pmStatus b { color: var(--ink, #1e2020); font-weight: 600; font-family: var(--kai, serif); font-size: 15px; margin-right: 8px; letter-spacing: .2em; }
#pmPanel .pmBar { width: 120px; height: 2px; background: rgba(0,0,0,.12); border-radius: 2px; overflow: hidden; }
#pmPanel .pmBar i { display: block; height: 100%; width: 0%; background: var(--accent, #8c2f22); transition: width .3s; }
#pmPanel .btn[disabled] { opacity: .4; cursor: default; }
#pmFlash { position: fixed; inset: 0; z-index: 19; background: #fff; opacity: 0; pointer-events: none; transition: opacity .5s ease-out; }
body.pmHide #pmPanel { display: none; }
`;

export class PhotoUI {
  constructor({ onSave, onBack, onDenoise }) {
    if (!document.getElementById('pmStyle')) {
      const st = document.createElement('style'); st.id = 'pmStyle'; st.textContent = CSS; document.head.appendChild(st);
    }
    this.shield = document.createElement('div'); this.shield.id = 'pmShield';
    this.flash = document.createElement('div'); this.flash.id = 'pmFlash';
    this.panel = document.createElement('div'); this.panel.id = 'pmPanel';
    this.panel.innerHTML = `<div class="pmStatus"><b>照片</b><span class="pmText">准备中</span></div><div class="pmBar"><i></i></div>
      <div class="sep"></div><button class="btn pmDen" title="降噪 (D)">降噪</button><button class="btn pmSave" title="保存图片 (S)">保存图片</button><button class="btn pmBack" title="返回 (Esc / P)">返回</button>`;
    this.text = this.panel.querySelector('.pmText');
    this.bar = this.panel.querySelector('.pmBar i');
    this.btnSave = this.panel.querySelector('.pmSave');
    this.btnDen = this.panel.querySelector('.pmDen');
    this.panel.querySelector('.pmBack').onclick = (e) => { e.stopPropagation(); onBack(); };
    this.btnSave.onclick = (e) => { e.stopPropagation(); onSave(); };
    this.btnDen.onclick = (e) => { e.stopPropagation(); onDenoise(); };
    for (const el of [this.shield, this.panel]) {
      for (const ev of ['pointerdown', 'pointermove', 'pointerup', 'wheel', 'contextmenu', 'dblclick']) el.addEventListener(ev, (e) => { e.stopPropagation(); if (ev === 'wheel' || ev === 'contextmenu') e.preventDefault(); }, { passive: false });
    }
    this.visible = false;
  }
  show() {
    if (this.visible) return;
    document.body.append(this.flash, this.shield, this.panel);
    for (const id of ['bar', 'pois', 'hint', 'cross', 'title', 'stats']) { const el = document.getElementById(id); if (el) { el.dataset.pmPrev = el.style.visibility; el.style.visibility = 'hidden'; } }
    this.visible = true;
    this.setReady(false);
  }
  hide() {
    if (!this.visible) return;
    this.flash.remove(); this.shield.remove(); this.panel.remove();
    for (const id of ['bar', 'pois', 'hint', 'cross', 'title', 'stats']) { const el = document.getElementById(id); if (el) el.style.visibility = el.dataset.pmPrev || ''; }
    this.visible = false;
  }
  status(text, frac) {
    this.text.textContent = text;
    if (frac !== undefined) this.bar.style.width = `${Math.round(Math.max(0, Math.min(1, frac)) * 100)}%`;
  }
  setReady(ready) { this.btnSave.disabled = !ready; this.btnDen.disabled = !ready; }
  setDenoise(on) { this.btnDen.classList.toggle('on', on); }
  shutter() { this.flash.style.transition = 'none'; this.flash.style.opacity = '0.55'; requestAnimationFrame(() => { this.flash.style.transition = 'opacity .6s ease-out'; this.flash.style.opacity = '0'; }); }
}
