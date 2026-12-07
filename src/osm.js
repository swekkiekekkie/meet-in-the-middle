const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];

export const MAX_KM2 = 30;

export function areaKm2({ south: S, west: W, north: N, east: E }) {
  return (N - S) * 111 * (E - W) * 111 * Math.cos((N + S) / 2 * Math.PI / 180);
}

/**
 * Download all highways plus cafés/bars/pubs/restaurants in a bounding box from Overpass.
 * Tries each endpoint in turn; throws if all fail.
 * @param {{south:number,west:number,north:number,east:number}} box
 * @param {(bytes:number)=>void} [onProgress]
 */
export async function fetchStreets(box, onProgress = () => {}) {
  const bb = `${box.south},${box.west},${box.north},${box.east}`;
  const q = `[out:json][timeout:60];(way["highway"](${bb});node["amenity"~"^(cafe|bar|pub|restaurant)$"](${bb}););out body;>;out skel qt;`;
  let lastErr;
  for (const url of ENDPOINTS) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        body: 'data=' + encodeURIComponent(q),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const reader = res.body.getReader();
      const chunks = [];
      let got = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        got += value.length;
        onProgress(got);
      }
      const buf = new Uint8Array(got);
      let o = 0;
      for (const c of chunks) { buf.set(c, o); o += c.length; }
      return JSON.parse(new TextDecoder().decode(buf));
    } catch (err) {
      console.warn(url, err);
      lastErr = err;
    }
  }
  throw lastErr;
}
