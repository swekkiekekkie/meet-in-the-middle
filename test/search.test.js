import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildBase, buildModeGraph, nearest, largestSCC } from '../src/graph.js';
import { Search } from '../src/search.js';
import { metres } from '../src/util.js';

/* Random-ish street grid around Nijmegen, with some one-way and missing links. */
export function makeRaw(seed, size = 14) {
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
      const tags = { highway: kinds[Math.floor(rnd() * kinds.length)], name: `Street ${r}` };
      if (rnd() < 0.15) tags.oneway = 'yes';
      elements.push({ type: 'way', id: w++, nodes: [id(r, c), id(r + dr, c + dc)], tags });
    }
  }
  for (let k = 0; k < 8; k++) {
    elements.push({ type: 'node', id: 10000 + k, lat: 51.84 + rnd() * 0.012, lon: 5.85 + rnd() * 0.018, tags: { amenity: 'cafe', name: 'Café ' + k } });
  }
  return { elements };
}

function dijkstra(g, s, n) {
  const d = new Float64Array(n).fill(Infinity), done = new Uint8Array(n);
  d[s] = 0;
  for (;;) {
    let u = -1;
    for (let i = 0; i < n; i++) if (!done[i] && d[i] < Infinity && (u < 0 || d[i] < d[u])) u = i;
    if (u < 0) return d;
    done[u] = 1;
    for (let j = g.off[u]; j < g.off[u + 1]; j++) if (d[u] + g.w[j] < d[g.to[j]]) d[g.to[j]] = d[u] + g.w[j];
  }
}

function setup(seed, modes) {
  const base = buildBase(makeRaw(seed));
  const graphs = {};
  for (const m of new Set(modes)) graphs[m] = buildModeGraph(base, m);
  const mask = new Uint8Array(base.n).fill(1);
  for (const m in graphs) for (let i = 0; i < base.n; i++) mask[i] &= graphs[m].main[i];
  const pts = [[51.841, 5.851], [51.851, 5.866], [51.846, 5.869], [51.842, 5.862]];
  const friends = modes.map((m, i) => ({ node: nearest(base, ...pts[i], graphs[m].main), g: graphs[m] }));
  const all = [...Array(base.n).keys()].filter(i => mask[i]);
  return { base, friends, all };
}

function bruteScores(base, friends, cands, obj) {
  const ds = friends.map(f => dijkstra(f.g, f.node, base.n));
  return cands.map(v => {
    const xs = ds.map(d => d[v]);
    return obj === 'max' ? Math.max(...xs) : xs.reduce((a, b) => a + b, 0);
  }).sort((a, b) => a - b);
}

const COMBOS = [['bike', 'bike'], ['walk', 'car'], ['walk', 'bike', 'car'], ['car', 'car', 'bike', 'walk'], ['walk', 'walk', 'walk']];

for (const modes of COMBOS) {
  for (const obj of ['max', 'sum']) {
    for (const goal of [false, true]) {
      test(`top-k exact: ${modes.join('+')} ${obj} goal=${goal}`, () => {
        for (let seed = 1; seed <= 5; seed++) {
          const { base, friends, all } = setup(seed, modes);
          let r = seed;
          const subset = all.filter(() => (r = (r * 7919 + 13) % 101) < 15);
          for (const [cands, k] of [[all, 1], [all, 5], [subset, 1], [subset, 5]]) {
            const run = new Search(base, friends, { obj, goal, cands, k }).runToEnd();
            const want = bruteScores(base, friends, cands, obj).slice(0, k);
            const got = run.results().map(x => x.score);
            assert.equal(got.length, want.length, `seed ${seed} k=${k}: count`);
            got.forEach((g, i) => assert.ok(Math.abs(g - want[i]) < 1e-6, `seed ${seed} k=${k} #${i}: got ${g}, want ${want[i]}`));
          }
        }
      });
    }
  }
}

test('results carry exact per-friend times and connected paths', () => {
  const { base, friends, all } = setup(3, ['walk', 'bike', 'car']);
  const [best] = new Search(base, friends, { obj: 'max', cands: all, k: 3 }).runToEnd().results();
  friends.forEach((f, i) => {
    const d = dijkstra(f.g, f.node, base.n);
    assert.ok(Math.abs(best.times[i] - d[best.v]) < 1e-6);
    const path = best.paths[i];
    assert.equal(path[0], best.v);
    assert.equal(path[path.length - 1], f.node);
  });
  assert.ok(Math.abs(best.score - Math.max(...best.times)) < 1e-6);
});

test('spread keeps results apart and still finds the best spot', () => {
  for (let seed = 1; seed <= 5; seed++) {
    const { base, friends, all } = setup(seed, ['bike', 'walk', 'bike']);
    const res = new Search(base, friends, { obj: 'max', cands: all, k: 5, spread: 250 }).runToEnd().results();
    const want = bruteScores(base, friends, all, 'max')[0];
    assert.ok(Math.abs(res[0].score - want) < 1e-6);
    for (let i = 0; i < res.length; i++) for (let j = i + 1; j < res.length; j++) {
      const a = res[i].v, b = res[j].v;
      assert.ok(metres(base.lat[a], base.lon[a], base.lat[b], base.lon[b]) >= 250);
    }
  }
});

test('empty candidate list finishes immediately', () => {
  const { base, friends } = setup(1, ['bike', 'bike']);
  const run = new Search(base, friends, { cands: [], k: 5 });
  assert.equal(run.advance(10), true);
  assert.deepEqual(run.results(), []);
});

test('largestSCC matches brute-force mutual reachability', () => {
  for (let seed = 1; seed <= 10; seed++) {
    for (const mode of ['walk', 'bike', 'car']) {
      const base = buildBase(makeRaw(seed, 9));
      const g = buildModeGraph(base, mode);
      const reach = [...Array(base.n).keys()].map(s => dijkstra(g, s, base.n));
      const main = largestSCC(base.n, g.off, g.to);
      const members = [...Array(base.n).keys()].filter(i => main[i]);
      for (const a of members) for (const b of members) assert.ok(reach[a][b] < Infinity);
      let biggest = 0;
      for (let a = 0; a < base.n; a++) {
        if (g.off[a + 1] === g.off[a]) continue;
        let size = 0;
        for (let b = 0; b < base.n; b++) if (reach[a][b] < Infinity && reach[b][a] < Infinity) size++;
        biggest = Math.max(biggest, size);
      }
      assert.equal(members.length, biggest, `seed ${seed} ${mode}`);
    }
  }
});

test('base keeps venues with hours and street names', () => {
  const raw = makeRaw(2);
  raw.elements.push({ type: 'node', id: 99999, lat: 51.845, lon: 5.86, tags: { amenity: 'bar', name: 'X', opening_hours: 'Mo-Su 16:00-01:00' } });
  const base = buildBase(raw);
  assert.equal(base.venues.find(v => v.name === 'X').hours, 'Mo-Su 16:00-01:00');
  assert.ok(base.streetName.some(s => s && s.startsWith('Street')));
});
