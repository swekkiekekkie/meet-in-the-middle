import { metres, hpush, hpop } from './util.js';

/**
 * Lockstep multi-source Dijkstra / A* that finds the meeting node minimising either the
 * longest trip ("max") or the total travel time ("sum").
 *
 * Drive it with step() until `done`; for "sum", call checkSum() every so often too.
 * `settled[f]` and `fresh` expose progress for drawing.
 */
export class Search {
  /**
   * @param {object} G graph from buildGraph
   * @param {number[]} sources start node per friend
   * @param {{obj:'max'|'sum', goal:boolean, venuesOnly:boolean}} opts
   */
  constructor(G, sources, { obj, goal, venuesOnly }) {
    const n = sources.length, V = G.n;
    this.G = G;
    this.n = n;
    this.obj = obj;
    this.goal = goal;
    this.useVenues = venuesOnly && G.venues.length > 0;
    this.cand = new Uint8Array(V);
    if (this.useVenues) {
      for (const k of G.venueAt.keys()) this.cand[k] = 1;
      this.candList = Int32Array.from(G.venueAt.keys());
    } else {
      const a = [];
      for (let i = 0; i < V; i++) if (G.adj[i].length) { this.cand[i] = 1; a.push(i); }
      this.candList = Int32Array.from(a);
    }
    this.cnt = new Uint8Array(V);
    this.flat = sources.map(s => G.lat[s]);
    this.flon = sources.map(s => G.lon[s]);
    this.dist = []; this.tent = []; this.par = []; this.heap = []; this.settled = [];
    this.fresh = [];
    this.best = -1; this.bestScore = Infinity;
    this.exp = 0; this.radius = 0; this.frame = 0; this.done = false;
    for (let f = 0; f < n; f++) {
      const s = sources[f];
      const t = new Float64Array(V).fill(Infinity);
      t[s] = 0;
      this.dist.push(new Float64Array(V).fill(Infinity));
      this.tent.push(t);
      this.par.push(new Int32Array(V).fill(-1));
      this.heap.push([[this.keyOf(f, s, 0), s, 0]]);
      this.settled.push([]);
    }
  }

  /* Queue key = a guaranteed lower bound on the score of any meeting spot that friend f
     reaches through node u (g = f's exact travel time to u). Straight-line distance at top
     speed can never overestimate a travel time, so:
     - fairest: a spot x via u costs at least max(g+|ux|, |p_o x|) >= (g + |u p_o|)/2 for every other friend o
     - least total: at least g + |ux| + |p_o x| >= g + |u p_o|
     The key only grows along any path, so each node still gets its exact time when settled.
     Searches therefore head toward the others and skip areas that cannot contain a better spot. */
  keyOf(f, u, g) {
    if (!this.goal) return g;
    const G = this.G;
    let m = 0;
    for (let o = 0; o < this.n; o++) {
      if (o === f) continue;
      const h = metres(G.lat[u], G.lon[u], this.flat[o], this.flon[o]) / G.vmax;
      if (h > m) m = h;
    }
    return this.obj === 'max' ? Math.max(g, (g + m) / 2) : g + m;
  }

  frontier(f) {
    const h = this.heap[f], d = this.dist[f];
    while (h.length && d[h[0][1]] !== Infinity) hpop(h);
    return h.length ? h[0][0] : Infinity;
  }

  step() {
    let bf = -1, bk = Infinity;
    for (let f = 0; f < this.n; f++) {
      const k = this.frontier(f);
      if (k < bk) { bk = k; bf = f; }
    }
    /* every spot not yet scored costs at least bk, so the best one found is optimal */
    if (this.best >= 0 && this.bestScore <= bk) { this.done = true; return; }
    if (bf < 0) { this.done = true; return; }
    const [k, v, d] = hpop(this.heap[bf]);
    this.dist[bf][v] = d;
    this.exp++;
    this.radius = k;
    this.settled[bf].push(v);
    this.fresh.push(bf, v);
    if (this.cand[v] && ++this.cnt[v] === this.n) {
      let s = 0;
      for (let f = 0; f < this.n; f++) {
        const x = this.dist[f][v];
        s = this.obj === 'max' ? Math.max(s, x) : s + x;
      }
      if (s < this.bestScore) { this.bestScore = s; this.best = v; }
    }
    const a = this.G.adj[v], t = this.tent[bf], p = this.par[bf], h = this.heap[bf];
    for (let j = 0; j < a.length; j += 2) {
      const w = a[j], nd = d + a[j + 1];
      if (nd >= t[w]) continue;
      const kk = this.keyOf(bf, w, nd);
      if (kk >= this.bestScore) continue; /* can't lead to a better spot: prune */
      t[w] = nd; p[w] = v;
      hpush(h, [kk, w, nd]);
    }
  }

  /* Least-total stopping test: no unfinished candidate can still beat the best sum.
     A friend who hasn't reached x needs at least the smallest travel time on their open frontier. */
  minG(f) {
    const h = this.heap[f], d = this.dist[f];
    let m = Infinity;
    for (const e of h) if (d[e[1]] === Infinity && e[2] < m) m = e[2];
    return m;
  }

  checkSum() {
    if (this.best < 0) return;
    const r = [];
    for (let f = 0; f < this.n; f++) r.push(this.minG(f));
    for (const v of this.candList) {
      if (this.cnt[v] === this.n) continue;
      let b = 0;
      for (let f = 0; f < this.n; f++) {
        const d = this.dist[f][v];
        b += d !== Infinity ? d : r[f];
        if (b >= this.bestScore) break;
      }
      if (b < this.bestScore) return;
    }
    this.done = true;
  }

  /** Run up to `steps` steps; returns true when finished. */
  advance(steps) {
    for (let i = 0; i < steps && !this.done; i++) this.step();
    if (!this.done && this.obj === 'sum' && ++this.frame % 8 === 0) this.checkSum();
    return this.done;
  }

  /** Run to completion (used by tests / headless callers). */
  runToEnd() {
    while (!this.advance(1000));
    return this;
  }

  /** Node path from friend f's start to the meeting spot, start last. */
  pathTo(f, v = this.best) {
    const pts = [];
    for (let k = v; k >= 0; k = this.par[f][k]) pts.push(k);
    return pts;
  }
}
