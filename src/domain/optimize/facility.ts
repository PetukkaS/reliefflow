import type { Priority } from '../model';

/**
 * Facility location on a precomputed travel matrix (SPEC 5.15). Pure and deterministic. Travel times and distances come
 * from road routing; a missing route is `null` and is never replaced by a straight line: such a demand point is unserved
 * from that facility. Every solution says whether it is exact (exhaustive enumeration) or heuristic.
 */
export const FACILITY_OBJECTIVES = ['weighted-time', 'priority-weighted', 'max-time', 'coverage', 'distance', 'cost'] as const;
export type FacilityObjective = (typeof FACILITY_OBJECTIVES)[number];
/** Multipliers of the priority-weighted objective. An illustrative assumption: high priority counts three times a low one. */
export const PRIORITY_WEIGHT: Readonly<Record<Priority, number>> = { 1: 3, 2: 2, 3: 1 };

export interface FacilityDemand { id: string; weight: number; priority: Priority }
export interface FacilityCandidate { id: string; cost: number; /** Largest total demand weight assigned to it; null = unlimited. */ capacity: number | null; /** Existing facilities are always selected. */ forced: boolean }
/** Rows are candidates, columns demand points; null = no road route. */
export interface TravelMatrix { hours: (number | null)[][]; km: (number | null)[][] }
export interface FacilityProblem {
  candidates: readonly FacilityCandidate[]; demands: readonly FacilityDemand[]; matrix: TravelMatrix;
  objective: FacilityObjective;
  /** Number of facilities to select, forced ones included. Ignored by the 'cost' objective. */
  count: number;
  /** A demand point is covered when its assigned facility is within this drive time. */
  coverageHours?: number;
  /** A demand point farther than this from every selected facility is unserved. */
  maxHours?: number;
  /** Share of the demand weight that must be served (coverage objective: covered). Default 1; 0 for 'coverage'. */
  requiredShare?: number;
  /** Largest total candidate cost. */
  budget?: number;
  /** Search settings: exhaustive search up to this many subsets (default 20000), then restarts of greedy plus swap search. */
  enumerationLimit?: number; restarts?: number; seed?: number;
}
export interface FacilitySolution {
  feasible: boolean; selected: string[]; objective: FacilityObjective;
  /** Objective value of the selection (see `FacilityObjective`); coverage: uncovered weight. */
  value: number; shortfall: number; servedShare: number; cost: number;
  /** Demand id -> candidate id, null when unserved. */
  assignment: Record<string, string | null>;
  exact: boolean; method: string; evaluations: number; notes: string[];
}

interface Score { shortfall: number; value: number; served: number; cost: number; assigned: (number | null)[] }
const EPS = 1e-9;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function validateFacilityProblem(p: FacilityProblem): string[] {
  const errs: string[] = [];
  if (p.matrix.hours.length !== p.candidates.length || p.matrix.km.length !== p.candidates.length) errs.push('The travel matrix has the wrong number of rows.');
  for (const row of [...p.matrix.hours, ...p.matrix.km]) if (row.length !== p.demands.length) errs.push('The travel matrix has the wrong number of columns.');
  if (p.demands.some((d) => !(d.weight >= 0) || !Number.isFinite(d.weight))) errs.push('Demand weights must be finite and not negative.');
  const forced = p.candidates.filter((c) => c.forced).length;
  if (p.objective !== 'cost') {
    if (!Number.isInteger(p.count) || p.count < 0) errs.push('The number of facilities must be a whole number.');
    else if (p.count < forced) errs.push(`The number of facilities (${p.count}) is below the ${forced} existing facilities that are always kept.`);
    else if (p.count > p.candidates.length) errs.push(`The number of facilities (${p.count}) exceeds the ${p.candidates.length} suitable candidates.`);
  }
  return errs;
}

/** Scores a selection (indices into `candidates`). Capacitated assignment is greedy: urgent, large demand first, to the nearest facility with room. */
function evaluate(p: FacilityProblem, open: readonly number[]): Score {
  const n = p.demands.length;
  const assigned: (number | null)[] = new Array<number | null>(n).fill(null);
  const limit = p.maxHours ?? Infinity;
  const cover = p.coverageHours ?? Infinity;
  const room = open.map((i) => p.candidates[i]?.capacity ?? Infinity);
  const capacitated = open.some((i) => p.candidates[i]?.capacity !== null);
  const order = p.demands.map((_, j) => j);
  if (capacitated) order.sort((a, b) => (p.demands[a]?.priority ?? 2) - (p.demands[b]?.priority ?? 2) || (p.demands[b]?.weight ?? 0) - (p.demands[a]?.weight ?? 0) || a - b);
  for (const j of order) {
    const w = p.demands[j]?.weight ?? 0;
    let best = -1;
    let bestH = Infinity;
    for (const [k, i] of open.entries()) {
      const h = p.matrix.hours[i]?.[j] ?? null;
      if (h === null || h > limit + EPS || (room[k] ?? 0) < w - EPS) continue;
      if (h < bestH - EPS) { best = k; bestH = h; }
    }
    if (best >= 0) { assigned[j] = open[best] ?? null; room[best] = (room[best] ?? 0) - w; }
  }
  let total = 0, served = 0, value = 0, maxH = 0;
  for (const [j, d] of p.demands.entries()) {
    total += d.weight;
    const i = assigned[j];
    const h = i === null || i === undefined ? null : (p.matrix.hours[i]?.[j] ?? null);
    const km = i === null || i === undefined ? null : (p.matrix.km[i]?.[j] ?? null);
    const covered = h !== null && h <= cover + EPS;
    if (p.objective === 'coverage') { if (covered) served += d.weight; else value += d.weight; continue; }
    if (h === null) continue;
    served += d.weight;
    if (p.objective === 'weighted-time') value += d.weight * h;
    else if (p.objective === 'priority-weighted') value += d.weight * PRIORITY_WEIGHT[d.priority] * h;
    else if (p.objective === 'distance') value += d.weight * (km ?? 0);
    else if (p.objective === 'max-time') maxH = Math.max(maxH, h);
  }
  const cost = open.reduce((n2, i) => n2 + (p.candidates[i]?.cost ?? 0), 0);
  if (p.objective === 'max-time') value = maxH;
  if (p.objective === 'cost') value = cost;
  const share = p.requiredShare ?? (p.objective === 'coverage' ? 0 : 1);
  return { shortfall: Math.max(0, share * total - served), value, served, cost, assigned };
}

const better = (a: Score, b: Score): boolean => (Math.abs(a.shortfall - b.shortfall) > EPS ? a.shortfall < b.shortfall : a.value < b.value - EPS);
const withinBudget = (p: FacilityProblem, open: readonly number[]): boolean => p.budget === undefined || open.reduce((n, i) => n + (p.candidates[i]?.cost ?? 0), 0) <= p.budget + EPS;

function* combinations(n: number, k: number): Generator<number[]> {
  const idx = Array.from({ length: k }, (_, i) => i);
  if (k > n) return;
  for (;;) {
    yield idx.slice();
    let i = k - 1;
    while (i >= 0 && idx[i] === n - k + i) i--;
    if (i < 0) return;
    idx[i] = (idx[i] ?? 0) + 1;
    for (let j = i + 1; j < k; j++) idx[j] = (idx[j - 1] ?? 0) + 1;
  }
}
const choose = (n: number, k: number): number => { let r = 1; for (let i = 1; i <= k; i++) { r = (r * (n - k + i)) / i; if (r > 1e12) return Infinity; } return r; };

export function solveFacilityLocation(p: FacilityProblem): FacilitySolution {
  const errors = validateFacilityProblem(p);
  const empty = (notes: string[]): FacilitySolution => ({ feasible: false, selected: [], objective: p.objective, value: Infinity, shortfall: Infinity, servedShare: 0, cost: 0, assignment: {}, exact: false, method: 'none', evaluations: 0, notes });
  if (errors.length > 0) return empty(errors);
  const forced = p.candidates.flatMap((c, i) => (c.forced ? [i] : []));
  const free = p.candidates.flatMap((c, i) => (c.forced ? [] : [i]));
  const capacitated = p.candidates.some((c) => c.capacity !== null);
  const limit = p.enumerationLimit ?? 20000;
  let evaluations = 0;
  const score = (sel: readonly number[]): Score => { evaluations++; return evaluate(p, sel); };
  const total = p.demands.reduce((n, d) => n + d.weight, 0);
  const notes: string[] = [];
  let best: { sel: number[]; s: Score } | null = null;
  const offer = (sel: number[]): void => {
    if (!withinBudget(p, sel)) return;
    const s = score(sel);
    if (!best || better(s, best.s)) best = { sel: sel.slice(), s };
  };
  let exact = false;
  let method: string;
  if (p.objective === 'cost') {
    // cheapest set that serves the required share
    if (free.length <= 14 && 2 ** free.length <= limit * 8) {
      for (let mask = 0; mask < 2 ** free.length; mask++) {
        const sel = [...forced, ...free.filter((_, b) => (mask >> b) & 1)];
        if (!withinBudget(p, sel)) continue;
        const s = score(sel);
        if (s.shortfall > EPS) { if (!best || better(s, best.s)) best = { sel, s }; continue; }
        if (!best || best.s.shortfall > EPS || s.cost < best.s.cost - EPS) best = { sel, s };
      }
      exact = true; method = 'exhaustive enumeration of facility subsets';
    } else {
      const sel = forced.slice();
      let cur = score(sel);
      while (cur.shortfall > EPS) {
        let pick = -1; let pickRatio = -Infinity; let pickScore: Score | null = null;
        for (const i of free.filter((x) => !sel.includes(x))) {
          const trial = [...sel, i];
          if (!withinBudget(p, trial)) continue;
          const s = score(trial);
          const gain = cur.shortfall - s.shortfall;
          const ratio = gain / Math.max(p.candidates[i]?.cost ?? 0, 1e-6);
          if (gain > EPS && ratio > pickRatio + EPS) { pick = i; pickRatio = ratio; pickScore = s; }
        }
        if (pick < 0 || !pickScore) break;
        sel.push(pick); cur = pickScore;
      }
      if (cur.shortfall <= EPS) { // drop what is no longer needed, most expensive first
        for (const i of [...sel].filter((x) => !forced.includes(x)).sort((a, b) => (p.candidates[b]?.cost ?? 0) - (p.candidates[a]?.cost ?? 0) || a - b)) {
          const trial = sel.filter((x) => x !== i);
          if (score(trial).shortfall <= EPS) sel.splice(sel.indexOf(i), 1);
        }
      }
      offer(sel); method = 'greedy cost-effective addition with redundancy removal';
    }
  } else {
    const k = p.count - forced.length;
    if (choose(free.length, k) <= limit) {
      for (const c of combinations(free.length, k)) offer([...forced, ...c.map((x) => free[x] as number)]);
      exact = !capacitated; method = capacitated ? 'exhaustive enumeration of facility sets with greedy capacitated assignment' : 'exhaustive enumeration of facility sets';
    } else {
      const rand = mulberry32(p.seed ?? 1);
      const greedy = (): number[] => {
        const sel = forced.slice();
        while (sel.length < p.count) {
          let pick = -1; let pickScore: Score | null = null;
          for (const i of free.filter((x) => !sel.includes(x))) {
            const trial = [...sel, i];
            if (!withinBudget(p, trial)) continue;
            const s = score(trial);
            if (!pickScore || better(s, pickScore)) { pick = i; pickScore = s; }
          }
          if (pick < 0) break;
          sel.push(pick);
        }
        return sel;
      };
      const swap = (start: number[]): number[] => {
        let sel = start.slice();
        let cur = score(sel);
        for (let pass = 0; pass < 60; pass++) {
          let move: { at: number; i: number; s: Score } | null = null;
          for (const [at, out] of sel.entries()) {
            if (forced.includes(out)) continue;
            for (const i of free.filter((x) => !sel.includes(x))) {
              const trial = sel.map((x, q) => (q === at ? i : x));
              if (!withinBudget(p, trial)) continue;
              const s = score(trial);
              if (better(s, move?.s ?? cur)) move = { at, i, s };
            }
          }
          if (!move) break;
          sel = sel.map((x, q) => (q === move?.at ? move.i : x));
          cur = move.s;
        }
        return sel;
      };
      offer(swap(greedy()));
      for (let r = 0; r < (p.restarts ?? 4); r++) {
        const pool = free.slice();
        const sel = forced.slice();
        while (sel.length < p.count && pool.length > 0) sel.push(pool.splice(Math.floor(rand() * pool.length), 1)[0] as number);
        if (sel.length === p.count) offer(swap(sel));
      }
      method = `greedy addition, swap local search and ${p.restarts ?? 4} seeded restarts`;
    }
  }
  const found = best as { sel: number[]; s: Score } | null;
  if (!found) return { ...empty(['No selection fits the budget.']), evaluations };
  const sel = found.sel.slice().sort((a, b) => a - b);
  const s = found.s;
  const assignment: Record<string, string | null> = {};
  for (const [j, d] of p.demands.entries()) { const i = s.assigned[j]; assignment[d.id] = i === null || i === undefined ? null : (p.candidates[i]?.id ?? null); }
  if (s.shortfall > EPS) notes.push(`The requirement of ${(100 * (p.requiredShare ?? (p.objective === 'coverage' ? 0 : 1))).toFixed(0)} % served demand is not met; shortfall ${s.shortfall.toFixed(1)} weight units.`);
  if (!exact) notes.push('Heuristic result: no proof of optimality.');
  return {
    feasible: s.shortfall <= EPS, selected: sel.map((i) => p.candidates[i]?.id ?? ''), objective: p.objective, value: s.value, shortfall: s.shortfall,
    servedShare: total > 0 ? s.served / total : 1, cost: s.cost, assignment, exact, method, evaluations, notes,
  };
}
