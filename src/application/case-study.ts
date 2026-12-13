import type { Closure } from '../domain/model';

/**
 * Closures of the fictional "Kymijoki bridges" case study. The points lie on real bridges in the road
 * data; the closures (a winter storm and a prolonged power outage) are invented. A test checks that each still matches its bridge.
 */
const bridge = (id: string, road: string, lat: number, lon: number): Closure => ({ id, name: `Bridge closure: ${road}`, kind: 'road', location: { lat, lon } });

export const KOUVOLA_BRIDGES: readonly Closure[] = [
  bridge('bridge-1', '6/12 Keltin silta', 60.8734, 26.61407),
  bridge('bridge-2', '364 Korian silta', 60.85375, 26.61576),
];

export const KOTKA_BRIDGES: readonly Closure[] = [
  bridge('bridge-3', 'Uittoväylä', 60.50989, 26.91873),
  bridge('bridge-4', 'Ahlströmintie', 60.50961, 26.92733),
  bridge('bridge-5', 'Kyminsuuntie', 60.50812, 26.91417),
  bridge('bridge-6', 'unnamed road', 60.51335, 26.92551),
  bridge('bridge-7', '7/15 Valtatie 7', 60.51353, 26.92525),
  bridge('bridge-8', '15 Hyväntuulentie', 60.50468, 26.89822),
  bridge('bridge-9', 'Huumantie', 60.50509, 26.90094),
  bridge('bridge-10', '7 Valtatie 7', 60.50086, 26.88111),
  bridge('bridge-11', 'Langinkoskentie', 60.48774, 26.88731),
  bridge('bridge-12', 'Kotkantie', 60.47409, 26.91761),
  bridge('bridge-13', 'Hyväntuulentie', 60.46523, 26.921),
  bridge('bridge-14', '15 Hyväntuulentie', 60.4652, 26.9207),
];
