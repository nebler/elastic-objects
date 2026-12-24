/** Build-time scales and tick formatting for the SVG charts (no runtime cost). */
export type Axis = {
  log?: boolean;
  domain: [number, number];
  ticks?: number[];
  label?: string;
  format?: (v: number) => string;
};

export function scale(ax: Axis, r0: number, r1: number): (v: number) => number {
  const [d0, d1] = ax.domain;
  if (ax.log) {
    const a = Math.log10(d0), b = Math.log10(d1);
    return (v) => r0 + ((Math.log10(Math.max(v, d0 * 1e-3)) - a) / (b - a)) * (r1 - r0);
  }
  return (v) => r0 + ((v - d0) / (d1 - d0)) * (r1 - r0);
}

export function short(v: number): string {
  if (v >= 1e6) return `${+(v / 1e6).toFixed(1)}M`;
  if (v >= 1e3) return `${+(v / 1e3).toFixed(1)}k`;
  if (v < 1 && v > 0) return `${+v.toFixed(3)}`;
  return `${+v.toFixed(1)}`;
}
