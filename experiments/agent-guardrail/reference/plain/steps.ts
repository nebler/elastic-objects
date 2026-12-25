import { known, rows } from "./lib.js";

export const object = rows<Record<string, number>>(() => ({}), {
  async call(op, a, { key }, c) {
    if (op === "report") return c.write(key, (s) => { s[a.walker] = Math.max(s[a.walker] ?? 0, a.steps); return { ok: true }; });
    const best = (w: string) => Math.max(0, ...known(c).map((r) => r[w] ?? 0));
    if (op === "standing") return { steps: best(a.walker) };
    return { steps: [...new Set(known(c).flatMap((r) => Object.keys(r)))].reduce((n, w) => n + best(w), 0) };
  },
});
