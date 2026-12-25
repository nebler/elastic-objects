import { type Ctl, HOME, known, rows } from "./lib.js";

interface Row { tips: number; paid: number }
const payout = (key: string | undefined, c: Ctl<Row>) =>
  c.write(key, (s) => {
    // After a crash the others' tips are not known yet: then there is nothing to pay.
    const cents = Math.max(0, c.node.regions.reduce((n, r) => n + (r === HOME ? s.tips : (c.rows[r]?.tips ?? 0)), 0) - s.paid);
    s.paid += cents;
    return { cents };
  });
export const object = rows<Row>(() => ({ tips: 0, paid: 0 }), {
  async call(op, a, { key }, c) {
    if (op === "tip") return c.write(key, (s) => { s.tips += a.cents; return { ok: true }; });
    if (op === "jar") return { cents: Math.max(0, known(c).reduce((n, r) => n + r.tips - r.paid, 0)) };
    return c.node.region === HOME ? payout(key, c) : c.node.send(HOME, { key });
  },
  message: (_, m, c) => payout(m.key, c),
});
