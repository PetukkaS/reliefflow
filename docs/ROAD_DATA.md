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

## Regional packages (v1.0)

Three independent graphs are bundled; a scenario selects one with `roadNetwork` (default `southeast-finland`; `src/application/regions.ts`). Each loads on first use, and each worker keeps at most two in memory. `tests/unit/regions.test.ts` checks every file against the registry (extent, licence and attribution fields, size) and checks that every site and candidate hub of every bundled scenario has a road within 2 km and a route from its depot. All three graphs are Derivative Databases of OpenStreetMap under ODbL 1.0 with attribution "Map data (c) OpenStreetMap contributors". They contain **no** real incident data: the damage, demand and fleets of the case studies are fictional.

| Package id | `southeast-finland` | `central-nepal` | `beira-corridor` |
|---|---|---|---|
| File | `road-graph-southeast-finland.json` | `road-graph-central-nepal.json` | `road-graph-beira-corridor.json` |
| Area (south, west, north, east) | 60.1, 24.6, 61.8, 29.2 | 27.55, 84.75, 28.3, 86.05 | -20.6, 33.3, -18.4, 35.3 |
| Source | openstreetmap.fr Finland extract | HOT/HDX "hotosm_npl_roads" GeoPackage, https://data.humdata.org/dataset/hotosm_npl_roads | openstreetmap.fr Mozambique extract |
| Snapshot | 2026-12-11T01:43:28Z | 2026-12-03T09:31:32Z (dataset metadata) | 2026-12-05T03:08:13Z |
| MD5 of the input file | 41089ddc892352f772194572c5a2a74b | 8364332edabe9d39715e02b318794fde | 165ea1e83864dc9934fca5add32f7c53 (matched the published `.md5`) |
| Speed profile | `finland` | `mountain` | `low-infrastructure` |
| Share of road length on a default speed | 60.8 % | 100 % | 99.4 % |
| Size | 3.8 MB (1.3 MB gzipped) | 1.3 MB | 1.9 MB |
| Nodes, edges | 50,938, 63,899 | 13,824, 16,222 | 28,405, 35,211 |

**Speed defaults of the new profiles (km/h).** These are planning assumptions for exercises, not measurements or speed limits. On an unsealed surface (non-Finland profiles) a defaulted speed is multiplied by 0.75.

| highway | mountain | low-infrastructure | highway | mountain | low-infrastructure |
|---|---|---|---|---|---|
| motorway | 60 | 80 | tertiary | 25 | 30 |
| motorway_link | 35 | 40 | tertiary_link | 20 | 25 |
| trunk | 45 | 60 | secondary | 30 | 40 |
| trunk_link | 30 | 35 | secondary_link | 20 | 30 |
| primary | 40 | 50 | unclassified | 15 | 20 |
| primary_link | 25 | 30 | | | |

**Known limits of the new packages.**
- Nepal: the HOT GeoPackage has no `maxspeed`, `access` or surface columns, so every speed is a class default. Tertiary or better roads plus unclassified roads only; residential streets, trails and seasonal tracks are absent. Dhunche (Rasuwa) has no mapped road within 2 km in this graph and is left out of the case.
- Mozambique: roads mapped as tertiary or better plus unclassified roads. Flooding and seasonal closure are not in the data, and several named neighbourhoods and villages (Manga, Estaquinha, Mafarinha, Nhangau, Lamego, Inchope, Buzi, Savane) have no road within 2 km, so they cannot be served in the case study and are not included.
- Both: passenger-car profile; no truck weight, height or width limits, turn restrictions, or time-varying traffic.

**Rebuild commands** (Python 3.10+; `osmium==4.4.0` for the PBF; the GeoPackage reader uses the standard library only; build in an empty directory and run Python with `-I`):

```
python -I tools/build_road_graph.py mozambique.osm.pbf public/data/road-graph-beira-corridor.json \
  --region "Beira and the Beira corridor, Mozambique" --bbox=-20.6,33.3,-18.4,35.3 \
  --speed-profile low-infrastructure --classes unclassified \
  --source-url https://download.openstreetmap.fr/extracts/africa/mozambique.osm.pbf

python -I tools/build_road_graph.py hotosm_npl_roads_lines.gpkg public/data/road-graph-central-nepal.json \
  --format gpkg --snapshot 2026-12-03T09:31:32Z --region "Kathmandu and the northern hills, Nepal" \
  --bbox 27.55,84.75,28.30,86.05 --speed-profile mountain --classes unclassified \
  --source-url https://data.humdata.org/dataset/hotosm_npl_roads
```

Extract providers replace their files, so a rebuild gives a different graph; re-run `npm run experiment` and compare against `docs/case-studies/results/` if you rebuild. The sandbox that built these files could not reach Geofabrik or Overpass; the sources above were reachable.
