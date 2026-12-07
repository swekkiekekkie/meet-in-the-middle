import { metres } from './util.js';

export const MODES = ['walk', 'bike', 'car'];

/* Default car speeds in km/h when no maxspeed is tagged. */
const CAR = {
  motorway: 100, motorway_link: 60, trunk: 80, trunk_link: 50, primary: 50, primary_link: 40,
  secondary: 50, secondary_link: 40, tertiary: 40, tertiary_link: 30, unclassified: 40,
  residential: 30, living_street: 15, service: 15,
};
const NO_FOOT = new Set(['motorway', 'motorway_link', 'trunk', 'trunk_link', 'construction',
  'proposed', 'raceway', 'bus_guideway', 'abandoned']);
const yes = v => v === 'yes' || v === 'designated' || v === 'permissive';

/** Travel speed in m/s on a way with these tags, or 0 if not usable in this mode. */
export function speedFor(t, mode) {
  const h = t.highway;
  if (t.area === 'yes') return 0;
  if (t.access === 'private' || t.access === 'no') {
    if (!(mode === 'walk' && yes(t.foot)) && !(mode === 'bike' && yes(t.bicycle))) return 0;
  }
  if (mode === 'car') {
    if (t.motor_vehicle === 'no' || t.motorcar === 'no') return 0;
    const v = CAR[h];
    if (!v) return 0;
    const ms = parseInt(t.maxspeed, 10);
    return (ms > 0 && ms <= 130 ? ms : v) / 3.6;
  }
  if (NO_FOOT.has(h)) return 0;
  if (mode === 'walk') return t.foot === 'no' ? 0 : 1.35;
  if (t.bicycle === 'no' || h === 'steps') return 0;
  if ((h === 'footway' || h === 'pedestrian' || h === 'corridor') && !yes(t.bicycle)) return 0;
  return (h === 'track' || h === 'path') ? 3.5 : 4.2;
}

/** [forward, backward] allowed along the way's node order. */
export function directions(t, mode) {
  if (mode === 'walk') return [1, 1];
  if (mode === 'bike' && (t['oneway:bicycle'] === 'no' || /^opposite/.test(t.cycleway || ''))) return [1, 1];
  let o = t.oneway;
  if (o === undefined && (t.junction === 'roundabout' || t.highway === 'motorway' || t.highway === 'motorway_link')) o = 'yes';
  if (o === 'yes' || o === '1' || o === 'true') return [1, 0];
  if (o === '-1') return [0, 1];
  return [1, 1];
}

const CELL = 0.002;

/**
 * Shared node set for every travel mode, built from Overpass JSON.
 * Node indices are the same in every mode graph, so friends can travel by different modes.
 */
export function buildBase(raw) {
  const coord = new Map(), venues = [];
  for (const e of raw.elements) {
    if (e.type !== 'node') continue;
    coord.set(e.id, [e.lat, e.lon]);
    if (e.tags && e.tags.amenity) {
      venues.push({
        name: e.tags.name || '', kind: e.tags.amenity, lat: e.lat, lon: e.lon,
        hours: e.tags.opening_hours || null,
      });
    }
  }
  const idx = new Map(), lat = [], lon = [], streetName = [];
  const id2i = id => {
    let i = idx.get(id);
    if (i === undefined) {
      const c = coord.get(id);
      if (!c) return -1;
      i = lat.length;
      idx.set(id, i); lat.push(c[0]); lon.push(c[1]);
    }
    return i;
  };
  const ways = [];
  for (const e of raw.elements) {
    if (e.type !== 'way' || !e.tags || !e.tags.highway) continue;
    const nodes = Int32Array.from(e.nodes, id2i);
    ways.push({ nodes, tags: e.tags });
    if (e.tags.name) for (const i of nodes) if (i >= 0 && streetName[i] === undefined) streetName[i] = e.tags.name;
  }
  const base = {
    n: lat.length, lat: Float64Array.from(lat), lon: Float64Array.from(lon),
    ways, venues, streetName, grid: new Map(),
  };
  for (let i = 0; i < base.n; i++) {
    const k = Math.floor(base.lat[i] / CELL) + ':' + Math.floor(base.lon[i] / CELL);
    let a = base.grid.get(k);
    if (!a) base.grid.set(k, a = []);
    a.push(i);
  }
  return base;
}

/**
 * Routable graph for one mode in compressed form: neighbours of v are to[off[v]..off[v+1]),
 * with travel times in seconds in w. `main` marks the largest strongly connected part.
 * `segs` holds each usable street segment once, as index pairs, for drawing.
 */
export function buildModeGraph(base, mode) {
  const { n, lat, lon } = base;
  const from = [], to = [], w = [];
  let vmax = 0;
  for (const { nodes, tags } of base.ways) {
    const sp = speedFor(tags, mode);
    if (!sp) continue;
    if (sp > vmax) vmax = sp;
    const [fw, bw] = directions(tags, mode);
    for (let k = 1; k < nodes.length; k++) {
      const a = nodes[k - 1], b = nodes[k];
      if (a < 0 || b < 0) continue;
      const s = metres(lat[a], lon[a], lat[b], lon[b]) / sp;
      if (fw) { from.push(a); to.push(b); w.push(s); }
      if (bw) { from.push(b); to.push(a); w.push(s); }
    }
  }
  const m = from.length;
  const off = new Int32Array(n + 1);
  for (let i = 0; i < m; i++) off[from[i] + 1]++;
  for (let i = 0; i < n; i++) off[i + 1] += off[i];
  const cur = off.slice(0, n), T = new Int32Array(m), W = new Float64Array(m);
  for (let i = 0; i < m; i++) { const p = cur[from[i]]++; T[p] = to[i]; W[p] = w[i]; }

  const seen = new Set(), segs = [];
  for (let i = 0; i < m; i++) {
    const a = Math.min(from[i], to[i]), b = Math.max(from[i], to[i]), key = a * n + b;
    if (seen.has(key)) continue;
    seen.add(key); segs.push(a, b);
  }
  return { mode, off, to: T, w: W, vmax: vmax || 1, main: largestSCC(n, off, T), segs: Int32Array.from(segs), edges: m };
}

/** Uint8Array marking the largest strongly connected component (iterative Tarjan). */
export function largestSCC(n, off, to) {
  const index = new Int32Array(n).fill(-1), low = new Int32Array(n), onStack = new Uint8Array(n);
  const comp = new Int32Array(n).fill(-1);
  const stack = [], callV = [], callE = [];
  let next = 0, nComp = 0, bestComp = -1, bestSize = 0;
  const visit = v => {
    index[v] = low[v] = next++;
    stack.push(v); onStack[v] = 1;
    callV.push(v); callE.push(off[v]);
  };
  for (let root = 0; root < n; root++) {
    if (index[root] >= 0) continue;
    visit(root);
    while (callV.length) {
      const top = callV.length - 1, v = callV[top], e = callE[top];
      if (e < off[v + 1]) {
        callE[top] = e + 1;
        const w = to[e];
        if (index[w] < 0) visit(w);
        else if (onStack[w] && index[w] < low[v]) low[v] = index[w];
        continue;
      }
      if (low[v] === index[v]) {
        let size = 0, w;
        do { w = stack.pop(); onStack[w] = 0; comp[w] = nComp; size++; } while (w !== v);
        if (size > bestSize) { bestSize = size; bestComp = nComp; }
        nComp++;
      }
      callV.pop(); callE.pop();
      if (callV.length) { const u = callV[callV.length - 1]; if (low[v] < low[u]) low[u] = low[v]; }
    }
  }
  const main = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (comp[i] === bestComp && off[i + 1] > off[i]) main[i] = 1;
  return main;
}

/** Index of the nearest node allowed by `mask` (all nodes if omitted), or -1. */
export function nearest(base, la, lo, mask) {
  if (!base) return -1;
  const cy = Math.floor(la / CELL), cx = Math.floor(lo / CELL);
  let best = -1, bd = Infinity;
  for (let r = 0; r <= 12; r++) {
    for (let y = cy - r; y <= cy + r; y++) for (let x = cx - r; x <= cx + r; x++) {
      if (Math.max(Math.abs(y - cy), Math.abs(x - cx)) !== r) continue;
      const a = base.grid.get(y + ':' + x);
      if (!a) continue;
      for (const i of a) {
        if (mask && !mask[i]) continue;
        const d = metres(la, lo, base.lat[i], base.lon[i]);
        if (d < bd) { bd = d; best = i; }
      }
    }
    if (best >= 0 && bd < r * CELL * 111000 * 0.6) break;
  }
  return best;
}
