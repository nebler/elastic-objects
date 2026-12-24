// The directed story. Each beat steers the real crowd, then waits until the
// backend has actually done what the caption says before moving on. If it has
// not happened by `max`, the story moves on and the caption never claims it.
import { type Audit, type Drive, MODES, type Mode, type Weights, api, crowdIn, load } from "./api";
import { REGION_LABEL, type Region } from "./map";
import { type Pane, amount, copiesOf, fmt } from "./pane";

export const TICKETS = 3000;
/** The crowd at full size, in requests/s to each side. One object is modelled at 50/s. */
export const CROWD = 250;

const EVENING_US: Weights = { "us-east": 0.42, "us-west": 0.3, eu: 0.1, asia: 0.05, sa: 0.13 };
const BROWSING = { read: 0.7, join: 0.15, buy: 0.15 };
const RUSH = { read: 0.35, join: 0.05, buy: 0.6 };

export interface Ctx {
  plain: Pane;
  elastic: Pane;
  /** Elastic events since this beat began. */
  events: (kind: string, region?: Region) => { n: number; tickets: number; last?: string };
  /** One object's modelled limit, requests/s. */
  cap: number;
  /** Values captured when the beat began. */
  at: { leader: Region; share: number };
  /** Seconds into the beat. */
  t: number;
}
interface Beat {
  name: string;
  title: string | ((c: Ctx) => string);
  text: (c: Ctx) => string;
  drive?: Drive;
  min: number;
  max: number;
  done?: (c: Ctx) => boolean;
  /** Region to watch for shares. */
  region?: Region;
}

const rate = (p: Pane, k: "okPerSec" | "errPerSec") => p.client?.[k] ?? 0;
const b = (s: string | number) => `<b>${typeof s === "number" ? fmt(s) : s}</b>`;
const round10 = (n: number) => Math.round(n / 10) * 10;
const leaderBeat = (to: Region, place: string, intro: string): Beat => ({
  name: `${place} wakes up`,
  region: to,
  title: (c) => (c.events("leader_move", to).n ? `The leader follows to ${place}` : intro),
  text: (c) => {
    const mv = c.events("leader_move", to);
    if (!mv.n) return `Most buyers are now in ${place}. The left side still answers everyone from US East. The right side watches where the sales are coming from.`;
    const ms = mv.last?.match(/paused (\d+) ms/)?.[1];
    return `One copy, the leader, hands out the tickets. It just moved to where the buyers are${ms ? `, pausing hand-outs for ${b(ms + " ms")}` : ""}. The copies kept selling from what they already held.`;
  },
  drive: { weights: crowdIn(to, 0.62), easeS: 2.5 },
  min: 8,
  max: 14,
  // Stay long enough after the move to read the caption.
  done: (c) => c.events("leader_move", to).n > 0 && c.t - movedAt(c, to) > 5,
});
let moveSeen: { to: Region; t: number } | null = null;
function movedAt(c: Ctx, to: Region) {
  if (moveSeen?.to !== to) moveSeen = { to, t: c.t };
  return moveSeen.t;
}

export const BEATS: Beat[] = [
  {
    name: "Doors open",
    title: () => `${fmt(TICKETS)} tickets go on sale`,
    text: () => `Every request is sent twice: once to a Durable Object, once to an elastic object. Same buyers, same moment. For now it is quiet, and both keep up.`,
    min: 7,
    max: 7,
  },
  {
    name: "The crowd arrives",
    title: "Then the crowd arrives",
    text: (c) =>
      rate(c.plain, "errPerSec") > 25
        ? `${b(CROWD)} requests a second. One object can answer about ${b(c.cap)}, so the left side turns the rest away: ${b(round10(rate(c.plain, "errPerSec")))} refused every second.`
        : `The crowd grows to ${b(CROWD)} requests a second. One object can answer about ${b(c.cap)}.`,
    drive: { rate: CROWD, weights: EVENING_US, mix: BROWSING, easeS: 3 },
    min: 10,
    max: 14,
    done: (c) => rate(c.plain, "errPerSec") > 100,
  },
  {
    name: "Copies appear",
    title: (c) => (copiesOf(c.elastic.stats) > 1 ? "The elastic object copies itself" : "Watch the right side"),
    text: (c) => `Each ring is a copy, started where people are asking. ${b(copiesOf(c.elastic.stats))} are running now. Each holds a small stack of tickets, so it can sell them without asking anyone.`,
    min: 9,
    max: 13,
    done: (c) => copiesOf(c.elastic.stats) >= 5 && rate(c.elastic, "errPerSec") < 10,
  },
  leaderBeat("eu", "Europe", "Now Europe wakes up"),
  leaderBeat("asia", "Asia", "The sun moves on to Asia"),
  {
    name: "A region borrows",
    region: "sa",
    title: (c) => (c.events("borrow", "sa").n ? "South America runs short, so it borrows" : "The crowd jumps to South America"),
    text: (c) => {
      const br = c.events("borrow", "sa");
      const had = `The crowd jumps to South America, whose copies held ${c.at.share ? `just ${b(c.at.share)}` : "no"} ${c.at.share === 1 ? "ticket" : "tickets"}.`;
      return br.n ? `${had} They have borrowed ${b(br.tickets)} more from the leader in ${b(br.n)} ${br.n === 1 ? "trip" : "trips"}, and kept selling.` : had;
    },
    drive: { weights: crowdIn("sa", 0.7), easeS: 1 },
    min: 9,
    max: 12,
    done: (c) => c.events("borrow", "sa").n >= 3,
  },
  {
    name: "Last tickets",
    title: (c) => ((c.elastic.stats?.remaining ?? 1) <= 0 ? "Sold out" : "The last tickets"),
    text: (c) => {
      const left = c.elastic.stats?.remaining ?? 0;
      if (left <= 0) return `The elastic object has sold everything. In the same time, the single object sold ${b(c.plain.stats?.sold ?? 0)}. Now the question that matters: did anyone get a ticket that doesn't exist?`;
      const rc = c.events("reclaim");
      return rc.n && rc.tickets
        ? `The leader has none left to lend, so it takes unused tickets back from quiet copies: ${b(rc.tickets)} so far. That way the last ones still get sold.`
        : `Everyone is buying now. This is where a system with many copies can sell the same seat twice, if the copies don't coordinate.`;
    },
    drive: { mix: RUSH, weights: { "us-east": 0.25, "us-west": 0.15, eu: 0.25, asia: 0.2, sa: 0.15 }, easeS: 1.5 },
    min: 6,
    max: 40,
    done: (c) => (c.elastic.stats?.remaining ?? 1) <= 0 && c.t - soldOutAt(c) > 5,
  },
  { name: "The audit", title: "Counting every ticket", text: () => "The crowd has stopped. Both sides now count every ticket they sold and every buyer who holds one.", min: 2.5, max: 2.5 },
];
let soldOutSeen: number | null = null;
function soldOutAt(c: Ctx) {
  return (soldOutSeen ??= c.t);
}

export interface Result {
  audits: Record<Mode, Audit>;
}

export class Story {
  playing = false;
  index = -1;
  private run = 0;
  private startedAt = 0;
  private evFrom = 0;
  private at: Ctx["at"] = { leader: "us-east", share: 0 };

  constructor(
    private panes: Record<Mode, Pane>,
    private cap: () => number,
    private ui: { caption(title: string, html: string): void; step(i: number): void; finish(r: Result): void; stopped(reason?: string): void },
  ) {}

  private ctx(): Ctx {
    const { plain, elastic } = this.panes;
    const t0 = this.evFrom;
    return {
      plain,
      elastic,
      cap: this.cap(),
      at: this.at,
      t: (performance.now() - this.startedAt) / 1000,
      events: (kind, region) => {
        const evs = elastic.events.filter((e) => e.t >= t0 && e.kind === kind && (!region || e.region === region));
        return { n: evs.length, tickets: evs.reduce((s, e) => s + amount(e), 0), last: evs.at(-1)?.detail };
      },
    };
  }

  private render(beat: Beat) {
    const c = this.ctx();
    this.ui.caption(typeof beat.title === "string" ? beat.title : beat.title(c), beat.text(c));
    return c;
  }

  async play() {
    const run = ++this.run;
    this.playing = true;
    moveSeen = null;
    soldOutSeen = null;
    try {
      this.panes.plain.clear();
      this.panes.elastic.clear();
      this.ui.caption(`${fmt(TICKETS)} tickets go on sale`, "Opening the sale on both sides.");
      this.ui.step(0);
      await load.start("live", TICKETS, { rate: 20, weights: EVENING_US, mix: BROWSING });
      await new Promise((r) => setTimeout(r, 600));
      for (let i = 0; i < BEATS.length; i++) {
        if (run !== this.run) return;
        const beat = BEATS[i]!;
        this.index = i;
        this.startedAt = performance.now();
        this.evFrom = Date.now();
        const s = this.panes.elastic.stats;
        this.at = { leader: s?.leaderRegion ?? "us-east", share: s?.shares[beat.region ?? "us-east"] ?? 0 };
        this.ui.step(i);
        if (beat.name === "The audit") await load.stop();
        else if (beat.drive) await load.drive(beat.drive);
        for (;;) {
          // Never narrate without data: a caption may only describe what the backend reports.
          const lost = MODES.map((m) => this.panes[m]).find((p) => performance.now() - p.seenAt > 8000);
          if (lost) throw new Error(`the ${lost.mode === "plain" ? "Durable Object" : "elastic object"} stopped answering. This computer may be too busy right now; press play to try again.`);
          const c = this.render(beat);
          if (c.t >= beat.max || (c.t >= beat.min && (beat.done?.(c) ?? true))) break;
          await new Promise((r) => setTimeout(r, 250));
          if (run !== this.run) return;
        }
      }
      const [plain, elastic] = await Promise.all(MODES.map((m) => api.audit(m)));
      if (run !== this.run) return;
      this.playing = false;
      this.ui.finish({ audits: { plain: plain!, elastic: elastic! } });
    } catch (e) {
      if (run === this.run) this.stop(`The story stopped: ${(e as Error).message}`);
    }
  }

  stop(reason?: string) {
    this.run++;
    this.playing = false;
    this.index = -1;
    void load.stop().catch(() => {});
    this.ui.stopped(reason);
  }
}

export const regionName = (r: Region) => REGION_LABEL[r];
