import type { Region } from "@kit/world";
import { type Ctl, type Share, give, known, rows, share, take, total } from "./lib.js";

interface Row { spaces: Share; given: number; used: Record<string, true> }
/** The region that gave out a pass decides about it. */
const leave = (pass: string, key: string | undefined, c: Ctl<Row>) =>
  c.write(key, (s) => {
    const n = Number(pass.split("/")[1]);
    if (!(n >= 1 && n <= s.given) || s.used[pass]) return { ok: false };
    s.used[pass] = true;
    s.spaces.put++;
    return { ok: true };
  });
export const object = rows<Row>((r, p) => ({ spaces: share(r, p.spaces), given: 0, used: {} }), {
  async call(op, a, { key }, c) {
    if (op === "free") return { spaces: total(known(c).map((r) => r.spaces)) };
    if (op === "enter") return take(c, key, { spaces: 1 }, (s) => ({ ok: true, pass: `${c.node.region}/${++s.given}` }), { ok: false });
    const [r] = a.pass.split("/") as [Region];
    if (!c.node.regions.includes(r)) return { ok: false };
    return r === c.node.region ? leave(a.pass, key, c) : c.node.send(r, { leave: a.pass, key });
  },
  message: (from, m, c) => (m.leave ? leave(m.leave, m.key, c) : give(c, from, m.need)),
});
