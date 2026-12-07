# Meet in the middle

Find the fairest café, bar or street corner for a group of friends to meet, routed over real
OpenStreetMap streets (walking, cycling or car).

**Live:** https://swekkiekekkie.github.io/meet-in-the-middle/

## How it works

1. Streets and venues in the current view are fetched from the Overpass API.
2. They're turned into a routable graph with per-mode speeds and one-way rules.
3. A lockstep multi-source A* search grows from every friend at once, aimed at the others,
   and stops as soon as the best meeting spot is provably optimal — either the one minimising
   the longest trip or the total travel time.

## Layout

| File | Purpose |
| --- | --- |
| `index.html` | Page shell and controls |
| `src/main.js` | UI wiring, map, friends, animation loop |
| `src/osm.js` | Overpass download |
| `src/graph.js` | Street graph, speeds, nearest-node lookup |
| `src/search.js` | The meet-in-the-middle search (no DOM, testable in Node) |
| `src/overlay.js` | Canvas drawing of the network and search trees |
| `src/util.js` | Distance, heap, escaping |

## Develop

No build step — plain ES modules.

```bash
npm start   # serves on http://localhost:8000
npm test    # checks the search against brute-force Dijkstra
```

Map data © OpenStreetMap contributors.
