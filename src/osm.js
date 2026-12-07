/* Public Overpass instances. They are often busy or briefly broken, so we try them all
   and retry a few rounds with a growing pause. */
const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];
const ROUNDS = 3;
const PAUSE_S = [0, 5, 15];
const FIRST_BYTE_MS = 35_000;
const DOWNLOAD_MS = 90_000;

export const MAX_KM2 = 50;

export function areaKm2({ south: S, west: W, north: N, east: E }) {
  return (N - S) * 111 * (E - W) * 111 * Math.cos((N + S) / 2 * Math.PI / 180);
}

const host = url => new URL(url).hostname;
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function fetchOne(url, q, onProgress) {
  /* A busy server can hold the request in its queue; give up quickly unless it answers. */
  const ctl = new AbortController();
  let timer = setTimeout(() => ctl.abort(), FIRST_BYTE_MS);
  try {
    const res = await fetch(url, {
      method: 'POST',
      body: 'data=' + encodeURIComponent(q),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      signal: ctl.signal,
    });
    if (!res.ok) throw new Error(res.status === 429 || res.status >= 502 ? 'busy' : 'HTTP ' + res.status);
    clearTimeout(timer);
    timer = setTimeout(() => ctl.abort(), DOWNLOAD_MS);
    const reader = res.body.getReader();
    const chunks = [];
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      got += value.length;
      onProgress({ phase: 'download', bytes: got, host: host(url) });
    }
    const buf = new Uint8Array(got);
    let o = 0;
    for (const c of chunks) { buf.set(c, o); o += c.length; }
    const text = new TextDecoder().decode(buf);
    /* Overpass reports errors as an HTML page with status 200. */
    if (!text.trimStart().startsWith('{')) throw new Error('server error');
    const data = JSON.parse(text);
    if (data.remark && /error|timed out|out of memory/i.test(data.remark)) throw new Error(data.remark);
    return data;
  } catch (err) {
    throw err.name === 'AbortError' ? new Error('timed out') : err;
  } finally {
    clearTimeout(timer);
  }
}

/* Remember the mirror that answered last and try it first next time. */
const PREF_KEY = 'mitm.overpass';
function ordered() {
  let pref = null;
  try { pref = localStorage.getItem(PREF_KEY); } catch { /* private mode */ }
  return ENDPOINTS.includes(pref) ? [pref, ...ENDPOINTS.filter(u => u !== pref)] : ENDPOINTS;
}

/** Run an Overpass query, trying every mirror over a few rounds. */
async function overpass(q, onProgress = () => {}) {
  const why = {};
  for (let round = 0; round < ROUNDS; round++) {
    for (let s = PAUSE_S[round]; s > 0; s--) {
      onProgress({ phase: 'wait', wait: s });
      await sleep(1000);
    }
    for (const url of ordered()) {
      onProgress({ phase: 'ask', host: host(url) });
      try {
        const data = await fetchOne(url, q, onProgress);
        try { localStorage.setItem(PREF_KEY, url); } catch { /* private mode */ }
        return data;
      } catch (err) {
        console.warn(url, err);
        why[host(url)] = err.message;
      }
    }
  }
  throw new Error(Object.entries(why).map(([h, m]) => `${h}: ${m}`).join('; '));
}

const bbox = b => `${b.south},${b.west},${b.north},${b.east}`;
const VENUES = 'node["amenity"~"^(cafe|bar|pub|restaurant)$"]';

/**
 * Download all highways plus cafés/bars/pubs/restaurants in a bounding box.
 * @param {{south:number,west:number,north:number,east:number}} box
 * @param {(p:{phase:string,host?:string,bytes?:number,wait?:number})=>void} [onProgress]
 */
export function fetchStreets(box, onProgress) {
  const bb = bbox(box);
  return overpass(`[out:json][timeout:60];(way["highway"](${bb});${VENUES}(${bb}););out body;>;out skel qt;`, onProgress);
}

/** Only the venues in a box, as [{name, kind, lat, lon, hours}] (small and quick, even for big areas). */
export async function fetchVenues(box, onProgress) {
  const raw = await overpass(`[out:json][timeout:40];${VENUES}(${bbox(box)});out body 3000;`, onProgress);
  return raw.elements.filter(e => e.type === 'node' && e.tags).map(e => ({
    name: e.tags.name || '', kind: e.tags.amenity, lat: e.lat, lon: e.lon, hours: e.tags.opening_hours || null,
  }));
}
