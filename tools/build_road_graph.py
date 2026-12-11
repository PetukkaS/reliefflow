"""Builds the compact passenger-car road graph in public/data/ from an OpenStreetMap extract.

Reproduce (needs Python 3.10+ and pyosmium 4.4.0; not an application dependency):
  python -m pip install osmium==4.4.0
  python tools/build_road_graph.py finland-YYMMDD.osm.pbf public/data/road-graph-southeast-finland.json

The output is a Derivative Database of OpenStreetMap data, offered under ODbL 1.0.
Format 2 (validated by src/domain/road-graph.ts):
  nodes: [lat, lon, ...] as integers of 1e-5 degrees
  edges: [from, to, metres, flags, name index, [dlat, dlon, ...] intermediate points, speed km/h]
  flags: 1 = one-way (from -> to only), 2 = bridge
Speed is OSM maxspeed where usable, otherwise the default for the highway class (HIGHWAY_SPEEDS below).
Segments with different speeds are never merged into one edge.
"""

import argparse
import hashlib
import json
import math
from collections import defaultdict

import osmium

BBOX = (60.10, 24.60, 61.80, 29.20)  # south, west, north, east
CLASS_SETS = {
    'tertiary': ['motorway', 'trunk', 'primary', 'secondary', 'tertiary'],
    'unclassified': ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified'],
    'residential': ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street'],
}
SIMPLIFY_M = 15.0
CLOSED = {'no', 'private', 'agricultural', 'forestry', 'military'}

# The one table of default speeds (km/h) for roads without a usable maxspeed tag. These are planning assumptions,
# not Finnish speed limits: the same table is documented in docs/ROAD_DATA.md and recorded in the graph's meta.
HIGHWAY_SPEEDS = {
    'motorway': 100, 'motorway_link': 60,
    'trunk': 80, 'trunk_link': 50,
    'primary': 80, 'primary_link': 50,
    'secondary': 70, 'secondary_link': 50,
    'tertiary': 60, 'tertiary_link': 40,
    'unclassified': 50,
}
SPEED_MIN, SPEED_MAX = 5, 140  # accepted range; the application validates the same
# symbolic maxspeed values used in Finland
SYMBOLIC_SPEEDS = {'FI:urban': 50, 'FI:rural': 80, 'FI:motorway': 120}


def usable_speed(value):
    """km/h from an OSM maxspeed value, or None when it is missing, symbolic without a known meaning or out of range."""
    if value is None:
        return None
    value = value.strip()
    if value in SYMBOLIC_SPEEDS:
        return SYMBOLIC_SPEEDS[value]
    number, _, unit = value.partition(' ')
    if not number.isdigit() or unit not in ('', 'km/h', 'mph'):
        return None  # lists, 'none', 'signals', conditional or free-text values
    speed = int(number) * (1.609344 if unit == 'mph' else 1)
    speed = round(speed)
    return speed if SPEED_MIN <= speed <= SPEED_MAX else None


def metres(a, b):
    lat1, lon1, lat2, lon2 = (math.radians(x / 1e5) for x in (a[0], a[1], b[0], b[1]))
    h = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
    return 2 * 6371008.8 * math.asin(min(1.0, math.sqrt(h)))


def car_allowed(tags):
    if tags.get('area') == 'yes':
        return False
    # the most specific access tag wins
    for key in ('motorcar', 'motor_vehicle', 'vehicle', 'access'):
        value = tags.get(key)
        if value is not None:
            return value not in CLOSED
    return True


def direction(tags, highway):
    """1 = forward only, -1 = backward only, 0 = both."""
    value = tags.get('oneway')
    if value in ('yes', 'true', '1'):
        return 1
    if value == '-1':
        return -1
    if value == 'no':
        return 0
    return 1 if highway == 'motorway' or tags.get('junction') in ('roundabout', 'circular') else 0


def read_segments(path, classes):
    """Directed-capable segments between consecutive way nodes inside the bounding box."""
    wanted = set(classes) | {c + '_link' for c in classes}
    coords, segments = {}, []
    processor = osmium.FileProcessor(path).with_locations().with_filter(osmium.filter.KeyFilter('highway'))
    for obj in processor:
        if not obj.is_way():
            continue
        tags = {t.k: t.v for t in obj.tags}
        highway = tags.get('highway')
        if highway not in wanted or not car_allowed(tags):
            continue
        way_direction = direction(tags, highway)
        name = ' '.join(x for x in (tags.get('ref', '').replace(';', '/'), tags.get('name', '')) if x)[:80]
        bridge = tags.get('bridge') not in (None, 'no')
        speed = usable_speed(tags.get('maxspeed'))
        defaulted = speed is None
        if defaulted:
            speed = HIGHWAY_SPEEDS[highway]
        # speed and its origin are attributes, so segments that differ in either are never merged
        attributes = (2 if bridge else 0, name, speed, defaulted)
        previous = None
        for node in obj.nodes:
            if not node.location.valid():
                previous = None
                continue
            lat, lon = round(node.location.lat * 1e5), round(node.location.lon * 1e5)
            if not (BBOX[0] * 1e5 <= lat <= BBOX[2] * 1e5 and BBOX[1] * 1e5 <= lon <= BBOX[3] * 1e5):
                previous = None
                continue
            coords[node.ref] = (lat, lon)
            if previous is not None and previous != node.ref:
                a, b = (previous, node.ref) if way_direction >= 0 else (node.ref, previous)
                segments.append((a, b, way_direction != 0, attributes))
            previous = node.ref
    return coords, segments


def contract(segments):
    """Joins runs of segments through nodes that have no junction or attribute change."""
    incident = defaultdict(list)
    for i, (a, b, _, _) in enumerate(segments):
        incident[a].append(i)
        incident[b].append(i)

    def passes(node):
        if len(incident[node]) != 2:
            return False
        (a1, b1, one1, att1), (a2, b2, one2, att2) = (segments[i] for i in incident[node])
        if one1 != one2 or att1 != att2:
            return False
        return not one1 or (b1 == node) != (b2 == node)  # one-way runs must keep their direction

    used = [False] * len(segments)
    chains = []

    def walk(start, first):
        a, b, one_way, attributes = segments[first]
        nodes = [start, b if start == a else a]
        used[first] = True
        while passes(nodes[-1]) and nodes[-1] != start:
            nxt = next((i for i in incident[nodes[-1]] if not used[i]), None)
            if nxt is None:
                break
            na, nb, _, _ = segments[nxt]
            used[nxt] = True
            nodes.append(nb if nodes[-1] == na else na)
        if one_way and start != a:
            nodes.reverse()
        chains.append((nodes, one_way, attributes))

    for node, edges in incident.items():
        if not passes(node):
            for i in edges:
                if not used[i]:
                    walk(node, i)
    for i in range(len(segments)):  # isolated loops
        if not used[i]:
            walk(segments[i][0], i)
    return chains


def largest_strong_component(chains):
    """Keeps only edges inside the largest strongly connected component, so every point can be left again."""
    forward, backward = defaultdict(list), defaultdict(list)
    for nodes, one_way, _ in chains:
        a, b = nodes[0], nodes[-1]
        forward[a].append(b)
        backward[b].append(a)
        if not one_way:
            forward[b].append(a)
            backward[a].append(b)
    order, seen = [], set()
    for root in list(forward) + list(backward):
        if root in seen:
            continue
        seen.add(root)
        stack = [(root, iter(forward.get(root, ())))]
        while stack:
            node, neighbours = stack[-1]
            nxt = next((n for n in neighbours if n not in seen), None)
            if nxt is None:
                order.append(node)
                stack.pop()
            else:
                seen.add(nxt)
                stack.append((nxt, iter(forward.get(nxt, ()))))
    seen, best = set(), set()
    for root in reversed(order):
        if root in seen:
            continue
        component, stack = {root}, [root]
        seen.add(root)
        while stack:
            for n in backward.get(stack.pop(), ()):
                if n not in seen:
                    seen.add(n)
                    component.add(n)
                    stack.append(n)
        if len(component) > len(best):
            best = component
    return [c for c in chains if c[0][0] in best and c[0][-1] in best]


def simplify(points):
    """Douglas-Peucker; endpoints are kept."""
    keep = [False] * len(points)
    keep[0] = keep[-1] = True
    stack = [(0, len(points) - 1)]
    scale = math.cos(math.radians(points[0][0] / 1e5))
    while stack:
        i, j = stack.pop()
        ay, ax = points[i][0], points[i][1] * scale
        dy, dx = points[j][0] - ay, points[j][1] * scale - ax
        length2 = dx * dx + dy * dy
        worst, index = 0.0, None
        for k in range(i + 1, j):
            py, px = points[k][0] - ay, points[k][1] * scale - ax
            t = 0.0 if length2 == 0 else max(0.0, min(1.0, (px * dx + py * dy) / length2))
            d = math.hypot(px - t * dx, py - t * dy) * 1.11195  # 1e-5 degree of latitude in metres
            if d > worst:
                worst, index = d, k
        if index is not None and worst > SIMPLIFY_M:
            keep[index] = True
            stack += [(i, index), (index, j)]
    return [p for p, k in zip(points, keep) if k]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('extract')
    parser.add_argument('output')
    parser.add_argument('--classes', choices=sorted(CLASS_SETS), default='unclassified')
    parser.add_argument('--source-url', default='https://download.geofabrik.de/europe/finland.html')
    args = parser.parse_args()

    digest = hashlib.md5()
    with open(args.extract, 'rb') as f:
        for block in iter(lambda: f.read(1 << 20), b''):
            digest.update(block)
    reader = osmium.io.Reader(args.extract)
    snapshot = reader.header().get('osmosis_replication_timestamp') or reader.header().get('timestamp')
    reader.close()
    if not snapshot:
        raise SystemExit('The extract has no snapshot timestamp; use a dated Geofabrik extract.')

    coords, segments = read_segments(args.extract, CLASS_SETS[args.classes])
    chains = largest_strong_component(contract(segments))
    chains.sort(key=lambda c: (coords[c[0][0]], coords[c[0][-1]], len(c[0]), c[2][1], c[2][2]))

    node_index, nodes, names, name_index, edges = {}, [], [''], {'': 0}, []

    def index_of(ref):
        if ref not in node_index:
            node_index[ref] = len(node_index)
            nodes.extend(coords[ref])
        return node_index[ref]

    defaulted_m, total_m = 0.0, 0.0
    for chain, one_way, (bridge, name, speed, defaulted) in chains:
        points = [coords[r] for r in chain]
        length = sum(metres(a, b) for a, b in zip(points, points[1:]))
        total_m += length
        if defaulted:
            defaulted_m += length
        if name not in name_index:
            name_index[name] = len(names)
            names.append(name)
        a, b = index_of(chain[0]), index_of(chain[-1])
        middle = simplify(points)[1:-1]
        deltas, last = [], points[0]
        for p in middle:
            deltas += [p[0] - last[0], p[1] - last[1]]
            last = p
        edges.append([a, b, max(1, round(length)), (1 if one_way else 0) | bridge, name_index[name], deltas, speed])

    graph = {
        'format': 2,
        'meta': {
            'region': 'Southeast Finland',
            'source': args.source_url,
            'extractMd5': digest.hexdigest(),
            'snapshot': snapshot,
            'attribution': 'Map data (c) OpenStreetMap contributors',
            'licence': 'ODbL-1.0 https://opendatacommons.org/licenses/odbl/1-0/',
            'profile': 'passenger car; no truck, weight, height or turn restrictions',
            'classes': CLASS_SETS[args.classes],
            'simplifyMetres': SIMPLIFY_M,
            'speedDefaults': HIGHWAY_SPEEDS,
            'defaultSpeedShare': round(defaulted_m / total_m, 4) if total_m else 0.0,
            'bbox': list(BBOX),
        },
        'names': names,
        'nodes': nodes,
        'edges': edges,
    }
    with open(args.output, 'w', encoding='utf-8', newline='\n') as f:
        json.dump(graph, f, ensure_ascii=False, separators=(',', ':'))
        f.write('\n')
    print(f'{args.classes}: {len(node_index)} nodes, {len(edges)} edges, {sum(len(e[5]) // 2 for e in edges)} shape points, snapshot {snapshot}')
    print(f'road length {total_m / 1000:.0f} km, of which {100 * defaulted_m / total_m:.1f} % used a default speed' if total_m else 'no roads')


if __name__ == '__main__':
    main()
