/* Place search through Nominatim (OpenStreetMap). Called only on submit, never per keystroke,
   to stay within its usage policy. */

export async function searchPlaces(q, view) {
  const p = new URLSearchParams({ format: 'jsonv2', limit: '5', q });
  if (view) p.set('viewbox', `${view.west},${view.north},${view.east},${view.south}`);
  const res = await fetch('https://nominatim.openstreetmap.org/search?' + p);
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const data = await res.json();
  return data.map(r => {
    const parts = r.display_name.split(', ');
    return {
      name: r.name || parts[0],
      detail: parts.slice(1, 4).join(', '),
      lat: +r.lat, lon: +r.lon,
      bbox: r.boundingbox ? r.boundingbox.map(Number) : null, // [south, north, west, east]
    };
  });
}

/** Name of the village, suburb or town at a point, e.g. "Driebergen-Rijsenburg", or null. */
export async function placeName(lat, lon) {
  const p = new URLSearchParams({ format: 'jsonv2', lat: lat.toFixed(5), lon: lon.toFixed(5), zoom: '14' });
  const res = await fetch('https://nominatim.openstreetmap.org/reverse?' + p);
  if (!res.ok) return null;
  const a = (await res.json()).address || {};
  return a.village || a.suburb || a.town || a.hamlet || a.city || a.municipality || null;
}
