import { metres, hpush, hpop } from './util.js';

/**
 * Lockstep multi-source A* that finds the k best meeting nodes, minimising either the
 * longest trip ("max") or the total travel time ("sum"). Each friend may use a different
 * mode graph; all graphs share node indices.
 *
 * Drive it with advance(steps) until it returns true, then read results().
 * `fresh` collects [friend, node, parent] triples settled since it was last emptied.
 */
export class Search {
  /**
   * @param {{lat:Float64Array, lon:Float64Array}} pos node coordinates
   * @param {{node:number, g:{off,to,w,vmax}}[]} friends start node and mode graph per friend
   * @param {{obj?:'max'|'sum', goal?:boolean, cands:ArrayLike<number>, k?:number, spread?:number}} opts
   *   spread > 0 keeps results at least that many metres apart (for "anywhere" mode).
   */
  constructor(pos, friends, { obj = 'max', goal = true, cands, k = 1, spread = 0 }) {
    const V = pos.lat.length, n = friends.length;
    this.lat = pos.lat; this.lon = pos.lon;
    this.n = n; this.obj = obj; this.goal = goal; this.spread = spread;
    this.gs = friends.map(f => f.g);
    this.inv = this.gs.map(g => 1 / g.vmax);
    this.flat = friends.map(f => pos.lat[f.node]);
    this.flon = friends.map(f => pos.lon[f.node]);
    this.cand = new Uint8Array(V);
    for (const c of cands) this.cand[c] = 1;
    this.candList = Int32Array.from(cands);
    this.k = Math.max(1, Math.min(k, this.candList.length));
    this.cnt = new Uint8Array(V);
    this.dist = []; this.tent = []; this.par = []; this.heap = [];
    this.fresh = [];
    this.top = [];
    this.exp = 0; this.frame = 0;
    this.done = this.candList.length === 0;
    for (let f = 0; f < n; f++) {
      const s = friends[f].node;
      const t = new Float64Array(V).fill(Infinity);
      t[s] = 0;
      this.dist.push(new Float64Array(V).fill(Infinity));
      this.tent.push(t);
      this.par.push(new Int32Array(V).fill(-1));
      this.heap.push([[this.keyOf(f, s, 0), s, 0]]);
    }
  }

  /** Score of the k-th best spot so far; anything that can't beat it is pruned. */
  get threshold() {
    return this.top.length < this.k ? Infinity : this.top[this.k - 1].score;
  }

  /* Queue key = a guaranteed lower bound on the score of any meeting spot that friend f
     reaches through node u (g = f's exact travel time to u). With a = 1/top speed of f,
     b = 1/top speed of another friend o and D = straight-line distance from u to o's start,
     any spot x has |ux| + |x p_o| >= D, so:
     - fairest: max(g + a|ux|, b|p_o x|) >= max(g, b(g + aD)/(a + b))
     - least total: g + a|ux| + b|p_o x| >= g + min(a, b) D
     The key never decreases along a path, so each node still gets its exact time when settled. */
  keyOf(f, u, g) {
    if (!this.goal) return g;
    const a = this.inv[f], la = this.lat[u], lo = this.lon[u];
    let m = g;
    for (let o = 0; o < this.n; o++) {
      if (o === f) continue;
      const D = metres(la, lo, this.flat[o], this.flon[o]), b = this.inv[o];
      const lb = this.obj === 'max' ? b * (g + a * D) / (a + b) : g + Math.min(a, b) * D;
      if (lb > m) m = lb;
    }
    return m;
  }

  frontier(f) {
    const h = this.heap[f], d = this.dist[f];
    while (h.length && d[h[0][1]] !== Infinity) hpop(h);
    return h.length ? h[0][0] : Infinity;
  }

  consider(v, s) {
    if (s >= this.threshold) return;
    let top = this.top;
    if (this.spread > 0) {
      const near = t => metres(this.lat[v], this.lon[v], this.lat[t.v], this.lon[t.v]) < this.spread;
      if (top.some(t => t.score <= s && near(t))) return;
      top = top.filter(t => !near(t));
    }
    let i = top.length;
    while (i > 0 && top[i - 1].score > s) i--;
    top.splice(i, 0, { v, score: s });
    if (top.length > this.k) top.length = this.k;
    this.top = top;
  }

  step() {
    let bf = -1, bk = Infinity;
    for (let f = 0; f < this.n; f++) {
      const k = this.frontier(f);
      if (k < bk) { bk = k; bf = f; }
    }
    /* every spot not yet scored costs at least bk, so the k found so far are the best */
    if (this.top.length >= this.k && this.threshold <= bk) { this.done = true; return; }
    if (bf < 0) { this.done = true; return; }
    const [, v, d] = hpop(this.heap[bf]);
    this.dist[bf][v] = d;
    this.exp++;
    this.fresh.push(bf, v, this.par[bf][v]);
    if (this.cand[v] && ++this.cnt[v] === this.n) {
      let s = 0;
      for (let f = 0; f < this.n; f++) {
        const x = this.dist[f][v];
        s = this.obj === 'max' ? Math.max(s, x) : s + x;
      }
      this.consider(v, s);
    }
    const { off, to, w } = this.gs[bf], t = this.tent[bf], p = this.par[bf], h = this.heap[bf];
    const lim = this.threshold;
    for (let j = off[v]; j < off[v + 1]; j++) {
      const x = to[j], nd = d + w[j];
      if (nd >= t[x]) continue;
      const kk = this.keyOf(bf, x, nd);
      if (kk >= lim) continue; /* can't lead to a better spot: prune */
      t[x] = nd; p[x] = v;
      hpush(h, [kk, x, nd]);
    }
  }

  /* Least-total stopping test: no unfinished candidate can still beat the k-th best sum.
     A friend who hasn't reached x needs at least the smallest travel time on their open frontier. */
  minG(f) {
    const h = this.heap[f], d = this.dist[f];
    let m = Infinity;
    for (const e of h) if (d[e[1]] === Infinity && e[2] < m) m = e[2];
    return m;
  }

  checkSum() {
    if (this.top.length < this.k) return;
    const lim = this.threshold, r = [];
    for (let f = 0; f < this.n; f++) r.push(this.minG(f));
    for (const v of this.candList) {
      if (this.cnt[v] === this.n) continue;
      let b = 0;
      for (let f = 0; f < this.n; f++) {
        const d = this.dist[f][v];
        b += d !== Infinity ? d : r[f];
        if (b >= lim) break;
      }
      if (b < lim) return;
    }
    this.done = true;
  }

  /** Run up to `steps` steps (Infinity to finish); returns true when finished. */
  advance(steps) {
    for (let i = 0; i < steps && !this.done; i++) {
      this.step();
      if (this.obj === 'sum' && (i & 4095) === 4095) this.checkSum();
    }
    if (!this.done && this.obj === 'sum' && ++this.frame % 8 === 0) this.checkSum();
    return this.done;
  }

  runToEnd() {
    this.advance(Infinity);
    return this;
  }

  /** Node path from friend f's start to v, start last. */
  pathTo(f, v) {
    const pts = [];
    for (let k = v; k >= 0; k = this.par[f][k]) pts.push(k);
    return pts;
  }

  /** Best spots, best first, with each friend's time and route. */
  results() {
    return this.top.map(({ v, score }) => ({
      v, score,
      times: this.dist.map(d => d[v]),
      paths: this.dist.map((_, f) => this.pathTo(f, v)),
    }));
  }
}
