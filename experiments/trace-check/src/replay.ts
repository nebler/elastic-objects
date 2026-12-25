/**
 * Replays paths of the model against the real leaders and vaults, in the simulator. Every
 * message between a leader and a vault waits until the path says that it arrives. After
 * each step the vaults' tables and promises, and the answers that callers got, are compared
 * with the model. At the end the vaults crash, and what they read back is compared again.
 *
 *   tsx src/replay.ts [WORLD ...] [--sample 1000] [--seed 1] [--part 1/2] [--json file] [--first-failure]
 */
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { type World as Sim, failover, world } from "../build/src/world.js";
import { type Act, INIT, type Model, type World, ballot, committed, find, highest, misses, next, start } from "./model.js";
import { type Path, WORLDS, paths, sample } from "./paths.js";

const VAULTS = ["us-east", "us-west", "eu"];
const FAR = 1e9;

interface Message { n: string; inc: number; v: number; method: string; end: number; args: any; live: boolean; give(r: unknown): void; lose(): void; reply?: any; delivered: number }
interface Op { n: number; run: number; c: number; out: any }

/** The code cannot do what the path asks: it is narrower than the model there. */
class Declined extends Error {}
class Wrong extends Error {}

export class Replay {
  private sim: Sim;
  private w: World;
  private mail: Message[] = [];
  private gated = false;
  /** Code rows before the model's first row, minus one. */
  private offset = 0;
  /** By leader: the code's incarnation for each run of the model. */
  private incs: number[][];
  private ops: Op[] = [];
  private reads: { n: number; run: number; answered: boolean }[] = [];
  /** The network ran freely at the end, so the vaults are ahead of the model. */
  private settled = false;
  private names: string[];

  constructor(private m: Model, private path: Path) {
    this.w = start(m);
    this.incs = m.runs.map(() => []);
    this.incs[0][1] = 1;
    this.names = m.runs.map((_, n) => `Budget/1/leader/${VAULTS[m.names[n]]}/${m.gens[n] - 1}`);
    this.sim = world(1, {
      failover: failover({ leaseMs: FAR, heartbeatMs: FAR, ackMs: FAR, detectMs: FAR }), gossipMs: 1e7, idleGossipMs: 1e7, controlMs: 1e7,
      spawnOpsPerSec: FAR, leaderMinOpsPerSec: FAR, sleepAfterMs: 1e12, rpcTimeoutMs: FAR, opTimeoutMs: FAR, keys: { ttlMs: 1e13, max: 1000 },
    });
    // As the Durable Object host does: callers of a failed node see its error (`do.ts`, `fatal`).
    const { sim } = this;
    const crash = sim.crash.bind(sim);
    sim.crash = (name, down) => {
      const why = (sim as any).nodes.get(name)?.journal?.failure as Error | undefined;
      if (why) for (const reject of (sim as any).lives.get(name).kill) reject(new Error(why.message));
      crash(name, down);
    };
    const free = sim.net.call;
    sim.net.call = ((from: string, to: string, method: string, args: any) => {
      if (this.gated) return this.hold(to, method, args);
      void this.hold(to, method, args); // a message of the quiet time before can arrive again as well
      return free(from, to, method, args);
    }) as any;
  }

  private vault = (v: number) => this.sim.node(`Budget/vault/${VAULTS[v]}`) as any;
  private log = (v: number) => this.vault(v).logs.get("leader");
  private leader = (n: number) => this.sim.nodes.get(this.names[n]) as any;
  private wait = (ms: number) => this.sim.advance(ms);

  private hold(to: string, method: string, args: any): Promise<any> {
    const v = VAULTS.findIndex((r) => to === `Budget/vault/${r}`);
    if (v < 0 || !["promise", "install", "append"].includes(method)) return new Promise(() => {});
    const a = structuredClone(args);
    if (a.dry) return this.gated ? this.wouldYou(v, a) : Promise.resolve(); // changes nothing, so it need not wait
    return new Promise((give, lose) => {
      const x: Message = {
        n: a.b.name, inc: a.b.inc, v, method, args: a, live: true, delivered: 0, end: method === "install" ? a.i : (a.entries?.at(-1)?.i ?? -1),
        give: (r) => ((x.live = false), give(structuredClone(r))), lose: () => ((x.live = false), lose(new Error("sim: lost request"))),
      };
      this.mail.push(x);
    });
  }

  /**
   * The model leaves this round out. It changes nothing, so any answer to it is safe, and an old "yes" is
   * possible. Only "you have used this number before" is passed on, because the candidate learns from it.
   */
  private async wouldYou(v: number, a: any) {
    const r = await this.vault(v).handle("promise", a);
    return r.ok || (r.by?.name === a.b.name && r.by.inc >= a.b.inc) ? r : { ok: true, i: 0 };
  }

  private async deliver(x: Message): Promise<any> {
    x.delivered++;
    const p = this.vault(x.v).handle(x.method, structuredClone(x.args));
    let done = false;
    p.then(() => (done = true), () => (done = true));
    for (let i = 0; i < 10 && !done; i++) await this.wait(2);
    if (!done) throw new Wrong(`vault ${x.v} does not answer ${x.method}`);
    return (x.reply = await p);
  }
  /** The newest message that fits, one that the leader still waits for if there is one. */
  private pick(f: (x: Message) => boolean): Message | undefined {
    const all = this.mail.filter(f);
    return all.findLast((x) => x.live) ?? all.at(-1);
  }

  async run(): Promise<void> {
    const { sim } = this;
    await sim.run(() => sim.client.create({ units: 10 }));
    for (let i = 0; i < 50; i++) {
      await this.wait(200);
      const q = this.leader(0).deps.quorum;
      if (q.peers.every((p: any) => p.current && p.acked === q.index && !p.busy) && !this.leader(0).journal.hard) break;
    }
    this.offset = this.leader(0).deps.quorum.index - 1;
    this.gated = true;
    for (const x of this.mail) x.live = false;
    this.compare("at the start");
    for (let i = 0; i < this.path.acts.length; i++) {
      const last = i === this.path.acts.length - 1;
      await this.step(this.path.acts[i], this.path.acts.slice(i + 1), last ? this.path.last : "changes", last);
      if (!this.settled) this.compare(`after step ${i + 1}, ${JSON.stringify(this.path.acts[i])}`);
    }
    if (this.settled) return;
    for (let v = 0; v < 3; v++) sim.crash(`Budget/vault/${VAULTS[v]}`, 0), await this.wait(1);
    this.compare("after the vaults have restarted");
    await this.probe();
  }

  private async step(a: Act, rest: Act[], want: Path["last"], last: boolean) {
    const { m, w, sim } = this;
    const before = { tab: w.n[a[1]]?.tab, inc: w.n[a[1]]?.inc, old: w.n[a[1]]?.old[0]?.inc };
    // A refused step must leave the model as it is, so it is not done there.
    if (want !== "refused") {
      const why = next(m, w, a);
      if (why) throw new Error(`not a path of the model: ${why}`);
    }
    const n = a[1];
    const name = this.names[n];
    const inc = (run: number) => this.incs[n][run];
    switch (a[0]) {
      case "Ask": {
        for (let v = 0; v < 3; v++) {
          if (!m.reads) this.log(v).leaseUntil = 0; // no write may depend on a clock, so here they are all wrong
          this.vault(v).courted = null; // manners between candidates, which run out by themselves
        }
        for (const x of this.mail) if (x.n === name) x.live = false;
        const sent = this.mail.length;
        if (this.leader(n)) sim.crash(name), sim.restart(name);
        else void sim.node(name).wake!().catch(() => {});
        await this.wait(1);
        const asked = this.mail.slice(sent).filter((x) => x.n === name && x.method === "promise");
        if (!asked.length) throw new Declined("the candidate asks \"would you?\" first, and gives up");
        this.incs[n][w.n[n].inc] = asked[0].inc;
        return;
      }
      case "PromiseArrives":
      case "LatePromiseArrives": {
        const run = a[0] === "PromiseArrives" ? before.inc : before.old!;
        const x = this.pick((x) => x.n === name && x.inc === inc(run) && x.v === a[2] && x.method === "promise");
        if (!x) throw new Declined(`no such message was sent: ${a[0]}, ${want}`);
        return this.expect(await this.deliver(x), want, a);
      }
      case "Elected": {
        const sent = this.mail.length;
        for (const v of a[2]) {
          const x = this.mail.findLast((x) => x.n === name && x.inc === inc(w.n[n].inc) && x.v === v && x.method === "promise" && x.reply?.ok);
          if (!x) throw new Declined("no such message was sent");
          if (x.live) x.give(x.reply);
        }
        await this.wait(1);
        const first = this.mail.slice(sent).filter((x) => x.n === name && x.method === "install");
        if (first.length !== 3) throw new Wrong(`the elected leader writes to ${first.length} vaults`);
        for (const x of first) this.sameTable(new Map(Object.entries(x.args.kv)), x.end, w.n[n].tab, "the new leader's first table");
        return;
      }
      case "WriteArrives":
      case "LateWriteArrives": {
        const [, , v, k] = a;
        const late = a[0] === "LateWriteArrives";
        const run = late ? before.old! : before.inc;
        const x = this.pick((x) => x.n === name && x.inc === inc(run) && x.v === v && x.method !== "promise" && x.end === k + this.offset);
        if (!x) throw new Declined(`no such message was sent: ${a[0]}, ${want}`);
        this.expect(await this.deliver(x), want, a);
        // The leader hears of it, unless its process is gone. It may send the next rows at once.
        if (!late && want !== "refused" && x.live) x.give(x.reply), await this.wait(1), await this.refresh(n, rest);
        return;
      }
      case "CallArrives": {
        this.call(n, a[2]);
        await this.wait(6);
        return this.refresh(n, rest);
      }
      case "Answer": {
        const op = this.ops.findLast((o) => o.n === n && o.run === w.n[n].inc && o.c === a[2]);
        if (op) return this.answered(op);
        if (!last) return; // asked again only at the end: a successor writes a checkpoint first, which the model leaves out
        const again = this.call(n, a[2]);
        await this.carry(() => again.out);
        this.settled = true;
        if (again.out?.ok === false) {
          this.toldNo(again);
          throw new Declined("a successor must write a row before it answers a repeated call");
        }
        return this.answered(again);
      }
      case "LeaseEnds": {
        // The vault's clock has run on. By then every leader has stopped counting: that is the bound on clock rates.
        this.log(a[1]).leaseUntil = 0;
        for (let o = 0; o < this.names.length; o++) this.uncount(o, a[1]);
        return;
      }
      case "StopsCounting":
        return this.uncount(n, a[2]);
      case "LeaseCounts":
        return; // the code counts from the moment that the confirmation arrives
      case "ReadThenAsk": {
        // This leader misses an acknowledged call, so whatever it answers would be wrong.
        const read = { n, run: w.n[n].inc, answered: false };
        this.reads.push(read);
        this.leader(n).handle("op", { op: "refuse", args: { id: "x" }, origin: VAULTS[0] }).then((r: any) => (read.answered = r?.code === "threw"), () => {});
        return this.wait(3);
      }
      case "ConfirmedAfter": {
        for (let k = 0; k < 2; k++) {
          const x = this.mail.findLast((x) => x.live && x.n === name && x.v === a[2] && x.method !== "promise");
          if (!x) break;
          if (x.end > this.log(a[2]).acc.i || this.log(a[2]).acc.b.name !== name) throw new Declined("the question to the vault carries rows as well");
          x.give(await this.deliver(x));
          await this.wait(1);
        }
        return;
      }
      default:
        throw new Declined(`no replay for ${a[0]}`);
    }
  }

  /** Never "did not run" about a call that the newest leader has. */
  private toldNo(o: Op) {
    const { w, m } = this;
    const told = /\[elastic:[a-z_]+:(no|unknown)\]/.exec(String(o.out.error ?? o.out.detail ?? ""))?.[1] ?? o.out.ran;
    const top = highest(m, w);
    // A call with a key may have run again at another leader. Then its first attempt really did not run.
    const elsewhere = this.ops.some((x) => x.c === o.c && x.n !== o.n);
    if (told === "no" && top?.tab.includes(o.c) && (w.ack[o.c] || (top.n !== o.n && !elsewhere))) throw new Wrong("a caller is told that its call did not run, and the next leader has it");
  }

  private uncount(n: number, v: number) {
    const p = this.leader(n)?.deps.quorum.peers[v];
    if (p) p.sentOk = -Infinity;
  }

  private expect(r: any, want: Path["last"], a: Act) {
    if (want === "refused" ? r.ok : !r.ok) throw new Wrong(`${JSON.stringify(a)}: the vault says ${r.ok ? "yes" : "no"}, the model ${want === "refused" ? "no" : "yes"}`);
  }

  private call(n: number, c: number): Op {
    const op: Op = { n, run: this.w.n[n].inc, c, out: null };
    this.ops.push(op);
    const args = { op: "bump", args: { id: `bump${c}` }, origin: VAULTS[0], ...(c === 1 ? { key: "k1" } : {}) };
    const { kill } = (this.sim as any).lives.get(this.names[n]);
    new Promise((ok, no) => (kill.add(no), this.leader(n).handle("op", args).then(ok, no))).then((r) => (op.out = r), (e) => (op.out = { ok: false, error: String(e) }));
    return op;
  }

  /** The one message that a leader has under way to each vault should carry what the path needs next. */
  private async refresh(n: number, rest: Act[]) {
    const { w } = this;
    const nd = w.n[n];
    const end = nd.tab.length + this.offset;
    const until = rest.findIndex((x) => x[0] === "Ask" && x[1] === n);
    const mine = until < 0 ? rest : rest.slice(0, until);
    for (let v = 0; v < 3; v++) {
      const x = this.mail.findLast((x) => x.live && x.n === this.names[n] && x.v === v && x.method !== "promise");
      if (!x || x.end >= end) continue;
      const next = mine.find((y) => y[0] === "WriteArrives" && y[1] === n && y[2] === v)?.[3];
      const late = rest.some((y) => y[0] === "LateWriteArrives" && y[1] === n && y[2] === v && y[3] + this.offset === end);
      if (next !== undefined ? next + this.offset !== end : !late) continue;
      x.lose();
      for (let i = 0; i < 25 && !this.mail.some((y) => y.live && y.n === x.n && y.v === v && y.end === end); i++) await this.wait(50);
    }
  }

  /** Let the network work normally until `done`. */
  private async carry(done: () => unknown) {
    for (let i = 0; i < 40 && !done(); i++) {
      for (const x of this.mail.filter((x) => x.live)) x.give(await this.deliver(x));
      await this.wait(5);
    }
  }

  private answered(op: Op) {
    if (!op.out) throw new Wrong(`call ${op.c} is confirmed, and its caller has no answer`);
    const t = this.w.n[op.n].tab;
    const value = t.slice(0, find(t, op.c)).filter((r) => r !== INIT).length;
    if (!op.out.ok || op.out.value !== value) throw new Wrong(`call ${op.c} is answered ${JSON.stringify(op.out)}, and not ${value}`);
  }

  private sameTable(kv: Map<string, any>, i: number, tab: readonly number[], where: string) {
    const ids = new Set([...kv.values()].flatMap((r) => (typeof r?.data === "string" ? [...r.data.matchAll(/"id":"bump(\d+)"/g)].map((x: any) => Number(x[1])) : [])));
    const want = tab.filter((r) => r !== INIT);
    if ((tab.length ? tab.length + this.offset : 0) !== i || ids.size !== want.length || want.some((c) => !ids.has(c))) throw new Wrong(`${where}: ${i - this.offset} rows with calls ${[...ids]}; the model has ${tab.length} with ${want}`);
  }

  private compare(when: string) {
    const { w, m } = this;
    const code = (b: number) => {
      if (!b) return "none";
      const n = m.runs.findIndex((_, i) => ballot(m.epochs[i], m.gens[i], 0, m.names[i]) === b - (Math.floor(b / 64) % 16384) * 64);
      return `${this.names[n]}#${this.incs[n][Math.floor(b / 64) % 16384]}`;
    };
    const real = (b: any) => (b ? `${b.name}#${b.inc}` : "none");
    w.v.forEach((x, v) => {
      const l = this.log(v);
      if (real(l.promised) !== code(x.promised)) throw new Wrong(`${when}: vault ${v} has promised ${real(l.promised)}, in the model ${code(x.promised)}`);
      if (real(l.acc?.b) !== code(x.acc)) throw new Wrong(`${when}: vault ${v} has rows of ${real(l.acc?.b)}, in the model ${code(x.acc)}`);
      this.sameTable(l.kv, l.acc?.i ?? 0, x.tab, `${when}: vault ${v}`);
    });
    if (this.reads.some((r) => r.answered)) throw new Wrong(`${when}: a refusal misses an acknowledged call`);
    for (const o of this.ops) {
      if (!o.out?.ok || o.run !== w.n[o.n].inc) continue;
      const p = find(w.n[o.n].tab, o.c);
      if (!p || !committed(w, o.n, p)) throw new Wrong(`${when}: call ${o.c} is answered before a majority has it`);
    }
  }

  /**
   * After the path. With leases: each leader is asked for a refusal, which writes nothing. It must know every
   * acknowledged call, or not answer. Then each leader hears what the vaults say to its messages, and a caller
   * must not be told "did not run" about a row that some vault has.
   */
  private async probe() {
    const { w, m } = this;
    for (let n = 0; n < w.n.length; n++) {
      if (w.n[n].phase !== "Leading" || !this.leader(n)) continue;
      if (m.reads) {
        let out: any = null;
        const stale = misses(w, n);
        void this.leader(n).handle("op", { op: "refuse", args: { id: "x" }, origin: VAULTS[0] }).then((r: any) => (out = r), () => {});
        await this.wait(6);
        for (const x of this.mail.filter((x) => x.live && x.n === this.names[n])) if (!out) x.give(await this.deliver(x)), await this.wait(3);
        if (stale && out?.code === "threw") throw new Wrong(`leader ${n} answers "${out.detail}" although it misses an acknowledged call`);
      }
      for (const x of this.mail.filter((x) => x.live && x.n === this.names[n] && x.method !== "promise")) x.give(await this.deliver(x)), await this.wait(3);
      for (const o of this.ops) if (o.n === n && o.out && !o.out.ok) this.toldNo(o);
    }
  }
}
export async function replay(m: Model, p: Path): Promise<{ result: "same" | "declined" | "WRONG"; why: string }> {
  try {
    await new Replay(m, p).run();
    return { result: "same", why: "" };
  } catch (e) {
    if (e instanceof Declined) return { result: "declined", why: e.message };
    return { result: "WRONG", why: e instanceof Wrong ? e.message : ((e as Error).stack ?? String(e)).slice(0, 400) };
  }
}

/** Texts without the numbers, so that one cause is one line. */
export const cause = (why: string) => why.replace(/after step \d+, \[[^\]]*\]+/, "after a step").replace(/\["?\w+"?[^:]*\]:/, (s) => `${/\w+/.exec(s)![0]}:`).replace(/Budget\S*#\d+/g, "X").replace(/\b\d+\b/g, "N");

if (/replay\.(ts|mjs)$/.test(process.argv[1] ?? "")) {
  const { values: v, positionals } = parseArgs({ allowPositionals: true, options: { sample: { type: "string", default: "1000" }, seed: { type: "string", default: "1" }, part: { type: "string", default: "1/1" }, json: { type: "string" }, "first-failure": { type: "boolean" }, known: { type: "boolean" } } });
  const [part, of] = v.part!.split("/").map(Number);
  const sum: Record<string, any> = {};
  for (const name of positionals.length ? positionals : Object.keys(WORLDS)) {
    const all = paths(WORLDS[name]);
    const chosen = sample(all.paths, Number(v.sample), Number(v.seed)).filter((_, i) => i % of === part - 1);
    const s = (sum[name] = { states: all.states, edges: all.edges, tests: all.paths.length, run: 0, same: 0, declined: {} as Record<string, number>, wrong: {} as Record<string, { times: number; shortest: Path; why: string }> });
    for (const p of chosen) {
      const r = await replay(WORLDS[name], p);
      s.run++;
      if (r.result === "same") s.same++;
      else if (r.result === "declined") s.declined[r.why] = (s.declined[r.why] ?? 0) + 1;
      else {
        const k = cause(r.why);
        const x = (s.wrong[k] ??= { times: 0, shortest: p, why: r.why });
        x.times++;
        if (p.acts.length < x.shortest.acts.length) (x.shortest = p), (x.why = r.why);
        // The one difference that the unchanged code has is not news (see the report).
        if (v["first-failure"] && !r.why.startsWith("a caller is told that")) {
          console.log(`${name}: ${r.why}`);
          process.exit(1);
        }
      }
    }
  }
  const text = JSON.stringify(sum, null, 1);
  if (v.json) writeFileSync(v.json, text);
  else console.log(text);
}
