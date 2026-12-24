// Mock backend implementing demo/CONTRACT.md with fake but plausible dynamics,
// so the dashboard and load generator can be developed without the real Worker.
//
//   bun run demo/load/mock-server.ts            # :8787
//   PORT=8790 bun run demo/load/mock-server.ts
//
// plain:   one actor in us-east. ~1000 ops/s of service capacity; requests queue,
//          and once the queue holds >250 ms of work it answers "overloaded".
// elastic: per-region copies (each ~700 ops/s) spawned/retired by load; buys are
//          served from per-region escrow shares, borrowing from the richest region
//          when a share runs dry; the leader migrates toward exclusive traffic.
// Both modes never oversell: a ticket is only issued after decrementing a share > 0.

import { REGIONS, type Region } from "./lib.ts";

type Mode = "plain" | "elastic";

const RTT: Record<string, number> = {
  "us-east|us-west": 65, "us-east|eu": 75, "us-east|asia": 150, "us-east|sa": 115,
  "us-west|eu": 140, "us-west|asia": 105, "us-west|sa": 175,
  "eu|asia": 210, "eu|sa": 190, "asia|sa": 260,
};
const rtt = (a: Region, b: Region) => (a === b ? 2 : RTT[`${a}|${b}`] ?? RTT[`${b}|${a}`]);
const jitter = (ms: number) => ms * (1 + Math.random() * 0.1);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const isRegion = (r: unknown): r is Region => typeof r === "string" && (REGIONS as readonly string[]).includes(r);

const HOME: Region = "us-east";
const PLAIN_CAP = 1000; // ops/s
const COPY_CAP = 700; // ops/s per elastic copy
const MAX_COPIES = 8;
const MAX_QUEUE_MS = 250; // plain sheds beyond this much queued work
const ELASTIC_MAX_QUEUE_MS = 400; // copies absorb a bit more while new copies boot
const BOOT_MS = 400;

interface Ev { t: number; kind: "spawn" | "retire" | "leader_move" | "borrow"; region: Region; detail: string }

class Window {
  // 250 ms buckets, 1 s window
  b: { t: number; read: number; merge: number; exclusive: number; err: number; lat: number[]; byRegion: Record<string, number>; exclByRegion: Record<string, number> }[] = [];
  cur(now = Date.now()) {
    const t = now - (now % 250);
    let x = this.b[this.b.length - 1];
    if (!x || x.t !== t) {
      x = { t, read: 0, merge: 0, exclusive: 0, err: 0, lat: [], byRegion: {}, exclByRegion: {} };
      this.b.push(x);
      if (this.b.length > 12) this.b.shift();
    }
    return x;
  }
  recent(ms = 1000) {
    const now = Date.now();
    const cur = now - (now % 250);
    return this.b.filter((x) => x.t < cur && x.t >= cur - ms);
  }
}

class Sale {
  mode: Mode;
  tickets = 10000;
  sold = 0;
  joined = 0;
  buyers = new Map<string, number>();
  ticketIds = new Set<string>();
  duplicateTickets = 0;
  leader: Region = HOME;
  copies: Record<Region, number>;
  booting: Record<Region, number>; // copies spawned but not yet serving
  shares: Partial<Record<Region, number>> = {};
  nextFree: Record<Region, number>; // queue horizon per serving region (epoch ms)
  events: Ev[] = [];
  win = new Window();
  snapshot = { remaining: 10000, at: Date.now() };
  leaderPull: Partial<Record<Region, number>> = {};
  lastLeaderMove = 0;
  lastRetire: Partial<Record<Region, number>> = {};
  lastSpawn: Partial<Record<Region, number>> = {};

  constructor(mode: Mode) {
    this.mode = mode;
    this.copies = Object.fromEntries(REGIONS.map((r) => [r, 0])) as Record<Region, number>;
    this.booting = { ...this.copies };
    this.nextFree = Object.fromEntries(REGIONS.map((r) => [r, 0])) as Record<Region, number>;
    this.reset(10000);
  }

  reset(tickets: number) {
    this.tickets = tickets;
    this.sold = 0;
    this.joined = 0;
    this.buyers.clear();
    this.ticketIds.clear();
    this.duplicateTickets = 0;
    this.events = [];
    this.win = new Window();
    this.leader = HOME;
    for (const r of REGIONS) {
      this.copies[r] = 0;
      this.booting[r] = 0;
      this.nextFree[r] = 0;
    }
    this.copies[HOME] = 1;
    this.shares = {};
    if (this.mode === "elastic") {
      // escrow: split stock evenly across regions
      const per = Math.floor(tickets / REGIONS.length);
      REGIONS.forEach((r, i) => (this.shares[r] = i === 0 ? tickets - per * (REGIONS.length - 1) : per));
    }
    this.snapshot = { remaining: tickets, at: Date.now() };
    this.leaderPull = {};
    this.lastLeaderMove = Date.now();
  }

  remaining() {
    if (this.mode === "plain") return this.tickets - this.sold;
    return REGIONS.reduce((s, r) => s + (this.shares[r] ?? 0), 0);
  }

  event(kind: Ev["kind"], region: Region, detail: string) {
    this.events.push({ t: Date.now(), kind, region, detail });
    if (this.events.length > 60) this.events.shift();
  }

  /** Region whose copies serve a client in `from`. */
  servingRegion(from: Region): Region {
    if (this.mode === "plain") return HOME;
    if (this.copies[from] > 0) return from;
    let best: Region = this.leader;
    for (const r of REGIONS) if (this.copies[r] > 0 && rtt(from, r) < rtt(from, best)) best = r;
    return best;
  }

  /** Reserve service time; returns queue delay in ms, or null if overloaded. */
  admit(at: Region, costMs: number): number | null {
    const cap = this.mode === "plain" ? PLAIN_CAP : Math.max(1, this.copies[at]) * COPY_CAP;
    const service = (1000 / cap) * costMs;
    const now = Date.now();
    const start = Math.max(now, this.nextFree[at]);
    const wait = start - now;
    if (wait > (this.mode === "plain" ? MAX_QUEUE_MS : ELASTIC_MAX_QUEUE_MS)) return null;
    this.nextFree[at] = start + service;
    return wait + service;
  }

  record(kind: "read" | "merge" | "exclusive" | "err", region: Region, latency: number) {
    const b = this.win.cur();
    b[kind]++;
    b.lat.push(latency);
    b.byRegion[region] = (b.byRegion[region] ?? 0) + 1;
    if (kind === "exclusive") b.exclByRegion[region] = (b.exclByRegion[region] ?? 0) + 1;
  }

  async op(kind: "read" | "merge" | "exclusive", from: Region, fn: (at: Region) => Promise<number> | number) {
    const at = this.servingRegion(from);
    const net = jitter(rtt(from, at));
    const q = this.admit(at, kind === "exclusive" ? 1.6 : kind === "merge" ? 1.0 : 0.9);
    if (q === null) {
      await sleep(net);
      this.record("err", from, net);
      return null;
    }
    const extra = await fn(at);
    const total = net + q + extra;
    await sleep(total);
    this.record(kind, from, total);
    return at;
  }

  buyLocal(at: Region, userId: string): { ok: true; ticketId: string } | { ok: false; reason: "sold_out" } {
    if (this.mode === "plain") {
      if (this.sold >= this.tickets) return { ok: false, reason: "sold_out" };
    } else {
      if ((this.shares[at] ?? 0) <= 0) return { ok: false, reason: "sold_out" };
      this.shares[at]!--;
    }
    this.sold++;
    const ticketId = `T-${this.mode[0]}-${this.sold.toString().padStart(6, "0")}`;
    if (this.ticketIds.has(ticketId)) this.duplicateTickets++;
    this.ticketIds.add(ticketId);
    this.buyers.set(userId, (this.buyers.get(userId) ?? 0) + 1);
    return { ok: true, ticketId };
  }

  /** Elastic: top up an empty share by borrowing from the richest region. Returns extra latency. */
  borrow(at: Region): number {
    let donor: Region | null = null;
    for (const r of REGIONS) if (r !== at && (this.shares[r] ?? 0) > 0 && (!donor || this.shares[r]! > this.shares[donor]!)) donor = r;
    if (!donor) return 0;
    const recent = this.win.recent(1000).reduce((s, b) => s + (b.exclByRegion[at] ?? 0), 0);
    const have = this.shares[donor]!;
    const want = Math.max(50, Math.ceil(recent * 1.5));
    const amt = have <= 20 ? have : Math.min(Math.ceil(have / 2), want);
    this.shares[donor] = have - amt;
    this.shares[at] = (this.shares[at] ?? 0) + amt;
    this.event("borrow", at, `${amt} from ${donor}`);
    this.leaderPull[at] = (this.leaderPull[at] ?? 0) + 5;
    return jitter(rtt(at, donor));
  }

  /** 4 Hz control loop: snapshots, autoscaling, leader placement. */
  control() {
    const now = Date.now();
    this.snapshot = { remaining: this.remaining(), at: now };
    if (this.mode !== "elastic") return;
    const recent = this.win.recent(1000);
    const load: Record<string, number> = {};
    const excl: Record<string, number> = {};
    for (const b of recent) {
      for (const [r, n] of Object.entries(b.byRegion)) load[r] = (load[r] ?? 0) + n;
      for (const [r, n] of Object.entries(b.exclByRegion)) excl[r] = (excl[r] ?? 0) + n;
    }
    // react to the newest complete bucket too (x4 = per second), so spikes spawn copies fast
    const last = recent[recent.length - 1];
    if (last) for (const [r, n] of Object.entries(last.byRegion)) load[r] = Math.max(load[r] ?? 0, n * 4);
    for (const r of REGIONS) {
      const want = Math.min(MAX_COPIES, Math.max(r === this.leader ? 1 : 0, Math.ceil((load[r] ?? 0) / (COPY_CAP * 0.65))));
      const have = this.copies[r] + this.booting[r];
      if (want > have) {
        const add = Math.min(4, want - have);
        this.booting[r] += add;
        this.lastSpawn[r] = now;
        for (let i = 0; i < add; i++) this.event("spawn", r, `copy ${have + i + 1}`);
        setTimeout(() => {
          this.booting[r] = Math.max(0, this.booting[r] - add);
          this.copies[r] += add;
        }, BOOT_MS);
      } else if (
        // hysteresis: only retire when the remaining copies would still sit under ~45% load
        want < this.copies[r] &&
        (load[r] ?? 0) < (this.copies[r] - 1) * COPY_CAP * 0.45 &&
        now - (this.lastRetire[r] ?? 0) > 1500 &&
        now - (this.lastSpawn[r] ?? 0) > 3000
      ) {
        this.copies[r]--;
        this.lastRetire[r] = now;
        this.event("retire", r, `copy ${this.copies[r] + 1}`);
      }
    }
    // leader follows exclusive traffic (with hysteresis + cooldown)
    for (const r of REGIONS) this.leaderPull[r] = (this.leaderPull[r] ?? 0) * 0.8 + (excl[r] ?? 0);
    let top = this.leader;
    for (const r of REGIONS) if (this.leaderPull[r]! > this.leaderPull[top]!) top = r;
    if (top !== this.leader && this.leaderPull[top]! > 1.4 * (this.leaderPull[this.leader] ?? 0) + 5 && now - this.lastLeaderMove > 4000) {
      const from = this.leader;
      this.leader = top;
      this.lastLeaderMove = now;
      if (this.copies[top] === 0) {
        this.copies[top] = 1;
        this.event("spawn", top, "leader copy");
      }
      this.event("leader_move", top, `from ${from}`);
    }
  }

  stats() {
    const recent = this.win.recent(1000);
    const sum = (k: "read" | "merge" | "exclusive" | "err") => recent.reduce((s, b) => s + b[k], 0);
    const lat = this.win.recent(2000).flatMap((b) => b.lat).sort((a, b) => a - b);
    const q = (p: number) => (lat.length ? +lat[Math.min(lat.length - 1, Math.floor(p * lat.length))].toFixed(1) : 0);
    const shares: Record<string, number> = {};
    if (this.mode === "elastic") for (const r of REGIONS) shares[r] = this.shares[r] ?? 0;
    const copies: Record<string, number> = {};
    for (const r of REGIONS) copies[r] = this.copies[r];
    return {
      mode: this.mode,
      leaderRegion: this.leader,
      copies,
      shares,
      opsPerSec: { read: sum("read"), merge: sum("merge"), exclusive: sum("exclusive") },
      errorsPerSec: sum("err"),
      p50Ms: q(0.5),
      p99Ms: q(0.99),
      sold: this.sold,
      remaining: this.remaining(),
      joined: this.joined,
      events: this.events.slice(-30),
    };
  }

  audit() {
    const oversold = Math.max(0, this.sold - this.tickets);
    return {
      sold: this.sold,
      uniqueBuyers: this.buyers.size,
      duplicateTickets: this.duplicateTickets,
      oversold,
      ok: oversold === 0 && this.duplicateTickets === 0 && this.sold + this.remaining() === this.tickets,
    };
  }
}

const sales: Record<Mode, Sale> = { plain: new Sale("plain"), elastic: new Sale("elastic") };
setInterval(() => {
  sales.plain.control();
  sales.elastic.control();
}, 250);

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "access-control-allow-origin": "*", "access-control-allow-headers": "content-type" },
  });

const port = Number(process.env.PORT ?? 8787);
Bun.serve({
  port,
  idleTimeout: 30,
  async fetch(req) {
    const url = new URL(req.url);
    if (req.method === "OPTIONS") return json({});
    const m = url.pathname.match(/^\/api\/(plain|elastic)\/(\w+)$/);
    if (!m) return json({ error: "not found" }, 404);
    const sale = sales[m[1] as Mode];
    const action = m[2];
    const body: any = req.method === "POST" ? await req.json().catch(() => ({})) : {};

    switch (action) {
      case "reset":
        sale.reset(Number(body.tickets) || 10000);
        return json({ ok: true });
      case "stats":
        return json(sale.stats());
      case "audit":
        return json(sale.audit());
      case "stock": {
        const region = url.searchParams.get("region");
        const from: Region = isRegion(region) ? region : HOME;
        let res: { remaining: number; stalenessMs: number } | null = null;
        const at = await sale.op("read", from, () => {
          res =
            sale.mode === "plain"
              ? { remaining: sale.remaining(), stalenessMs: 0 }
              : { remaining: sale.snapshot.remaining, stalenessMs: Date.now() - sale.snapshot.at + 50 };
          return 0;
        });
        if (!at) return json({ ok: false, reason: "overloaded" }, 503);
        return json(res);
      }
      case "join": {
        const from: Region = isRegion(body.region) ? body.region : HOME;
        const at = await sale.op("merge", from, () => {
          sale.joined++;
          return 0;
        });
        return at ? json({ ok: true }) : json({ ok: false, reason: "overloaded" }, 503);
      }
      case "buy": {
        const from: Region = isRegion(body.region) ? body.region : HOME;
        const userId = String(body.userId ?? crypto.randomUUID());
        let res: any = null;
        const at = await sale.op("exclusive", from, (at) => {
          let extra = 0;
          res = sale.buyLocal(at, userId);
          if (!res.ok && sale.mode === "elastic" && sale.remaining() > 0) {
            extra = sale.borrow(at);
            res = sale.buyLocal(at, userId);
          }
          return extra;
        });
        if (!at) return json({ ok: false, reason: "overloaded" }, 503);
        return json(res);
      }
    }
    return json({ error: "unknown action" }, 404);
  },
});
console.log(`mock backend on http://localhost:${port}  (plain cap ~${PLAIN_CAP} ops/s, elastic copies ${COPY_CAP} ops/s each)`);
