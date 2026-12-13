/**
 * Pure vehicle-routing primitives (SPEC 5.13): route time, Clarke-Wright savings, cheapest insertion, 2-opt,
 * stop relocation and exchange within and between routes, and exact reference solutions for tiny instances.
 * Everything works on place ids and a directed cost function (hours); capacity, stock and time limits are
 * supplied by the caller as predicates. No DOM, network, storage or clock. Heuristics here carry no optimality guarantee.
 */

export type Cost = (a: string, b: string) => number;

/** Hours of driving from the depot through the stops and back (directed costs). */
export function routeHours(depot: string, stops: readonly string[], cost: Cost): number {
  if (stops.length === 0) return 0; // an emptied route is not driven
  let at = depot;
  let h = 0;
  for (const s of stops) { h += cost(at, s); at = s; }
  return h + cost(at, depot);
}

/** Added driving hours of inserting `stop` into `stops` at `pos` (0 = first). */
export function insertionDelta(depot: string, stops: readonly string[], stop: string, pos: number, cost: Cost): number {
  const prev = pos === 0 ? depot : (stops[pos - 1] as string);
  const next = pos === stops.length ? depot : (stops[pos] as string);
  return cost(prev, stop) + cost(stop, next) - cost(prev, next);
}

/** Cheapest position for a stop; ties go to the earliest position. */
export function bestInsertion(depot: string, stops: readonly string[], stop: string, cost: Cost, ok: (s: readonly string[]) => boolean = () => true): { pos: number; delta: number } | null {
  let best: { pos: number; delta: number } | null = null;
  for (let pos = 0; pos <= stops.length; pos++) {
    const d = insertionDelta(depot, stops, stop, pos, cost);
    if (best && d >= best.delta - 1e-12) continue;
    if (ok([...stops.slice(0, pos), stop, ...stops.slice(pos)])) best = { pos, delta: d };
  }
  return best;
}

/**
 * Clarke-Wright parallel savings over `customers` (each starts as its own route): s(i,j) = c(0,i) + c(j,0) - c(i,j),
 * merged in descending order while `fits` accepts the merged route. Returns the routes.
 */
export function savingsRoutes(depot: string, customers: readonly string[], cost: Cost, fits: (stops: readonly string[]) => boolean): string[][] {
  const routes = new Map<string, string[]>(customers.map((c) => [c, [c]]));
  const owner = new Map<string, string>(customers.map((c) => [c, c]));
  const pairs: { i: string; j: string; s: number }[] = [];
  for (const i of customers) for (const j of customers) if (i !== j) pairs.push({ i, j, s: cost(depot, i) + cost(j, depot) - cost(i, j) });
  pairs.sort((a, b) => b.s - a.s || (a.i < b.i ? -1 : a.i > b.i ? 1 : a.j < b.j ? -1 : a.j > b.j ? 1 : 0));
  for (const { i, j, s } of pairs) {
    if (s <= 1e-12) break;
    const a = routes.get(owner.get(i) as string) as string[];
    const b = routes.get(owner.get(j) as string) as string[];
    if (a === b || a[a.length - 1] !== i || b[0] !== j) continue; // i must end its route and j start another
    const merged = [...a, ...b];
    if (!fits(merged)) continue;
    const keyA = owner.get(i) as string;
    routes.set(keyA, merged);
    routes.delete(owner.get(j) as string);
    for (const x of b) owner.set(x, keyA);
  }
  return [...routes.values()];
}

export interface Route<S extends { id: string }> { depot: string; stops: S[] }
export interface ImproveStats { twoOpt: number; relocate: number; exchange: number; interRelocate: number; interExchange: number; passes: number }
export const NO_MOVES: ImproveStats = { twoOpt: 0, relocate: 0, exchange: 0, interRelocate: 0, interExchange: 0, passes: 0 };
const EPS = 1e-9;

/**
 * Local search to a local optimum (first improvement, bounded passes). Moves: 2-opt reversal, stop relocation and stop
 * exchange inside a route, relocation and exchange of stops between routes with the same depot. A move is applied only
 * when it lowers the summed route hours by more than EPS and `canHold` accepts every changed route. Deterministic.
 * Routes keep their index (emptied ones stay, empty). `cost(r)` is the directed cost for route index r (its vehicle's speed).
 */
export function improveRoutes<S extends { id: string }>(
  input: readonly Route<S>[], cost: (route: number) => Cost, canHold: (route: number, stops: readonly S[]) => boolean, maxPasses = 50,
): { routes: Route<S>[]; stats: ImproveStats } {
  const routes = input.map((r) => ({ depot: r.depot, stops: [...r.stops] }));
  const stats: ImproveStats = { ...NO_MOVES };
  const hours = (r: number, stops: readonly S[]): number => routeHours((routes[r] as Route<S>).depot, stops.map((s) => s.id), cost(r));
  const set = (r: number, stops: S[]): void => { (routes[r] as Route<S>).stops = stops; };
  for (let pass = 0; pass < maxPasses; pass++) {
    let changed = false;
    for (let r = 0; r < routes.length; r++) {
      const cur = (): S[] => (routes[r] as Route<S>).stops;
      // 2-opt: reverse a segment
      for (let i = 0; i < cur().length - 1 && !changed; i++) for (let j = i + 1; j < cur().length && !changed; j++) {
        const s = cur();
        const next = [...s.slice(0, i), ...s.slice(i, j + 1).reverse(), ...s.slice(j + 1)];
        if (hours(r, next) < hours(r, s) - EPS && canHold(r, next)) { set(r, next); stats.twoOpt++; changed = true; }
      }
      // relocate inside the route
      for (let i = 0; i < cur().length && !changed; i++) {
        const s = cur();
        const without = s.filter((_, k) => k !== i);
        for (let p = 0; p <= without.length && !changed; p++) {
          if (p === i) continue;
          const next = [...without.slice(0, p), s[i] as S, ...without.slice(p)];
          if (hours(r, next) < hours(r, s) - EPS && canHold(r, next)) { set(r, next); stats.relocate++; changed = true; }
        }
      }
      // exchange two stops inside the route
      for (let i = 0; i < cur().length - 1 && !changed; i++) for (let j = i + 1; j < cur().length && !changed; j++) {
        const s = [...cur()];
        const base = hours(r, s);
        [s[i], s[j]] = [s[j] as S, s[i] as S];
        if (hours(r, s) < base - EPS && canHold(r, s)) { set(r, s); stats.exchange++; changed = true; }
      }
    }
    // between routes of the same depot
    for (let a = 0; a < routes.length && !changed; a++) for (let b = 0; b < routes.length && !changed; b++) {
      if (a === b || (routes[a] as Route<S>).depot !== (routes[b] as Route<S>).depot) continue;
      const A = (routes[a] as Route<S>).stops;
      const B = (routes[b] as Route<S>).stops;
      const before = hours(a, A) + hours(b, B);
      for (let i = 0; i < A.length && !changed; i++) {
        const moved = A[i] as S;
        const rest = A.filter((_, k) => k !== i);
        for (let p = 0; p <= B.length && !changed; p++) { // relocate A[i] into B at p
          const nb = [...B.slice(0, p), moved, ...B.slice(p)];
          if (hours(a, rest) + hours(b, nb) < before - EPS && canHold(a, rest) && canHold(b, nb)) { set(a, rest); set(b, nb); stats.interRelocate++; changed = true; }
        }
        for (let k = 0; k < B.length && !changed; k++) { // exchange A[i] with B[k]
          const na = [...A.slice(0, i), B[k] as S, ...A.slice(i + 1)];
          const nb = [...B.slice(0, k), moved, ...B.slice(k + 1)];
          if (hours(a, na) + hours(b, nb) < before - EPS && canHold(a, na) && canHold(b, nb)) { set(a, na); set(b, nb); stats.interExchange++; changed = true; }
        }
      }
    }
    stats.passes = pass + 1;
    if (!changed) break;
  }
  return { routes, stats }; // same order and length as the input; a route may have lost all its stops
}

/** Exact shortest tour through all stops (Held-Karp, at most 12 stops). Returns the order and its hours. */
export function exactTour(depot: string, stops: readonly string[], cost: Cost): { order: string[]; hours: number } {
  const n = stops.length;
  if (n > 12) throw new RangeError('exactTour supports at most 12 stops');
  if (n === 0) return { order: [], hours: 0 };
  const full = (1 << n) - 1;
  const dp = new Float64Array((full + 1) * n).fill(Infinity);
  const from = new Int16Array((full + 1) * n).fill(-1);
  for (let i = 0; i < n; i++) dp[(1 << i) * n + i] = cost(depot, stops[i] as string);
  for (let mask = 1; mask <= full; mask++) for (let last = 0; last < n; last++) {
    const cur = dp[mask * n + last] as number;
    if (!(mask & (1 << last)) || cur === Infinity) continue;
    for (let nx = 0; nx < n; nx++) {
      if (mask & (1 << nx)) continue;
      const m2 = mask | (1 << nx);
      const v = cur + cost(stops[last] as string, stops[nx] as string);
      if (v < (dp[m2 * n + nx] as number) - 1e-15) { dp[m2 * n + nx] = v; from[m2 * n + nx] = last; }
    }
  }
  let best = Infinity;
  let end = 0;
  for (let i = 0; i < n; i++) {
    const v = (dp[full * n + i] as number) + cost(stops[i] as string, depot);
    if (v < best - 1e-15) { best = v; end = i; }
  }
  const order: string[] = [];
  let mask = full;
  let at = end;
  while (at >= 0) { order.push(stops[at] as string); const p = from[mask * n + at] as number; mask &= ~(1 << at); at = p; }
  return { order: order.reverse(), hours: best };
}

/**
 * Exact capacitated VRP reference for at most 10 customers, identical vehicles of one capacity, unlimited vehicle count:
 * the cheapest partition into feasible routes, each routed exactly. `weight` is the demand of a customer.
 */
export function exactCvrp(depot: string, customers: readonly string[], weight: (c: string) => number, capacity: number, cost: Cost): { routes: string[][]; hours: number } {
  const n = customers.length;
  if (n > 10) throw new RangeError('exactCvrp supports at most 10 customers');
  const tour = new Map<number, { order: string[]; hours: number }>();
  for (let mask = 1; mask < 1 << n; mask++) {
    const members = customers.filter((_, i) => mask & (1 << i));
    if (members.reduce((s, c) => s + weight(c), 0) <= capacity + 1e-12) tour.set(mask, exactTour(depot, members, cost));
  }
  const best = new Float64Array(1 << n).fill(Infinity);
  const pick = new Int32Array(1 << n);
  best[0] = 0;
  for (let mask = 1; mask < 1 << n; mask++) {
    const low = mask & -mask;
    for (let sub = mask; sub > 0; sub = (sub - 1) & mask) {
      if (!(sub & low)) continue;
      const t = tour.get(sub);
      if (!t) continue;
      const v = t.hours + (best[mask & ~sub] as number);
      if (v < (best[mask] as number) - 1e-15) { best[mask] = v; pick[mask] = sub; }
    }
  }
  const routes: string[][] = [];
  for (let mask = (1 << n) - 1; mask > 0; mask &= ~(pick[mask] as number)) routes.push((tour.get(pick[mask] as number) as { order: string[] }).order);
  return { routes, hours: best[(1 << n) - 1] as number };
}
