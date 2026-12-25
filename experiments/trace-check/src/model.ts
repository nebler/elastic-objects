/**
 * The failover protocol as a step-checker: a port of
 * `experiments/blood-failover/src/failover_model.blood` (and `vault.blood`), without
 * the end of a life, the units and the "sent" mark. Same names, same rules, same order.
 *
 * Two users: `explore.ts` visits every state of a small world, which must give the
 * same numbers as the Blood model; `check.ts` follows one recorded run of the real code.
 * So nothing here has a size limit, and `next` changes the world in place.
 */

/** Packed as in Blood, with room for long runs: epoch, generation, incarnation, name. */
export type Ballot = number;
const [G, I, N] = [2 ** 28, 2 ** 14, 2 ** 6];
export const ballot = (epoch: number, gen: number, inc: number, name: number): Ballot => epoch * G * 64 + gen * I * 64 + inc * N + name;
export const epoch = (b: Ballot) => Math.floor(b / (G * 64));
export const gen = (b: Ballot) => Math.floor(b / (I * 64)) % (G / I);
export const inc = (b: Ballot) => Math.floor(b / N) % (I * 64 / N);
export const name = (b: Ballot) => b % N;
/** The name does not count. */
export const newer = (a: Ballot, b: Ballot) => Math.floor(a / N) > Math.floor(b / N);
export const outranks = (b: Ballot, a: Ballot): boolean =>
  a === 0 || epoch(b) > epoch(a) || (epoch(b) === epoch(a) && (gen(b) > gen(a) || (gen(b) === gen(a) && name(b) === name(a) && inc(b) > inc(a))));

/** Rows, oldest first. In small worlds 1, 2 and 3 are calls. A list is never changed in place. */
export type Table = readonly number[];
export const INIT = 9;
const cut = (t: Table, n: number): Table => (n >= t.length ? t : t.slice(0, n));
/** Counted from 1; 0 if it is not there. */
export const find = (t: Table, row: number) => t.indexOf(row) + 1;
const same = (a: Table, b: Table) => a === b || (a.length === b.length && a.every((x, i) => x === b[i]));

export interface Vault {
  promised: Ballot;
  acc: Ballot;
  tab: Table;
  leased: boolean;
  /** By leader. */
  got: boolean[];
  heard: Ballot[];
  shown: Table[];
  acked: number[];
  counted: boolean[];
  after: boolean[];
}
export interface Node {
  phase: "Down" | "Asking" | "Leading" | "Closed";
  inc: number;
  elected: boolean;
  base: number;
  tab: Table;
  /** Elected ballots before: their messages may still arrive. Blood keeps one (`Model.old`). */
  old: { inc: number; base: number; tab: Table }[];
  reading: boolean;
  /** With `reuse`: how often it has started, and the highest number that it has used. */
  asks?: number;
  used?: number;
  /** The highest number that a former process has used. */
  dead?: number;
}
export interface World {
  v: Vault[];
  n: Node[];
  /** Calls, by row (small worlds only). */
  ack: number[];
  sent: number;
  denied: number;
  wrong: "" | "StaleRead" | "OldLeaderWrote" | "TwoAnswers" | "ElectedTwice";
}
export interface Model {
  epochs: number[];
  gens: number[];
  names: number[];
  runs: number[];
  calls: number;
  rows: number;
  reads: boolean;
  /** How many ballots per leader are remembered besides the present one. */
  old: number;
  bug: "" | "StaleSync" | "SaysNo";
  fold: boolean;
  /**
   * What the code does in a narrower way than the design: a leader puts a row into its
   * table only when the rows before are confirmed. For making tests (`replay.ts`), not for checking.
   */
  oneInFlight?: boolean;
  /**
   * What the recorded runs showed: a restarted leader does not know which numbers it has used. It begins
   * again with incarnation 1, and learns from a refusal. Not in the Blood model.
   */
  reuse?: boolean;
}
export const model = (o: Partial<Model> = {}): Model => ({
  epochs: [1, 1, 1], gens: [1, 2, 2], names: [0, 1, 2], runs: [2, 1], calls: 2, rows: 4, reads: false, old: 1, bug: "", fold: true, ...o,
});

export type Act =
  /** `Learns` and `DeadPromise` (a promise that a former process asked for, of this incarnation) only with `reuse`. */
  | ["Learns", number]
  | ["DeadPromise", number, number, number]
  | ["Ask" | "Refused" | "Read" | "ReadThenAsk" | "ReadAnswered", number]
  | ["PromiseArrives" | "LatePromiseArrives" | "LeaseCounts" | "StopsCounting" | "ConfirmedAfter", number, number]
  /** Leader, and the vaults whose promises it uses. Blood names the one that it leaves out. */
  | ["Elected", number, number[]]
  | ["WriteArrives", number, number, number]
  /** Leader, vault, rows, and which of the older ballots (0: the latest). */
  | ["LateWriteArrives", number, number, number, number]
  | ["LeaseEnds", number]
  | ["CallArrives" | "Answer", number, number];

export const ballotOf = (m: Model, n: number, i: number) => ballot(m.epochs[n], m.gens[n], i, m.names[n]);
export const now = (m: Model, w: World, n: number) => ballotOf(m, n, w.n[n].inc);
const majority = (w: World) => Math.floor(w.v.length / 2) + 1;
export const committed = (w: World, n: number, p: number) => w.v.filter((x) => x.acked[n] >= p).length >= majority(w);
export const counts = (w: World, n: number) => w.v.filter((x) => x.counted[n]).length;
const serving = (w: World, n: number) => w.n[n].phase === "Leading" && w.n[n].tab.includes(INIT);
/** Some call was acknowledged that this leader's table does not have. */
export const misses = (w: World, n: number) => w.ack.some((p, c) => p > 0 && !w.n[n].tab.includes(c));

function promise(x: Vault, b: Ballot): string {
  if (!outranks(b, x.promised)) return "the vault has promised as much or more";
  if (x.leased && x.acc !== 0 && name(x.acc) !== name(b) && epoch(x.acc) === epoch(b)) return "somebody else's lease runs";
  x.promised = b;
  return "";
}
/** `install` and `append`: afterwards the vault has the first `k` rows of `t`, or more. */
function write(m: Model, x: Vault, b: Ballot, t: Table, k: number): string {
  if (x.promised !== b && !outranks(b, x.promised)) return "the vault has promised a higher ballot";
  if (x.acc !== b) (x.leased = false), (x.tab = cut(t, k));
  else if (x.tab.length < k) x.tab = cut(t, k);
  x.promised = x.acc = b;
  if (m.reads) x.leased = true;
  return "";
}
function forget(x: Vault, n: number) {
  x.got[n] = x.counted[n] = x.after[n] = false;
  x.heard[n] = x.acked[n] = 0;
  x.shown[n] = [];
}

/** Do one step. Returns why the model does not allow it, or "". After a refusal the world is spoilt: copy it first. */
export function next(m: Model, w: World, a: Act): string {
  const kind = a[0];
  const n = a[1];
  const nd = w.n[n];
  switch (kind) {
    case "Ask":
      if ((m.reuse ? (nd.asks ?? 0) : nd.inc) >= m.runs[n]) return "no more runs";
      if (nd.elected) nd.old = [{ inc: nd.inc, base: nd.base, tab: nd.tab }, ...nd.old].slice(0, m.old);
      nd.phase = "Asking";
      if (m.reuse) (nd.asks = (nd.asks ?? 0) + 1), (nd.inc = 1), (nd.dead = nd.used ?? 0), (nd.used = Math.max(nd.used ?? 0, 1));
      else nd.inc++;
      nd.elected = nd.reading = false;
      nd.base = 0;
      nd.tab = [];
      for (const x of w.v) forget(x, n);
      return "";
    case "Learns": {
      if (nd.phase !== "Asking") return "it is not asking";
      const b = now(m, w, n);
      const higher = Math.max(0, ...w.v.map((x) => (name(x.promised) === name(b) && gen(x.promised) === gen(b) ? inc(x.promised) : 0)));
      if (higher < nd.inc) return "no vault has seen this number";
      if (higher >= 4) return "enough for a small world";
      nd.inc = higher + 1;
      nd.used = Math.max(nd.used!, nd.inc);
      for (const x of w.v) forget(x, n);
      return "";
    }
    case "DeadPromise":
      if (a[3] > (nd.dead ?? 0)) return "no such process";
      return promise(w.v[a[2]], ballotOf(m, n, a[3]));
    case "PromiseArrives": {
      const x = w.v[a[2]];
      if (nd.inc === 0) return "it has not asked";
      const { acc, tab } = x;
      const no = promise(x, now(m, w, n));
      if (no) return no;
      if (nd.phase === "Asking") (x.got[n] = true), (x.heard[n] = acc), (x.shown[n] = tab);
      return "";
    }
    case "LatePromiseArrives":
      if (!nd.old.length) return "it had no ballot before";
      return promise(w.v[a[2]], ballotOf(m, n, nd.old[0].inc));
    case "Elected": {
      if (nd.phase !== "Asking") return "it is not asking";
      const votes = a[2];
      if (votes.some((i) => !w.v[i].got[n])) return "it counts a promise that no vault gave";
      if (votes.length < majority(w)) return "no majority has promised";
      let acc = 0;
      let tab: Table = [];
      let first = true;
      for (const i of votes) {
        const [a2, t2] = [w.v[i].heard[n], w.v[i].shown[n]];
        if (a2 === 0 || epoch(a2) < m.epochs[n]) continue;
        if (first || newer(a2, acc) || (Math.floor(a2 / N) === Math.floor(acc / N) && t2.length > tab.length)) (acc = a2), (tab = t2), (first = false);
      }
      if (nd.old.some((o) => o.inc === nd.inc)) w.wrong = "ElectedTwice";
      nd.phase = "Leading";
      nd.elected = true;
      nd.tab = tab;
      nd.base = tab.length;
      for (const x of w.v) forget(x, n);
      return "";
    }
    case "WriteArrives": {
      const [, , i, k] = a;
      const x = w.v[i];
      if (!nd.elected) return "it was not elected";
      if (k < nd.base || k > nd.tab.length) return "it never had a table of this length under this ballot";
      const had = x.acked[n];
      const was = committed(w, n, Math.max(had + 1, k));
      const no = write(m, x, now(m, w, n), nd.tab, k);
      if (no) return no;
      const has = x.tab.length;
      if (nd.phase === "Leading" && has > had) {
        x.acked[n] = has;
        if (has > nd.base && !was && committed(w, n, has)) {
          for (let o = 0; o < w.n.length; o++) {
            if (w.n[o].elected && m.epochs[o] === m.epochs[n] && newer(now(m, w, o), now(m, w, n)) && !same(cut(w.n[o].tab, has), cut(nd.tab, has))) w.wrong = "OldLeaderWrote";
          }
        }
      }
      return "";
    }
    case "LateWriteArrives": {
      const [, , i, k, which] = a;
      const old = nd.old[which];
      if (!old) return "it had no ballot before";
      const b = ballotOf(m, n, old.inc);
      // Only a process that ran again because nobody confirmed its first table is still there to do this.
      if (m.bug === "StaleSync" && nd.elected && old.tab.length === old.base && k > old.base && k <= nd.tab.length) return write(m, w.v[i], b, nd.tab, k);
      if (k < old.base || k > old.tab.length) return "it never had a table of this length under this ballot";
      return write(m, w.v[i], b, old.tab, k);
    }
    case "Refused": {
      if (nd.phase !== "Leading") return "it does not lead";
      const b = now(m, w, n);
      const lost = w.v.filter((x) => x.promised !== b && !outranks(b, x.promised)).length;
      const gone = w.v.some((x) => newer(x.acc, b) || epoch(x.promised) > m.epochs[n]);
      if (!gone && lost < majority(w)) return "nobody has taken over";
      nd.phase = "Closed";
      nd.reading = false;
      for (const x of w.v) forget(x, n);
      if (m.bug === "SaysNo") for (let c = 2; c <= m.calls; c++) if (find(nd.tab, c) > nd.base && !w.ack[c]) w.denied |= 1 << c;
      return "";
    }
    case "CallArrives": {
      const c = a[2];
      if (!serving(w, n)) return "it does not serve";
      if (m.oneInFlight && !committed(w, n, nd.tab.length)) return "the row before is not confirmed";
      if (c <= m.calls && c >= 2) {
        if (w.sent & (1 << c)) return "a call without a key arrives once";
        w.sent |= 1 << c;
      }
      if (nd.tab.includes(c)) return "its table has this call";
      if (nd.tab.length >= m.rows) return "no room";
      nd.tab = [...nd.tab, c];
      return "";
    }
    case "Answer": {
      const c = a[2];
      const p = find(nd.tab, c);
      if (nd.phase !== "Leading") return "it does not lead";
      if (p === 0) return "its table does not have this call";
      if (c >= 2 && c <= m.calls && p <= nd.base) return "its caller waits at another leader";
      if (!committed(w, n, p)) return "no majority has confirmed this row";
      if (w.ack[c] && w.ack[c] !== p) w.wrong = "TwoAnswers";
      w.ack[c] = p;
      return "";
    }
    case "LeaseCounts": {
      const x = w.v[a[2]];
      if (!m.reads || nd.phase !== "Leading") return "it does not lead";
      if (x.acc !== now(m, w, n)) return "this vault does not have its ballot";
      if (!x.leased) return "this vault's lease is over";
      x.counted[n] = true;
      return "";
    }
    case "StopsCounting":
      w.v[a[2]].counted[n] = false;
      return "";
    case "LeaseEnds": {
      const x = w.v[a[1]];
      if (x.counted.some(Boolean)) return "a leader still counts on it";
      x.leased = false;
      return "";
    }
    case "Read":
      // Only the answer that can be wrong is of interest.
      if (!m.reads || !serving(w, n)) return "it does not serve";
      if (counts(w, n) < majority(w)) return "it has no lease";
      if (!misses(w, n)) return "nothing is missing";
      w.wrong = "StaleRead";
      return "";
    case "ReadThenAsk":
      if (!m.reads || !serving(w, n) || nd.reading) return "it does not serve";
      if (counts(w, n) >= majority(w)) return "it has a lease";
      if (!misses(w, n)) return "nothing is missing";
      nd.reading = true;
      for (const x of w.v) x.after[n] = false;
      return "";
    case "ConfirmedAfter": {
      if (!nd.reading || nd.phase !== "Leading") return "it asks nothing";
      const x = w.v[a[2]];
      const no = write(m, x, now(m, w, n), nd.tab, nd.base);
      if (no) return no;
      x.after[n] = true;
      return "";
    }
    case "ReadAnswered":
      if (!nd.reading || w.v.filter((x) => x.after[n]).length < majority(w)) return "no majority has confirmed since";
      w.wrong = "StaleRead";
      return "";
  }
}

export const freshVault = (nodes: number): Vault => ({
  promised: 0, acc: 0, tab: [], leased: false,
  got: Array(nodes).fill(false), heard: Array(nodes).fill(0), shown: Array(nodes).fill([]), acked: Array(nodes).fill(0), counted: Array(nodes).fill(false), after: Array(nodes).fill(false),
});
export const freshNode = (): Node => ({ phase: "Down", inc: 0, elected: false, base: 0, tab: [], old: [], reading: false });

export function start(m: Model): World {
  const nodes = m.runs.length;
  const b = ballotOf(m, 0, 1);
  const v = [0, 1, 2].map(() => {
    const x = freshVault(nodes);
    x.promised = x.acc = b;
    x.tab = [INIT];
    x.acked[0] = 1;
    x.leased = m.reads;
    return x;
  });
  const n = m.runs.map(freshNode);
  n[0] = { phase: "Leading", inc: 1, elected: true, base: 1, tab: [INIT], old: [], reading: false, ...(m.reuse ? { asks: 1, used: 1 } : {}) };
  return { v, n, ack: Array(m.calls + 1).fill(0), sent: 0, denied: 0, wrong: "" };
}
export const copy = (w: World): World => ({
  ...w, ack: [...w.ack],
  v: w.v.map((x) => ({ ...x, got: [...x.got], heard: [...x.heard], shown: [...x.shown], acked: [...x.acked], counted: [...x.counted], after: [...x.after] })),
  n: w.n.map((x) => ({ ...x, old: x.old })),
});

/** The newest elected ballot of a life, and its table. The ballots before a restart count too. */
export function highest(m: Model, w: World, e = 1): { n: number; b: Ballot; tab: Table; now: boolean } | null {
  let best: { n: number; b: Ballot; tab: Table; now: boolean } | null = null;
  w.n.forEach((nd, n) => {
    if (m.epochs[n] !== e) return;
    for (const o of nd.old) {
      const b = ballotOf(m, n, o.inc);
      if (newer(b, best?.b ?? 0)) best = { n, b, tab: o.tab, now: false };
    }
    if (nd.elected && newer(now(m, w, n), best?.b ?? 0)) best = { n, b: now(m, w, n), tab: nd.tab, now: true };
  });
  return best;
}

/** `broken_by`, as far as it speaks of what is ported. */
export function brokenBy(m: Model, w: World): string {
  if (w.wrong === "StaleRead") return "a read or refusal misses an acknowledged call";
  if (w.wrong === "OldLeaderWrote") return "an old leader committed a row that its successor does not have";
  if (w.wrong === "TwoAnswers") return "one call got two different answers";
  if (w.wrong === "ElectedTwice") return "one ballot was elected twice";
  const top = highest(m, w);
  if (!top) return "";
  for (let c = 1; c < w.ack.length; c++) {
    if (w.ack[c] && top.tab[w.ack[c] - 1] !== c) return "an acknowledged call is lost";
    if (top.tab.indexOf(c) !== top.tab.lastIndexOf(c)) return "a call was applied twice";
    if (w.denied & (1 << c) && top.tab.includes(c) && top.now && committed(w, top.n, find(top.tab, c))) return "a caller was told that its call did not run, and it did";
  }
  return "";
}

/** Every step that is offered in this state, in the order of the Blood model. The caller drops those that change nothing. */
export function* offered(m: Model, w: World): Generator<Act> {
  for (let n = 0; n < w.n.length; n++) {
    const nd = w.n[n];
    yield ["Ask", n];
    if (m.reuse) {
      yield ["Learns", n];
      for (let i = 0; i < 3; i++) for (let k = 1; k <= (nd.dead ?? 0); k++) yield ["DeadPromise", n, i, k];
      for (let o = 1; o < nd.old.length; o++) for (let i = 0; i < 3; i++) for (let k = 0; k <= nd.old[o].tab.length; k++) yield ["LateWriteArrives", n, i, k, o];
    }
    if (m.bug === "SaysNo") yield ["Refused", n];
    yield ["Read", n];
    yield ["ReadThenAsk", n];
    yield ["ReadAnswered", n];
    const got = [0, 1, 2].filter((i) => w.v[i].got[n]);
    for (const without of got) yield ["Elected", n, got.filter((i) => i !== without)];
    yield ["Elected", n, got];
    for (let c = 1; c <= m.calls; c++) {
      yield ["CallArrives", n, c];
      yield ["Answer", n, c];
    }
    for (let i = 0; i < 3; i++) {
      yield ["PromiseArrives", n, i];
      yield ["LatePromiseArrives", n, i];
      for (let k = 0; k <= nd.tab.length; k++) yield ["WriteArrives", n, i, k];
      if (nd.old.length) for (let k = 0; k <= Math.max(nd.old[0].tab.length, m.bug === "StaleSync" ? nd.tab.length : 0); k++) yield ["LateWriteArrives", n, i, k, 0];
      if (m.reads) {
        yield ["LeaseCounts", n, i];
        yield ["StopsCounting", n, i];
        yield ["ConfirmedAfter", n, i];
      }
    }
  }
  if (m.reads) for (let i = 0; i < 3; i++) yield ["LeaseEnds", i];
}

// ── keys ───────────────────────────────────────────────────────────────────

const vkey = (x: Vault) => `${x.promised},${x.acc},${+x.leased},${x.tab.join(".")}|${x.got.map(Number).join("")}|${x.heard}|${x.shown.map((t) => t.join(".")).join("/")}|${x.acked}|${x.counted.map(Number).join("")}|${x.after.map(Number).join("")}`;
/** Equal for equal states; with `fold`, also for states that differ only in the order of the vaults. */
export function keyOf(m: Model, w: World): string {
  const v = w.v.map(vkey);
  if (m.fold) v.sort();
  return `${v.join(";")}#${w.n.map((x) => `${x.phase[0]}${x.inc},${+x.elected},${x.base},${x.tab.join(".")},${x.old.map((o) => `${o.inc}:${o.base}:${o.tab.join(".")}`).join("/")},${+x.reading}${m.reuse ? `,${x.asks},${x.used},${x.dead ?? 0}` : ""}`).join(";")}#${w.ack},${w.sent},${w.denied},${w.wrong}`;
}
