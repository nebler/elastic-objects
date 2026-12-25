/**
 * Follows one recorded run of the real core with the model of `model.ts`, and says where
 * the core did something that the model does not allow.
 *
 * What stands for what:
 *  - a leader is a slot; each of its ballots is a run (`Ask`);
 *  - a row is one commit of the leader's journal, whatever it carries. The checker looks
 *    into the row for the ids of the exclusive calls (`bump`) that it holds;
 *  - a vault's change happens when it is on the vault's disk, not when it is in memory;
 *  - "the lease ended at this vault" is not recorded. The checker infers it when the vault
 *    promises to somebody else, and from then on no leader may count on that lease.
 * Each vault table is also compared by content with the table that the model says is there.
 */
import { type Act, INIT, type Model, type World, ballotOf, brokenBy, committed, freshNode, freshVault, highest, misses, model, next } from "./model.js";

interface CodeBallot { epoch: number; gen: number; inc: number; name: string }
export type Event = { t: string; at?: number } & Record<string, any>;
export interface Finding {
  /** What kind of difference it is: the same words for the same cause. */
  kind: string;
  detail: string;
  /** Position in the run, and the virtual time. */
  event: number;
  at: number;
}
interface Item { t: string; b: CodeBallot; i: number; dirty: boolean; leased: boolean; d: number }

/** Differences that the checker can step over. Everything else ends the run. */
export type Allowance = "reused ballot" | "late promise of a ballot that lost";

/** An order-free digest of a table: every journal row has a number of its own. */
export function digest(kv: Map<string, any>): number {
  let h = 0;
  for (const [k, v] of kv) {
    const s = `${k}|${typeof v === "object" && v ? `${v.lsn}|${v.parts}|${v.data.length}|${v.data.slice(0, 40)}|${v.data.slice(-60)}` : v}`;
    let x = 2166136261;
    for (let i = 0; i < s.length; i++) x = Math.imul(x ^ s.charCodeAt(i), 16777619);
    h = (h + (x >>> 0)) >>> 0;
  }
  return h;
}

export class Checker {
  findings: Finding[] = [];
  /** How often each step of the model was seen. */
  seen: Record<string, number> = {};
  /** Situations inside a step that say more than its name. */
  notes: Record<string, number> = {};
  stopped = false;
  events = 0;
  private m: Model;
  w: World;
  private slots = new Map<string, number>();
  private vaults = new Map<string, number>();
  private queue: Item[][] = [];
  private saving: number[] = [];
  private votes = new Map<number, Set<number>>();
  private rows = new Map<number, { d: number; ids: Map<string, number> }>();
  private nextRow = 100;
  private held: Map<string, number>[] = [];
  private renewals = new Map<string, { missed: boolean; after: Set<number> }>();
  private told = new Map<string, number>();
  private at = 0;

  constructor(vaults: string[], private allow: Set<Allowance> = new Set(), readonly log?: string[]) {
    this.m = model({ epochs: [], gens: [], names: [], runs: [], calls: 0, rows: Infinity, reads: true, old: Infinity, fold: false });
    this.w = { v: vaults.map(() => freshVault(0)), n: [], ack: [], sent: 0, denied: 0, wrong: "" };
    vaults.forEach((v, i) => (this.vaults.set(v, i), (this.queue[i] = []), (this.saving[i] = 0)));
  }

  private find(kind: string, detail: string, go = false) {
    this.findings.push({ kind, detail, event: this.events, at: this.at });
    if (!go) this.stopped = true;
  }
  private note(k: string) {
    this.notes[k] = (this.notes[k] ?? 0) + 1;
  }
  /** Do a step of the model, or report that it is not allowed. */
  private step(a: Act, kind: string): boolean {
    const why = next(this.m, this.w, a);
    if (why) return this.find(kind, `${JSON.stringify(a)}: ${why}`), false;
    this.seen[a[0]] = (this.seen[a[0]] ?? 0) + 1;
    this.log?.push(`    ${JSON.stringify(a)}`);
    const bad = brokenBy({ ...this.m, calls: 0 }, { ...this.w, ack: [] });
    if (bad) this.find(bad, JSON.stringify(a));
    return !this.stopped;
  }

  private slot(node: string, b: CodeBallot): number {
    let n = this.slots.get(node);
    if (n === undefined) {
      this.slots.set(node, (n = this.slots.size));
      this.m.epochs.push(b.epoch);
      this.m.gens.push(b.gen);
      this.m.names.push(n + 1);
      this.m.runs.push(Infinity);
      this.w.n.push(freshNode());
      this.held.push(new Map());
      for (const x of this.w.v) x.got.push(false), x.heard.push(0), x.shown.push([]), x.acked.push(0), x.counted.push(false), x.after.push(false);
    }
    return n;
  }

  /** Give the checker the next event of the run. */
  on(e: Event) {
    if (this.stopped) return;
    this.events++;
    this.at = e.at ?? 0;
    if (this.log) this.log.push(`${this.at.toFixed(0)} ${e.t} ${e.node ?? ""} ${e.b ? `gen ${e.b.gen} inc ${e.b.inc}` : ""} ${e.vault ?? ""} ${e.i ?? ""}`);
    const { w } = this;
    switch (e.t) {
      case "ask": {
        const n = this.slot(e.node, e.b);
        const nd = w.n[n];
        this.votes.set(n, new Set());
        // Numbers it only heard of in a refusal were never used, so skipping them is nothing new.
        if (e.b.inc > nd.inc + 1) nd.elected && nd.old.unshift({ inc: nd.inc, base: nd.base, tab: nd.tab }), (nd.elected = false), (nd.inc = e.b.inc - 1);
        if (e.b.inc === nd.inc + 1) return void this.step(["Ask", n], "ask");
        this.find("reused ballot", `${e.node} asks as incarnation ${e.b.inc}, and has used ${nd.inc} before`, this.allow.has("reused ballot"));
        if (this.stopped) return;
        if (nd.elected) nd.old.unshift({ inc: nd.inc, base: nd.base, tab: nd.tab });
        nd.inc = e.b.inc - 1;
        nd.elected = false;
        this.step(["Ask", n], "ask");
        return;
      }
      case "promised":
        this.votes.get(this.slots.get(e.node)!)!.add(this.vaults.get(e.vault)!);
        return;
      case "elected": {
        const n = this.slots.get(e.node)!;
        if (w.n[n].old.some((o) => o.inc === e.b.inc)) return this.find("one ballot is elected twice", `${e.node} inc ${e.b.inc}`);
        if (!this.step(["Elected", n, [...this.votes.get(n)!]], "an election that the model refuses")) return;
        const t = w.n[n].tab;
        const d = digest(e.kv);
        if (t.length !== e.i || (t.length && this.rows.get(t.at(-1)!)!.d !== d)) return this.find("the new leader starts from another table", `${e.i} rows in the code, ${t.length} in the model`);
        this.held[n] = new Map(t.flatMap((r) => [...this.rows.get(r)!.ids.keys()].map((id) => [id, r] as const)));
        if (n > 0 && t.length) this.note("a successor starts from its predecessor's table");
        return;
      }
      case "wrote": {
        const n = this.slots.get(e.node)!;
        const nd = w.n[n];
        const ids = new Map<string, number>();
        const twice: string[] = [];
        for (const [key, v] of Object.entries<any>(e.rows)) {
          if (typeof v?.data !== "string") continue;
          const inRow = new Set<string>();
          for (const [, value, id] of v.data.matchAll(/"n":(\d+),"id":"(bump\d+)"/g)) {
            if (inRow.has(id) || (!key.startsWith("j/ckpt") && this.held[n].has(id))) twice.push(id);
            inRow.add(id);
            if (!this.held[n].has(id)) ids.set(id, Number(value));
          }
        }
        if (twice.length) return this.find("a call was applied twice", twice.join());
        const had = nd.tab.length;
        if (e.i !== had + 1) return this.find("a row has another number", `${e.i} in the code, ${had + 1} in the model`);
        const row = had ? this.nextRow++ : INIT;
        this.rows.set(row, { d: digest(e.kv), ids });
        if (had) {
          if (!committed(w, n, had)) this.note("a row is written before the one before it is confirmed");
          if (!this.step(["CallArrives", n, row], "a write that the model refuses")) return;
        } else {
          if (nd.phase !== "Leading") return this.find("a write that the model refuses", "it does not lead");
          nd.tab = [row];
          this.seen.InitArrives = (this.seen.InitArrives ?? 0) + 1;
        }
        for (const id of ids.keys()) this.held[n].set(id, row);
        return;
      }
      case "acked": {
        const n = this.slots.get(e.node)!;
        const x = w.v[this.vaults.get(e.vault)!];
        if (w.n[n].inc === e.b.inc && w.n[n].phase === "Leading" && x.acked[n] < e.i) this.find("a leader counts a confirmation that is not on disk", `${e.vault} has confirmed ${x.acked[n]}, the leader counts ${e.i}`);
        return;
      }
      case "v.promise":
      case "v.write":
      case "v.release": {
        const v = this.vaults.get(e.node)!;
        this.queue[v].push({ t: e.t, b: e.b, i: e.i, dirty: e.dirty, leased: e.leased, d: digest(e.kv) });
        this.drain(v);
        return;
      }
      case "v.saves": {
        const v = this.vaults.get(e.node)!;
        this.saving[v] = this.queue[v].length;
        return;
      }
      case "landed":
      case "crash": {
        const v = this.vaults.get(e.node);
        if (v !== undefined) {
          if (e.t === "crash") {
            if (this.queue[v].length) this.note("a vault crashes with changes that are not on disk");
            this.queue[v] = [];
          } else {
            const todo = this.saving[v];
            for (let i = 0; i < todo && !this.stopped; i++) this.apply(v, this.queue[v].shift()!);
          }
          this.saving[v] = 0;
          this.drain(v);
        }
        return;
      }
      case "refused": {
        const n = this.slots.get(e.node)!;
        if (w.n[n].phase === "Leading") this.step(["Refused", n], "a leader gives up although nobody has taken over");
        return;
      }
      case "gaveBack": {
        const n = this.slots.get(e.node);
        if (n !== undefined) w.v.forEach((x, v) => x.counted[n] && this.step(["StopsCounting", n, v], "lease"));
        return;
      }
      case "lease": {
        const n = this.slots.get(e.node)!;
        const on = new Set(e.vaults.map((v: string) => this.vaults.get(v)!));
        for (let v = 0; v < w.v.length; v++) {
          if (on.has(v) ? !this.step(["LeaseCounts", n, v], "a leader counts on a lease that is over") : w.v[v].counted[n] && !this.step(["StopsCounting", n, v], "lease")) return;
        }
        if (on.size < Math.floor(w.v.length / 2) + 1) return this.find("an answer without a lease", `${on.size} vaults`);
        this.seen.Read = (this.seen.Read ?? 0) + 1;
        if (misses(w, n)) this.find("a read or refusal misses an acknowledged call", e.node);
        return;
      }
      case "renew": {
        const n = this.slots.get(e.node)!;
        this.seen.ReadThenAsk = (this.seen.ReadThenAsk ?? 0) + 1;
        const missed = misses(w, n);
        if (missed) this.note("a leader that misses an acknowledged call asks for confirmation");
        this.renewals.set(`${n}/${e.b.inc}/${e.id}`, { missed, after: new Set() });
        return;
      }
      case "renewed": {
        const n = this.slots.get(e.node)!;
        const r = this.renewals.get(`${n}/${e.b.inc}/${e.id}`);
        if (!r) return;
        this.seen.ReadAnswered = (this.seen.ReadAnswered ?? 0) + 1;
        if (r.after.size < Math.floor(w.v.length / 2) + 1) this.find("a round trip that no majority made", `${r.after.size} vaults`);
        else if (r.missed) this.find("a read or refusal misses an acknowledged call", `${e.node}, after a round trip`);
        return;
      }
      case "reply": {
        const n = this.slots.get(e.node);
        const id = e.msg?.args?.id as string | undefined;
        if (n === undefined || e.method !== "op" || e.msg.op !== "bump" || !e.out?.ok) return;
        const row = this.held[n].get(id!);
        // A leader that was replaced passes calls on, and brings back what the other one said.
        if (w.n[n].phase !== "Leading" || row === undefined) {
          if (![...this.rows].some(([r, x]) => x.ids.has(id!) && w.ack[r])) this.find("an answer from nowhere", `${e.node} answers ${id}, and no leader has acknowledged it`);
          return;
        }
        if (this.rows.get(row)!.ids.get(id!) !== e.out.value) return this.find("the answer is not what the row says", `${id}: ${e.out.value} and ${this.rows.get(row)!.ids.get(id!)}`);
        if (w.n[n].base >= w.n[n].tab.indexOf(row) + 1) this.note("a successor answers a call that its predecessor ran");
        this.step(["Answer", n, row], "an answer that the model refuses");
        return;
      }
      case "told":
        // The model never says "did not run" about a call whose row it has written.
        if (e.op === "bump" && !e.out.ok && e.out.ran === "no") this.told.set(e.id, this.events);
        return;
    }
  }

  /** Changes that needed no write count as soon as everything before them is on disk. */
  private drain(v: number) {
    while (!this.stopped && !this.saving[v] && this.queue[v].length && !this.queue[v][0].dirty) this.apply(v, this.queue[v].shift()!);
  }

  private apply(v: number, e: Item) {
    const { w, m } = this;
    const x = w.v[v];
    const n = this.slots.get(e.b.name)!;
    const nd = w.n[n];
    const present = nd.inc === e.b.inc;
    if (e.t === "v.promise") {
      const b = ballotOf(m, n, e.b.inc);
      if (x.leased && x.acc && x.acc % 64 !== b % 64) {
        w.n.forEach((_, o) => x.counted[o] && this.step(["StopsCounting", o, v], "lease"));
        if (!this.step(["LeaseEnds", v], "lease")) return;
      }
      if (present) return void this.step(["PromiseArrives", n, v], "a promise that the model refuses");
      const which = nd.old.findIndex((o) => o.inc === e.b.inc);
      if (which < 0) this.find("late promise of a ballot that lost", `incarnation ${e.b.inc} of ${e.b.name} was never elected, and is promised after ${nd.inc} has asked`, this.allow.has("late promise of a ballot that lost"));
      if (this.stopped) return;
      // The model lets only the latest elected ballot arrive late. The rule at the vault is the same.
      const keep = nd.old;
      nd.old = [{ inc: e.b.inc, base: 0, tab: [] }];
      this.step(["LatePromiseArrives", n, v], "a promise that the model refuses");
      nd.old = keep;
      return;
    }
    // After a restart the code may ask again under a number that an earlier process was elected with.
    const which = present && nd.elected ? -1 : nd.old.findIndex((o) => o.inc === e.b.inc);
    if (present && nd.elected) {
      if (!this.step(["WriteArrives", n, v, e.i], "a vault takes a write that the model refuses")) return;
      for (const [k, r] of this.renewals) if (k.startsWith(`${n}/${nd.inc}/`)) r.after.add(v);
    } else if (which >= 0) {
      if (e.i > nd.old[which].tab.length) this.note("rows of a later ballot arrive under an earlier one");
      if (!this.step(["LateWriteArrives", n, v, e.i, which], "a vault takes a write that the model refuses")) return;
    } else return this.find("a write under a ballot that was never elected", `${e.b.name} inc ${e.b.inc}`);
    const t = x.tab;
    if (t.length !== e.i || (t.length && this.rows.get(t.at(-1)!)!.d !== e.d)) this.find("a vault holds another table than the model", `${e.i} rows in the code, ${t.length} in the model`);
    // Giving the lease back is a write as well: the message may carry rows.
    // Leaders that were replaced stop on their own clocks, which is not recorded; the one that gives it back must have stopped.
    if (e.t === "v.release" && !e.leased) w.n.forEach((_, o) => o !== n && x.counted[o] && this.step(["StopsCounting", o, v], "lease"));
    if (e.t === "v.release" && !e.leased) this.step(["LeaseEnds", v], "a vault ends a lease that its leader counts on");
  }

  /** At the end: was a caller told "did not run" about a call that did? */
  finish() {
    if (this.stopped) return;
    const top = highest(this.m, this.w);
    if (!top) return;
    const there = new Set(top.tab.flatMap((r) => [...this.rows.get(r)!.ids.keys()]));
    for (const [id, event] of this.told) if (there.has(id)) this.findings.push({ kind: "a caller was told that its call did not run, and it did", detail: id, event, at: this.at });
    for (const r of Object.keys(this.w.ack).map(Number)) if (this.w.ack[r] && top.tab[this.w.ack[r] - 1] !== r) this.findings.push({ kind: "an acknowledged call is lost", detail: `row ${r}`, event: this.events, at: this.at });
  }
}
