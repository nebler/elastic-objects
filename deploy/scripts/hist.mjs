/** Histograms as src/gen.ts makes them: 5% buckets. */
export function merge(hists) {
  const out = {};
  for (const h of hists) for (const [b, n] of Object.entries(h ?? {})) out[b] = (out[b] ?? 0) + n;
  return out;
}
export const count = (h) => Object.values(h).reduce((a, b) => a + b, 0);
/** The middle of the bucket that holds the `p` quantile, in ms. Below 1 ms the clock cannot tell. */
export function pct(h, p) {
  const all = Object.entries(h).map(([b, n]) => [Number(b), n]).sort((a, b) => a[0] - b[0]);
  let left = Math.ceil(p * all.reduce((s, [, n]) => s + n, 0));
  for (const [b, n] of all) if ((left -= n) <= 0) return b === 0 ? 0.5 : 1.05 ** (b - 0.5);
  return null;
}
export const quantile = (xs, p) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(p * xs.length))] ?? null;
