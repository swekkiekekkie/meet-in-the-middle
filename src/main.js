import { metres, esc } from './util.js';
import { fetchStreets, fetchVenues, areaKm2, MAX_KM2 } from './osm.js';
import { farSearch, osrmRoutes } from './far.js';
import { buildBase, buildModeGraph, nearest } from './graph.js';
import { Overlay } from './overlay.js';
import { isOpen } from './hours.js';
import { encodeState, decodeState, MAX_FRIENDS } from './share.js';
import { searchPlaces, placeName } from './geocode.js';

const $ = id => document.getElementById(id);
const status = t => { $('status').textContent = t; };

if (typeof L === 'undefined') {
  status("The map library couldn't load. Check your internet connection and reload.");
  throw new Error('Leaflet not loaded');
}

const COLORS = ['#7F77DD', '#1D9E75', '#D85A30', '#D4537E', '#378ADD', '#BA7517'];
const LETTERS = 'ABCDEF';
const MODES = {
  walk: { label: 'Walk', gmaps: 'walking' },
  bike: { label: 'Bike', gmaps: 'bicycling' },
  car: { label: 'Car', gmaps: 'driving' },
};
const KIND_TAGS = { cafe: ['cafe'], bar: ['bar', 'pub'], restaurant: ['restaurant'] };
const KIND_LABEL = { cafe: 'Café', bar: 'Bar', pub: 'Pub', restaurant: 'Restaurant' };
const TOP_K = 5;
const FAR_M = 1000;
const SPEEDS = [20, 50, 100, 200, 400, 800, 1600, 3200, 8000, 20000, Infinity];
const min = s => Math.max(1, Math.round(s / 60)) + ' min';

/* ---------- map ---------- */
const map = L.map('map', { zoomControl: false }).setView([51.8426, 5.8546], 14);
L.control.zoom({ position: 'topright' }).addTo(map);
{
  let errs = 0, ok = 0;
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map)
    .on('tileload', () => { ok++; })
    .on('tileerror', () => { if (ok === 0 && ++errs === 4) status("The map background won't load. Searching may still work."); });
}
const routeLayer = L.layerGroup().addTo(map);
const spotLayer = L.layerGroup().addTo(map);
const overlay = new Overlay(map, $('cv'));
const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });

/* ---------- state ---------- */
const state = {
  friends: [],          // {color, letter, name, mode, marker, node, off}
  obj: 'max',
  kinds: new Set(['cafe', 'bar', 'restaurant']),
  anywhere: false,
  openNow: false,
  cache: [],            // {id, box, base, graphs}
  run: null,            // {id, entry, friends, venueByNode, waiting, done}
  results: null,        // display items
  sel: 0,
  live: false,          // re-run automatically after the first search
  fitNext: true,        // zoom to the group when the next results arrive
};
let netSeq = 0, runSeq = 0, findSeq = 0;

/* ---------- friends ---------- */
function addFriend(latlng, { name = '', mode } = {}) {
  const { friends } = state;
  if (friends.length >= MAX_FRIENDS) { toast(`Up to ${MAX_FRIENDS} friends for now.`); return null; }
  const slot = COLORS.findIndex(c => !friends.some(f => f.color === c));
  const color = COLORS[slot], letter = LETTERS[slot];
  const marker = L.marker(latlng, {
    draggable: true, keyboard: false, title: name || 'Friend ' + letter,
    icon: L.divIcon({ className: '', html: `<div class="pin" style="background:${color}">${letter}</div>`, iconSize: [30, 30], iconAnchor: [15, 15] }),
  }).addTo(map);
  const f = { color, letter, name, mode: mode || friends.at(-1)?.mode || 'bike', marker, node: -1, off: Infinity };
  marker.on('dragend', () => changed());
  friends.push(f);
  return f;
}

function removeFriend(f) {
  f.marker.remove();
  state.friends.splice(state.friends.indexOf(f), 1);
  changed();
}

const nameOf = f => f.name.trim() || 'Friend ' + f.letter;
const posOf = f => f.marker.getLatLng();

function renderFriends() {
  const times = currentTimes();
  $('friends').innerHTML = state.friends.map((f, i) => {
    let t = '';
    if (times) t = `<span class="t">${times[i] != null ? min(times[i]) : ''}</span>`;
    return `<li data-i="${i}">
      <span class="badge" style="background:${f.color}">${f.letter}</span>
      <input value="${esc(f.name)}" placeholder="Friend ${f.letter}" aria-label="Name of friend ${f.letter}" maxlength="40">
      <select aria-label="How ${esc(nameOf(f))} travels">${Object.entries(MODES).map(([k, m]) => `<option value="${k}"${k === f.mode ? ' selected' : ''}>${m.label}</option>`).join('')}</select>
      ${t}
      <button class="x" aria-label="Remove ${esc(nameOf(f))}" title="Remove">×</button>
    </li>`;
  }).join('');
  $('friendsHint').hidden = state.friends.length >= 2;
  $('me').disabled = state.friends.length >= MAX_FRIENDS;
  updateSteps();
}

$('friends').addEventListener('input', e => {
  if (e.target.tagName !== 'INPUT') return;
  const f = state.friends[+e.target.closest('li').dataset.i];
  f.name = e.target.value;
  f.marker.options.title = nameOf(f);
  saveHash();
  renderResults();
  updateSummary();
});
$('friends').addEventListener('change', e => {
  if (e.target.tagName !== 'SELECT') return;
  state.friends[+e.target.closest('li').dataset.i].mode = e.target.value;
  changed();
});
$('friends').addEventListener('click', e => {
  const x = e.target.closest('.x');
  if (x) removeFriend(state.friends[+x.closest('li').dataset.i]);
});

/* Times for the selected result, in current friend order (null if no result). */
function currentTimes() {
  const r = state.results?.[state.sel];
  if (!r) return null;
  return state.friends.map(f => {
    const i = state.run?.friends.indexOf(f) ?? -1;
    return i >= 0 ? r.times[i] : null;
  });
}

/* ---------- options ---------- */
function renderOptions() {
  for (const b of $('obj').querySelectorAll('button')) b.setAttribute('aria-checked', b.dataset.v === state.obj);
  $('objHint').textContent = state.obj === 'max'
    ? 'Keeps the longest trip as short as possible, so nobody travels much more than the rest.'
    : 'Keeps everyone\'s travel time added together as low as possible.';
  for (const b of $('kinds').querySelectorAll('[data-k]')) {
    const on = b.dataset.k === 'any' ? state.anywhere : !state.anywhere && state.kinds.has(b.dataset.k);
    b.setAttribute('aria-pressed', on);
  }
  $('openNow').setAttribute('aria-pressed', state.openNow && !state.anywhere);
  $('openNow').disabled = state.anywhere;
}
$('obj').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b || b.dataset.v === state.obj) return;
  state.obj = b.dataset.v;
  renderOptions(); changed();
});
$('kinds').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.id === 'openNow') state.openNow = !state.openNow;
  else if (b.dataset.k === 'any') state.anywhere = !state.anywhere;
  else if (state.anywhere) { state.anywhere = false; state.kinds = new Set([b.dataset.k]); }
  else {
    state.kinds.has(b.dataset.k) ? state.kinds.delete(b.dataset.k) : state.kinds.add(b.dataset.k);
    if (!state.kinds.size) state.anywhere = true;
  }
  renderOptions(); changed();
});
$('goal').onchange = () => changed();
const speedOut = () => {
  const v = SPEEDS[+$('speed').value];
  $('speedOut').textContent = v === Infinity ? 'Instant' : v < 200 ? 'Slow' : v < 1600 ? 'Normal' : 'Fast';
};
$('speed').oninput = speedOut;

/* ---------- anything changed ---------- */
let liveTimer = 0;
function changed() {
  stopRun();
  clearResults();
  renderFriends();
  saveHash();
  updateSummary();
  clearTimeout(liveTimer);
  if (state.live && state.friends.length >= 2) liveTimer = setTimeout(find, 350);
}

/* ---------- streets ---------- */
function boxAround(pts, marginM) {
  let S = 90, N = -90, W = 180, E = -180;
  for (const p of pts) { S = Math.min(S, p.lat); N = Math.max(N, p.lat); W = Math.min(W, p.lng); E = Math.max(E, p.lng); }
  const dLat = marginM / 110540, dLon = marginM / (111320 * Math.cos((S + N) / 2 * Math.PI / 180));
  return { south: S - dLat, north: N + dLat, west: W - dLon, east: E + dLon };
}
const contains = (a, b) => a.south <= b.south && a.north >= b.north && a.west <= b.west && a.east >= b.east;

/* The area to download for a group: their box plus a margin for detours. */
function streetBox(pts) {
  const need = boxAround(pts, 300);
  const spanM = Math.max(metres(need.south, need.west, need.north, need.west), metres(need.south, need.west, need.south, need.east));
  return boxAround(pts, Math.max(900, spanM * 0.25));
}
const isFarGroup = pts => !state.cache.some(c => contains(c.box, boxAround(pts, 300))) && areaKm2(streetBox(pts)) > MAX_KM2;

async function ensureStreets(pts, seq) {
  const need = boxAround(pts, 300);
  let entry = state.cache.find(c => contains(c.box, need));
  if (entry) return entry;
  const box = streetBox(pts);
  const raw = await fetchStreets(box, p => {
    if (seq !== findSeq) return;
    if (p.phase === 'ask') status(`Getting streets from ${p.host}…`);
    else if (p.phase === 'wait') status(`The OpenStreetMap servers are busy. Trying again in ${p.wait} s…`);
    else status(`Downloading streets… ${(p.bytes / 1e6).toFixed(1)} MB`);
  }).catch(() => {
    throw new Error('The OpenStreetMap servers are busy or down right now. Wait a few minutes and try again.');
  });
  status('Building the street network…');
  await new Promise(r => setTimeout(r, 0));
  entry = { id: ++netSeq, box, base: buildBase(raw), graphs: {} };
  worker.postMessage({ type: 'net', id: entry.id, lat: entry.base.lat, lon: entry.base.lon });
  state.cache.unshift(entry);
  for (const old of state.cache.splice(3)) worker.postMessage({ type: 'drop', id: old.id });
  return entry;
}

function graphFor(entry, mode) {
  let g = entry.graphs[mode];
  if (!g) {
    g = entry.graphs[mode] = buildModeGraph(entry.base, mode);
    worker.postMessage({ type: 'graph', id: entry.id, mode, g: { off: g.off, to: g.to, w: g.w, vmax: g.vmax } });
  }
  return g;
}

/* ---------- search ---------- */
async function find() {
  clearTimeout(liveTimer);
  const friends = state.friends.slice();
  if (friends.length < 2) { status('Add at least two friends first: tap the map.'); return; }
  const seq = ++findSeq;
  stopRun(); clearResults();
  setBusy(true);
  try {
    if (isFarGroup(friends.map(posOf))) { await findFar(friends, seq); return; }
    const entry = await ensureStreets(friends.map(posOf), seq);
    if (seq !== findSeq) return;
    const { base } = entry;
    const modes = [...new Set(friends.map(f => f.mode))];
    const graphs = Object.fromEntries(modes.map(m => [m, graphFor(entry, m)]));

    for (const f of friends) {
      const ll = posOf(f);
      f.node = nearest(base, ll.lat, ll.lng, graphs[f.mode].main);
      f.off = f.node >= 0 ? metres(ll.lat, ll.lng, base.lat[f.node], base.lon[f.node]) : Infinity;
    }
    renderFriends();
    const far = friends.find(f => f.off > FAR_M);
    if (far) throw new Error(`${nameOf(far)} isn't near a street they can use by ${MODES[far.mode].label.toLowerCase()}. Drag them onto a street.`);

    const mask = new Uint8Array(base.n).fill(1);
    for (const m of modes) { const mm = graphs[m].main; for (let i = 0; i < base.n; i++) mask[i] &= mm[i]; }

    let cands, venueByNode = null;
    if (state.anywhere) {
      cands = [];
      for (let i = 0; i < base.n; i++) if (mask[i]) cands.push(i);
    } else {
      const tags = new Set([...state.kinds].flatMap(k => KIND_TAGS[k]));
      const reach = modes.includes('car') ? 250 : 120, now = new Date();
      venueByNode = new Map();
      for (const v of base.venues) {
        if (!tags.has(v.kind)) continue;
        const open = isOpen(v.hours, now);
        if (state.openNow && open === false) continue;
        const node = nearest(base, v.lat, v.lon, mask);
        if (node < 0 || metres(v.lat, v.lon, base.lat[node], base.lon[node]) > reach) continue;
        let list = venueByNode.get(node);
        if (!list) venueByNode.set(node, list = []);
        list.push({ ...v, open });
      }
      cands = [...venueByNode.keys()];
      if (!cands.length) throw new Error('No matching places here. Try other kinds of place, turn off "Open now", or choose Anywhere.');
    }

    overlay.setNet(base.lat, base.lon, modes.map(m => graphs[m].segs));
    overlay.startTrees(friends.map(f => f.color));
    const id = ++runSeq;
    state.run = { id, entry, friends, venueByNode, waiting: false, done: false, first: state.fitNext };
    state.fitNext = false;
    worker.postMessage({
      type: 'start', runId: id, netId: entry.id,
      friends: friends.map(f => ({ node: f.node, mode: f.mode })),
      opts: { obj: state.obj, goal: $('goal').value === '1', cands: Int32Array.from(cands), k: TOP_K, spread: state.anywhere ? 250 : 0 },
    });
    status('Searching…');
  } catch (err) {
    if (seq !== findSeq) return;
    console.warn(err);
    status(err.message);
    setBusy(false);
  }
}

/* Long distance: travel-time tables from the OSRM routing service instead of a street download. */
async function findFar(friends, seq) {
  overlay.setNet(null, null, []);
  const tags = new Set([...state.kinds].flatMap(k => KIND_TAGS[k])), now = new Date();
  const venues = state.anywhere ? async () => null : async box => {
    const all = await fetchVenues(box, p => {
      if (seq === findSeq && p.phase === 'wait') status(`The OpenStreetMap servers are busy. Trying again in ${p.wait} s…`);
    }).catch(() => { throw new Error("Couldn't get places from OpenStreetMap right now. Try again in a few minutes, or choose Anywhere."); });
    return all.filter(v => tags.has(v.kind))
      .map(v => ({ ...v, open: isOpen(v.hours, now) }))
      .filter(v => !(state.openNow && v.open === false));
  };
  const { results, checked } = await farSearch(
    friends.map(f => { const p = posOf(f); return { lat: p.lat, lon: p.lng, mode: f.mode }; }),
    { obj: state.obj, k: TOP_K, venues, onStatus: t => { if (seq === findSeq) status(t); } },
  );
  if (seq !== findSeq) return;
  state.run = { id: ++runSeq, far: true, friends, done: true, first: state.fitNext };
  state.fitNext = false;
  setBusy(false);
  presentResults(results.map(r => {
    const venue = r.kind != null;
    return {
      times: r.times, paths: null,
      lat: venue ? r.lat : r.snap.lat, lon: venue ? r.lon : r.snap.lon,
      name: venue ? (r.name || KIND_LABEL[r.kind] || r.kind) : r.snap.name ? `On ${r.snap.name}` : 'Meeting point',
      unnamed: !venue && !r.snap.name,
      kind: venue ? (KIND_LABEL[r.kind] || r.kind) : 'Street',
      open: venue ? r.open : null,
    };
  }), `Long-distance mode: compared ${checked} places using the OSRM routing service.`);
}

function stopRun() {
  if (state.run) worker.postMessage({ type: 'stop' });
  state.run = null;
  overlay.clearTrees();
  setBusy(false);
}

worker.onmessage = ({ data: m }) => {
  const run = state.run;
  if (!run || m.runId !== run.id) return;
  run.waiting = false;
  overlay.addFresh(m.fresh);
  if (!m.done) {
    status(`Searching… ${m.exp.toLocaleString()} street points` + (m.best != null ? `, best so far ${min(m.best)}` : ''));
    return;
  }
  run.done = true;
  setBusy(false);
  showResults(m.results, m.exp);
};
worker.onerror = e => { console.error(e); status('The search stopped unexpectedly. Reload the page and try again.'); setBusy(false); };

function tick() {
  const run = state.run;
  if (run && !run.done && !run.waiting) {
    run.waiting = true;
    worker.postMessage({ type: 'advance', runId: run.id, steps: SPEEDS[+$('speed').value] });
  }
  requestAnimationFrame(tick);
}

/* ---------- results ---------- */
function showResults(results, exp) {
  const { entry, venueByNode } = state.run;
  const { base } = entry;
  presentResults(results.map(r => {
    const venues = venueByNode?.get(r.v) || [];
    const v = venues[0];
    const street = base.streetName[r.v];
    return {
      ...r,
      lat: base.lat[r.v], lon: base.lon[r.v],
      name: v ? (v.name || KIND_LABEL[v.kind] || v.kind) : street ? `On ${street}` : 'Street corner',
      kind: v ? (KIND_LABEL[v.kind] || v.kind) + (venues.length > 1 ? ` + ${venues.length - 1} more here` : '') : 'Street',
      open: v ? v.open : null,
    };
  }), `Found the ${results.length === 1 ? 'best spot' : `${results.length} best spots`} after checking ${exp.toLocaleString()} street points.`);
}

function presentResults(items, text) {
  const { first } = state.run;
  if (!items.length) { status('These friends have no place in common they can all reach.'); return; }
  state.results = items.map(r => ({ ...r, longest: Math.max(...r.times), total: r.times.reduce((a, b) => a + b, 0) }));
  state.sel = 0;
  state.live = true;
  status(text);
  renderResults(); renderFriends(); drawSpots(); drawRoutes(); updateSummary();
  if (first) {
    const pts = [...state.run.friends.map(posOf), ...state.results.map(r => L.latLng(r.lat, r.lon))];
    fitTo(L.latLngBounds(pts));
  }
  if (isPhone()) setSheet(true);
  $('results').scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

function clearResults() {
  state.results = null;
  routeLayer.clearLayers(); spotLayer.clearLayers();
  $('results').innerHTML = '';
}

function select(i) {
  if (!state.results || i === state.sel) return;
  state.sel = i;
  renderResults(); renderFriends(); drawSpots(); drawRoutes(); updateSummary();
  const r = state.results[i];
  if (!map.getBounds().pad(-0.1).contains([r.lat, r.lon])) map.panTo([r.lat, r.lon]);
}

function renderResults() {
  const items = state.results;
  if (!items) { $('results').innerHTML = ''; return; }
  const fr = state.run.friends;
  const label = state.obj === 'max' ? 'longest' : 'total';
  $('results').innerHTML = `<h2>Best spots</h2><ol class="cards">${items.map((r, i) => {
    const sel = i === state.sel;
    const openTag = r.open === true ? ' · <span class="open">open now</span>' : r.open === false ? ' · <span class="closed">closed now</span>' : '';
    const head = `<button class="head" data-i="${i}" aria-expanded="${sel}">
        <span class="rank">${i + 1}</span>
        <span class="what"><b>${esc(r.name)}</b><small>${esc(r.kind)}${openTag}</small></span>
        <span class="mins">${min(state.obj === 'max' ? r.longest : r.total)}<small>${label}</small></span>
      </button>`;
    if (!sel) return `<li class="card">${head}</li>`;
    const bars = r.times.map((t, f) => `<div class="bar"><span class="who">${esc(nameOf(fr[f]))}</span>
        <span class="track"><span style="width:${Math.max(4, 100 * t / r.longest)}%;background:${fr[f].color}"></span></span>
        <span class="t">${min(t)}</span></div>`).join('');
    const dest = `${r.lat.toFixed(6)},${r.lon.toFixed(6)}`;
    const links = fr.map(f => {
      const p = posOf(f);
      const url = `https://www.google.com/maps/dir/?api=1&origin=${p.lat.toFixed(6)},${p.lng.toFixed(6)}&destination=${dest}&travelmode=${MODES[f.mode].gmaps}`;
      return `<a href="${url}" target="_blank" rel="noopener"><span class="dot" style="background:${f.color}"></span>${esc(nameOf(f))}'s directions</a>`;
    }).join('');
    const osm = `<a href="https://www.openstreetmap.org/?mlat=${r.lat.toFixed(5)}&mlon=${r.lon.toFixed(5)}#map=18/${r.lat.toFixed(5)}/${r.lon.toFixed(5)}" target="_blank" rel="noopener">OpenStreetMap</a>`;
    return `<li class="card sel">${head}<div class="detail">${bars}<div class="links">${links}${osm}</div></div></li>`;
  }).join('')}</ol>`;
}
$('results').addEventListener('click', e => {
  const b = e.target.closest('.head');
  if (b) select(+b.dataset.i);
});

function drawSpots() {
  spotLayer.clearLayers();
  state.results?.forEach((r, i) => {
    const sel = i === state.sel, s = sel ? 38 : 24;
    L.marker([r.lat, r.lon], {
      keyboard: false, zIndexOffset: sel ? 1000 : 0, title: r.name,
      icon: L.divIcon({ className: '', html: `<div class="spot${sel ? ' sel' : ''}">${i + 1}</div>`, iconSize: [s, s], iconAnchor: [s / 2, s / 2] }),
    }).on('click', () => select(i)).addTo(spotLayer);
  });
}

function drawRoutes() {
  routeLayer.clearLayers();
  const r = state.results?.[state.sel], run = state.run;
  if (!r) return;
  if (run.far) {
    if (r.unnamed && !r.naming) {
      r.naming = true;
      placeName(r.lat, r.lon).then(n => {
        if (!n) return;
        r.name = `Near ${n}`; r.unnamed = false;
        if (state.run === run) { renderResults(); updateSummary(); drawSpots(); }
      }).catch(() => {});
    }
    if (r.lines) return drawLines(r.lines);
    if (r.loading) return;
    r.loading = true;
    /* one request per travel mode: the free routing service allows about one per 10 s */
    const byMode = new Map();
    run.friends.forEach((f, i) => { if (!byMode.has(f.mode)) byMode.set(f.mode, []); byMode.get(f.mode).push(i); });
    Promise.all([...byMode].map(([mode, idx]) =>
      osrmRoutes(mode, idx.map(i => { const p = posOf(run.friends[i]); return { lat: p.lat, lon: p.lng }; }), r)
        .then(ls => idx.map((fi, j) => [fi, ls[j]])).catch(() => []),
    )).then(parts => {
      const lines = run.friends.map(() => null);
      for (const part of parts) for (const [fi, l] of part) lines[fi] = l;
      r.loading = false;
      r.lines = lines;
      if (state.run === run && state.results?.[state.sel] === r) drawLines(lines);
    });
    return;
  }
  const { base } = run.entry;
  drawLines(r.paths.map(path => path.map(k => [base.lat[k], base.lon[k]])));
}

function drawLines(lines) {
  routeLayer.clearLayers();
  lines.forEach((pts, f) => {
    if (!pts) return;
    L.polyline(pts, { color: '#fff', weight: 9, opacity: .85, interactive: false }).addTo(routeLayer);
    L.polyline(pts, { color: state.run.friends[f].color, weight: 5, opacity: 1, interactive: false }).addTo(routeLayer);
  });
}

/* ---------- panel chrome ---------- */
function setBusy(on) {
  $('go').classList.toggle('busy', on);
  $('go').setAttribute('aria-busy', on);
}
$('go').onclick = () => find();

function updateSteps() {
  const n = state.friends.length;
  const cur = n === 0 ? 1 : n < 2 ? 2 : 3;
  document.querySelectorAll('.step').forEach(s => {
    const k = +s.dataset.step;
    s.classList.toggle('current', k === cur);
    s.classList.toggle('done', k < cur);
  });
}

function updateSummary() {
  const n = state.friends.length;
  const r = state.results?.[state.sel];
  $('summary').textContent = r ? `${r.name} · ${state.obj === 'max' ? min(r.longest) + ' longest trip' : min(r.total) + ' in total'}`
    : n === 0 ? 'Find a fair place to meet.'
      : `${n} friend${n > 1 ? 's' : ''}${n < 2 ? ' · add one more' : ''}`;
}

function fitTo(bounds) {
  const phone = isPhone();
  map.fitBounds(bounds, {
    paddingTopLeft: phone ? [30, 30] : [400, 40],
    paddingBottomRight: phone ? [30, ($('panel').classList.contains('collapsed') ? 90 : $('panel').offsetHeight) + 20] : [50, 40],
    maxZoom: 16,
  });
}

/* phone bottom sheet */
const isPhone = () => matchMedia('(max-width: 640px)').matches;
function setSheet(open) {
  $('panel').classList.toggle('collapsed', !open);
  $('handle').setAttribute('aria-expanded', open);
}
$('handle').onclick = () => setSheet($('panel').classList.contains('collapsed'));
$('panel').querySelector('.top').addEventListener('click', e => {
  if (isPhone() && !e.target.closest('button')) setSheet($('panel').classList.contains('collapsed'));
});

function toast(text) {
  const t = $('toast');
  t.textContent = text; t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, 2200);
}

/* ---------- map clicks ---------- */
map.on('click', e => {
  if (addFriend(e.latlng)) {
    changed();
    if (isPhone() && state.friends.length < 2) setSheet(false);
  }
});

/* ---------- place search ---------- */
let places = [];
$('placeForm').onsubmit = async e => {
  e.preventDefault();
  const q = $('place').value.trim();
  if (!q) return;
  const b = map.getBounds();
  $('places').innerHTML = '<li class="hint">Searching…</li>';
  try {
    places = await searchPlaces(q, { south: b.getSouth(), north: b.getNorth(), west: b.getWest(), east: b.getEast() });
  } catch {
    places = [];
    $('places').innerHTML = '<li class="hint">Place search is unavailable right now.</li>';
    return;
  }
  $('places').innerHTML = places.length ? places.map((p, i) => `<li data-i="${i}">
      <button class="go" title="Show on the map"><b>${esc(p.name)}</b><small>${esc(p.detail)}</small></button>
      <button class="add small">Add</button></li>`).join('')
    : '<li class="hint">Nothing found. Try adding the town name.</li>';
};
$('places').addEventListener('click', e => {
  const li = e.target.closest('li[data-i]');
  if (!li) return;
  const p = places[+li.dataset.i];
  if (e.target.closest('.add')) {
    if (addFriend([p.lat, p.lon], { name: p.name.slice(0, 40) })) {
      changed();
      map.panTo([p.lat, p.lon]);
      $('places').innerHTML = ''; $('place').value = '';
      toast(`Added ${p.name}`);
    }
  } else if (p.bbox) {
    const [s, n, w, ea] = p.bbox;
    fitTo(L.latLngBounds([s, w], [n, ea]));
  } else {
    map.setView([p.lat, p.lon], 16);
  }
});

/* ---------- my location ---------- */
$('me').onclick = () => {
  if (!navigator.geolocation) { toast("This browser can't share your location."); return; }
  $('me').classList.add('busy');
  navigator.geolocation.getCurrentPosition(pos => {
    $('me').classList.remove('busy');
    const ll = [pos.coords.latitude, pos.coords.longitude];
    if (addFriend(ll, { name: 'Me' })) { changed(); map.setView(ll, Math.max(map.getZoom(), 15)); }
  }, err => {
    $('me').classList.remove('busy');
    toast(err.code === 1 ? 'Location permission was denied.' : "Couldn't get your location.");
  }, { enableHighAccuracy: true, timeout: 15000 });
};

/* ---------- share link ---------- */
function saveHash() {
  const s = encodeState({
    obj: state.obj, kinds: state.kinds, anywhere: state.anywhere, openNow: state.openNow,
    friends: state.friends.map(f => { const p = posOf(f); return { lat: p.lat, lon: p.lng, mode: f.mode, name: f.name }; }),
  });
  history.replaceState(null, '', '#' + s);
}
$('share').onclick = async () => {
  saveHash();
  const url = location.href;
  if (navigator.share && isPhone()) {
    try { await navigator.share({ title: 'Meet in the middle', url }); return; } catch { /* fall back to copy */ }
  }
  try { await navigator.clipboard.writeText(url); toast('Link copied'); }
  catch { prompt('Copy this link:', url); }
};

/* ---------- start ---------- */
/* We only ever change the hash with replaceState, which doesn't fire this: so a hashchange
   means someone opened a different shared link in this tab. Start over with it. */
addEventListener('hashchange', () => location.reload());

{
  const s = decodeState(location.hash);
  Object.assign(state, { obj: s.obj, kinds: s.kinds, anywhere: s.anywhere, openNow: s.openNow });
  for (const f of s.friends) addFriend([f.lat, f.lon], { name: f.name, mode: f.mode });
  renderOptions(); renderFriends(); updateSummary(); speedOut();
  if (state.friends.length) fitTo(L.latLngBounds(state.friends.map(posOf)));
  if (state.friends.length >= 2) { state.live = true; find(); }
  else status('');
  tick();
}
