import { metres } from './util.js';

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
 * Build a routable graph from Overpass JSON.
 * adj[i] is a flat array [to, seconds, to, seconds, ...].
 */
export function buildGraph(raw, mode) {
  const coord = new Map(), venuesRaw = [];
  for (const e of raw.elements) {
    if (e.type !== 'node') continue;
    coord.set(e.id, [e.lat, e.lon]);
    if (e.tags && e.tags.amenity) {
      venuesRaw.push({ name: e.tags.name || e.tags.amenity, kind: e.tags.amenity, lat: e.lat, lon: e.lon });
    }
  }
  const idx = new Map(), lat = [], lon = [], adj = [];
  const id2i = id => {
    let i = idx.get(id);
    if (i === undefined) {
      const c = coord.get(id);
      if (!c) return -1;
      i = lat.length;
      idx.set(id, i); lat.push(c[0]); lon.push(c[1]); adj.push([]);
    }
    return i;
  };
  let edges = 0, vmax = 0;
  for (const e of raw.elements) {
    if (e.type !== 'way' || !e.tags || !e.tags.highway) continue;
    const sp = speedFor(e.tags, mode);
    if (!sp) continue;
    if (sp > vmax) vmax = sp;
    const [fw, bw] = directions(e.tags, mode);
    for (let k = 1; k < e.nodes.length; k++) {
      const a = id2i(e.nodes[k - 1]), b = id2i(e.nodes[k]);
      if (a < 0 || b < 0) continue;
      const s = metres(lat[a], lon[a], lat[b], lon[b]) / sp;
      if (fw) { adj[a].push(b, s); edges++; }
      if (bw) { adj[b].push(a, s); edges++; }
    }
  }
  const G = {
    n: lat.length, lat: Float64Array.from(lat), lon: Float64Array.from(lon), adj, mode, edges,
    vmax: vmax || 1, venues: [], venueAt: new Map(), grid: new Map(),
    main: largestSCC(adj),
  };
  /* Only nodes in the main strongly connected part are snapped to or used as meeting spots,
     so everyone can always reach every candidate (no isolated car parks or one-way dead ends). */
  for (let i = 0; i < G.n; i++) {
    if (!G.main[i]) continue;
    const k = Math.floor(G.lat[i] / CELL) + ':' + Math.floor(G.lon[i] / CELL);
    let a = G.grid.get(k);
    if (!a) G.grid.set(k, a = []);
    a.push(i);
  }
  for (const v of venuesRaw) {
    const node = nearest(G, v.lat, v.lon);
    if (node < 0 || metres(v.lat, v.lon, G.lat[node], G.lon[node]) > 80) continue;
    v.node = node;
    G.venues.push(v);
    if (!G.venueAt.has(node)) G.venueAt.set(node, G.venues.length - 1);
  }
  return G;
}

/** Uint8Array marking the largest strongly connected component (iterative Tarjan). */
export function largestSCC(adj) {
  const n = adj.length;
  const index = new Int32Array(n).fill(-1), low = new Int32Array(n), onStack = new Uint8Array(n);
  const comp = new Int32Array(n).fill(-1);
  const stack = [], call = [];
  let next = 0, nComp = 0, bestComp = -1, bestSize = 0;
  for (let root = 0; root < n; root++) {
    if (index[root] >= 0) continue;
    call.push(root, 0);
    while (call.length) {
      const j = call.pop(), v = call.pop();
      if (j === 0) { index[v] = low[v] = next++; stack.push(v); onStack[v] = 1; }
      else { const w = adj[v][j - 2]; if (low[w] < low[v]) low[v] = low[w]; }
      let k = j, pushed = false;
      for (; k < adj[v].length; k += 2) {
        const w = adj[v][k];
        if (index[w] < 0) { call.push(v, k + 2, w, 0); pushed = true; break; }
        if (onStack[w] && index[w] < low[v]) low[v] = index[w];
      }
      if (pushed) continue;
      if (low[v] === index[v]) {
        let size = 0, w;
        do { w = stack.pop(); onStack[w] = 0; comp[w] = nComp; size++; } while (w !== v);
        if (size > bestSize) { bestSize = size; bestComp = nComp; }
        nComp++;
      }
    }
  }
  const main = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (comp[i] === bestComp && adj[i].length) main[i] = 1;
  return main;
}

/** Index of the nearest routable node, or -1. */
export function nearest(G, la, lo) {
  if (!G) return -1;
  const cy = Math.floor(la / CELL), cx = Math.floor(lo / CELL);
  let best = -1, bd = Infinity;
  for (let r = 0; r <= 12; r++) {
    for (let y = cy - r; y <= cy + r; y++) for (let x = cx - r; x <= cx + r; x++) {
      if (Math.max(Math.abs(y - cy), Math.abs(x - cx)) !== r) continue;
      const a = G.grid.get(y + ':' + x);
      if (!a) continue;
      for (const i of a) {
        const d = metres(la, lo, G.lat[i], G.lon[i]);
        if (d < bd) { bd = d; best = i; }
      }
    }
    if (best >= 0 && bd < r * CELL * 111000 * 0.6) break;
  }
  return best;
}
