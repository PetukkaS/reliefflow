export function fmtHours(hours: number): string {
  if (!Number.isFinite(hours)) return 'n/a';
  const totalMin = Math.round(hours * 60);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return h > 0 ? `${h} h ${String(m).padStart(2, '0')} min` : `${m} min`;
}

export function fmtClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
}

export const fmtKm = (km: number): string => `${km.toFixed(1)} km`;
export const fmtPct = (ratio: number | null): string => (ratio === null ? 'N/A' : `${(ratio * 100).toFixed(0)} %`);
export const fmtNum = (n: number, digits = 0): string => n.toLocaleString('en', { maximumFractionDigits: digits });

const POINTS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'] as const;
const ARROWS = ['↑', '↗', '→', '↘', '↓', '↙', '←', '↖'] as const;
const pointOf = (bearingDeg: number): number => Math.round((((bearingDeg % 360) + 360) % 360) / 45) % 8;
/** Compass direction of a heading in degrees, e.g. "north-east". */
export const compass = (bearingDeg: number): string => POINTS[pointOf(bearingDeg)] as string;
export const arrowOf = (bearingDeg: number): string => ARROWS[pointOf(bearingDeg)] as string;

/** One-line description of a road condition: kind, road, speed factor and direction. */
export const conditionText = (c: { kind: string; name: string; factor: number; bearingDeg: number | null }): string =>
  `${c.name} · speed × ${c.factor} · ${c.bearingDeg === null ? 'both directions' : `${arrowOf(c.bearingDeg)} towards ${compass(c.bearingDeg)}`}`;
