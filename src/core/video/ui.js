// =============================================================================
//  video/ui.js — the 「视频」 panel (r4): settings, progress (frame N / M, ETA, cancel), result (preview + download).
//  Styled like the #bar / 运镜 panel (paper card, serif). Built on first open by ctx.video.open().
// =============================================================================
import { DEFAULTS, RESOLUTIONS, outputSize, normalize } from './job.js';

// r8: the default (tour) sequence has 21 shots
const NUM = Array.from({ length: 40 }, (_, i) => { const d = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九'], n = i + 1; return n < 10 ? d[n] : n === 10 ? '十' : n < 20 ? '十' + d[n - 10] : d[Math.floor(n / 10)] + '十' + d[n % 10]; });
const CSS = `
#vidPanel { position: fixed; z-index: 31; left: 0; right: 0; margin: 0 auto; bottom: 22px; width: min(760px, calc(100vw - 32px));
  background: var(--paper); backdrop-filter: blur(12px) saturate(1.1); -webkit-backdrop-filter: blur(12px); border: 1px solid var(--line);
  border-radius: 16px; box-shadow: 0 10px 40px rgba(0,0,0,.25); font-family: var(--serif); color: var(--ink); user-select: none;
  padding: 10px 14px 12px; box-sizing: border-box; max-height: calc(100vh - 44px); overflow: auto; }
#vidPanel[hidden], #vidPanel [hidden] { display: none !important; }
#vidPanel .vHead { display: flex; align-items: baseline; gap: 12px; margin: 0 0 6px 4px; }
#vidPanel .vHead b { font-family: var(--kai); font-size: 20px; letter-spacing: .3em; font-weight: 400; }
#vidPanel .vHead span { flex: 1; font-size: 12px; letter-spacing: .14em; color: var(--muted); }
#vidPanel .vRow { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 4px 0; border-top: 1px solid rgba(40,38,34,.08); }
#vidPanel .vRow > label { width: 4.2em; flex: none; font-size: 12.5px; color: var(--muted); letter-spacing: .2em; text-align: right; padding-right: 2px; }
#vidPanel .btn { font-size: 13px; padding: 5px 11px; }
#vidPanel .chip { font-size: 12.5px; padding: 4px 9px; letter-spacing: .06em; }
#vidPanel .chip b { font-weight: 400; font-family: var(--kai); color: var(--muted); margin-right: 3px; }
#vidPanel .chip.on b { color: inherit; }
#vidPanel .chip small { font-size: 10.5px; opacity: .6; margin-left: 4px; letter-spacing: 0; }
#vidPanel .chips { display: flex; flex-wrap: wrap; gap: 2px; flex: 1; }
#vidPanel .btn[disabled] { opacity: .35; cursor: default; }
#vidPanel input[type=number] { width: 4.6em; font: 13px var(--serif); padding: 3px 6px; border: 1px solid var(--line); border-radius: 8px; background: rgba(255,255,255,.55); color: var(--ink); }
#vidPanel .note { font-size: 12px; color: var(--muted); letter-spacing: .06em; }
#vidPanel .tog.on { background: var(--ink); color: var(--paper-solid); }
#vidPanel .vFoot { display: flex; align-items: center; gap: 10px; padding-top: 8px; border-top: 1px solid rgba(40,38,34,.08); }
#vidPanel .vFoot .vEst { flex: 1; font-size: 12.5px; color: var(--muted); letter-spacing: .08em; font-variant-numeric: tabular-nums; }
#vidPanel .go { background: var(--accent); color: #f6efe4; letter-spacing: .25em; padding: 7px 18px; }
#vidPanel .go:hover { background: #a3392a; }
#vidPanel .vRun { padding: 6px 4px 2px; }
#vidPanel .vStat { display: flex; align-items: baseline; gap: 10px; font-size: 13px; letter-spacing: .08em; color: var(--muted); font-variant-numeric: tabular-nums; }
#vidPanel .vStat b { font-family: var(--kai); font-size: 17px; color: var(--ink); font-weight: 400; letter-spacing: .25em; }
#vidPanel .vStat .vText { flex: 1; color: var(--ink); }
#vidPanel .vBar { height: 3px; background: rgba(0,0,0,.1); border-radius: 3px; overflow: hidden; margin: 8px 0; }
#vidPanel .vBar i { display: block; height: 100%; width: 0%; background: var(--accent); transition: width .25s; }
#vidPanel .vTimes { display: flex; align-items: center; gap: 12px; font-size: 12.5px; color: var(--muted); letter-spacing: .06em; font-variant-numeric: tabular-nums; }
#vidPanel .vTimes span { flex: 1; }
#vidPanel .armed { background: var(--accent); color: #f6efe4; }
#vidPanel .vDone { display: flex; flex-direction: column; gap: 8px; padding-top: 4px; }
#vidPanel .vDone video { width: 100%; max-height: 46vh; background: #000; border-radius: 8px; }
#vidPanel .vDone .vInfo { font-size: 12.5px; color: var(--muted); letter-spacing: .06em; line-height: 1.6; font-variant-numeric: tabular-nums; }
#vidPanel .vDone .row { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
#vidPanel a.btn { text-decoration: none; display: inline-block; }
#vidPanel .err { color: #8c2f22; font-size: 12.5px; }
#vidShield { position: fixed; inset: 0; z-index: 30; background: transparent; cursor: progress; }
body.vidOpen #bar, body.vidOpen #pois, body.vidOpen #hint, body.vidOpen #cross, body.vidOpen #cine, body.vidOpen #cineCap { visibility: hidden !important; }
body.vidBusy #title { visibility: hidden; }
`;

const fmtT = (s) => { if (s === null || s === undefined || !Number.isFinite(s)) return '—'; s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60; return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`; };
const fmtMB = (b) => (b >= 1 << 30 ? `${(b / (1 << 30)).toFixed(2)} GB` : `${(b / (1 << 20)).toFixed(1)} MB`);
const CAL_KEY = 'tingyu.video.cal';

export function createVideoUI(ctx, api) {
  const el = (tag, attrs = {}, parent) => { const e = document.createElement(tag); Object.assign(e, attrs); if (parent) parent.appendChild(e); return e; };
  el('style', { textContent: CSS }, document.head);
  const cc = ctx.cinecam;
  const S = { ...DEFAULTS };
  let cal = null; try { cal = JSON.parse(localStorage.getItem(CAL_KEY) || 'null'); } catch { cal = null; }
  // r6: a render that failed after some frames (video.js keeps the resume point across the reload a lost WebGL context
  // needs): continue where it stopped — settings and start time pre-filled, the note says so
  const RESUME_KEY = 'tingyu.video.resume';
  let resume = null;
  try {
    const r = JSON.parse(localStorage.getItem(RESUME_KEY) || 'null');
    if (r && Date.now() - r.at < 3 * 86400e3 && Number.isFinite(r.from)) {
      resume = r;
      for (const k of ['target', 'preset', 'res', 'fps', 'spp', 'sub']) if (r[k] !== undefined && r[k] !== null) S[k] = r[k];
      S.from = r.from; S.to = r.to ?? null;
    }
  } catch { resume = null; }

  const panel = el('div', { id: 'vidPanel', hidden: true }, document.body);
  const shield = el('div', { id: 'vidShield' });
  for (const n of [panel, shield]) for (const ev of ['pointerdown', 'pointermove', 'pointerup', 'wheel', 'contextmenu', 'dblclick', 'click']) n.addEventListener(ev, (e) => { e.stopPropagation(); if (ev === 'wheel' || ev === 'contextmenu') e.preventDefault(); }, { passive: false });

  const head = el('div', { className: 'vHead' }, panel);
  el('b', { textContent: '视频' }, head);
  el('span', { textContent: '离线渲染运镜成片 · 逐帧精确 · 游览模式不受影响' }, head);
  const bClose = el('button', { className: 'btn', textContent: '关闭', title: '关闭 (Esc)' }, head);
  bClose.onclick = () => close();

  // ------------------------------------------------------------------ settings
  const body = el('div', {}, panel);
  const row = (label) => { const r = el('div', { className: 'vRow' }, body); el('label', { textContent: label }, r); return r; };
  const seg = (parent, items, get, set, cls = 'btn') => {
    const wrap = el('div', { className: 'seg' }, parent);
    const bs = items.map(([v, text, title]) => { const b = el('button', { className: cls, innerHTML: text, title: title || '' }, wrap); b.onclick = () => { b.blur(); set(v); refresh(); }; b._v = v; return b; });
    return { wrap, bs, sync() { for (const b of bs) b.classList.toggle('on', get() === b._v); } };
  };
  const tog = (parent, text, title, key) => { const b = el('button', { className: 'btn tog', textContent: text, title }, parent); b.onclick = () => { b.blur(); S[key] = !S[key]; refresh(); }; return { sync: () => b.classList.toggle('on', !!S[key]) }; };

  // shot
  const rShot = row('镜头');
  const chips = el('div', { className: 'chips' }, rShot);
  const shotBtns = [];
  const seqDur = cc ? cc.sequence.duration : 0;
  const mkChip = (id, html, title) => { const b = el('button', { className: 'btn chip', innerHTML: html, title }, chips); b.onclick = () => { b.blur(); setTarget(id); }; b._v = id; shotBtns.push(b); };
  if (cc) {
    mkChip('all', `全片<small>${fmtT(seqDur)}</small>`, '十个镜头连播（含叠化、昼→暮→夜）');
    cc.sequence.items.forEach((it) => { const d = cc.shots.find((s) => s.id === it.shotId); mkChip(it.shotId, `<b>${NUM[it.index] || it.index + 1}</b>${d.title}<small>${it.duration}s</small>`, d.note); });
  }
  // range
  const rRange = row('片段');
  el('span', { className: 'note', textContent: '从' }, rRange);
  const inFrom = el('input', { type: 'number', min: 0, step: 0.5, value: 0, title: '起点（秒）' }, rRange);
  el('span', { className: 'note', textContent: '到' }, rRange);
  const inTo = el('input', { type: 'number', min: 0, step: 0.5, value: 0, title: '终点（秒）' }, rRange);
  el('span', { className: 'note', textContent: '秒' }, rRange);
  const bWhole = el('button', { className: 'btn', textContent: '整段', title: '整个镜头 / 全片' }, rRange);
  const rangeNote = el('span', { className: 'note' }, rRange);
  const targetDur = () => (S.target === 'all' ? seqDur : cc?.duration(S.target) || 0);
  function setTarget(id) { S.target = id; S.from = 0; S.to = null; refresh(); }
  bWhole.onclick = () => { bWhole.blur(); S.from = 0; S.to = null; refresh(); };
  const readRange = () => {
    const D = targetDur();
    let a = Math.max(0, Math.min(D, parseFloat(inFrom.value) || 0)), b = parseFloat(inTo.value);
    if (!Number.isFinite(b)) b = D;
    b = Math.max(a + 0.1, Math.min(D, b));
    S.from = a; S.to = b >= D - 1e-6 && a === 0 ? null : b;
    refresh();
  };
  inFrom.onchange = readRange; inTo.onchange = readRange;
  for (const i of [inFrom, inTo]) i.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') i.blur(); });

  // resolution / fps
  const rRes = row('分辨率');
  const sRes = seg(rRes, [['1080p', '1080p', '1920 × 1080'], ['1440p', '1440p', '2560 × 1440'], ['4k', '4K', '3840 × 2160']], () => S.res, (v) => { S.res = v; probe(); });
  el('label', { textContent: '帧率', className: 'note', style: 'margin-left:14px' }, rRes);
  const sFps = seg(rRes, [[24, '24', '24 帧 / 秒（电影）'], [30, '30', '30 帧 / 秒'], [60, '60', '60 帧 / 秒']], () => S.fps, (v) => { S.fps = v; probe(); });

  // quality
  const rQ = row('画质');
  const sPre = seg(rQ, [['rt', '实时高质量', '实时管线 + 全部特效；每帧多个子帧覆盖 180° 快门：真实运动模糊与超采样'], ['pt', '路径追踪', '照片模式的路径追踪逐帧出片：采样 + 时间采样（运动模糊）+ 降噪；很慢']], () => S.preset, (v) => { S.preset = v; });
  const qRT = el('span', { style: 'display:flex;align-items:center;gap:6px' }, rQ);
  el('span', { className: 'note', textContent: '子帧' }, qRT);
  const sSub = seg(qRT, [[8, '8'], [16, '16'], [32, '32']], () => S.sub, (v) => { S.sub = v; });
  const qPT = el('span', { style: 'display:flex;align-items:center;gap:6px' }, rQ);
  el('span', { className: 'note', textContent: '采样' }, qPT);
  const sSpp = seg(qPT, [[16, '16'], [32, '32'], [64, '64'], [128, '128'], [256, '256']], () => S.spp, (v) => { S.spp = v; });
  const tDen = tog(qPT, '降噪', 'AOV 引导降噪', 'denoise');

  // picture
  const rPic = row('画面');
  const tLB = tog(rPic, '遮幅 2.39:1', '宽银幕遮幅（与运镜一致）', 'letterbox');
  const tHH = tog(rPic, '手持', '手持微晃', 'handheld');
  const tFade = tog(rPic, '淡入淡出', '片段首尾 1 秒淡入 / 淡出', 'fade');
  const sizeNote = el('span', { className: 'note' }, rPic);

  // format
  const rFmt = row('格式');
  const sFmt = seg(rFmt, [['mp4', 'MP4 · H.264'], ['webm', 'WebM · VP9'], ['png', 'PNG 序列 · ZIP']], () => S.format, (v) => { S.format = v; });
  const fmtNote = el('span', { className: 'note' }, rFmt);

  const foot = el('div', { className: 'vFoot' }, body);
  const est = el('span', { className: 'vEst' }, foot);
  const bGo = el('button', { className: 'btn go', textContent: '开始渲染' }, foot);
  bGo.onclick = () => { bGo.blur(); start(); };
  const errLine = el('div', { className: 'err' }, body);

  // ------------------------------------------------------------------ progress
  const run = el('div', { className: 'vRun', hidden: true }, panel);
  const stat = el('div', { className: 'vStat' }, run);
  el('b', { textContent: '渲染中' }, stat);
  const runText = el('span', { className: 'vText' }, stat);
  const runFrames = el('span', {}, stat);
  const bar = el('i', {}, el('div', { className: 'vBar' }, run));
  const times = el('div', { className: 'vTimes' }, run);
  const runTimes = el('span', {}, times);
  const bCancel = el('button', { className: 'btn', textContent: '取消', title: '取消渲染 (Esc 两次)' }, times);
  let armed = 0;
  bCancel.onclick = () => { bCancel.blur(); if (performance.now() - armed < 3000) api.cancel(); else armCancel(); };
  function armCancel() { armed = performance.now(); bCancel.textContent = '确认取消'; bCancel.classList.add('armed'); setTimeout(() => { if (performance.now() - armed >= 2900) { bCancel.textContent = '取消'; bCancel.classList.remove('armed'); } }, 3000); }

  // ------------------------------------------------------------------ result
  const done = el('div', { className: 'vDone', hidden: true }, panel);
  const vid = el('video', { controls: true, playsInline: true, preload: 'metadata' }, done);
  const info = el('div', { className: 'vInfo' }, done);
  const drow = el('div', { className: 'row' }, done);
  const aDl = el('a', { className: 'btn go', textContent: '下载' }, drow);
  const bAgain = el('button', { className: 'btn', textContent: '返回设置' }, drow);
  bAgain.onclick = () => { bAgain.blur(); view('settings'); };

  // ------------------------------------------------------------------ logic
  let caps = null, probing = 0;
  async function probe() {
    const k = ++probing;
    try { const c = await api.probe(S.res, S.fps, S.letterbox); if (k === probing) { caps = c; refresh(); } } catch (e) { console.warn('[video] probe', e); }
  }
  function estimate(o, plan) {
    const { W, bandH } = outputSize(o);
    const px = (W * bandH) / (1920 * 804);
    const cuts = plan.cuts;
    if (o.preset === 'pt') {
      // measured (RTX 5090, 1920 x 804): r4 path ~0.19 s per sample per frame (the client's 1440p film: ~4 h for 42 s);
      // r6 default path ~1.25x that (decorrelated sampler: less coherent rays; one shutter time per sample) -> 0.23 s;
      // ~120 s to build the traced scene of a shot (scene capture ~100 s of it; ~25 s when the capture is cached).
      // r6: + per shot the exposure plan (one 640 px metering trace of meterSpp samples per 0.5 s pose, + ~2 s of
      // reference grid / readback per pose) and the history seed of its first frame ((seedFrames - 1) x spp more
      // samples); temporal accumulation ~free. A finished render replaces ms1 by its own measurement (start()).
      const ms1 = cal?.ptSample ?? 230, msS = ms1 * px;
      const poses = plan.seconds / 0.5 + 2 * cuts;
      const meter = o.meter === 'frame' ? 0 : poses * (o.meterSpp * ms1 * (640 * 268) / (1920 * 804) + 2000);
      const seed = o.accum ? cuts * (o.seedFrames - 1) * o.spp * msS : 0;
      return (plan.frames * (o.spp * msS + 400) + cuts * 120000 + meter + seed) / 1000;
    }
    const msSub = (cal?.rtSub ?? 30) * Math.max(0.6, px);
    return (plan.frames * (o.sub * msSub + 40) + cuts * o.preroll * msSub) / 1000;
  }
  function planInfo(o) {
    const D = targetDur(), a = o.from || 0, b = o.to ?? D, frames = Math.max(1, Math.round((b - a) * o.fps));
    let cuts = 1;
    if (o.target === 'all' && cc) for (const it of cc.sequence.items) if (it.start > a && it.start < b) cuts += it.transition.type === 'dissolve' ? 2 : 1;
    return { frames, cuts, seconds: b - a };
  }
  function refresh() {
    for (const b of shotBtns) b.classList.toggle('on', b._v === S.target);
    const D = targetDur();
    if (document.activeElement !== inFrom) inFrom.value = (+S.from || 0).toFixed(1);
    if (document.activeElement !== inTo) inTo.value = (S.to ?? D).toFixed(1);
    inFrom.max = inTo.max = D.toFixed(1);
    for (const s of [sRes, sFps, sPre, sSub, sSpp, sFmt]) s.sync();
    for (const t of [tDen, tLB, tHH, tFade]) t.sync();
    qRT.style.display = S.preset === 'rt' ? 'flex' : 'none';
    qPT.style.display = S.preset === 'pt' ? 'flex' : 'none';
    const o = normalize(S), { W, H, bandH } = outputSize(o);
    sizeNote.textContent = `${W} × ${H}${bandH < H ? `（画面 ${W} × ${bandH}）` : ''}`;
    if (caps) {
      const ok = { mp4: !!caps.mp4, webm: !!caps.webm, png: !!caps.png };
      for (const b of sFmt.bs) b.disabled = !ok[b._v];
      if (!ok[S.format]) { S.format = ok.mp4 ? 'mp4' : ok.webm ? 'webm' : 'png'; sFmt.sync(); }
      const snd = typeof ctx.sound?.renderOffline === 'function';
      fmtNote.textContent = S.format === 'mp4' ? `${caps.mp4?.codec || ''}${snd ? ' + AAC' : ''}` : S.format === 'webm' ? `${caps.webm?.codec || ''}${snd ? ' + Opus' : ''}` : '无损逐帧';
    }
    const p = planInfo(o);
    rangeNote.textContent = `共 ${p.seconds.toFixed(1)} 秒 · ${p.frames} 帧`;
    const sec = estimate(o, p);
    est.textContent = `${p.frames} 帧 · 预计约 ${sec < 90 ? Math.max(5, Math.round(sec / 5) * 5) + ' 秒' : Math.round(sec / 60) + ' 分钟'}${o.preset === 'pt' ? ' · 路径追踪极慢，建议先渲染单个短镜头' : ''}`;
  }
  function view(which) {
    body.hidden = which !== 'settings'; run.hidden = which !== 'run'; done.hidden = which !== 'done';
    bClose.hidden = which === 'run';
  }

  async function start() {
    const o = normalize(S);
    if (resume) { resume = null; try { localStorage.removeItem(RESUME_KEY); } catch { /* storage blocked */ } }
    try {
      const res = await api.render(o);   // the result view is shown by setBusy(false)
      // calibrate the estimate for next time (per sub-frame / per sample at 1920 x 804)
      try {
        const px = (res.width * res.band) / (1920 * 804);
        const c = { ...(cal || {}) };
        // r6: calibrate on the tracing time per frame only (timings.pt also holds the scene builds and metering)
        // per traced sample (res.pt.samples counts every sample, incl. the seed of each shot's first frame)
        if (o.preset === 'pt') {
          const P = res.pt, nf = Math.max(1, P?.frames ?? res.frames);
          c.ptSample = P?.samples > 0 && P.traceMs > 0 ? Math.max(1, (P.traceMs - nf * 400) / P.samples / px) : Math.max(1, (res.timings.pt / nf - 400) / o.spp / px);
        }
        else c.rtSub = Math.max(2, (res.timings.frames / Math.max(1, res.frames) - 40) / o.sub / Math.max(0.6, px));
        cal = c; localStorage.setItem(CAL_KEY, JSON.stringify(c));
      } catch { /* storage blocked */ }
    } catch (e) { /* shown by setBusy(false) */ }
  }
  function showResult(res) {
    view('done');
    const isVideo = res.ext !== 'zip';
    vid.hidden = !isVideo;
    if (isVideo) {
      vid.src = api.url; vid.load();
      // poster: a frame from the middle (the first one is black when the clip fades in)
      vid.addEventListener('loadedmetadata', () => { try { vid.currentTime = Math.min(1.5, vid.duration * 0.5); } catch { /* ignore */ } }, { once: true });
    } else vid.removeAttribute('src');
    aDl.href = api.url; aDl.download = res.name;
    aDl.textContent = `下载 ${res.ext.toUpperCase()} · ${fmtMB(res.bytes)}`;
    const snd = res.audio ? ` · 声音 ${res.audio.codec}` : ' · 无声';
    info.innerHTML = `完成 · ${res.frames} 帧 · ${res.width} × ${res.height} · ${res.fps} fps · ${res.codec}${snd} · 用时 ${fmtT(res.seconds)}<br>${res.name}`;
  }
  function onProgress(p) {
    if (run.hidden) return;
    const f = p.frame || 0, M = p.frames || 1;
    const phase = { setup: '准备', build: '构建光追场景', tail: '叠化', frames: '', audio: '声音', mux: '封装' }[p.phase] ?? '';
    runText.textContent = p.phase === 'frames' ? (p.shot || '') : (p.text || phase);
    runFrames.textContent = `帧 ${f} / ${M}`;
    bar.style.width = `${(100 * f / M).toFixed(1)}%`;
    runTimes.textContent = `已用 ${fmtT(p.elapsed)}${p.eta !== null && p.eta !== undefined ? ` · 剩余约 ${fmtT(p.eta)}` : ''}`;
  }
  function setBusy(b) {
    document.body.classList.toggle('vidBusy', b);
    if (b) {
      if (!shield.isConnected) document.body.appendChild(shield);
      if (!isOpen) open();
      view('run'); errLine.textContent = '';
      runText.textContent = '准备中'; runFrames.textContent = ''; runTimes.textContent = ''; bar.style.width = '0%';
      bCancel.textContent = '取消'; bCancel.classList.remove('armed');
      return;
    }
    shield.remove();
    const e = api.lastError;
    if (e && e.partial && api.lastResult === e.partial) {
      // r6: failed after some frames — the frames so far are a playable file; the next render starts where it stopped
      showResult(e.partial);
      S.from = e.partial.resumeAt; S.to = e.partial.opts?.to ?? null;
      resume = { from: e.partial.resumeAt };
      const lost = /上下文丢失|context/i.test(String(e.message || ''));
      const note = el('div', { className: 'note', style: 'color:#e8b070;margin-top:6px' });
      note.textContent = `渲染中断：${e.message || e}。已保存前 ${e.partial.frames} 帧（至 ${e.partial.resumeAt.toFixed(2)} 秒）。` +
        (lost ? `请刷新页面，再从 ${e.partial.resumeAt.toFixed(2)} 秒继续渲染（起点已记下）。` : `可从 ${e.partial.resumeAt.toFixed(2)} 秒继续渲染（起点已填好）。`);
      info.appendChild(note);
    } else if (e) { view('settings'); errLine.textContent = e.cancelled ? '已取消（未保存文件）' : `渲染失败：${e.message || e}`; refresh(); }
    else if (api.lastResult) showResult(api.lastResult);
    else view('settings');
  }

  let isOpen = false;
  function open() {
    if (isOpen) return;
    isOpen = true; panel.hidden = false; document.body.classList.add('vidOpen');
    if (!api.busy) view(api.lastResult && !done.hidden ? 'done' : 'settings');
    refresh(); probe();
  }
  function close() {
    if (api.busy) return;
    isOpen = false; panel.hidden = true; document.body.classList.remove('vidOpen');
    try { vid.pause(); } catch { /* ignore */ }
  }
  addEventListener('keydown', (e) => { if (isOpen && !api.busy && e.code === 'Escape') { e.stopImmediatePropagation(); e.preventDefault(); close(); } }, true);

  view('settings');
  if (resume) errLine.textContent = `上次渲染在 ${resume.from.toFixed(2)} 秒中断（已保存前 ${resume.frames ?? '?'} 帧）：起点与设置已填好，可继续渲染。`;
  const ui = { open, close, refresh, onProgress, setBusy, armCancel, get isOpen() { return isOpen; }, elements: { panel, shield, vid, aDl } };
  void RESOLUTIONS;
  return ui;
}
