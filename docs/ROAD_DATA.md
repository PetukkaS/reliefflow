# Road data

The built-in road network is [public/data/road-graph-southeast-finland.json](../public/data/road-graph-southeast-finland.json), a Derivative Database of OpenStreetMap under [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) (see [the notice beside it](../public/data/README.txt)).

## Provenance

| Item | Value |
|---|---|
| Format | 2 (a speed in km/h on every edge) |
| Source | https://download.openstreetmap.fr/extracts/europe/finland.osm.pbf (OpenStreetMap France country extract) |
| Source MD5 (matched the published `finland.osm.pbf.md5`) | 41089ddc892352f772194572c5a2a74b |
| Snapshot | 2026-12-11T01:43:28Z |
| Downloaded | 2026-12-11 |
| Area (south, west, north, east) | 60.1, 24.6, 61.8, 29.2 |
| Profile | passenger car; motorway to unclassified roads and their links |
| Output | 50,938 nodes, 63,899 edges; 3.8 MB, 1.3 MB gzipped |

The 0.3 graph (format 1) came from Geofabrik's `finland-261209` extract. Geofabrik was not reachable from the build environment on 2026-12-11 (the connection was reset by the network proxy), so the v0.4 graph was built from the OpenStreetMap France extract of the same country, which carries the same OpenStreetMap data under the same ODbL licence. The graph differs from 0.3 for three reasons: a newer snapshot, speeds (segments with different speeds are no longer merged) and a different extract provider. The figures of the example therefore changed (see CHANGELOG).

## Rebuild

```
python -m pip install osmium==4.4.0
python tools/build_road_graph.py finland.osm.pbf public/data/road-graph-southeast-finland.json --source-url https://download.openstreetmap.fr/extracts/europe/finland.osm.pbf
python tools/test_build_road_graph.py
```

Two builds from the same extract on one machine were byte-identical (checked 2026-12-11). Extract providers replace their files daily, so a rebuild gives a different graph: re-record `tests/fixtures/southeast-road-routes.json` and recheck the case-study closures (the tests fail if a closure no longer lies on its bridge or if more than the two Kotka sites become unreachable).

The example's route distances, drive times and geometry sizes for this snapshot are recorded in [tests/fixtures/southeast-road-routes.json](../tests/fixtures/southeast-road-routes.json).

## Speeds

Each edge has a speed in km/h (integer, 5 to 140). It is the OpenStreetMap `maxspeed` tag where that is a plain number, a number with `km/h` or `mph`, or one of `FI:urban`, `FI:rural`, `FI:motorway`. Otherwise the default for the road's `highway` class is used. The table lives only in `tools/build_road_graph.py` (`HIGHWAY_SPEEDS`) and is copied into the file's `meta.speedDefaults`:

| highway | km/h | highway | km/h |
|---|---|---|---|
| motorway | 100 | tertiary | 60 |
| motorway_link | 60 | tertiary_link | 40 |
| trunk | 80 | unclassified | 50 |
| trunk_link | 50 | secondary | 70 |
| primary | 80 | secondary_link | 50 |
| primary_link | 50 | | |

**60.8 % of the road length in this graph used a default speed** (31,534 km of road; `meta.defaultSpeedShare` 0.6081). The defaults are assumptions, not measured speeds, and stated speed limits are not travel speeds. Segments with different speeds, or one with a tagged and one with a defaulted speed, are never merged.

## What is in and out

- Included: public car access, one-way rules, bridge flag, road name and number. Shapes simplified to about 15 m; edge lengths are measured before simplification.
- Excluded: residential and service roads, tracks, paths, ferries, roads tagged closed to cars. Only the largest strongly connected part is kept.
- Not modelled: gates and bollards (barrier nodes are ignored), turn restrictions, weight, height and width limits, conditional or seasonal access, time-varying traffic. Road condition is modelled only as the manual damaged and congested factors of the scenario.
- Routes are the **fastest by time**: edge time is length ÷ (min(road speed, vehicle maximum speed) × condition factor). A longer main road can beat a shorter slow one, and a slower vehicle can take a different route. Legs are computed once per distinct vehicle maximum speed.
- The gap between a place and the nearest road (up to 2 km, otherwise unreachable) is reported on the route but not added to distance or time.

## Why a graph in a worker

The alternative considered was precomputed route geometry from a self-hosted engine. It cannot answer closures that were not prepared in advance, so manual closures would not recalculate. Self-hosting an engine was not benchmarked.

Measured on 2026-12-10 in Node 26 on one workstation, shortest-time prototypes of three road class sets:

| Classes | Gzipped | Parse | One route | Largest site-to-road gap |
|---|---|---|---|---|
| to tertiary | 0.6 MB | 32 ms | 8 ms | 1.4 km |
| **to unclassified (chosen)** | 1.4 MB | 57 ms | 21 ms | 0.7 km |
| with residential | 2.8 MB | 150 ms | 58 ms | 0.5 km |

## Measured planning time (v0.4)

Measured on 2026-12-11 with Chrome for Testing 158 (headless) on a 4-core cloud container, no throttling. The Southeast Finland example (20 sites, one distinct vehicle speed, 40 legs, no closures) was loaded and **Plan** pressed after a fresh page load, so each run includes the worker starting and parsing the 3.8 MB graph. Time from the click to the results being shown, five runs: 1212, 1272, 1216, 1187 and 913 ms. In Node the 40 legs alone took about 1.1 s (with or without a condition). Mobile devices and slower machines were not measured. Each additional distinct vehicle maximum speed adds one more set of legs.
