import { test } from 'node:test';
import assert from 'node:assert/strict';
import { farSearch, pickTop, padBox, grid, boxOf, scoreAll, promisingArea, sampleVenues } from '../src/far.js';
import { metres } from '../src/util.js';

const SPEED = { walk: 1.4, bike: 4.5, car: 14 };

/* Stand-in for the routing service: straight line at mode speed, ×1.3 for detours. */
function fakeTable(log = []) {
  return async (mode, sources, dests) => {
    log.push({ mode, n: sources.length + dests.length });
    return {
      times: sources.map(s => dests.map(d => 1.3 * metres(s.lat, s.lon, d.lat, d.lon) / SPEED[mode])),
      snapped: dests.map(d => ({ lat: d.lat, lon: d.lon, name: 'Somestraat' })),
    };
  };
}

const score = (friends, p, obj) => {
  const t = friends.map(f => 1.3 * metres(f.lat, f.lon, p.lat, p.lon) / SPEED[f.mode]);
  return obj === 'max' ? Math.max(...t) : t.reduce((a, b) => a + b, 0);
};

/* Brute-force optimum over a dense grid of the padded group box. */
function bruteBest(friends, obj) {
  const pts = grid(padBox(boxOf(friends), 0.12), 120);
  return Math.min(...pts.map(p => score(friends, p, obj)));
}

const GROUPS = [
  [{ lat: 51.84, lon: 5.85, mode: 'car' }, { lat: 51.98, lon: 5.91, mode: 'car' }, { lat: 52.09, lon: 5.12, mode: 'car' }],
  [{ lat: 51.84, lon: 5.85, mode: 'bike' }, { lat: 51.98, lon: 5.91, mode: 'bike' }],
  [{ lat: 52.37, lon: 4.90, mode: 'car' }, { lat: 52.08, lon: 4.31, mode: 'bike' }, { lat: 51.92, lon: 4.48, mode: 'walk' }, { lat: 52.09, lon: 5.12, mode: 'car' }],
];

for (const obj of ['max', 'sum']) {
  test(`anywhere: lands within 3% of the true best (${obj})`, async () => {
    for (const friends of GROUPS) {
      const { results } = await farSearch(friends, { obj, k: 5, venues: async () => null, table: fakeTable() });
      const best = bruteBest(friends, obj);
      assert.ok(results.length >= 3);
      assert.ok(results[0].score <= best * 1.03, `got ${results[0].score}, best ${best}`);
      for (let i = 1; i < results.length; i++) assert.ok(results[i].score >= results[i - 1].score);
    }
  });
}

test('venues: picks the best venue among those found, near the middle', async () => {
  const friends = GROUPS[0];
  let asked = null;
  const venueList = grid(padBox(boxOf(friends), 0.12), 40).map((p, i) => ({ ...p, name: 'V' + i, kind: 'cafe' }));
  const venues = async box => {
    asked = box;
    return venueList.filter(v => v.lat >= box.south && v.lat <= box.north && v.lon >= box.west && v.lon <= box.east);
  };
  const { results } = await farSearch(friends, { obj: 'max', k: 5, venues, table: fakeTable() });
  assert.ok(asked, 'asked for venues');
  const inRegion = await venues(asked);
  const want = Math.min(...inRegion.map(v => score(friends, v, 'max')));
  assert.ok(Math.abs(results[0].score - want) < 1e-6);
  assert.equal(results[0].kind, 'cafe');
  assert.ok(results[0].score <= bruteBest(friends, 'max') * 1.05);
});

test('venues: widens the area once when nothing is found, then gives a clear error', async () => {
  let calls = 0;
  await assert.rejects(
    farSearch(GROUPS[1], { obj: 'max', venues: async () => { calls++; return []; }, table: fakeTable() }),
    /No matching places/,
  );
  assert.equal(calls, 2);
});

test('one table request per travel mode, ≤300 points each', async () => {
  for (const friends of GROUPS) {
    const log = [];
    await farSearch(friends, { obj: 'max', venues: async () => null, table: fakeTable(log) });
    assert.equal(log.length, new Set(friends.map(f => f.mode)).size);
    assert.ok(log.every(l => l.n <= 300));
  }
});

test('the promising area contains the true best spot', () => {
  for (const obj of ['max', 'sum']) for (const friends of GROUPS) {
    const { box, region } = promisingArea(friends, obj);
    const pts = grid(box, 120);
    const best = pts.reduce((a, p) => score(friends, p, obj) < score(friends, a, obj) ? p : a);
    assert.ok(best.lat >= region.south && best.lat <= region.north && best.lon >= region.west && best.lon <= region.east);
  }
});

test('sampleVenues keeps the best-estimated and covers the area', () => {
  const friends = GROUPS[0];
  const { region } = promisingArea(friends, 'max');
  const many = grid(region, 40).map((p, i) => ({ ...p, name: 'V' + i }));
  const picked = sampleVenues(many, friends, 'max', region, 250);
  assert.equal(picked.length, 250);
  assert.equal(new Set(picked).size, 250);
  const bestEst = many.reduce((a, v) => score(friends, v, 'max') < score(friends, a, 'max') ? v : a);
  assert.ok(picked.some(v => v.name === bestEst.name));
  const latSpan = Math.max(...picked.map(v => v.lat)) - Math.min(...picked.map(v => v.lat));
  assert.ok(latSpan > (region.north - region.south) * 0.7);
});

test('unreachable places are ignored; nothing reachable is an error', async () => {
  const friends = GROUPS[1];
  const table = async (mode, sources, dests) => ({ times: sources.map(() => dests.map(() => null ?? Infinity)), snapped: dests });
  await assert.rejects(farSearch(friends, { obj: 'max', venues: async () => null, table }), /No place found/);
});

test('too far apart is refused', async () => {
  const friends = [{ lat: 52.37, lon: 4.9, mode: 'car' }, { lat: 48.85, lon: 2.35, mode: 'car' }];
  await assert.rejects(farSearch(friends, { obj: 'max', venues: async () => null, table: fakeTable() }), /too far/);
});

test('pickTop sorts, drops unreachable, keeps distance', () => {
  const items = [
    { lat: 52, lon: 5, score: 3 }, { lat: 52.0001, lon: 5, score: 1 }, { lat: 52.1, lon: 5, score: 2 }, { lat: 52.2, lon: 5, score: Infinity },
  ];
  assert.deepEqual(pickTop(items, 5).map(i => i.score), [1, 2, 3]);
  assert.deepEqual(pickTop(items, 5, 500).map(i => i.score), [1, 2]);
});

test('padBox makes a thin box usable and grid fills it', () => {
  const b = padBox({ south: 52, north: 52, west: 4, east: 5 }, 0.1);
  assert.ok(b.north - b.south > 0.2);
  const g = grid(b, 8);
  assert.equal(g.length, 64);
  assert.ok(g.every(p => p.lat > b.south && p.lat < b.north && p.lon > b.west && p.lon < b.east));
});

test('scoreAll combines modes into one score per place', async () => {
  const friends = [{ lat: 52, lon: 5, mode: 'walk' }, { lat: 52.01, lon: 5, mode: 'car' }];
  const [r] = await scoreAll(friends, [{ lat: 52.005, lon: 5 }], 'sum', fakeTable());
  assert.equal(r.times.length, 2);
  assert.ok(r.times[0] > r.times[1]);
  assert.ok(Math.abs(r.score - r.times[0] - r.times[1]) < 1e-9);
});
