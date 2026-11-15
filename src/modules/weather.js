// 烟雨 — rain, eave / leaf / rock drips, splashes, mist, lantern glow in the drizzle, ambience.
// Late-phase module: builds after the rain-occlusion map and collision exist, reads eave lines from
// ctx.registry.eaves, point drip sources from ctx.registry.drips and outdoor lamps from ctx.lights.lamps.
// Soft particles / the mist march use the core prepass depth (ctx.env.uniforms.uSceneDepth).
// Fully GPU-driven: per frame only a handful of uniforms are written (clocks, wind drift, gust fronts, volume
// centres, lamp list) plus a tiny pond-ripple mirror. r3b: 8 meshes / 7 programs with the default FX (lamp glow
// is left to fx 'volumetric'); 9 / 8 with ?fx=none. Rain, veil, drips, splashes and rivulets are in the TAA
// transient layer.
// r3b ("real rain"): gust field (denser sheets sweep downwind), near drops defocused by a thin lens (soft, sparse)
// instead of faded, far rain veil (veil.js), lamp-lit glints (rain.js uLampGain), motion-blurred splash / crown
// droplets, rivulets + wet run-off as deferred decals (rivulets.js), 雨歇 drying clock (drips fall silent one
// by one, ?wxdry=<s>), ctx.weather.shutter for the video mode.
//
// Debug params:  ?wxproxy=1   stand-in hall/corridor/pavilion massing + eaves + lamps (for isolated tests)
//                ?wxoff=rain,drips,splash,mist,glow   disable sub-systems
//                ?wxdebug=1   pond drip emitters in the report;  ?wxlate=1  attach on the first frame (r5 A/B)
//                ?wxra= ?wxrfa= ?wxrl= (rain near / far alpha, length ref px)  ?wxdm= (drip alpha cap)  ?wxbreath=
//                r3b: ?wxoff=veil,rivulets  ?wxnk= (near keep) ?wxdef= (defocus) ?wxlg= (lamp gain) ?wxva= ?wxvh=
//                (veil alpha / haze) ?wxfilm= (rivulet film) ?wxrivtaa=0 ?wxrivdbg=1 (rock-lip decal volumes) ?wxglow=
//                (lit hall front radiance) ?wxdry=<s> (seconds since the rain stopped)
import * as THREE from 'three';
import { createShared, updateShared } from './weather/common.js';
import { buildRain } from './weather/rain.js';
import { buildDrips } from './weather/drips.js';
import { buildSplashes } from './weather/splash.js';
import { buildMist } from './weather/mist.js';
import { buildLampGlow } from './weather/glow.js';
import { buildVeil } from './weather/veil.js';
import { buildRivulets } from './weather/rivulets.js';
import { RainAudio } from './weather/audio.js';

export const meta = { name: 'weather', label: '烟雨', order: 90, phase: 'late', };

export async function build(ctx, root) {
  const off = new Set((ctx.params.get('wxoff') || '').split(',').filter(Boolean));
  if (ctx.params.get('wxproxy') === '1') {
    const { buildProxy } = await import('./weather/proxy.js');
    buildProxy(ctx, root);
  }
  const shared = createShared(ctx);
  const systems = [];
  if (!off.has('mist')) systems.push(buildMist(ctx, root, shared));
  if (!off.has('rain')) systems.push(buildRain(ctx, root, shared));
  if (!off.has('veil') && !off.has('rain')) systems.push(buildVeil(ctx, root, shared));   // r3b far rain veil
  if (!off.has('splash')) systems.push(buildSplashes(ctx, root, shared));
  // r3b rivulets / wet run-off on walls under copings, trunks, rock lips (deferred decals on the prepass depth)
  let rivulets = null;
  if (!off.has('rivulets')) { try { rivulets = buildRivulets(ctx, root, shared); if (rivulets) systems.push(rivulets); } catch (e) { console.warn('[weather] rivulets', e); } }
  let drips = null;
  if (!off.has('drips')) { drips = buildDrips(ctx, root, shared); systems.push(drips); }
  // lantern glow in the drizzle; skipped when the core FX layer provides its own volumetric lighting
  const fxVolumetric = typeof ctx.fxActive === 'function' ? ctx.fxActive('volumetric') : (ctx.report?.modules?._fxCreate?.fx || []).includes('volumetric');
  if (!off.has('glow') && !fxVolumetric) systems.push(buildLampGlow(ctx, root, shared));
  const audio = ctx.isShot ? null : new RainAudio(ctx);

  // shutter (s): exposure time of every streak (rain, drips, veil); default 1/48 = 180 deg at 24 fps.
  // r3b hook for the video mode: set ctx.weather.shutter (e.g. its shutter / sub-frame count when it
  // accumulates sub-frames itself). All weather motion runs off onUpdate's dt (no wall clock), so a
  // fixed-step dt drives it frame-exactly.
  ctx.weather = { shared, drips, audio, systems, shutter: 1 / 48 };
  // r5 (r5_core request): attached during build by default. With the r5 warm-up there is no never-drawn
  // variant any more (201 vs 200 programs) and the first frame no longer compiles the 7 weather programs
  // synchronously (~1 s main-thread task; '页面无响应' on slow machines). ?wxlate=1 = the old late attach (A/B).
  let attached = ctx.params.get('wxlate') !== '1';
  const holder = new THREE.Group(); holder.name = 'weatherParticles';
  if (!attached) while (root.children.length) holder.add(root.children[0]);
  // r5 (r5_photomode request): the haze objects photo mode renders itself (names and rainVeil.uAlpha are stable)
  ctx.weather.hazeObjects = ['mistSlab', 'mistWisps', 'rainVeil'].map((n) => root.getObjectByName(n) || holder.getObjectByName(n)).filter(Boolean);
  ctx.onUpdate((dt, t, env) => {
    if (!attached) { attached = true; root.add(holder); }
    updateShared(ctx, shared, dt, t, env);
    for (const s of systems) s.update(dt, t, env);
    audio?.update(dt, env);
  });
  // first frame state (screenshots warm up for ~24 frames)
  updateShared(ctx, shared, 0, 0, ctx.env);
  for (const s of systems) s.update(0, 0, ctx.env);
  const dinfo = { rivulets: rivulets?.info ?? null, emitters: drips?.count ?? 0, leafEstimates: drips?.leafCount ?? 0, points: drips?.pointCount ?? 0, pointsSheltered: drips?.pointSheltered ?? 0, pond: drips?.pondCount ?? 0, rippleRate: drips?.rippleRate ?? 0, eaveLines: ctx.registry.eaves.length, dripSources: ctx.registry.drips.length, instances: drips?.instances ?? 0, dropRoles: drips?.dropRoles ?? 0, flat: drips?.emitters ? drips.emitters.filter((e) => e.flat).length : 0 };
  if (ctx.params.get('wxdebug') === '1' && drips?.emitters) dinfo.pondXZ = drips.emitters.filter((e) => e.pond).slice(0, 200).map((e) => [+e.x.toFixed(1), +e.z.toFixed(1), +e.y.toFixed(1), +e.T.toFixed(2), e.leaf ? 'L' : e.point ? 'P' : 'E']);
  if (window.__report?.modules) window.__report.modules['weather:drips'] = dinfo;
  if (drips?.count) ctx.onUpdate(() => { dinfo.ripplesSent = drips.ripplesSent; dinfo.ripplesAdded = drips.ripplesAdded; });
  if (ctx.params.get('wxdebug') === '1') console.log('[weather] drips', JSON.stringify(dinfo));
}
