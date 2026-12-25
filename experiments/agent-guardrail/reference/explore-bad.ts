/** Does `explore` find the eight deliberately wrong objects of reference/bad? Written after the runs, to see what the tool can catch here. */
import { explore } from "@elastic-objects/runtime/test";
import { object as badges } from "./bad/badges.js";
import { object as bakery } from "./bad/bakery.js";
import { object as callsigns } from "./bad/callsigns.js";
import { object as garage } from "./bad/garage.js";
import { object as poll } from "./bad/poll.js";
import { object as raffle } from "./bad/raffle.js";
import { object as steps } from "./bad/steps.js";
import { object as tipjar } from "./bad/tipjar.js";

type R = () => number;
const n = (r: R, k: number) => Math.floor(r() * k);
const who = (r: R) => ({ sign: `s${n(r, 2)}`, person: `p${n(r, 3)}` });
const badge = (r: R) => ({ badge: `b${n(r, 2)}` });
const none = () => ({});
const runs: Record<string, () => Promise<{ ok: boolean; failures: any[]; notes: any[] }>> = {
  bakery: () => explore(bakery, { params: { flour: 500, eggs: 6 }, calls: { bake: (r) => ({ flour: 50 + n(r, 250), eggs: 1 + n(r, 4) }), deliver: () => ({ flour: 100, eggs: 1 }) }, rule: (s) => s.flour.value() >= 0 && s.eggs.value() >= 0 }),
  steps: () => explore(steps, { params: {}, calls: { report: (r) => ({ walker: `w${n(r, 2)}`, steps: n(r, 500) }) } }),
  garage: () => explore(garage, { params: { spaces: 4 }, calls: { enter: () => ({ plate: "p" }), leave: (r) => ({ pass: `pass-${n(r, 5)}` }) } }),
  raffle: () => explore(raffle, { params: {}, calls: { enter: (r) => ({ person: `p${n(r, 5)}` }), draw: none } }),
  tipjar: () => explore(tipjar, { params: {}, calls: { tip: (r) => ({ cents: 1 + n(r, 500) }), payout: none }, rule: (s) => s.jar.value() >= 0 }),
  callsigns: () => explore(callsigns, { params: {}, calls: { claim: who, release: who } }),
  poll: () => explore(poll, { params: { options: ["a", "b"] }, calls: { vote: (r) => ({ pupil: `u${n(r, 3)}`, option: r() < 0.5 ? "a" : "b" }), close: none } }),
  badges: () => explore(badges, { params: {}, calls: { grant: badge, revoke: badge } }),
};
for (const [name, run] of Object.entries(runs)) {
  const r = await run();
  console.log(`${name}: ${r.ok ? "NOT FOUND" : "found"}; failures: ${r.failures.map((f) => `${f.kind} ${f.methods.join("+")}`).join(", ") || "none"}; notes: ${r.notes.map((f) => f.methods.join("+")).join(", ") || "none"}`);
}
