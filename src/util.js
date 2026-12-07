/** Fast flat-earth distance in metres; accurate enough at city scale. */
export function metres(la1, lo1, la2, lo2) {
  const dx = (lo2 - lo1) * Math.cos((la1 + la2) / 2 * Math.PI / 180) * 111320;
  const dy = (la2 - la1) * 110540;
  return Math.sqrt(dx * dx + dy * dy);
}

export const esc = s => String(s).replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* Binary min-heap of arrays, ordered by element [0]. */
export function hpush(h, e) {
  h.push(e);
  let k = h.length - 1;
  while (k > 0) {
    const p = (k - 1) >> 1;
    if (h[p][0] <= h[k][0]) break;
    [h[p], h[k]] = [h[k], h[p]];
    k = p;
  }
}

export function hpop(h) {
  const top = h[0], last = h.pop();
  if (h.length) {
    h[0] = last;
    let k = 0;
    for (;;) {
      const l = 2 * k + 1, r = l + 1;
      let m = k;
      if (l < h.length && h[l][0] < h[m][0]) m = l;
      if (r < h.length && h[r][0] < h[m][0]) m = r;
      if (m === k) break;
      [h[m], h[k]] = [h[k], h[m]];
      k = m;
    }
  }
  return top;
}
