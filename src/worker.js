/* Runs the meeting-spot search off the main thread so big areas don't freeze the page. */
import { Search } from './search.js';

const nets = new Map();
let run = null, runId = 0;

self.onmessage = ({ data: m }) => {
  switch (m.type) {
    case 'net':
      nets.set(m.id, { lat: m.lat, lon: m.lon, graphs: {} });
      break;
    case 'graph':
      nets.get(m.id).graphs[m.mode] = m.g;
      break;
    case 'drop':
      nets.delete(m.id);
      break;
    case 'start': {
      const net = nets.get(m.netId);
      runId = m.runId;
      run = new Search(net, m.friends.map(f => ({ node: f.node, g: net.graphs[f.mode] })), m.opts);
      break;
    }
    case 'advance': {
      if (!run || m.runId !== runId) return;
      const done = run.advance(m.steps);
      const fresh = Int32Array.from(run.fresh);
      run.fresh.length = 0;
      self.postMessage({
        type: 'progress', runId, fresh, exp: run.exp, done,
        best: run.top.length ? run.top[0].score : null,
        results: done ? run.results() : null,
      }, [fresh.buffer]);
      if (done) run = null;
      break;
    }
    case 'stop':
      run = null;
      break;
  }
};
