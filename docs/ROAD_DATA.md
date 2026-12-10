# Road data

The built-in road network is [public/data/road-graph-southeast-finland.json](../public/data/road-graph-southeast-finland.json), a Derivative Database of OpenStreetMap under [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) (see [the notice beside it](../public/data/README.txt)).

## Provenance

| Item | Value |
|---|---|
| Source | https://download.geofabrik.de/europe/finland/finland-261209.osm.pbf |
| Source MD5 (matched Geofabrik's published value) | 497c3cc2816733b3329cb9896d431806 |
| Snapshot | 2026-12-09T21:20:55Z |
| Downloaded | 2026-12-10 |
| Area (south, west, north, east) | 60.1, 24.6, 61.8, 29.2 |
| Profile | passenger car; motorway to unclassified roads and their links |
| Output | 47,148 nodes, 60,105 edges; 3.4 MB, 1.2 MB gzipped |

## Rebuild

```
python -m pip install osmium==4.4.0
python tools/build_road_graph.py finland-261209.osm.pbf public/data/road-graph-southeast-finland.json --source-url https://download.geofabrik.de/europe/finland/finland-261209.osm.pbf
```

Two builds from the same extract on one machine were byte-identical. Geofabrik removes old dated extracts after a while; rebuilding from a newer one gives a different graph, so re-record `tests/fixtures/southeast-road-routes.json` and recheck the case-study closures (the tests fail if a closure no longer lies on its bridge).

The example's route distances and geometry sizes for this snapshot are recorded in [tests/fixtures/southeast-road-routes.json](../tests/fixtures/southeast-road-routes.json).

## What is in and out

- Included: public car access, one-way rules, bridge flag, road name and number. Shapes simplified to about 15 m; edge lengths are measured before simplification.
- Excluded: residential and service roads, tracks, paths, ferries, roads tagged closed to cars. Only the largest strongly connected part is kept.
- Not modelled: gates and bollards (barrier nodes are ignored), turn restrictions, weight, height and width limits, conditional or seasonal access, traffic, road condition.
- Routes are the **shortest by distance**, because the planner times trips as distance ÷ entered speed. A driver or a truck might prefer a longer main road.
- The gap between a place and the nearest road (up to 2 km, otherwise unreachable) is reported on the route but not added to distance or time.

## Why a graph in a worker

The alternative considered was precomputed route geometry from a self-hosted engine. It cannot answer closures that were not prepared in advance, so manual closures would not recalculate. Self-hosting an engine was not benchmarked.

Measured on 2026-12-10 in Node 26 on one workstation, shortest-time prototypes of three road class sets:

| Classes | Gzipped | Parse | One route | Largest site-to-road gap |
|---|---|---|---|---|
| to tertiary | 0.6 MB | 32 ms | 8 ms | 1.4 km |
| **to unclassified (chosen)** | 1.4 MB | 57 ms | 21 ms | 0.7 km |
| with residential | 2.8 MB | 150 ms | 58 ms | 0.5 km |

The shipped file (shortest distance, no speeds) parses in about 70 ms and routes in about 19 ms per leg. Browser and mobile timings were not measured.
