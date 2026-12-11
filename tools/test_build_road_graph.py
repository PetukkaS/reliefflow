"""Tests for tools/build_road_graph.py on a tiny synthetic OSM extract (a PBF written by the test). Needs pyosmium (see the build tool).

  python -I tools/test_build_road_graph.py
"""

import json
import os
import subprocess
import sys
import tempfile
import unittest

import osmium

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import build_road_graph as b  # noqa: E402


def write_pbf(path, ways):
    """A strip of eight nodes along latitude 60.5 (inside the bounding box); each way is (tags, first_node, last_node)."""
    header = osmium.io.Header()
    header.set('osmosis_replication_timestamp', '2026-12-09T21:20:55Z')
    writer = osmium.SimpleWriter(path, 4096, header)
    for i in range(1, 9):
        writer.add_node(osmium.osm.mutable.Node(id=i, location=(25 + i * 0.01, 60.5), tags={}))
    for n, (tags, first, last) in enumerate(ways, start=100):
        writer.add_way(osmium.osm.mutable.Way(id=n, nodes=list(range(first, last + 1)), tags=tags))
    writer.close()


class SpeedTests(unittest.TestCase):
    def test_usable_speed(self):
        for value, speed in [('80', 80), ('50 km/h', 50), ('30 mph', 48), ('FI:urban', 50), ('FI:rural', 80), ('FI:motorway', 120)]:
            self.assertEqual(b.usable_speed(value), speed, value)
        for value in [None, '', 'none', 'signals', 'walk', '80;60', '4', '141', '-10', 'abc', '60 knots', '80 km/h;50']:
            self.assertIsNone(b.usable_speed(value), value)

    def test_every_class_has_a_default_inside_the_accepted_range(self):
        for cls in b.CLASS_SETS['unclassified']:
            for name in (cls, cls + '_link'):
                if name in b.HIGHWAY_SPEEDS:
                    self.assertTrue(b.SPEED_MIN <= b.HIGHWAY_SPEEDS[name] <= b.SPEED_MAX, name)
        for cls in b.CLASS_SETS['residential'][:-2]:
            self.assertIn(cls, b.HIGHWAY_SPEEDS)


class GraphTests(unittest.TestCase):
    def build(self, ways):
        with tempfile.TemporaryDirectory() as tmp:
            source = os.path.join(tmp, 'in.osm.pbf')
            target = os.path.join(tmp, 'out.json')
            write_pbf(source, ways)
            done = subprocess.run([sys.executable, '-I', os.path.join(HERE, 'build_road_graph.py'), source, target], capture_output=True, text=True)
            self.assertEqual(done.returncode, 0, done.stderr)
            with open(target, encoding='utf-8') as f:
                return json.load(f), done.stdout

    def test_segments_with_different_speeds_are_not_merged(self):
        # three ways of one road name in a row: 80, 50 and 80 again, each over two nodes pairs
        graph, _ = self.build([
            ({'highway': 'secondary', 'name': 'Main', 'maxspeed': '80'}, 1, 3),
            ({'highway': 'secondary', 'name': 'Main', 'maxspeed': '50'}, 3, 5),
            ({'highway': 'secondary', 'name': 'Main', 'maxspeed': '80'}, 5, 7),
        ])
        self.assertEqual(graph['format'], 2)
        self.assertEqual(sorted(e[6] for e in graph['edges']), [50, 80, 80])
        self.assertTrue(all(len(e) == 7 for e in graph['edges']))

    def test_equal_speeds_are_still_merged(self):
        graph, _ = self.build([
            ({'highway': 'secondary', 'name': 'Main', 'maxspeed': '60'}, 1, 3),
            ({'highway': 'secondary', 'name': 'Main', 'maxspeed': '60'}, 3, 5),
        ])
        self.assertEqual([e[6] for e in graph['edges']], [60])

    def test_default_speeds_and_their_share_of_road_length(self):
        graph, out = self.build([
            ({'highway': 'tertiary', 'name': 'A', 'maxspeed': '40'}, 1, 3),  # explicit
            ({'highway': 'tertiary', 'name': 'B'}, 3, 5),                    # default for tertiary
            ({'highway': 'tertiary', 'name': 'C', 'maxspeed': 'none'}, 5, 7),  # unusable, so default
        ])
        by_name = {graph['names'][e[4]]: e[6] for e in graph['edges']}
        self.assertEqual(by_name, {'A': 40, 'B': b.HIGHWAY_SPEEDS['tertiary'], 'C': b.HIGHWAY_SPEEDS['tertiary']})
        self.assertAlmostEqual(graph['meta']['defaultSpeedShare'], 2 / 3, places=2)
        self.assertEqual(graph['meta']['speedDefaults'], b.HIGHWAY_SPEEDS)
        self.assertRegex(out, r'66\.\d % used a default speed')

    def test_the_default_marker_prevents_merging_equal_speeds_of_different_origin(self):
        # explicit 60 next to a defaulted 60 (tertiary default) stay separate, so the statistic stays exact
        graph, _ = self.build([
            ({'highway': 'tertiary', 'name': 'Main', 'maxspeed': str(b.HIGHWAY_SPEEDS['tertiary'])}, 1, 3),
            ({'highway': 'tertiary', 'name': 'Main'}, 3, 5),
        ])
        self.assertEqual(len(graph['edges']), 2)


if __name__ == '__main__':
    unittest.main()
