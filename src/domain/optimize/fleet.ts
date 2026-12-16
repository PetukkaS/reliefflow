/**
 * Fleet allocation between a depot and hubs (SPEC 5.15). Pure and deterministic. The fleet is never created or lost:
 * the count of every vehicle type is the same before and after. The estimate is a cheap proxy (mass to move divided by
 * the throughput of the vehicles at a home); stage two plans the result with the full planner.
 */
export interface FleetHomeDemand { id: string; /** Mass (kg) of the demand served from this home. */ massKg: number }
export interface FleetTypeInput {
  id: string; count: number; payloadKg: number;
  /** Per home (same order as `homes`): may vehicles of this type be based there (home compatibility, drive-time limit, road access)? */
  allowed: boolean[];
  /** Per home: hours of one average trip (loading, driving there and back, unloading). */
  tripHours: number[];
}
export interface FleetProblem { homes: readonly FleetHomeDemand[]; types: readonly FleetTypeInput[] }
export interface FleetAllocation {
  /** type id -> home id -> vehicle count. */
  counts: Record<string, Record<string, number>>;
  /** Estimated hours to move each home's demand, and the largest. */
  hours: Record<string, number>; makespanHours: number; method: string; moves: number;
}
const EPS = 1e-9;

function estimate(p: FleetProblem, counts: readonly (readonly number[])[]): { per: number[]; max: number; sum: number } {
  const per = p.homes.map((h, hi) => {
    if (h.massKg <= 0) return 0;
    let rate = 0;
    for (const [ti, t] of p.types.entries()) rate += ((counts[ti]?.[hi] ?? 0) * t.payloadKg) / Math.max(t.tripHours[hi] ?? Infinity, 1e-6);
    return rate > 0 ? h.massKg / rate : Infinity;
  });
  return { per, max: Math.max(0, ...per), sum: per.reduce((a, b) => a + (Number.isFinite(b) ? b : 1e9), 0) };
}
const lower = (a: { max: number; sum: number }, b: { max: number; sum: number }): boolean => (Math.abs(a.max - b.max) > EPS ? a.max < b.max : a.sum < b.sum - EPS);

function result(p: FleetProblem, counts: number[][], method: string, moves: number): FleetAllocation {
  const e = estimate(p, counts);
  const out: FleetAllocation = { counts: {}, hours: {}, makespanHours: e.max, method, moves };
  for (const [ti, t] of p.types.entries()) out.counts[t.id] = Object.fromEntries(p.homes.map((h, hi) => [h.id, counts[ti]?.[hi] ?? 0]));
  for (const [hi, h] of p.homes.entries()) out.hours[h.id] = e.per[hi] ?? 0;
  return out;
}

/** Everything based at one home; throws when a type cannot be based there. */
export function centralizedFleet(p: FleetProblem, homeId: string): FleetAllocation {
  const hi = p.homes.findIndex((h) => h.id === homeId);
  if (hi < 0) throw new Error(`Unknown home ${homeId}`);
  const counts = p.types.map((t) => p.homes.map((_, k) => (k === hi ? t.count : 0)));
  for (const t of p.types) if (t.count > 0 && !t.allowed[hi]) throw new Error(`Vehicle type ${t.id} cannot be based at ${homeId}`);
  return result(p, counts, 'centralized', 0);
}

/** Greedy allocation to the slowest home, then moves of single vehicles while the estimate improves (bounded). */
export function allocateFleet(p: FleetProblem): FleetAllocation {
  const counts = p.types.map(() => p.homes.map(() => 0));
  const order = p.types.map((_, i) => i).sort((a, b) => (p.types[b]?.payloadKg ?? 0) - (p.types[a]?.payloadKg ?? 0) || a - b);
  const stranded: string[] = [];
  for (const ti of order) {
    const t = p.types[ti];
    if (!t) continue;
    for (let unit = 0; unit < t.count; unit++) {
      let best = -1; let bestE: ReturnType<typeof estimate> | null = null;
      for (const hi of p.homes.keys()) {
        if (!t.allowed[hi] || ((p.homes[hi]?.massKg ?? 0) <= 0 && best >= 0)) continue;
        const row = counts[ti] as number[];
        row[hi] = (row[hi] ?? 0) + 1;
        const e = estimate(p, counts);
        row[hi] = (row[hi] ?? 0) - 1;
        if (!bestE || lower(e, bestE)) { best = hi; bestE = e; }
      }
      if (best < 0) { stranded.push(t.id); continue; }
      const row = counts[ti] as number[];
      row[best] = (row[best] ?? 0) + 1;
    }
  }
  if (stranded.length > 0) throw new Error(`Vehicle type ${[...new Set(stranded)].join(', ')} cannot be based at any home.`);
  let moves = 0;
  for (let pass = 0; pass < 200; pass++) {
    const cur = estimate(p, counts);
    let move: { ti: number; from: number; to: number; e: ReturnType<typeof estimate> } | null = null;
    for (const [ti, t] of p.types.entries()) for (const from of p.homes.keys()) {
      if ((counts[ti]?.[from] ?? 0) === 0) continue;
      for (const to of p.homes.keys()) {
        if (to === from || !t.allowed[to]) continue;
        const row = counts[ti] as number[];
        row[from] = (row[from] ?? 0) - 1; row[to] = (row[to] ?? 0) + 1;
        const e = estimate(p, counts);
        row[from] = (row[from] ?? 0) + 1; row[to] = (row[to] ?? 0) - 1;
        if (lower(e, move?.e ?? cur)) move = { ti, from, to, e };
      }
    }
    if (!move) break;
    const row = counts[move.ti] as number[];
    row[move.from] = (row[move.from] ?? 0) - 1; row[move.to] = (row[move.to] ?? 0) + 1;
    moves++;
  }
  return result(p, counts, 'greedy allocation to the slowest home with single-vehicle move search', moves);
}

/** True when every type keeps its total count and no vehicle sits at a home that does not allow its type. */
export function fleetConserved(p: FleetProblem, a: FleetAllocation): boolean {
  return p.types.every((t) => {
    const row = a.counts[t.id] ?? {};
    const sum = p.homes.reduce((n, h) => n + (row[h.id] ?? 0), 0);
    return sum === t.count && p.homes.every((h, hi) => (row[h.id] ?? 0) === 0 || t.allowed[hi] === true);
  });
}
