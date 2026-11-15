// =============================================================================
//  cinecam/edit.js — ?cinedit=1 authoring helper for the 运镜 shot library (dev only, r4).
// =============================================================================
//  Compose a view in 环视 / 漫游 (or pause a playing shot), press K (or 记帧): the current camera becomes a
//  keyframe { pos, look, mm }. `look` is the first surface under the frame centre (collision BVH: walls,
//  floors, furniture, rocks; else 8 m ahead), `mm` the full-frame-equivalent focal length of the current FOV.
//  Every record prints the whole draft shot as JSON to the console ('[cinedit]') and into the panel; 试播
//  plays it as a loop in 运镜 (ctx.cinecam.previewShot), 复制 copies the JSON. Paste the result into
//  src/core/cinecam/shots.js and refine (duration, ease, focus keys, handheld).
import * as THREE from 'three';
import { SCOPE } from './path.js';

const r3 = (v) => [+v.x.toFixed(2), +v.y.toFixed(2), +v.z.toFixed(2)];

export function createEditor(ctx, api) {
  const { camera } = ctx;
  const keys = [];
  const box = document.createElement('div');
  box.className = 'ui';
  box.style.cssText = 'right:12px;top:64px;width:330px;font:11px/1.5 monospace;color:#e8e4da;background:rgba(0,0,0,.62);padding:8px 9px;border-radius:8px;z-index:12;';
  box.innerHTML = '<div style="font:13px var(--serif);letter-spacing:.2em;margin-bottom:4px">运镜 · 取景记录 (K)</div><div class="live"></div>'
    + '<div class="btns" style="display:flex;gap:4px;flex-wrap:wrap;margin:6px 0"></div>'
    + '<textarea readonly spellcheck="false" style="width:100%;height:150px;font:10.5px/1.35 monospace;background:rgba(255,255,255,.06);color:#e8e4da;border:1px solid rgba(255,255,255,.15);border-radius:4px"></textarea>';
  document.body.appendChild(box);
  const live = box.querySelector('.live'), ta = box.querySelector('textarea'), btns = box.querySelector('.btns');
  const mk = (label, fn) => { const b = document.createElement('button'); b.textContent = label; b.style.cssText = 'font:12px var(--serif);padding:3px 8px;border-radius:5px;border:0;cursor:pointer'; b.onclick = () => { b.blur(); fn(); }; btns.appendChild(b); };

  const rc = new THREE.Raycaster(); rc.firstHitOnly = true;
  const dir = new THREE.Vector3();
  function lookPoint() {
    camera.getWorldDirection(dir);
    rc.set(camera.position, dir); rc.near = 0.05; rc.far = 80;
    const hits = [];
    for (const m of [ctx.collision?.obstMesh, ctx.collision?.walkMesh]) if (m) m.raycast(rc, hits);
    hits.sort((a, b) => a.distance - b.distance);
    const d = hits.length ? hits[0].distance : 8;
    return { p: camera.position.clone().addScaledVector(dir, d), d };
  }
  function mm() {
    const th = Math.tan(camera.fov * Math.PI / 360) * Math.min(camera.aspect, SCOPE);
    return 18 / th;
  }
  function draft() {
    const n = keys.length;
    return {
      id: '_draft', title: '草稿', note: 'cinedit 记录', duration: Math.min(20, Math.max(8, n * 4)), time: null, rain: null, transition: 'cut',
      pos: keys.map((k) => k.pos), look: keys.map((k) => k.look), ease: [0.3, 0.3],
      focal: n > 1 && Math.abs(keys[0].mm - keys[n - 1].mm) > 1 ? [[0, keys[0].mm], [1, keys[n - 1].mm]] : (keys[0]?.mm ?? 35),
      fstop: 4, focus: 'target', handheld: 0.4,
    };
  }
  function print() {
    const j = JSON.stringify(draft());
    ta.value = JSON.stringify(draft(), null, 1).replace(/\[\n\s+([-\d.]+),\n\s+([-\d.]+),\n\s+([-\d.]+)\n\s+\]/g, '[$1, $2, $3]');
    console.log('[cinedit] ' + j);
  }
  function record() {
    const lp = lookPoint();
    keys.push({ pos: r3(camera.position), look: r3(lp.p), mm: Math.round(mm()), focus: +lp.d.toFixed(2) });
    print();
  }
  mk('记帧 K', record);
  mk('撤销', () => { keys.pop(); print(); });
  mk('清空', () => { keys.length = 0; ta.value = ''; });
  mk('试播', () => { if (keys.length) api.previewShot(draft()); });
  mk('复制', () => { navigator.clipboard?.writeText(ta.value).catch(() => {}); console.log('[cinedit] ' + JSON.stringify(draft())); });

  addEventListener('keydown', (e) => {
    const tag = e.target?.tagName;
    if (tag === 'TEXTAREA' || (tag === 'INPUT' && e.target.type !== 'range')) return;
    if (e.code === 'KeyK' && !e.repeat && !e.ctrlKey && !e.metaKey) record();
  });
  let t = 0;
  ctx.onUpdate((dt) => {
    if ((t -= dt) > 0) return; t = 0.2;
    const lp = lookPoint();
    const P = api.state;
    live.textContent = `pos  ${r3(camera.position).join(', ')}\nlook ${r3(lp.p).join(', ')} (${lp.d.toFixed(2)} m)\n${mm().toFixed(1)} mm  fov ${camera.fov.toFixed(2)}°  keys ${keys.length}`
      + (api.active ? `\n运镜 ${api.currentShotId ?? '…'}  t ${P.t.toFixed(2)} s` : '');
    live.style.whiteSpace = 'pre';
  });
  return { keys, record, draft };
}
