/**
 * Canvas layer above the map that draws the street network and each friend's search tree.
 * Screen positions are cached per view; while panning the canvas is shifted with CSS.
 */
const DARK = matchMedia('(prefers-color-scheme: dark)');

export class Overlay {
  constructor(map, canvas) {
    this.map = map;
    this.cv = canvas;
    this.cx = canvas.getContext('2d');
    this.lat = this.lon = null;
    this.segs = [];
    this.trees = [];
    this.colors = [];
    this.px = this.py = null;
    this.refLL = this.refPt = null;

    map.on('move', () => {
      if (!this.refLL) return;
      const p = map.latLngToContainerPoint(this.refLL);
      canvas.style.transform = `translate(${p.x - this.refPt.x}px,${p.y - this.refPt.y}px)`;
    });
    map.on('zoomstart', () => { canvas.style.opacity = 0; });
    map.on('moveend zoomend resize', () => this.refresh());
    DARK.addEventListener('change', () => this.redraw());
    this.refresh();
  }

  /** Show a street network: node coordinates plus a list of [a,b,a,b…] segment arrays. */
  setNet(lat, lon, segsList) {
    this.lat = lat; this.lon = lon; this.segs = segsList;
    this.refresh();
  }

  startTrees(colors) {
    this.colors = colors;
    this.trees = colors.map(() => []);
    this.redraw();
  }

  clearTrees() {
    this.trees = [];
    this.redraw();
  }

  /** Add [friend, node, parent] triples and draw just those. */
  addFresh(fresh) {
    if (!this.trees.length) return;
    const by = this.trees.map(() => []);
    for (let i = 0; i < fresh.length; i += 3) {
      const u = fresh[i + 2];
      if (u < 0) continue;
      by[fresh[i]].push(u, fresh[i + 1]);
    }
    by.forEach((pairs, f) => {
      if (!pairs.length) return;
      for (const x of pairs) this.trees[f].push(x);
      if (this.px) this.strokePairs(pairs, this.colors[f], 2.2, .75);
    });
  }

  refresh() {
    this.fit();
    this.cachePoints();
    this.redraw();
    this.cv.style.opacity = 1;
  }

  fit() {
    const r = this.map.getContainer().getBoundingClientRect(), d = devicePixelRatio || 1;
    this.cv.width = Math.round(r.width * d);
    this.cv.height = Math.round(r.height * d);
    this.cv.style.width = r.width + 'px';
    this.cv.style.height = r.height + 'px';
    this.cx.setTransform(d, 0, 0, d, 0, 0);
  }

  cachePoints() {
    this.cv.style.transform = '';
    this.refLL = this.map.getCenter();
    this.refPt = this.map.latLngToContainerPoint(this.refLL);
    if (!this.lat) { this.px = this.py = null; return; }
    const n = this.lat.length;
    this.px = new Float32Array(n);
    this.py = new Float32Array(n);
    /* project once via Leaflet's own math, then offset: much faster than per-point calls */
    const zoom = this.map.getZoom(), origin = this.map.getPixelOrigin(), pane = this.map.containerPointToLayerPoint([0, 0]);
    for (let i = 0; i < n; i++) {
      const p = this.map.project([this.lat[i], this.lon[i]], zoom);
      this.px[i] = p.x - origin.x - pane.x;
      this.py[i] = p.y - origin.y - pane.y;
    }
  }

  strokePairs(pairs, color, width, alpha) {
    const { cx, px, py } = this;
    cx.strokeStyle = color; cx.globalAlpha = alpha; cx.lineWidth = width; cx.lineCap = 'round';
    cx.beginPath();
    for (let i = 0; i < pairs.length; i += 2) {
      const u = pairs[i], v = pairs[i + 1];
      cx.moveTo(px[u], py[u]); cx.lineTo(px[v], py[v]);
    }
    cx.stroke();
    cx.globalAlpha = 1;
  }

  redraw() {
    const { cx, cv } = this;
    cx.clearRect(0, 0, cv.width, cv.height);
    if (!this.px) return;
    const net = DARK.matches ? '#c9ced8' : '#374151';
    for (const segs of this.segs) this.strokePairs(segs, net, 1.1, .4);
    this.trees.forEach((pairs, f) => this.strokePairs(pairs, this.colors[f], 2.2, .75));
  }
}
