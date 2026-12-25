import { type Share, give, known, rows, share, take, total } from "./lib.js";

export const object = rows<{ flour: Share; eggs: Share }>((r, p) => ({ flour: share(r, p.flour), eggs: share(r, p.eggs) }), {
  async call(op, a, { key }, c) {
    if (op === "pantry") return { flour: total(known(c).map((r) => r.flour)), eggs: total(known(c).map((r) => r.eggs)) };
    if (op === "deliver") return c.write(key, (s) => { s.flour.put += a.flour; s.eggs.put += a.eggs; return { ok: true }; });
    return take(c, key, { flour: a.flour, eggs: a.eggs }, () => ({ ok: true }), { ok: false });
  },
  message: (from, m, c) => give(c, from, m.need),
});
