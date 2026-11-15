// =============================================================================
//  video/live.js — save the visitor's live state before a 视频 render and give it back exactly afterwards (r4):
//  camera + rig mode (环视 / 漫游 / 运镜), drawing-buffer size + pixel ratio, camera-FX lens, time of day / rain
//  (incl. a running 昼/夜 transition), weather shutter, live grain, pointer lock.
// =============================================================================
export function saveLive(ctx) {
  const { camera, renderer: r, rig, env } = ctx;
  const cf = ctx.fx?.get?.('camera') || null, cc = ctx.cinecam;
  if (rig.fly) { const f = rig.fly; rig.fly = null; camera.position.copy(f.to); f.done?.(); }
  if (document.pointerLockElement) document.exitPointerLock?.();
  // 运镜 playing: remember the shot, leave it instantly (it is re-entered afterwards)
  let cine = null;
  if (cc?.active) { const P = cc.state; cine = { index: P.index, t: P.t, playing: P.playing }; cc.exit({ instant: true }); }
  return {
    cine, mode: rig.mode, pos: camera.position.clone(), quat: camera.quaternion.clone(), fov: camera.fov,
    target: rig.orbit.target.clone(), feet: rig.feet.clone(), yaw: rig.yaw, pitch: rig.pitch, savedOrbit: rig.savedOrbit,
    orbitEnabled: rig.orbit.enabled,
    time: env.time, rain: env.rain, rainTarget: env.rainTarget, transition: env.transition,
    lens: cf ? { forceFP: cf.cfg.forceFP, N: cf.cfg.N, manualFocus: cf.cfg.manualFocus } : null,
    pr: r.getPixelRatio(), shutter: ctx.weather?.shutter, grain: ctx.post?.grain?.uniforms?.uAmt?.value,
    canvasCss: { objectFit: r.domElement.style.objectFit, background: r.domElement.style.background },
  };
}

/** drawing buffer -> w x h pixels (pixel ratio 1), composer + FX follow; the canvas CSS box is kept (letterboxed) */
export function setRenderSize(ctx, w, h) {
  const r = ctx.renderer;
  r.setPixelRatio(1);
  r.setSize(w, h, false);
  ctx.post?.setSize(w, h);
  ctx.fx?.onResize(w, h);
  ctx.camera.aspect = w / h; ctx.camera.updateProjectionMatrix();
  r.domElement.style.objectFit = 'contain';
  r.domElement.style.background = '#000';
}

function snapLamps(ctx) {
  const L = ctx.lights;
  if (L) { for (const x of L.lamps || []) x.lit = -1; for (const x of L.emissives || []) x.lit = -1; }
}

export function restoreLive(ctx, s) {
  const { camera, renderer: r, rig, env } = ctx;
  const cf = ctx.fx?.get?.('camera') || null;
  // size first (FX targets, composer, camera aspect)
  r.setPixelRatio(s.pr);
  r.setSize(innerWidth, innerHeight);
  ctx.post?.setSize(innerWidth, innerHeight);
  ctx.fx?.onResize(innerWidth * r.getPixelRatio(), innerHeight * r.getPixelRatio());
  r.domElement.style.objectFit = s.canvasCss.objectFit; r.domElement.style.background = s.canvasCss.background;
  camera.aspect = innerWidth / innerHeight; camera.fov = s.fov; camera.updateProjectionMatrix();
  if (cf && s.lens) Object.assign(cf.cfg, s.lens);
  cf?.snap?.(3);
  if (ctx.weather && s.shutter !== undefined) ctx.weather.shutter = s.shutter;
  if (ctx.post?.grain && s.grain !== undefined) ctx.post.grain.uniforms.uAmt.value = s.grain;
  // time of day / rain as they were (a running day <-> night transition continues where it stopped)
  env.setTime(s.time);
  if (s.transition) env.transition = s.transition;
  env.setRain(s.rainTarget); env.rain = s.rain;
  snapLamps(ctx);
  // camera rig
  rig.fly = null;
  if (s.mode === 'fp') {
    rig.mode = 'fp'; rig.orbit.enabled = false;
    rig.feet.copy(s.feet); rig.yaw = s.yaw; rig.pitch = s.pitch; rig.savedOrbit = s.savedOrbit;
    camera.position.copy(rig._fpEye()); rig._applyFPRotation(1);
  } else {
    rig.mode = 'orbit';
    rig.savedOrbit = s.savedOrbit;
    rig.orbit.target.copy(s.target);
    camera.position.copy(s.pos); camera.quaternion.copy(s.quat); camera.up.set(0, 1, 0);
    rig.orbit.enabled = true; rig.orbit.update();
  }
  camera.updateMatrixWorld();
  ctx.fx?.get?.('temporal')?.reset?.();
  env.update(0, true);
  ctx.ui?.setMode?.(rig.mode);
  if (s.cine && ctx.cinecam) ctx.cinecam.enter({ index: s.cine.index });
}

