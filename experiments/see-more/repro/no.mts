/**
 * The shortest schedules for the open findings: each ends with a caller who is told
 * `ran: "no"` about a call that ran. Bundle and run: see README.md.
 */
import { defineCore } from "../work/runtime/src/core/define.js";
import { SimWorld, type SimOptions } from "../work/runtime/src/core/sim.js";

type S = { runs: Record<string, true>; n: number };
/** `note` is a merge, `count` is exclusive. Each run leaves "id@time". */
let bomb = 0;
const Def = defineCore<S, {}>({
  name: "R",
  state: () => ({ runs: {}, n: 0 }),
  join(a, b) {
    Object.assign(a.runs, b.runs);
    if (b.runs && Object.keys(b.runs).some((k) => k.startsWith("bad")) && bomb && --bomb === 0) throw new Error("a bug in join"); // half way: `runs` has changed
    a.n = Math.max(a.n, b.n ?? 0);
    return a;
  },
  read: {},
  merge: { note: (_s: S, a: { id: string }, c: any) => ({ runs: { [`${a.id}@${Math.round(c.now)}`]: true } }) as any },
  exclusive: { count: (s: S, a: { id: string }, c: any) => ({ result: s.n + 1, delta: { n: s.n + 1, runs: { [`${a.id}@${Math.round(c.now)}`]: true } } }) as any },
} as any);

/** The simulator as it was: whoever waits for a node that dies hears only that it crashed. */
class Old extends SimWorld {
  override crash(name: string, downMs?: number) {
    super.crash(name, downMs);
  }
}
let Sim: typeof SimWorld = SimWorld;
const world = (o: Partial<SimOptions> = {}, config: object = {}) => new Sim(Def, { seed: 1, jitter: 0, storageMs: 5, config: { retireAfterMs: 1e9, ...config } as any, ...o });
const told = (o: any) => (o.ok ? "ok" : `code: ${o.code}, ran: "${o.ran}", retryable: ${o.retryable}`);
const runs = async (w: SimWorld, id: string) => Object.keys(((await w.client.audit())!.state as S).runs).filter((k) => k.startsWith(`${id}@`)).length;

/** 1. A failed write whose text holds a code, as a store that several leaders share would throw it. */
async function code() {
  let fail = false;
  const w = world({ storageFault: ({ op }) => (fail && op === "write" ? ((fail = false), "[elastic:retired:no] somebody else leads") : false), rand: () => 0.9 });
  await w.run(async () => {
    await w.client.create({});
    fail = true;
    const first = await w.client.call("us-east", "note", { id: "a" });
    console.log(`1 code      ${Sim === Old ? "(old simulator) " : ""}note(a): ${told(first)}`);
    await w.clock.sleep(1000);
    console.log(`            in the state: ${await runs(w, "a")} time(s)`);
  });
}

/** 2. The author's join throws in one call. The host restarts the node with that call's error, and every other call there gets it. */
async function join() {
  const w = world({ storageMs: 50, rand: () => 0.001 }); // the write lands at once, and is confirmed 50 ms later
  await w.run(async () => {
    await w.client.create({});
    const a = w.client.call("us-east", "note", { id: "a" }); // runs, and waits until it is on the disk
    bomb = 2; // the runtime tries the join on a copy first: that one succeeds
    const b = w.client.call("us-east", "note", { id: "bad" });
    const [x, y] = await Promise.all([a, b]);
    console.log(`2 join      note(a): ${told(x)}; note(bad): ${told(y)}`);
    await w.clock.sleep(1000);
    console.log(`            in the state: a ${await runs(w, "a")} time(s), bad ${await runs(w, "bad")} time(s)`);
  });
}

/** 3. A repeat after `destroy`. */
async function gone() {
  let lose = false;
  const w = world({ fault: ({ method }) => (lose && method === "op" ? "reply" : null) });
  await w.run(async () => {
    await w.client.create({});
    lose = true;
    const x = await w.client.call("us-east", "count", { id: "a" }, { key: "k", timeoutMs: 100 });
    lose = false;
    const ran = await runs(w, "a");
    await w.client.destroy();
    const y = await w.client.call("us-east", "count", { id: "a" }, { key: "k" });
    console.log(`3 gone      count(a): ${told(x)}; it ran ${ran} time(s); destroy; the repeat: ${told(y)}`);
  });
}

/** 4. A step with a key in `sequence`: the answer is lost, and the repeat meets a leader that is moving. */
async function sequence() {
  let [lose, stuck] = [false, false];
  const w = world({ fault: ({ method }) => (method === "sequence" && lose ? "reply" : method === "activate" && stuck ? "request" : null) });
  await w.run(async () => {
    await w.client.create({});
    const steps = [{ op: "count", args: { id: "a" }, key: "k1" }, { op: "count", args: { id: "b" }, key: "k2" }];
    lose = true;
    const [x] = await w.client.sequence("us-east", steps);
    lose = false;
    const ran = await runs(w, "a");
    stuck = true;
    void w.client.moveLeader("eu").catch(() => {}); // `activate` is lost for 5 s: the leader holds every call at its gate
    await w.clock.sleep(500);
    void w.clock.sleep(5000).then(() => (stuck = false));
    const [y] = await w.client.sequence("us-east", steps);
    console.log(`4 sequence  count(a): ${told(x)}; it ran ${ran} time(s); the repeat: ${told(y)}`);
  });
}

/** 5. One message with `first: true` arrives twice. The node runs it, restarts, and cannot read its disk when the second one comes. */
async function twice() {
  let blind = false;
  const w = world({ storageFault: ({ op }) => op === "read" && blind });
  await w.run(async () => {
    await w.client.create({});
    const { name } = (await w.client.topology())!.leader;
    const message = { op: "note", args: { id: "a" }, origin: "us-east", key: "k", first: true };
    const x = await w.net.call<any>("us-east", name, "op", message);
    blind = true;
    w.crash(name, 0);
    const y = await w.net.call<any>("us-east", name, "op", message);
    blind = false;
    console.log(`5 twice     note(a): ${told(x)}; the same message again: ${told(y)}`);
  });
}

const all: Record<string, () => Promise<void>> = { code, old: async () => ((Sim = Old), await code(), void (Sim = SimWorld)), join, gone, sequence, twice };
for (const n of process.argv.length > 2 ? process.argv.slice(2) : Object.keys(all)) await all[n]!();
