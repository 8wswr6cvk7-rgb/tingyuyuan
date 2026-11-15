// Optional GPU timing of the camera passes (?camprof=1): EXT_disjoint_timer_query_webgl2 TIME_ELAPSED queries,
// polled asynchronously (never blocks). Inert unless enabled.
export class GpuTimer {
  constructor(gl) {
    this.gl = gl;
    this.ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    this.pending = [];
    this.stats = {};       // name -> {sum, n, avg}
    this.cur = null;
  }
  begin(name) {
    if (!this.ext || this.cur) return;
    const q = this.gl.createQuery();
    this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, q);
    this.cur = { name, q };
  }
  end() {
    if (!this.cur) return;
    this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
    this.pending.push(this.cur);
    this.cur = null;
  }
  poll() {
    if (!this.ext) return;
    const gl = this.gl;
    const disjoint = gl.getParameter(this.ext.GPU_DISJOINT_EXT);
    const keep = [];
    for (const p of this.pending) {
      if (!gl.getQueryParameter(p.q, gl.QUERY_RESULT_AVAILABLE)) { keep.push(p); continue; }
      if (!disjoint) {
        const ms = gl.getQueryParameter(p.q, gl.QUERY_RESULT) / 1e6;
        const s = this.stats[p.name] || (this.stats[p.name] = { sum: 0, n: 0, avg: 0, min: 1e9 });
        s.sum += ms; s.n++; s.min = Math.min(s.min, ms);
        if (s.n >= 60) { s.avg = s.sum / s.n; s.sum = 0; s.n = 0; } else if (!s.avg) s.avg = s.sum / s.n;
      }
      gl.deleteQuery(p.q);
    }
    this.pending = keep.length > 32 ? keep.slice(-32) : keep;
  }
  summary() {
    const o = {};
    for (const [k, s] of Object.entries(this.stats)) o[k] = { avg: +s.avg.toFixed(3), min: +s.min.toFixed(3) };
    return o;
  }
}
