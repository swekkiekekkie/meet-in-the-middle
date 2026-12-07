import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildGraph, nearest, largestSCC } from '../src/graph.js';
import { Search } from '../src/search.js';

/* Random-ish street grid around Nijmegen, with some one-way and missing links. */
function makeRaw(seed, size = 14) {
  let s = seed;
  const rnd = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
  const elements = [];
  const id = (r, c) => r * size + c + 1;
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) {
    elements.push({ type: 'node', id: id(r, c), lat: 51.84 + r * 0.0009 + rnd() * 0.0003, lon: 5.85 + c * 0.0014 + rnd() * 0.0003 });
  }
  let w = 1;
  const kinds = ['residential', 'tertiary', 'path', 'footway', 'primary'];
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) {
    for (const [dr, dc] of [[0, 1], [1, 0]]) {
      if (r + dr >= size || c + dc >= size || rnd() < 0.12) continue;
      const tags = { highway: kinds[Math.floor(rnd() * kinds.length)] };
      if (rnd() < 0.15) tags.oneway = 'yes';
      elements.push({ type: 'way', id: w++, nodes: [id(r, c), id(r + dr, c + dc)], tags });
    }
  }
  for (let k = 0; k < 8; k++) {
    elements.push({ type: 'node', id: 10000 + k, lat: 51.84 + rnd() * 0.012, lon: 5.85 + rnd() * 0.018, tags: { amenity: 'cafe', name: 'Café ' + k } });
  }
  return { elements };
}

function dijkstra(G, s) {
  const d = new Float64Array(G.n).fill(Infinity), done = new Uint8Array(G.n);
  d[s] = 0;
  for (;;) {
    let u = -1;
    for (let i = 0; i < G.n; i++) if (!done[i] && d[i] < Infinity && (u < 0 || d[i] < d[u])) u = i;
    if (u < 0) return d;
    done[u] = 1;
    const a = G.adj[u];
    for (let j = 0; j < a.length; j += 2) if (d[u] + a[j + 1] < d[a[j]]) d[a[j]] = d[u] + a[j + 1];
  }
}

function bruteBest(G, sources, obj, venuesOnly) {
  const ds = sources.map(s => dijkstra(G, s));
  const cands = venuesOnly && G.venues.length ? [...G.venueAt.keys()] : [...Array(G.n).keys()].filter(i => G.main[i]);
  let best = Infinity;
  for (const v of cands) {
    const xs = ds.map(d => d[v]);
    const sc = obj === 'max' ? Math.max(...xs) : xs.reduce((a, b) => a + b, 0);
    if (sc < best) best = sc;
  }
  return best;
}

for (const mode of ['walk', 'bike', 'car']) {
  for (const obj of ['max', 'sum']) {
    for (const goal of [false, true]) {
      for (const venuesOnly of [false, true]) {
        test(`${mode} ${obj} goal=${goal} venues=${venuesOnly}`, () => {
          for (let seed = 1; seed <= 6; seed++) {
            const G = buildGraph(makeRaw(seed), mode);
            const pts = [[51.841, 5.851], [51.851, 5.866], [51.846, 5.869], [51.842, 5.862]].slice(0, 2 + (seed % 3));
            const sources = pts.map(([la, lo]) => nearest(G, la, lo));
            const run = new Search(G, sources, { obj, goal, venuesOnly }).runToEnd();
            const expected = bruteBest(G, sources, obj, venuesOnly);
            assert.ok(run.best >= 0, `seed ${seed}: no meeting spot found`);
            assert.ok(Math.abs(run.bestScore - expected) < 1e-6, `seed ${seed}: got ${run.bestScore}, want ${expected}`);
          }
        });
      }
    }
  }
}

test('largestSCC matches brute-force mutual reachability', () => {
  for (let seed = 1; seed <= 10; seed++) {
    for (const mode of ['walk', 'bike', 'car']) {
      const G = buildGraph(makeRaw(seed, 9), mode);
      const reach = [...Array(G.n).keys()].map(s => dijkstra(G, s));
      const main = largestSCC(G.adj);
      const members = [...Array(G.n).keys()].filter(i => main[i]);
      for (const a of members) for (const b of members) assert.ok(reach[a][b] < Infinity);
      // no larger mutually reachable set exists
      let biggest = 0;
      for (let a = 0; a < G.n; a++) {
        if (!G.adj[a].length) continue;
        let size = 0;
        for (let b = 0; b < G.n; b++) if (reach[a][b] < Infinity && reach[b][a] < Infinity) size++;
        biggest = Math.max(biggest, size);
      }
      assert.equal(members.length, biggest, `seed ${seed} ${mode}`);
    }
  }
});
