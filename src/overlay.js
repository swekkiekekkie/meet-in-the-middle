/**
 * Canvas layer above the map that draws the street network and the search trees.
 * Screen positions are cached per view; while panning the canvas is shifted with CSS.
 */
export class Overlay {
  /**
   * @param {L.Map} map
   * @param {HTMLCanvasElement} canvas
   * @param {() => {G:object|null, run:object|null, colors:string[]}} getState
   */
  constructor(map, canvas, getState) {
    this.map = map;
    this.cv = canvas;
    this.cx = canvas.getContext('2d');
    this.getState = getState;
    this.px = this.py = null;
    this.refLL = this.refPt = null;

    map.on('move', () => {
      if (!this.refLL) return;
      const p = map.latLngToContainerPoint(this.refLL);
      canvas.style.transform = `translate(${p.x - this.refPt.x}px,${p.y - this.refPt.y}px)`;
    });
    map.on('zoomstart', () => { canvas.style.opacity = 0; });
    map.on('moveend zoomend resize', () => this.refresh());
    this.refresh();
  }

  /** Re-fit, re-project and redraw everything (call after the graph changes). */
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
    const { G } = this.getState();
    this.cv.style.transform = '';
    this.refLL = this.map.getCenter();
    this.refPt = this.map.latLngToContainerPoint(this.refLL);
    if (!G) { this.px = this.py = null; return; }
    this.px = new Float32Array(G.n);
    this.py = new Float32Array(G.n);
    for (let i = 0; i < G.n; i++) {
      const p = this.map.latLngToContainerPoint([G.lat[i], G.lon[i]]);
      this.px[i] = p.x; this.py[i] = p.y;
    }
  }

  strokeTree(run, color, f, nodes) {
    const { cx, px, py } = this, par = run.par[f];
    cx.strokeStyle = color; cx.globalAlpha = .7; cx.lineWidth = 2.2; cx.lineCap = 'round';
    cx.beginPath();
    for (const v of nodes) {
      const u = par[v];
      if (u < 0) continue;
      cx.moveTo(px[u], py[u]); cx.lineTo(px[v], py[v]);
    }
    cx.stroke();
    cx.globalAlpha = 1;
  }

  redraw() {
    const { cx, cv, px, py } = this;
    const { G, run, colors } = this.getState();
    cx.clearRect(0, 0, cv.width, cv.height);
    if (!G || !px) return;
    cx.strokeStyle = '#374151'; cx.globalAlpha = .45; cx.lineWidth = 1.2;
    cx.beginPath();
    for (let a = 0; a < G.n; a++) {
      const e = G.adj[a];
      for (let j = 0; j < e.length; j += 2) {
        const b = e[j];
        if (b < a && G.adj[b].includes(a)) continue;
        cx.moveTo(px[a], py[a]); cx.lineTo(px[b], py[b]);
      }
    }
    cx.stroke();
    cx.globalAlpha = 1;
    if (run) for (let f = 0; f < run.n; f++) this.strokeTree(run, colors[f], f, run.settled[f]);
  }

  /** Draw only nodes settled since the last call. */
  drawFresh() {
    const { run, colors } = this.getState();
    if (!this.px || !run || !run.fresh.length) return;
    const by = Array.from({ length: run.n }, () => []);
    for (let i = 0; i < run.fresh.length; i += 2) by[run.fresh[i]].push(run.fresh[i + 1]);
    run.fresh.length = 0;
    by.forEach((nodes, f) => { if (nodes.length) this.strokeTree(run, colors[f], f, nodes); });
  }
}
