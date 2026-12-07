/* The whole setup lives in the URL hash, so a link reproduces it. */

const MODES = new Set(['walk', 'bike', 'car']);
const KINDS = ['cafe', 'bar', 'restaurant'];
export const MAX_FRIENDS = 6;

export function encodeState({ obj, kinds, anywhere, openNow, friends }) {
  const p = new URLSearchParams();
  p.set('o', obj);
  p.set('m', anywhere ? 'any' : KINDS.filter(k => kinds.has(k)).join('.'));
  if (openNow) p.set('open', '1');
  for (const f of friends) p.append('f', `${f.lat.toFixed(5)},${f.lon.toFixed(5)},${f.mode},${f.name}`);
  return p.toString();
}

export function decodeState(hash) {
  const p = new URLSearchParams(String(hash).replace(/^#/, ''));
  const m = p.get('m');
  const kinds = new Set(m && m !== 'any' ? m.split('.').filter(k => KINDS.includes(k)) : KINDS);
  const friends = [];
  for (const raw of p.getAll('f')) {
    const [la, lo, mode, ...rest] = raw.split(',');
    const lat = parseFloat(la), lon = parseFloat(lo);
    if (!isFinite(lat) || !isFinite(lon) || Math.abs(lat) > 85 || Math.abs(lon) > 180) continue;
    friends.push({ lat, lon, mode: MODES.has(mode) ? mode : 'bike', name: rest.join(',').slice(0, 40) });
    if (friends.length === MAX_FRIENDS) break;
  }
  return {
    obj: p.get('o') === 'sum' ? 'sum' : 'max',
    kinds: kinds.size ? kinds : new Set(KINDS),
    anywhere: m === 'any',
    openNow: p.get('open') === '1',
    friends,
  };
}
