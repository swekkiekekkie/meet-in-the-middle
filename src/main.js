import { metres, esc } from './util.js';
import { fetchStreets, areaKm2, MAX_KM2 } from './osm.js';
import { buildGraph, nearest } from './graph.js';
import { Search } from './search.js';
import { Overlay } from './overlay.js';

const $ = id => document.getElementById(id);
const status = t => { $('status').textContent = t; };

if (typeof L === 'undefined') {
  status("The map library couldn't load. Check your internet connection and reload.");
  throw new Error('Leaflet not loaded');
}

const COLORS = ['#7F77DD', '#1D9E75', '#D85A30', '#D4537E', '#378ADD', '#BA7517'];
const NAMES = 'ABCDEF';
const FAR_M = 250;

const state = { raw: null, G: null, run: null, friends: [] };

/* ---------- map ---------- */
const map = L.map('map').setView([51.8426, 5.8546], 15);
const OSM_ATTR = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';
const TILES = [
  ['https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png',
    { subdomains: 'abcd', maxZoom: 20, attribution: OSM_ATTR + ' &copy; <a href="https://carto.com/attributions">CARTO</a>' }],
  ['https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: OSM_ATTR }],
];
let tiles = null;
function useTiles(i) {
  if (tiles) tiles.remove();
  let errs = 0, ok = 0;
  tiles = L.tileLayer(TILES[i][0], TILES[i][1]).addTo(map);
  tiles.on('tileload', () => { ok++; });
  tiles.on('tileerror', () => {
    if (ok > 0 || ++errs < 4) return;
    if (i + 1 < TILES.length) useTiles(i + 1);
    else status("The map background won't load (no connection, or the tile servers blocked it). Loading streets still works.");
  });
}
useTiles(0);
const routeLayer = L.layerGroup().addTo(map);
const overlay = new Overlay(map, $('cv'), () => ({
  G: state.G, run: state.run, colors: state.friends.map(f => f.color),
}));

/* ---------- streets ---------- */
async function loadStreets() {
  const b = map.getBounds();
  const box = { south: b.getSouth(), west: b.getWest(), north: b.getNorth(), east: b.getEast() };
  const km2 = areaKm2(box);
  if (km2 > MAX_KM2) {
    status(`That view is about ${Math.round(km2)} km². Zoom in to ${MAX_KM2} km² or less and try again.`);
    return;
  }
  $('load').disabled = true;
  status('Asking OpenStreetMap for streets…');
  try {
    state.raw = await fetchStreets(box, got => status(`Downloading streets… ${(got / 1e6).toFixed(1)} MB`));
    rebuild();
  } catch {
    status("Couldn't reach the Overpass servers. Wait a minute and try again, or zoom in.");
  } finally {
    $('load').disabled = false;
  }
}

function rebuild() {
  if (!state.raw) return;
  const G = state.G = buildGraph(state.raw, $('mode').value);
  state.friends.forEach(snap);
  resetRun();
  overlay.refresh();
  status(`Loaded ${G.n.toLocaleString()} street points, ${G.edges.toLocaleString()} links and ${G.venues.length} places to meet.`);
}

/* ---------- friends ---------- */
function snap(f) {
  const { G } = state;
  if (!G) return;
  const ll = f.marker.getLatLng();
  f.node = nearest(G, ll.lat, ll.lng);
  f.off = f.node >= 0 ? metres(ll.lat, ll.lng, G.lat[f.node], G.lon[f.node]) : Infinity;
}

function addFriend(latlng) {
  const { friends } = state;
  if (friends.length >= COLORS.length) { status(`Up to ${COLORS.length} friends for now.`); return; }
  const i = friends.length, color = COLORS[i];
  const marker = L.marker(latlng, {
    draggable: true, keyboard: false,
    icon: L.divIcon({ className: '', html: `<div class="pin" style="background:${color}">${NAMES[i]}</div>`, iconSize: [28, 28], iconAnchor: [14, 14] }),
  }).addTo(map);
  const f = { marker, color, name: 'Friend ' + NAMES[i], node: -1, off: Infinity };
  marker.on('dragend', () => { snap(f); resetRun(); });
  friends.push(f);
  snap(f);
  resetRun();
}

function clearFriends() {
  state.friends.forEach(f => f.marker.remove());
  state.friends.length = 0;
  resetRun();
}

function renderFriends(times) {
  $('friends').innerHTML = state.friends.map((f, i) => {
    const t = times
      ? (isFinite(times[i]) ? Math.round(times[i] / 60) + ' min' : 'no route')
      : (state.G && f.off > FAR_M ? 'far from loaded streets' : '');
    return `<li><span class="dot" style="background:${f.color}"></span>${esc(f.name)}<span class="t">${esc(t)}</span></li>`;
  }).join('');
}

/* ---------- search ---------- */
function start() {
  const { G, friends } = state;
  if (!G) { status('Load the streets first.'); return; }
  if (friends.length < 2) { status('Tap the map to add at least two friends.'); return; }
  const far = friends.find(f => f.node < 0 || f.off > FAR_M);
  if (far) { status(`${far.name} is outside the loaded streets. Move them, or load streets for a view that includes them.`); return; }
  resetRun();
  const venuesOnly = $('meet').value === 'venue';
  state.run = new Search(G, friends.map(f => f.node), {
    obj: $('obj').value, goal: $('goal').value === '1', venuesOnly,
  });
  if (venuesOnly && !state.run.useVenues) status('No cafés or bars found here, so meeting anywhere instead.');
}

function finish() {
  const { G, run, friends } = state;
  const v = run.best;
  if (v < 0) { status('These friends have no reachable place in common on the loaded streets.'); renderFriends(); return; }
  const times = friends.map((_, f) => run.dist[f][v]);
  friends.forEach((fr, f) => {
    const pts = run.pathTo(f).map(k => [G.lat[k], G.lon[k]]);
    L.polyline(pts, { color: fr.color, weight: 6, opacity: .95 }).addTo(routeLayer);
  });
  L.circleMarker([G.lat[v], G.lon[v]], { radius: 11, color: '#111', weight: 3, fillColor: '#fff', fillOpacity: 1 }).addTo(routeLayer);
  renderFriends(times);
  const venue = run.useVenues ? G.venues[G.venueAt.get(v)] : null;
  const longest = Math.max(...times), total = times.reduce((a, b) => a + b, 0);
  const where = venue ? `<b>${esc(venue.name)}</b> (${esc(venue.kind)})` : '<b>This street corner</b>';
  const la = G.lat[v].toFixed(5), lo = G.lon[v].toFixed(5);
  $('result').innerHTML = `${where}<br>Longest trip ${Math.round(longest / 60)} min, total ${Math.round(total / 60)} min. Searched ${run.exp.toLocaleString()} street points.<br><a href="https://www.openstreetmap.org/?mlat=${la}&mlon=${lo}#map=18/${la}/${lo}" target="_blank" rel="noopener">Open on OpenStreetMap</a>`;
  status('Found it.');
}

function resetRun() {
  state.run = null;
  routeLayer.clearLayers();
  $('result').innerHTML = '';
  renderFriends();
  overlay.redraw();
}

function tick() {
  const { run } = state;
  if (run && !run.done) {
    run.advance(+$('speed').value);
    overlay.drawFresh();
    if (run.done) finish();
    else status(`Searching… ${run.exp.toLocaleString()} street points visited` +
      (run.best >= 0 ? `, best so far ${Math.round(run.bestScore / 60)} min.` : '.'));
  }
  requestAnimationFrame(tick);
}

/* ---------- wiring ---------- */
map.on('click', e => addFriend(e.latlng));
$('load').onclick = loadStreets;
$('go').onclick = start;
$('clear').onclick = clearFriends;
$('mode').onchange = () => { if (state.raw) { status('Rebuilding the street network…'); setTimeout(rebuild, 20); } };
$('obj').onchange = resetRun;
$('meet').onchange = resetRun;
$('goal').onchange = resetRun;
renderFriends();
tick();
