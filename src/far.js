/* Long-distance mode: for groups too spread out to download every street, ask the public
   OSRM routing service (FOSSGIS, the one behind openstreetmap.org directions) for travel-time
   tables instead. That service answers about one request per 10 seconds per user, so we keep
   requests few and large: a straight-line estimate finds the promising area for free, then ONE
   table request per travel mode scores the real venues (or a grid) there. Exact among the places
   it checks, not guaranteed to be the true optimum like the local search. */
import { metres } from './util.js';

const BASE = 'https://routing.openstreetmap.de/routed-';
export const PROFILE = { walk: 'foot', bike: 'bike', car: 'car' };
const MAX_COORDS = 300;
const EST_GRID = 30;
const AREA_GRID = 14;
const MAX_CANDS = 250;
/* Rough door-to-door speeds (m/s) for the free estimate, applied to straight lines × DETOUR. */
const EST_SPEED = { walk: 1.3, bike: 4.2, car: 13 };
const DETOUR = 1.3;
/* Area worth checking: everywhere the estimate is within this factor of the best estimate. */
const SLACK = 1.25;
export const MAX_SPAN_M = 300_000;

const ll = p => `${p.lon.toFixed(5)},${p.lat.toFixed(5)}`;

/* The public server limits bursts: keep requests at least GAP_MS apart and retry when told
   it's busy (HTTP 429), waiting a little longer each time. */
const GAP_MS = 1200;
const RETRY_S = [2, 5, 10];
let lastAt = 0;
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function getJSON(url, signal, onWait = () => {}) {
  for (let attempt = 0; ; attempt++) {
    const wait = lastAt + GAP_MS - Date.now();
    lastAt = Math.max(Date.now(), lastAt + GAP_MS);
    if (wait > 0) await sleep(wait);
    const res = await fetch(url, { signal });
    if (res.status === 429 && attempt < RETRY_S.length) {
      onWait(RETRY_S[attempt]);
      await sleep(RETRY_S[attempt] * 1000);
      continue;
    }
    if (!res.ok) throw new Error(res.status === 429 ? 'The routing service is busy. Try again in a minute.' : `Routing service error (HTTP ${res.status}).`);
    const j = await res.json();
    if (j.code !== 'Ok') throw new Error(`Routing service error (${j.code}).`);
    return j;
  }
}

/** Travel times (s) from each source to each destination for one mode, plus snapped destinations. */
export async function osrmTable(mode, sources, dests, signal, onWait) {
  const times = sources.map(() => []), snapped = [];
  const per = MAX_COORDS - sources.length;
  for (let i = 0; i < dests.length; i += per) {
    const chunk = dests.slice(i, i + per);
    const pts = [...sources, ...chunk].map(ll).join(';');
    const src = sources.map((_, j) => j).join(';');
    const dst = chunk.map((_, j) => j + sources.length).join(';');
    const j = await getJSON(`${BASE}${PROFILE[mode]}/table/v1/driving/${pts}?sources=${src}&destinations=${dst}&annotations=duration`, signal, onWait);
    j.durations.forEach((row, s) => { for (const x of row) times[s].push(x == null ? Infinity : x); });
    for (const d of j.destinations) snapped.push({ lat: d.location[1], lon: d.location[0], name: d.name || '' });
  }
  return { times, snapped };
}

/**
 * Routes from each origin to the same destination, in ONE request: the route goes
 * o1 → dest → o2 → dest → … and every other leg is one origin's way there.
 * Returns [[lat, lon], ...] per origin.
 */
export async function osrmRoutes(mode, origins, dest, signal) {
  const pts = origins.flatMap(o => [o, dest]);
  const j = await getJSON(`${BASE}${PROFILE[mode]}/route/v1/driving/${pts.map(ll).join(';')}?overview=false&steps=true&geometries=geojson`, signal);
  const legs = j.routes[0].legs;
  return origins.map((_, i) => legs[2 * i].steps.flatMap(st => st.geometry.coordinates.map(([lo, la]) => [la, lo])));
}

/* ---------- pure helpers ---------- */

export function boxOf(pts) {
  let S = 90, N = -90, W = 180, E = -180;
  for (const p of pts) { S = Math.min(S, p.lat); N = Math.max(N, p.lat); W = Math.min(W, p.lon); E = Math.max(E, p.lon); }
  return { south: S, north: N, west: W, east: E };
}

/** Grow a box by a fraction of its size, and make it at least `minFrac` as tall as wide (and vice versa). */
export function padBox(b, frac, minFrac = 0.4) {
  const midLat = (b.south + b.north) / 2, k = Math.cos(midLat * Math.PI / 180);
  let h = (b.north - b.south), w = (b.east - b.west) * k; // in "latitude degrees"
  const big = Math.max(h, w, 0.005);
  h = Math.max(h, big * minFrac); w = Math.max(w, big * minFrac);
  h *= 1 + 2 * frac; w *= 1 + 2 * frac;
  const midLon = (b.west + b.east) / 2;
  return { south: midLat - h / 2, north: midLat + h / 2, west: midLon - w / k / 2, east: midLon + w / k / 2 };
}

export function grid(b, n) {
  const pts = [];
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    pts.push({ lat: b.south + (b.north - b.south) * (i + .5) / n, lon: b.west + (b.east - b.west) * (j + .5) / n });
  }
  return pts;
}

export const spanM = b => metres(b.south, b.west, b.north, b.east);

/** Best k by score, at least spreadM apart. */
export function pickTop(items, k, spreadM = 0) {
  const out = [];
  for (const it of [...items].filter(x => isFinite(x.score)).sort((a, b) => a.score - b.score)) {
    if (spreadM > 0 && out.some(o => metres(o.lat, o.lon, it.lat, it.lon) < spreadM)) continue;
    out.push(it);
    if (out.length === k) break;
  }
  return out;
}

/**
 * Score candidate places for everyone: one table request per travel mode.
 * Returns the candidates with snapped position, street name, per-friend times and score.
 */
export async function scoreAll(friends, cands, obj, table, signal, onWait) {
  const times = friends.map(() => null);
  let snapped = null;
  for (const mode of new Set(friends.map(f => f.mode))) {
    const idx = friends.map((f, i) => f.mode === mode ? i : -1).filter(i => i >= 0);
    const r = await table(mode, idx.map(i => friends[i]), cands, signal, onWait);
    idx.forEach((fi, s) => { times[fi] = r.times[s]; });
    if (!snapped || mode === 'walk') snapped = r.snapped;
  }
  return cands.map((c, d) => {
    const t = times.map(row => row[d]);
    const score = obj === 'max' ? Math.max(...t) : t.reduce((a, b) => a + b, 0);
    return { ...c, snap: snapped[d], times: t, score };
  });
}

export const estimate = (f, p) => DETOUR * metres(f.lat, f.lon, p.lat, p.lon) / EST_SPEED[f.mode];
const combine = (t, obj) => obj === 'max' ? Math.max(...t) : t.reduce((a, b) => a + b, 0);

/** The part of the group's area where the straight-line estimate is close to its best. */
export function promisingArea(friends, obj) {
  const box = padBox(boxOf(friends), 0.12);
  const pts = grid(box, EST_GRID).map(p => ({ ...p, est: combine(friends.map(f => estimate(f, p)), obj) }));
  const best = Math.min(...pts.map(p => p.est));
  const keep = pts.filter(p => p.est <= best * SLACK);
  const b = boxOf(keep), cl = (box.north - box.south) / EST_GRID, co = (box.east - box.west) / EST_GRID;
  return { box, region: { south: b.south - cl, north: b.north + cl, west: b.west - co, east: b.east + co } };
}

/** Up to n venues: the best-estimated half, plus the best one in each patch of a grid for spread. */
export function sampleVenues(found, friends, obj, region, n = MAX_CANDS) {
  const scored = found.map(v => ({ ...v, est: combine(friends.map(f => estimate(f, v)), obj) }))
    .sort((a, b) => a.est - b.est);
  if (scored.length <= n) return scored;
  const out = new Set(scored.slice(0, n >> 1));
  const cells = new Map(), g = 12;
  for (const v of scored) {
    const k = Math.floor((v.lat - region.south) / (region.north - region.south) * g) + ':' +
      Math.floor((v.lon - region.west) / (region.east - region.west) * g);
    if (!cells.has(k)) cells.set(k, v);
  }
  for (const v of cells.values()) { if (out.size >= n) break; out.add(v); }
  for (const v of scored) { if (out.size >= n) break; out.add(v); }
  return [...out];
}

/**
 * @param friends [{lat, lon, mode}]
 * @param opts.venues async (box) => [{lat, lon, ...}] or null for "anywhere"
 */
export async function farSearch(friends, { obj, k = 5, venues, table = osrmTable, onStatus = () => {}, signal }) {
  const onWait = s => onStatus(`The routing service is busy. Trying again in ${s} s…`);
  if (spanM(padBox(boxOf(friends), 0)) > MAX_SPAN_M) throw new Error(`Your friends are more than ${MAX_SPAN_M / 1000} km apart. That's too far for now.`);

  let { box, region } = promisingArea(friends, obj);
  onStatus('Looking for places in the area between you…');
  let found = await venues(region);
  let cands;
  if (found === null) {
    cands = grid(region, AREA_GRID);
  } else {
    if (!found.length) {
      const grow = (b, f) => { const h = (b.north - b.south) * f, w = (b.east - b.west) * f; return { south: b.south - h, north: b.north + h, west: b.west - w, east: b.east + w }; };
      region = grow(region, 0.5);
      found = await venues(region);
    }
    if (!found.length) throw new Error('No matching places in the area between your friends. Try other kinds of place or Anywhere.');
    cands = sampleVenues(found, friends, obj, region);
  }

  const modes = new Set(friends.map(f => f.mode)).size;
  onStatus(`Getting real travel times for ${cands.length} places` + (modes > 1 ? ` (${modes} travel modes, about 10 s each)…` : '…'));
  const scored = await scoreAll(friends, cands, obj, table, signal, onWait);
  if (!scored.some(x => isFinite(x.score))) throw new Error('No place found that everyone can reach. Check that nobody is on an island or across a border without roads.');
  const results = found === null
    ? pickTop(scored.map(p => ({ ...p, lat: p.snap.lat, lon: p.snap.lon })), k, Math.max(300, spanM(region) / AREA_GRID / 2))
    : pickTop(scored, k);
  return { results, checked: cands.length, box };
}
