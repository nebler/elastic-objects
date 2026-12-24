// Types and calls for the Worker (/api) and the load generator (/control).
import { REGIONS, type Region } from "./map";

export type Mode = "plain" | "elastic";
export const MODES: Mode[] = ["plain", "elastic"];
export interface Ev { t: number; kind: string; region: string; detail?: string }
export interface Stats {
  leaderRegion: Region;
  copies: Partial<Record<Region, number>>;
  shares: Partial<Record<Region, number>>;
  sold: number;
  remaining: number;
  /** Tickets that exist (minted). Absent from the mock backend. */
  total?: number;
  pool?: number;
  epoch?: number;
  events: Ev[];
}
export interface ClientMode {
  sentPerSec: number;
  okPerSec: number;
  errPerSec: number;
  p50Ms: number;
  p99Ms: number;
  reasons: Record<string, number>;
  totals: { ok: number; err: number; bought: number; hostShed: number; p50Ms: number; p99Ms: number };
  receipts: { unique: number; duplicates: number };
}
export interface Mix { read: number; join: number; buy: number }
export type Weights = Record<Region, number>;
export interface Drive { rate?: number; mix?: Mix; weights?: Weights; easeS?: number }
export interface ControlStatus {
  running: boolean;
  scenario: string | null;
  elapsedS: number;
  durationS: number;
  frame: { rate: number; weights: Weights } | null;
  modes: Partial<Record<Mode, ClientMode>>;
  finishedReason: string | null;
  hostMs?: number;
}
export interface Audit { sold: number; uniqueBuyers: number; duplicateTickets: number; oversold: number; ok: boolean }
export interface Config { cpuMs: number; latencyScale: number; maxQueueMs: number; rttMs?: number; runtime?: string; durable?: boolean }

const params = new URLSearchParams(location.search);
const API = (params.get("api") ?? "").replace(/\/$/, "");
const candidates = [params.get("control"), ...(location.port === "8787" ? ["http://localhost:8788/control"] : ["/control", "http://localhost:8788/control"])].filter(Boolean) as string[];
let control: string | null = null;

async function call<T>(url: string, init?: RequestInit, timeoutMs = 3000): Promise<T> {
  const r = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  const body = (await r.json()) as any;
  if (!r.ok) throw new Error(body?.detail ?? body?.error ?? body?.reason ?? `http ${r.status}`);
  return body as T;
}
const post = <T = unknown>(url: string, body: unknown) =>
  call<T>(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, 15_000);

export const api = {
  /** Stats, or a readable reason they are missing. */
  stats: (m: Mode): Promise<Stats | string> => call<Stats>(`${API}/api/${m}/stats`).catch((e) => (e instanceof TypeError ? "backend unreachable" : String(e.message))),
  audit: (m: Mode) => call<Audit>(`${API}/api/${m}/audit`, undefined, 10_000),
  config: () => call<Config>(`${API}/api/config`),
  moveLeader: (region: Region) => post(`${API}/api/elastic/move`, { region }),
  addTickets: (m: Mode, n: number) => post(`${API}/api/${m}/addtickets`, { region: "us-east", n }),
};

async function ctl<T>(f: (base: string) => Promise<T>): Promise<T> {
  if (!control) throw new Error("load generator offline");
  return f(control);
}
export const load = {
  get online() { return control !== null; },
  async status(): Promise<ControlStatus | null> {
    for (const c of control ? [control] : candidates) {
      const s = await call<ControlStatus>(`${c}/status`).catch(() => null);
      if (s && typeof s.running === "boolean") {
        control = c;
        return s;
      }
    }
    control = null;
    return null;
  },
  start: (scenario: string, tickets?: number, drive?: Drive) => ctl((c) => post(`${c}/start`, { scenario, tickets, drive })),
  drive: (d: Drive) => ctl((c) => post(`${c}/drive`, d)),
  stop: () => ctl((c) => post(`${c}/stop`, {})),
  reset: (tickets: number) => ctl((c) => post(`${c}/reset`, { tickets })),
};

/** Most of the crowd in one region, the rest spread evenly. */
export function crowdIn(main: Region, share = 0.6): Weights {
  return Object.fromEntries(REGIONS.map((r) => [r, r === main ? share : (1 - share) / (REGIONS.length - 1)])) as Weights;
}
