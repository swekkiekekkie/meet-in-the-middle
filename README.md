# Meet in the middle

Find the fairest café, bar or street corner for a group of friends to meet, routed over real
OpenStreetMap streets (walking, cycling or car).

**Live:** https://swekkiekekkie.github.io/meet-in-the-middle/

## Features

- Search a place or address, tap the map, or use your own location to add up to six friends
- Each friend walks, cycles or drives; the routes use real one-way rules and street access
- **Fairest** (shortest longest trip) or **least total travel**
- Meet at cafés, bars, restaurants (optionally only ones open now), or anywhere on a street
- Shows the five best spots, with each friend's travel time and Google Maps directions
- The whole setup lives in the URL, so **Share** gives a link that reproduces it
- Streets download automatically around the group and are cached for the session
- Dark mode, and a bottom-sheet layout on phones

## How it works

1. Streets and venues around the friends are fetched from the Overpass API (with fallbacks).
2. They become one shared node set with a routable graph per travel mode, restricted to the
   largest strongly connected part so every friend can reach every candidate.
3. In a Web Worker, a lockstep multi-source A* grows from every friend at once, aimed at the
   others, and stops as soon as the five best spots are provably optimal.

## Layout

| File | Purpose |
| --- | --- |
| `index.html` | Page shell |
| `src/main.js` | UI, map, friends, results, share link |
| `src/osm.js` | Overpass download with mirrors and retries |
| `src/graph.js` | Shared nodes, per-mode graphs, connected parts, nearest-node lookup |
| `src/search.js` | The top-k meet-in-the-middle search (no DOM, testable in Node) |
| `src/worker.js` | Runs the search off the main thread |
| `src/overlay.js` | Canvas drawing of the network and search trees |
| `src/hours.js` | Reads common `opening_hours` values |
| `src/share.js` | URL hash encode/decode |
| `src/geocode.js` | Place search via Nominatim |

## Develop

No build step — plain ES modules.

```bash
npm start   # serves on http://localhost:8000
npm test    # checks the search against brute-force Dijkstra
```

Map data © OpenStreetMap contributors.
