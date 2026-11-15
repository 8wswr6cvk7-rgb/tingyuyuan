// r6 fix 1 (I3, verifier: 'with the default FX the hall treads are still clearly LESS wet than with fx=none'):
// rain-invariant metering for the fx 'camera' eye adaptation.
//
// The film camera meters the HDR frame (centre-weighted log average) and opens up 75 % of the way to its
// time-of-day key. In steady rain the library wet model darkens every exposed stone / earth top by 35-45 %, so a
// frame full of wet paving meters ~0.6 EV under the same frame at rain 0, and the camera opened it up by +0.4 EV:
// the porch tiles under the eave (not wet at all) came out +48 % brighter in rain than at rain 0, and the wet treads
// read pale again (rain / rain-0 tread luma 0.69 with the FX against 0.51 with fx=none).
// A cinematographer exposes for the LIGHT (incident meter), not for how dark the wet ground got. This emulates a
// rain-invariant key: the wet-darkening share of the metered drop is taken out of the adaptation, i.e. the key is
// biased down by K x (scene wetness driver of the library's top darkening, see materials/patch.js topK), so the AE
// responds to the illumination only. camera.js has no owner this round: the key shift is applied through its
// documented runtime config (cfg.bias, re-derived by env.js every frame right before fx beforeFrame; fx 'gi' runs
// before fx 'camera'), converted with the camera's own compensation curve:
//   target(d) = d x (d > 0 ? compUp : compDown),  d = key - exposedLog2  ->  bias += target(d - K) - target(d).
// Daylight exteriors only (dusk / night / interiors keep their tuned adaptation). ?aewet=K (EV, default below),
// ?aewet=0 = off (pre-fix behaviour). Requested as a proper camera.js feature in NOTES.md.
const ss = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

export function createWetMeter(ctx) {
  const P = ctx.params;
  const k0 = P?.has('aewet') ? parseFloat(P.get('aewet')) : 0.5;   // fix2/c1: 0.5 -> r04 treads 0.52 (fx=none 0.51)
  const st = { k: k0, keyShift: 0, biasAdd: 0 };
  return {
    st,
    beforeFrame(env) {
      st.keyShift = 0; st.biasAdd = 0;
      if (!(k0 > 0) || !env) return;
      const cam = ctx.fx?.get?.('camera');
      if (!cam?.cfg || typeof cam.stats !== 'function') return;
      // the library's top-darkening driver: smoothstep(.35,.85,wetness) x mix(.3, 1, raining)
      const dk = ss(0.35, 0.85, env.wetness ?? 0) * (0.3 + 0.7 * ss(0.05, 0.5, env.rain ?? 0));
      const outside = 1 - Math.min(1, Math.max(0, env.interior ?? 0));
      const day = ss(4, 14, env.sunElev ?? 30);
      const K = k0 * dk * outside * day;
      if (K < 1e-4) return;
      const s = cam.stats();
      const d = s.key - s.exposedLog2;
      if (!Number.isFinite(d)) return;
      const cu = s.compUp, cd = cam.cfg.compDown;
      const tg = (x) => x * (x > 0 ? cu : cd);
      const add = tg(d - K) - tg(d);
      cam.cfg.bias += add;
      st.keyShift = +K.toFixed(3); st.biasAdd = +add.toFixed(3);
    },
  };
}
