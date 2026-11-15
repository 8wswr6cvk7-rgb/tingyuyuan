// =============================================================================
//  video/plan.js — the timeline of one 视频 render (r4): which shot / sequence item every output frame shows,
//  its camera state (from ctx.cinecam, pure + frame-exact), cuts, dissolves and fades.
// =============================================================================
//  makePlan(cinecam, opts) -> plan
//    opts: target ('all' | shot id), from / to (s, on the target's own timeline), fps, aspect, handheld, fade (s, 0 = off)
//    plan.frames            output frame count M (frame i covers [from + i / fps, from + (i + 1) / fps))
//    plan.items             [{ index, shotId, start, duration, end, transition: { type, duration }, timeOfDay, rain }]
//    plan.frameTime(i)      timeline time of frame i (start of its interval)
//    plan.itemAt(T)         the item shown at timeline time T
//    plan.state(item, T)    cinecam state (camera, lens, time of day, rain) of that item at timeline time T
//    plan.endState(item)    the item's last frame (held: the outgoing picture of a dissolve)
//    plan.dissolve(item, T) -> null | { prev (item | null), weight 1 -> 0 (smoothstep), duration }
//    plan.fade(T)           fade from / to black at the ends of the range (1 = full picture)
//    plan.segments          [{ start, end (output seconds), shotId, title, shotFrom, timeOfDay, rain, transition }]
//                           (the sound hook gets these: see src/core/video.js)
const smooth = (x) => { x = Math.min(1, Math.max(0, x)); return x * x * (3 - 2 * x); };

export function makePlan(cinecam, o = {}) {
  if (!cinecam) throw new Error('video: 运镜 (ctx.cinecam) is not available');
  const fps = o.fps || 24;
  const seqItems = cinecam.sequence.items;
  let items;
  if (!o.target || o.target === 'all') items = seqItems.map((it) => ({ ...it, transition: { ...it.transition } }));
  else {
    const D = cinecam.duration(o.target);       // throws on an unknown id (shots added with cinecam.registerShot work too)
    const e0 = cinecam.evaluate(o.target, 0);   // the shot's own time of day / rain (null = 'keep': as in the sequence)
    const si = seqItems.find((x) => x.shotId === o.target);
    items = [{ index: 0, shotId: o.target, start: 0, duration: D, end: D, transition: { type: 'cut', duration: 0 },
      timeOfDay: e0.timeOfDay ?? si?.timeOfDay ?? 14, rain: e0.rain ?? si?.rain ?? 0.55 }];
  }
  const total = items[items.length - 1].end;
  const from = Math.min(total, Math.max(0, +o.from || 0));
  const to = Math.min(total, Math.max(from + 1 / fps, o.to === undefined || o.to === null ? total : +o.to));
  const frames = Math.max(1, Math.round((to - from) * fps));
  const evalOpts = { aspect: o.aspect, handheld: o.handheld !== false };
  const titles = new Map(cinecam.shots.map((s) => [s.id, s.title]));

  const itemAt = (T) => { for (let i = items.length - 1; i >= 0; i--) if (T >= items[i].start - 1e-9) return items[i]; return items[0]; };
  const state = (item, T) => {
    const st = cinecam.evaluate(item.shotId, T - item.start, evalOpts);
    st.timeOfDay = item.timeOfDay; st.rain = item.rain; st.itemIndex = item.index;
    return st;
  };
  const endState = (item) => state(item, item.end);
  function dissolve(item, T) {
    const tr = item.transition;
    if (tr.type !== 'dissolve' || !(tr.duration > 0)) return null;
    const t = T - item.start;
    if (t >= tr.duration) return null;
    const k = items.indexOf(item);
    const prev = k > 0 ? items[k - 1] : null;
    if (!prev) return null;                 // the first shot of the range: the range fade-in covers it
    return { prev, weight: 1 - smooth(t / tr.duration), duration: tr.duration };
  }
  // fade length: as asked (1 s), but at most a fifth of the range (a 2 s test clip keeps 1.2 s of full picture)
  const F = Math.min((to - from) * 0.2, o.fade === undefined ? 1.0 : Math.max(0, +o.fade || 0));
  const fade = (T) => (F > 0 ? Math.min(smooth((T - from) / F), smooth((to - T) / F)) : 1);

  const segments = [];
  for (const it of items) {
    const a = Math.max(it.start, from), b = Math.min(it.end, to);
    if (b <= a) continue;
    segments.push({ start: a - from, end: b - from, shotId: it.shotId, title: titles.get(it.shotId) || it.shotId, shotFrom: a - it.start,
      timeOfDay: it.timeOfDay, rain: it.rain, transition: a === it.start ? it.transition : { type: 'cut', duration: 0 } });
  }
  return {
    fps, from, to, total, frames, items, segments, aspect: o.aspect, target: o.target || 'all',
    duration: frames / fps,
    frameTime: (i) => from + i / fps,
    itemAt, state, endState, dissolve, fade,
    title: (id) => titles.get(id) || id,
  };
}
