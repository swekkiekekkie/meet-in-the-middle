/* Long-distance mode: for groups too spread out to download every street, ask the public
   OSRM routing service (FOSSGIS, the one behind openstreetmap.org directions) for travel-time
   tables instead. Two rounds: a coarse grid over the whole group, then the real venues (or a
   finer grid) around the best part of it. Exact among the places it checks, not guaranteed
   to be the true optimum like the local search. */
import { metres } from './util.js';

const BASE = 'https://routing.openstreetmap.de/routed-';
export const PROFILE = { walk: 'foot', bike: 'bike', car: 'car' };
const MAX_COORDS = 100;
const GRID = 8;
const MAX_CANDS = 150;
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

/** Route geometry [[lat, lon], ...] from a to b. */
export async function osrmRoute(mode, a, b, signal) {
  const j = await getJSON(`${BASE}${PROFILE[mode]}/route/v1/driving/${ll(a)};${ll(b)}?overview=full&geometries=geojson`, signal);
  return j.routes[0].geometry.coordinates.map(([lo, la]) => [la, lo]);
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

/**
 * @param friends [{lat, lon, mode}]
 * @param opts.venues async (box) => [{lat, lon, ...}] or null for "anywhere"
 */
export async function farSearch(friends, { obj, k = 5, venues, table = osrmTable, onStatus = () => {}, signal }) {
  const onWait = s => onStatus(`The routing service is busy. Trying again in ${s} s…`);
  const box = padBox(boxOf(friends), 0.12);
  if (spanM(box) > MAX_SPAN_M) throw new Error(`Your friends are more than ${MAX_SPAN_M / 1000} km apart. That's too far for now.`);

  onStatus('Comparing travel times across the area…');
  const probes = await scoreAll(friends, grid(box, GRID), obj, table, signal, onWait);
  const good = pickTop(probes, 3);
  if (!good.length) throw new Error('No place found that everyone can reach. Check that nobody is on an island or across a border without roads.');

  const cellLat = (box.north - box.south) / GRID, cellLon = (box.east - box.west) / GRID;
  const around = f => {
    const b = boxOf(good);
    return { south: b.south - cellLat * f, north: b.north + cellLat * f, west: b.west - cellLon * f, east: b.east + cellLon * f };
  };

  let cands, region = around(1.5);
  onStatus('Looking for places in the best area…');
  let found = await venues(region);
  if (found === null) {
    /* anywhere: zoom in twice with finer grids around the best points so far */
    let best = good, b = region, seen = [...probes];
    for (let round = 0; round < 2; round++) {
      onStatus(`Narrowing down (${round + 1}/2)…`);
      const pts = await scoreAll(friends, grid(b, GRID), obj, table, signal, onWait);
      seen = seen.concat(pts);
      best = pickTop(seen, 3);
      const bb = boxOf(best), cl = (b.north - b.south) / GRID * 1.5, co = (b.east - b.west) / GRID * 1.5;
      b = { south: bb.south - cl, north: bb.north + cl, west: bb.west - co, east: bb.east + co };
    }
    const spread = Math.max(300, metres(0, 0, cellLat, 0) / 2);
    return { results: pickTop(seen.map(p => ({ ...p, lat: p.snap.lat, lon: p.snap.lon })), k, spread), checked: seen.length };
  }
  if (!found.length) { region = around(3); found = await venues(region); }
  if (!found.length) throw new Error('No matching places in the area between your friends. Try other kinds of place or Anywhere.');
  const near = v => Math.min(...good.map(g => metres(v.lat, v.lon, g.lat, g.lon)));
  cands = found.map(v => ({ ...v, d: near(v) })).sort((a, b) => a.d - b.d).slice(0, MAX_CANDS);

  onStatus(`Checking ${cands.length} places…`);
  const scored = await scoreAll(friends, cands, obj, table, signal, onWait);
  return { results: pickTop(scored, k), checked: probes.length + cands.length };
}
