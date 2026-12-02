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
