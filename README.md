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
- **Long-distance mode** for groups spread over more than ~50 km² (up to 300 km apart): travel times
  come from the public OSRM routing service instead of a street download
- Dark mode, and a bottom-sheet layout on phones

## How it works

1. Streets and venues around the friends are fetched from the Overpass API (with fallbacks).
2. They become one shared node set with a routable graph per travel mode, restricted to the
   largest strongly connected part so every friend can reach every candidate.
3. In a Web Worker, a lockstep multi-source A* grows from every friend at once, aimed at the
   others, and stops as soon as the five best spots are provably optimal.

For spread-out groups, step 1 would be too big a download. Then a straight-line estimate picks
the promising area, and the real travel times to up to 250 venues there (or a grid of points)
come from the [FOSSGIS OSRM service](https://routing.openstreetmap.de/about.html) in one request
per travel mode. That service answers about one request per 10 seconds per user, so the app keeps
requests few and large.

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
| `src/geocode.js` | Place search and place names via Nominatim |
| `src/far.js` | Long-distance mode: estimate the area, then one OSRM table request per mode |

## Develop

No build step — plain ES modules.

```bash
npm start   # serves on http://localhost:8000
npm test    # checks the search against brute-force Dijkstra
```

Map data © OpenStreetMap contributors.
