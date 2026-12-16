/**
 * Empirical Pareto analysis of evaluated configurations (SPEC 5.15). All objectives are minimised: callers negate
 * quantities to maximise. The result is the non-dominated subset of the configurations that were evaluated; it is not a
 * complete mathematical Pareto frontier.
 */
export const dominates = (a: readonly number[], b: readonly number[]): boolean => {
  let strictly = false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i] ?? Infinity; const y = b[i] ?? Infinity;
    if (x > y) return false;
    if (x < y) strictly = true;
  }
  return strictly;
};
export interface ParetoPoint { id: string; values: readonly number[] }
/** Ids of the non-dominated points, in input order. Identical points do not dominate each other. */
export function nonDominated(points: readonly ParetoPoint[]): string[] {
  return points.filter((p) => !points.some((q) => q !== p && dominates(q.values, p.values))).map((p) => p.id);
}
/** Front index per point (0 = non-dominated), by repeated peeling. */
export function fronts(points: readonly ParetoPoint[]): Map<string, number> {
  const rank = new Map<string, number>();
  let rest = points.slice();
  for (let level = 0; rest.length > 0; level++) {
    const ids = new Set(nonDominated(rest));
    for (const id of ids) rank.set(id, level);
    rest = rest.filter((p) => !ids.has(p.id));
  }
  return rank;
}
