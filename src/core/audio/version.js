//  audio/version.js — 声音 version switch (r7). 7 = the "field recording" mix (audio/bank7.js, engine7.js, offline7.js,
//  space.js, tex.worklet.js): the DEFAULT since 2026-11-05 (client decision). 6 = the r6 sound (bank.js, engine.js,
//  offline.js), kept unchanged as the restore: ?sndv=6 in the URL (live sound AND the 视频 film export), or o.sndv = 6
//  in renderOffline.
export const SNDV_DEFAULT = 7;

/** URL / option value -> 6 | 7 (missing or invalid -> SNDV_DEFAULT; <= 6 -> 6) */
export function soundVersion(v) {
  const n = Math.round(+v);
  return v === undefined || v === null || v === '' || !Number.isFinite(n) ? SNDV_DEFAULT : n >= 7 ? 7 : 6;
}
