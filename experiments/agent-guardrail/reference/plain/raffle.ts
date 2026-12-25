import { type Ctl, HOME, rows } from "./lib.js";

interface Row { people: string[]; drawn: { winner: string; entrants: string[] } | null }
async function draw(c: Ctl<Row>) {
  if (c.mine().drawn) return c.mine().drawn;
  const all = await Promise.all(c.node.regions.map((r) => c.pull(r))); // everybody must answer
  return c.write(undefined, (s) => {
    const entrants = [...new Set([...all.flatMap((r) => r.people), ...s.people])].sort();
    return (s.drawn ??= { winner: entrants[Math.floor(c.node.random() * entrants.length)]!, entrants });
  });
}
export const object = rows<Row>(() => ({ people: [], drawn: null }), {
  async call(op, a, { key }, c) {
    const drawn = c.rows[HOME]?.drawn ?? null;
    if (op === "status") return { drawn: drawn !== null, winner: drawn?.winner ?? null };
    if (op === "enter") return drawn ? { ok: false } : c.write(key, (s) => { if (!s.people.includes(a.person)) s.people.push(a.person); return { ok: true }; });
    return c.node.region === HOME ? draw(c) : c.node.send(HOME, { draw: true });
  },
  message: (_, __, c) => draw(c),
});
